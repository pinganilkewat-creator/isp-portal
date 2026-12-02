import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Incident, Prisma } from '@prisma/client';
import { timingSafeEqual } from 'node:crypto';
import type { IncidentDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

/** What the webhook understands, after normalising LibreNMS and Zabbix payloads. */
export interface NormalisedAlert {
  source: string;
  externalId: string | null;
  host: string | null;
  title: string;
  severity: string;
  problem: boolean;
}

/**
 * Accepts a JSON alert from LibreNMS (API transport) or Zabbix (webhook media type). The README shows
 * the exact templates; field names are matched loosely so either system's usual variables work.
 */
export function normaliseAlert(body: Record<string, unknown>): NormalisedAlert {
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = body[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    return null;
  };
  const title = pick('title', 'name', 'subject', 'event_name', 'alert');
  if (!title) throw new BadRequestException('The alert needs a title');
  const state = (pick('state', 'status', 'value', 'event_value') ?? '1').toLowerCase();
  // LibreNMS: state 1 = alert, 0 = recovered (2 = acknowledged). Zabbix: value 1 = problem, 0 = OK.
  const problem = !['0', 'ok', 'resolved', 'recovered', 'recovery', 'up'].includes(state);
  return {
    source: (pick('source') ?? 'webhook').toLowerCase().slice(0, 12),
    externalId: pick('id', 'alert_id', 'event_id', 'eventid', 'problem_id')?.slice(0, 120) ?? null,
    host: pick('host', 'hostname', 'ip', 'host_ip', 'device')?.slice(0, 191) ?? null,
    title: title.slice(0, 255),
    severity: (pick('severity', 'priority') ?? 'warning').toLowerCase().slice(0, 12),
    problem,
  };
}

@Injectable()
export class IncidentsService {
  private readonly logger = new Logger(IncidentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  checkToken(token: string) {
    const expected = env().monitoringHookToken;
    const a = Buffer.from(token);
    const b = Buffer.from(expected);
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Unknown webhook');
  }

  private async findRouter(host: string | null) {
    if (!host) return null;
    return this.prisma.router.findFirst({ where: { OR: [{ nasIp: host }, { apiHost: host }, { name: host }] } });
  }

  /** Customers who used this router's NAS in the last 24 hours. */
  private async affectedCustomerIds(routerId: string | null): Promise<string[]> {
    if (!routerId) return [];
    const r = await this.prisma.router.findUnique({ where: { id: routerId } });
    if (!r) return [];
    const users = await this.prisma.radAcct.findMany({
      where: { nasipaddress: r.nasIp, OR: [{ acctstoptime: null }, { acctstoptime: { gte: new Date(Date.now() - 86_400_000) } }] },
      select: { username: true },
      distinct: ['username'],
    });
    const customers = await this.prisma.customer.findMany({ where: { pppoeUsername: { in: users.map((u) => u.username) } }, select: { id: true } });
    return customers.map((c) => c.id);
  }

  private async toDto(i: Incident): Promise<IncidentDto> {
    const router = i.routerId ? await this.prisma.router.findUnique({ where: { id: i.routerId }, select: { name: true } }) : null;
    return {
      id: i.id,
      source: i.source,
      host: i.host,
      title: i.title,
      severity: i.severity,
      state: i.state,
      routerId: i.routerId,
      routerName: router?.name ?? null,
      affectedCustomers: (await this.affectedCustomerIds(i.routerId)).length,
      notifiedAt: i.notifiedAt?.toISOString() ?? null,
      notifiedCount: i.notifiedCount,
      startedAt: i.startedAt.toISOString(),
      resolvedAt: i.resolvedAt?.toISOString() ?? null,
    };
  }

  /** Opens an incident, or resolves the matching one when the monitoring system reports recovery. */
  async ingest(body: Record<string, unknown>): Promise<{ incidentId: string | null; state: string }> {
    const a = normaliseAlert(body);
    const router = await this.findRouter(a.host);
    if (!a.problem) {
      const open = await this.prisma.incident.findFirst({
        where: { state: 'OPEN', ...(a.externalId ? { source: a.source, externalId: a.externalId } : { host: a.host, title: a.title }) },
      });
      if (!open) return { incidentId: null, state: 'no-open-incident' };
      await this.prisma.incident.update({ where: { id: open.id }, data: { state: 'RESOLVED', resolvedAt: new Date() } });
      return { incidentId: open.id, state: 'resolved' };
    }
    const data = { source: a.source, externalId: a.externalId, host: a.host, title: a.title, severity: a.severity, routerId: router?.id ?? null, details: body as Prisma.InputJsonValue };
    const existing = a.externalId ? await this.prisma.incident.findUnique({ where: { source_externalId: { source: a.source, externalId: a.externalId } } }) : null;
    const inc = existing
      ? await this.prisma.incident.update({ where: { id: existing.id }, data: { ...data, state: 'OPEN', resolvedAt: null } })
      : await this.prisma.incident.create({ data });
    await this.audit.log({ actor: { kind: 'system', label: `monitoring:${a.source}` }, action: 'incident.open', entityType: 'incident', entityId: inc.id, meta: { title: a.title, host: a.host } });
    return { incidentId: inc.id, state: 'open' };
  }

  async createManual(actor: AuthUser, input: { title: string; routerId?: string | null; severity?: string }, ip: string | null) {
    const inc = await this.prisma.incident.create({ data: { source: 'manual', title: input.title.trim(), severity: input.severity ?? 'major', routerId: input.routerId || null } });
    await this.audit.log({ actor, action: 'incident.open', entityType: 'incident', entityId: inc.id, meta: { title: inc.title }, ip });
    return this.toDto(inc);
  }

  async list(state?: string) {
    const rows = await this.prisma.incident.findMany({ where: state ? { state: state as Incident['state'] } : {}, orderBy: { startedAt: 'desc' }, take: 100 });
    return Promise.all(rows.map((r) => this.toDto(r)));
  }

  async resolve(actor: AuthUser, id: string, ip: string | null) {
    const inc = await this.prisma.incident.update({ where: { id }, data: { state: 'RESOLVED', resolvedAt: new Date() } }).catch(() => {
      throw new NotFoundException('Incident not found');
    });
    await this.audit.log({ actor, action: 'incident.resolve', entityType: 'incident', entityId: id, ip });
    return this.toDto(inc);
  }

  /** Sends the outage SMS to everyone who used the affected router in the last day (once per incident). */
  async notifyAffected(actor: AuthUser, id: string, area: string | null, ip: string | null) {
    const inc = await this.prisma.incident.findUnique({ where: { id } });
    if (!inc) throw new NotFoundException('Incident not found');
    if (!inc.routerId) throw new BadRequestException('Link this incident to a router first, so we know who is affected');
    const router = await this.prisma.router.findUnique({ where: { id: inc.routerId } });
    const ids = await this.affectedCustomerIds(inc.routerId);
    let sent = 0;
    for (const cid of ids) {
      const r = await this.notify.toCustomer('OUTAGE', cid, { area: area || router?.location || router?.name || 'your area' }, { dedupeKey: `OUT:${id}:${cid}` });
      if (r === 'sent') sent++;
    }
    await this.prisma.incident.update({ where: { id }, data: { notifiedAt: new Date(), notifiedCount: { increment: sent } } });
    await this.audit.log({ actor, action: 'incident.notify', entityType: 'incident', entityId: id, meta: { affected: ids.length, sent }, ip });
    return { affected: ids.length, sent };
  }
}
