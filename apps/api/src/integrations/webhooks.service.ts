import { BadRequestException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma, type WebhookDelivery, type WebhookEndpoint } from '@prisma/client';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { WEBHOOK_EVENTS, webhookEventFor, type WebhookDeliveryDto, type WebhookEndpointDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { decrypt, encrypt } from '../common/crypto';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

/** Seconds to wait before each retry; after the last one the delivery is marked failed. */
const BACKOFF = [60, 300, 1800, 7200, 21600];
const MAX_ENDPOINTS = 10;
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function signPayload(secret: string, timestamp: string, body: string) {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/** https only, except plain http to this machine (for testing a receiver locally). */
export function checkWebhookUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new BadRequestException('Enter a full URL, e.g. https://example.com/hooks/isp');
  }
  if (u.username || u.password) throw new BadRequestException("Don't put a username or password in the URL; use the signing secret to check deliveries");
  if (u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.has(u.hostname))) return u.toString();
  throw new BadRequestException('Webhook URLs must use https (plain http is allowed only to localhost, for testing)');
}

@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly logger = new Logger(WebhooksService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    // Every audited change can become a webhook event.
    this.audit.subscribe((e) => {
      const event = webhookEventFor(e.action);
      if (event) void this.enqueue(event, { entityType: e.entityType, entityId: e.entityId, actor: { kind: e.actorKind, label: e.actorLabel }, details: e.meta ?? null }, e.createdAt).catch((err) => this.logger.warn(`Webhook enqueue failed: ${err}`));
    });
  }

  private toDto(e: WebhookEndpoint, stats?: { ok: number; failed: number }): WebhookEndpointDto {
    return {
      id: e.id,
      url: e.url,
      description: e.description,
      events: Array.isArray(e.events) ? (e.events as string[]) : [],
      isActive: e.isActive,
      failing: e.failing,
      lastDeliveryAt: e.lastDeliveryAt?.toISOString() ?? null,
      lastStatus: e.lastStatus,
      createdAt: e.createdAt.toISOString(),
      delivered24h: stats?.ok ?? 0,
      failed24h: stats?.failed ?? 0,
    };
  }

  private cleanEvents(events: string[]): string[] {
    if (events.includes('*')) return ['*'];
    const known = new Set([...WEBHOOK_EVENTS.map((e) => e.event), 'webhook.test']);
    const bad = events.filter((e) => !known.has(e));
    if (bad.length) throw new BadRequestException(`Unknown event: ${bad.join(', ')}`);
    if (!events.length) throw new BadRequestException('Pick at least one event');
    return [...new Set(events)];
  }

  async list(): Promise<WebhookEndpointDto[]> {
    const since = new Date(Date.now() - 86_400_000);
    const [rows, stats] = await Promise.all([
      this.prisma.webhookEndpoint.findMany({ orderBy: { createdAt: 'asc' } }),
      this.prisma.webhookDelivery.groupBy({ by: ['endpointId', 'status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    ]);
    const count = (id: string, st: string) => stats.find((x) => x.endpointId === id && x.status === st)?._count._all ?? 0;
    return rows.map((e) => this.toDto(e, { ok: count(e.id, 'SUCCESS'), failed: count(e.id, 'FAILED') }));
  }

  /** Returns the signing secret once; it is stored encrypted and never shown again. */
  async create(actor: AuthUser, input: { url: string; description?: string | null; events: string[] }, ip: string | null) {
    if ((await this.prisma.webhookEndpoint.count()) >= MAX_ENDPOINTS) throw new BadRequestException(`Up to ${MAX_ENDPOINTS} endpoints`);
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const e = await this.prisma.webhookEndpoint.create({
      data: { url: checkWebhookUrl(input.url), description: input.description?.trim() || null, events: this.cleanEvents(input.events), secretEnc: encrypt(secret), createdById: actor.id },
    });
    await this.audit.log({ actor, action: 'webhook.create', entityType: 'webhook', entityId: e.id, meta: { url: e.url }, ip });
    return { endpoint: this.toDto(e), secret };
  }

  async update(actor: AuthUser, id: string, input: { url?: string; description?: string | null; events?: string[]; isActive?: boolean }, ip: string | null) {
    const e = await this.prisma.webhookEndpoint.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Endpoint not found');
    const data: Prisma.WebhookEndpointUpdateInput = {};
    if (input.url !== undefined) data.url = checkWebhookUrl(input.url);
    if (input.description !== undefined) data.description = input.description?.trim() || null;
    if (input.events !== undefined) data.events = this.cleanEvents(input.events);
    if (input.isActive !== undefined) data.isActive = input.isActive;
    if (input.isActive) data.failing = 0;
    const u = await this.prisma.webhookEndpoint.update({ where: { id }, data });
    await this.audit.log({ actor, action: 'webhook.update', entityType: 'webhook', entityId: id, meta: { fields: Object.keys(data) }, ip });
    return this.toDto(u);
  }

  async rotateSecret(actor: AuthUser, id: string, ip: string | null) {
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    await this.prisma.webhookEndpoint.update({ where: { id }, data: { secretEnc: encrypt(secret) } });
    await this.audit.log({ actor, action: 'webhook.rotate_secret', entityType: 'webhook', entityId: id, ip });
    return { secret };
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const e = await this.prisma.webhookEndpoint.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Endpoint not found');
    await this.prisma.webhookEndpoint.delete({ where: { id } });
    await this.audit.log({ actor, action: 'webhook.delete', entityType: 'webhook', entityId: id, meta: { url: e.url }, ip });
  }

  /** Queues one delivery per active endpoint that wants this event, then tries them straight away. */
  async enqueue(event: string, data: unknown, occurredAt = new Date(), onlyEndpoint?: string): Promise<number> {
    const endpoints = await this.prisma.webhookEndpoint.findMany({ where: { isActive: true, ...(onlyEndpoint ? { id: onlyEndpoint } : {}) } });
    const targets = endpoints.filter((e) => onlyEndpoint || (e.events as string[]).includes('*') || (e.events as string[]).includes(event));
    if (!targets.length) return 0;
    const payload = { id: randomUUID(), event, occurredAt: occurredAt.toISOString(), data };
    await this.prisma.webhookDelivery.createMany({ data: targets.map((t) => ({ endpointId: t.id, event, payload: payload as Prisma.InputJsonValue })) });
    if (env().jobsEnabled) void this.deliverDue();
    return targets.length;
  }

  async test(id: string) {
    const n = await this.enqueue('webhook.test', { message: 'Test delivery from your ISP portal' }, new Date(), id);
    if (!n) throw new BadRequestException('Turn the endpoint on first');
    await this.deliverDue(id);
    return (await this.deliveries({ endpointId: id, page: 1, pageSize: 1 })).items[0];
  }

  /** Sends one delivery. Success = any 2xx within 10 seconds. */
  private async attempt(d: WebhookDelivery & { endpoint: WebhookEndpoint }) {
    const body = JSON.stringify(d.payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const started = Date.now();
    let code: number | null = null;
    let error: string | null = null;
    try {
      const res = await fetch(d.endpoint.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'isp-portal-webhooks/1',
          'X-Webhook-Id': (d.payload as { id: string }).id,
          'X-Webhook-Event': d.event,
          'X-Webhook-Timestamp': timestamp,
          'X-Webhook-Signature': signPayload(decrypt(d.endpoint.secretEnc), timestamp, body),
        },
        body,
      });
      code = res.status;
      if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`;
    } catch (e) {
      error = (e as Error).name === 'TimeoutError' ? 'No answer within 10 seconds' : (e as Error).message.slice(0, 200);
    }
    const ok = !error;
    const attempts = d.attempts + 1;
    const giveUp = !ok && attempts > BACKOFF.length;
    await this.prisma.webhookDelivery.update({
      where: { id: d.id },
      data: {
        attempts,
        responseCode: code,
        error,
        durationMs: Date.now() - started,
        status: ok ? 'SUCCESS' : giveUp ? 'FAILED' : 'PENDING',
        deliveredAt: ok ? new Date() : null,
        nextAttemptAt: ok || giveUp ? new Date() : new Date(Date.now() + BACKOFF[attempts - 1] * 1000),
      },
    });
    await this.prisma.webhookEndpoint.update({
      where: { id: d.endpointId },
      data: { lastDeliveryAt: new Date(), lastStatus: ok ? `${code} OK` : error, failing: ok ? 0 : { increment: 1 } },
    });
  }

  async deliverDue(onlyEndpoint?: string) {
    if (this.running && !onlyEndpoint) return;
    if (!onlyEndpoint) this.running = true;
    try {
      const due = await this.prisma.webhookDelivery.findMany({
        where: { status: 'PENDING', nextAttemptAt: { lte: new Date() }, ...(onlyEndpoint ? { endpointId: onlyEndpoint } : {}) },
        include: { endpoint: true },
        orderBy: { createdAt: 'asc' },
        take: 50,
      });
      for (const d of due) if (d.endpoint.isActive) await this.attempt(d);
    } finally {
      if (!onlyEndpoint) this.running = false;
    }
  }

  @Cron('*/15 * * * * *')
  async job() {
    if (!env().jobsEnabled) return;
    await this.deliverDue().catch((e) => this.logger.error('Webhook delivery failed', e as Error));
  }

  async redeliver(actor: AuthUser, id: string) {
    const d = await this.prisma.webhookDelivery.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Delivery not found');
    await this.prisma.webhookDelivery.update({ where: { id }, data: { status: 'PENDING', nextAttemptAt: new Date(), attempts: 0 } });
    await this.deliverDue(d.endpointId);
    await this.audit.log({ actor, action: 'webhook.redeliver', entityType: 'webhook', entityId: d.endpointId, meta: { delivery: id }, ip: null });
    return (await this.deliveries({ endpointId: d.endpointId, page: 1, pageSize: 50 })).items.find((x) => x.id === id);
  }

  async deliveries(q: { endpointId?: string; status?: string; page: number; pageSize: number }) {
    const where: Prisma.WebhookDeliveryWhereInput = { ...(q.endpointId ? { endpointId: q.endpointId } : {}), ...(q.status ? { status: q.status as WebhookDelivery['status'] } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.webhookDelivery.findMany({ where, include: { endpoint: { select: { url: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.webhookDelivery.count({ where }),
    ]);
    const items: WebhookDeliveryDto[] = rows.map((d) => ({
      id: d.id,
      endpointId: d.endpointId,
      endpointUrl: d.endpoint.url,
      event: d.event,
      status: d.status,
      attempts: d.attempts,
      responseCode: d.responseCode,
      error: d.error,
      durationMs: d.durationMs,
      createdAt: d.createdAt.toISOString(),
      deliveredAt: d.deliveredAt?.toISOString() ?? null,
      nextAttemptAt: d.status === 'PENDING' ? d.nextAttemptAt.toISOString() : null,
      payload: d.payload,
    }));
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}
