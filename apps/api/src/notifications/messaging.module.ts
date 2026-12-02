/**
 * Notifications center: gateway settings, sending by hand (one customer or many), bulk messages that run in the
 * background, portal announcements and Messages, the monthly owner report (PDF by e-mail) and the daily
 * Telegram summary.
 */
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Logger, Module, NotFoundException, Param, Post, Put, Query, Req, Res, type OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request, Response } from 'express';
import {
  adToBs,
  composeMessage,
  formatBs,
  monthOf,
  monthRange,
  nepalToday,
  shiftMonth,
  smsSegments,
  type AnnouncementDto,
  type AudienceFilter,
  type BroadcastDto,
  type BroadcastInput,
  type BroadcastPreview,
  type CustomerMessageDto,
  type GatewaySettingsInput,
  type MessageLanguage,
  type MonthlyReportData,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { Audience, CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { customerScope } from '../billing/scope';
import { env } from '../config/env';
import { SimplePdf } from '../lib/pdf/simple-pdf';
import { CustomersService, ListCustomersDto } from '../network/customers';
import { NetworkModule } from '../network/network.module';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';

const DAY = 86_400_000;
const NPT = 345 * 60_000;
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────── DTOs ─────────────────────────

class GatewayDto {
  @IsOptional() @IsObject() sms?: GatewaySettingsInput['sms'];
  @IsOptional() @IsObject() email?: GatewaySettingsInput['email'];
  @IsOptional() @IsObject() telegram?: GatewaySettingsInput['telegram'];
  @IsOptional() @IsObject() monthlyReport?: GatewaySettingsInput['monthlyReport'];
}
class AudienceDto implements AudienceFilter {
  @IsOptional() @IsIn(['all', 'online', 'offline', 'ending', 'expired', 'suspended', 'unpaid']) tab?: AudienceFilter['tab'];
  @IsOptional() @IsString() planId?: string;
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsString() resellerId?: string;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) customerIds?: string[];
}
class BroadcastDtoIn implements BroadcastInput {
  @IsString() @Length(2, 120) title: string;
  @IsString() @Length(1, 612) text: string;
  @IsOptional() @IsString() @MaxLength(612) textNe?: string;
  @IsIn(['en', 'ne', 'both']) language: MessageLanguage;
  @IsArray() @IsIn(['SMS', 'INAPP'], { each: true }) channels: ('SMS' | 'INAPP')[];
  @Type(() => AudienceDto) @IsObject() audience: AudienceDto;
  @IsOptional() @IsBoolean() respectQuietHours?: boolean;
}
class SingleDto {
  /** A customer, or a bare mobile number */
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsString() @MaxLength(20) to?: string;
  @IsString() @Length(1, 612) text: string;
  @IsOptional() @IsArray() @IsIn(['SMS', 'INAPP'], { each: true }) channels?: ('SMS' | 'INAPP')[];
}
class AnnouncementDtoIn {
  @IsString() @Length(2, 120) title: string;
  @IsString() @Length(1, 2000) body: string;
  @IsOptional() @IsISO8601() startsAt?: string | null;
  @IsOptional() @IsISO8601() endsAt?: string | null;
  @IsObject() audience: { planId?: string; branchId?: string; resellerId?: string };
  @IsBoolean() banner: boolean;
}
class TemplateTestDto {
  @IsString() event: string;
  @IsString() @MaxLength(20) to: string;
  @IsOptional() @IsString() @MaxLength(612) text?: string;
  @IsOptional() @IsString() @MaxLength(612) textNe?: string;
  @IsOptional() @IsIn(['en', 'ne', 'both']) language?: MessageLanguage;
}
class PendingQuery {
  @IsOptional() @IsString() @MaxLength(20) event?: string;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}
class PendingSendDto {
  @IsOptional() @IsString() @Length(1, 612) text?: string;
}
class EmailTestDto {
  @IsString() @MaxLength(191) to: string;
}
class ReportQuery {
  @IsOptional() @Matches(/^BS:\d{4}-\d{2}$/) month?: string;
}
class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 50;
  @IsOptional() @IsString() channel?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() purpose?: string;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsString() broadcastId?: string;
}

// ───────────────────────── Service ─────────────────────────

@Injectable()
export class MessagingService implements OnModuleInit {
  private readonly logger = new Logger(MessagingService.name);
  private running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotificationsService,
    private readonly customers: CustomersService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    // Pick up bulk messages that were running when the API stopped (each message has a dedupe key, so none repeat).
    if (env().jobsEnabled) setTimeout(() => void this.resumeBroadcasts(), 5000);
  }

  private async company(): Promise<string> {
    const s = (await this.prisma.setting.findUnique({ where: { key: 'billing.settings' } }))?.value as { companyName?: string } | undefined;
    return s?.companyName ?? 'Your ISP';
  }

  // ───────────── Audience ─────────────

  private async audienceIds(actor: AuthUser, a: AudienceFilter): Promise<string[]> {
    if (a.customerIds?.length) {
      const rows = await this.prisma.customer.findMany({ where: { id: { in: a.customerIds }, ...customerScope(actor) }, select: { id: true } });
      return rows.map((r) => r.id);
    }
    const where = await this.customers.listWhere(actor, { tab: a.tab, planId: a.planId, branchId: a.branchId, resellerId: a.resellerId, q: a.q } as ListCustomersDto);
    const rows = await this.prisma.customer.findMany({ where: { AND: [where, { status: { not: 'TERMINATED' } }] }, select: { id: true }, take: 20_000 });
    return rows.map((r) => r.id);
  }

  private async audienceLabel(a: AudienceFilter & { ids?: string[] }): Promise<string> {
    if (a.customerIds?.length) return `${a.customerIds.length} chosen customer${a.customerIds.length === 1 ? '' : 's'}`;
    const parts: string[] = [];
    const TAB: Record<string, string> = { all: 'All customers', online: 'Online', offline: 'Offline', ending: 'Ending soon', expired: 'Expired', suspended: 'Suspended', unpaid: 'Unpaid' };
    parts.push(TAB[a.tab ?? 'all'] ?? 'All customers');
    if (a.planId) parts.push((await this.prisma.plan.findUnique({ where: { id: a.planId }, select: { name: true } }))?.name ?? 'a package');
    if (a.branchId) parts.push(a.branchId === 'none' ? 'no branch' : ((await this.prisma.branch.findUnique({ where: { id: a.branchId }, select: { name: true } }))?.name ?? 'a branch'));
    if (a.resellerId) parts.push(a.resellerId === 'none' ? 'ISP customers' : ((await this.prisma.reseller.findUnique({ where: { id: a.resellerId }, select: { name: true } }))?.name ?? 'a reseller'));
    if (a.q) parts.push(`matching “${a.q}”`);
    return parts.join(' · ');
  }

  private async manualAllowed() {
    const s = await this.notify.getSettings();
    if (!s.manualAllowed) throw new BadRequestException('Sending messages by hand is switched off (Notifications → SMS templates → Manual messages)');
    return s;
  }

  async preview(actor: AuthUser, input: BroadcastInput): Promise<BroadcastPreview> {
    const s = await this.notify.getSettings();
    const ids = await this.audienceIds(actor, input.audience);
    const withMobile = ids.length ? await this.prisma.customer.count({ where: { id: { in: ids }, phone: { not: null } } }) : 0;
    const sample: BroadcastPreview['sample'] = [];
    for (const id of ids.slice(0, 3)) {
      const v = await this.notify.customerValues(id);
      if (v) sample.push({ name: String(v.fullname), text: composeMessage({ enabled: true, text: input.text, textNe: input.textNe, language: input.language }, v, s.signature) });
    }
    const partsEach = sample.length ? Math.max(...sample.map((x) => smsSegments(x.text).segments)) : smsSegments(input.text).segments;
    return {
      recipients: ids.length,
      withMobile,
      sample,
      partsEach,
      partsTotal: input.channels.includes('SMS') ? partsEach * withMobile : 0,
      credits: await this.notify.sms.credits().catch(() => null),
    };
  }

  // ───────────── Bulk messages ─────────────

  async createBroadcast(actor: AuthUser, input: BroadcastInput, ip: string | null): Promise<BroadcastDto> {
    await this.manualAllowed();
    if (!input.channels.length) throw new BadRequestException('Choose SMS, in-app or both');
    if (input.language !== 'en' && !input.textNe?.trim()) throw new BadRequestException('Write the Nepali text, or send in English');
    const ids = await this.audienceIds(actor, input.audience);
    if (!ids.length) throw new BadRequestException('No customer matches this audience');
    const b = await this.prisma.broadcast.create({
      data: {
        title: input.title.trim(),
        text: input.text.trim(),
        textNe: input.textNe?.trim() || null,
        language: input.language,
        channels: input.channels,
        audience: { ...input.audience, label: await this.audienceLabel(input.audience), ids } as unknown as Prisma.InputJsonValue,
        quietHours: Boolean(input.respectQuietHours),
        total: ids.length,
        createdById: actor.id,
      },
    });
    await this.audit.log({ actor, action: 'messages.broadcast', entityType: 'broadcast', entityId: b.id, meta: { title: b.title, recipients: ids.length, channels: input.channels }, ip });
    void this.runBroadcast(b.id);
    return this.toBroadcast(b, new Map([[actor.id, actor.label]]));
  }

  private toBroadcast(b: Prisma.BroadcastGetPayload<object>, names: Map<string, string>): BroadcastDto {
    const a = b.audience as { label?: string };
    return {
      id: b.id,
      title: b.title,
      text: b.text,
      channels: b.channels as string[],
      audienceLabel: a.label ?? '',
      total: b.total,
      sent: b.sent,
      failed: b.failed,
      skipped: b.skipped,
      status: b.status as BroadcastDto['status'],
      byName: b.createdById ? (names.get(b.createdById) ?? null) : null,
      createdAt: b.createdAt.toISOString(),
      finishedAt: b.finishedAt?.toISOString() ?? null,
    };
  }

  async broadcasts(): Promise<BroadcastDto[]> {
    const rows = await this.prisma.broadcast.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    const staff = await this.prisma.staff.findMany({ where: { id: { in: rows.map((r) => r.createdById).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });
    const names = new Map(staff.map((x) => [x.id, x.name]));
    return rows.map((r) => this.toBroadcast(r, names));
  }

  async cancelBroadcast(actor: AuthUser, id: string, ip: string | null) {
    const b = await this.prisma.broadcast.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Bulk message not found');
    if (b.status === 'DONE' || b.status === 'CANCELLED') throw new BadRequestException('It has already finished');
    await this.prisma.broadcast.update({ where: { id }, data: { status: 'CANCELLED', finishedAt: new Date() } });
    await this.audit.log({ actor, action: 'messages.broadcast_cancelled', entityType: 'broadcast', entityId: id, ip });
    return { ok: true };
  }

  private async resumeBroadcasts() {
    const open = await this.prisma.broadcast.findMany({ where: { status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } });
    for (const b of open) void this.runBroadcast(b.id);
  }

  /** Sends one bulk message, customer by customer. Safe to run again: each recipient has a dedupe key. */
  async runBroadcast(id: string) {
    if (this.running.has(id)) return;
    this.running.add(id);
    try {
      const b = await this.prisma.broadcast.findUnique({ where: { id } });
      if (!b || b.status === 'DONE' || b.status === 'CANCELLED') return;
      await this.prisma.broadcast.update({ where: { id }, data: { status: 'RUNNING' } });
      const ids = ((b.audience as { ids?: string[] }).ids ?? []) as string[];
      const channels = b.channels as string[];
      const settings = await this.notify.getSettings();
      const t = { enabled: true, text: b.text, textNe: b.textNe ?? undefined, language: b.language as MessageLanguage };
      const done = new Set((await this.prisma.smsMessage.findMany({ where: { broadcastId: id, channel: channels.includes('SMS') ? 'SMS' : 'INAPP' }, select: { customerId: true } })).map((m) => m.customerId));
      for (const cid of ids) {
        if (done.has(cid)) continue;
        // Re-check every 20 messages whether staff cancelled it.
        if (Math.random() < 0.05) {
          const now = await this.prisma.broadcast.findUnique({ where: { id }, select: { status: true } });
          if (now?.status === 'CANCELLED') return;
        }
        while (b.quietHours && channels.includes('SMS') && this.notify.inQuietHours(settings)) await sleep(60_000);
        const v = await this.notify.customerValues(cid);
        if (!v) { await this.prisma.broadcast.update({ where: { id }, data: { skipped: { increment: 1 } } }); continue; }
        let result: 'sent' | 'failed' | 'skipped' = 'skipped';
        if (channels.includes('INAPP')) {
          await this.notify.inApp(cid, b.title, composeMessage(t, v, ''), 'BROADCAST', id).catch(() => undefined);
          result = 'sent';
        }
        if (channels.includes('SMS')) {
          const phone = (await this.prisma.customer.findUnique({ where: { id: cid }, select: { phone: true } }))?.phone;
          const r = await this.notify.send({ to: phone, text: composeMessage(t, v, settings.signature), purpose: 'BROADCAST', customerId: cid, dedupeKey: `BC:${id}:${cid}`, broadcastId: id });
          result = r === 'sent' ? 'sent' : r === 'failed' ? 'failed' : channels.includes('INAPP') ? 'sent' : 'skipped';
        }
        await this.prisma.broadcast.update({ where: { id }, data: result === 'sent' ? { sent: { increment: 1 } } : result === 'failed' ? { failed: { increment: 1 } } : { skipped: { increment: 1 } } });
      }
      await this.prisma.broadcast.updateMany({ where: { id, status: 'RUNNING' }, data: { status: 'DONE', finishedAt: new Date() } });
    } catch (e) {
      this.logger.error(`Bulk message ${id} stopped`, e as Error);
    } finally {
      this.running.delete(id);
    }
  }

  /** One message to one customer (or a bare number). */
  async sendOne(actor: AuthUser, input: SingleDto, ip: string | null) {
    const s = await this.manualAllowed();
    const channels = input.channels?.length ? input.channels : ['SMS'];
    let result: string;
    if (input.customerId) {
      const c = await this.prisma.customer.findFirst({ where: { id: input.customerId, ...customerScope(actor) }, select: { id: true, phone: true } });
      if (!c) throw new NotFoundException('Customer not found');
      const v = await this.notify.customerValues(c.id);
      const text = composeMessage({ enabled: true, text: input.text }, v ?? {}, '');
      result = 'sent';
      if (channels.includes('INAPP')) await this.notify.inApp(c.id, 'Message from your ISP', text, 'BROADCAST');
      if (channels.includes('SMS')) result = await this.notify.send({ to: c.phone, text: s.signature ? `${text}\n${s.signature}` : text, purpose: 'MANUAL', customerId: c.id });
    } else if (input.to) {
      result = await this.notify.send({ to: input.to, text: s.signature ? `${input.text}\n${s.signature}` : input.text, purpose: 'MANUAL' });
    } else throw new BadRequestException('Choose a customer or enter a mobile number');
    await this.audit.log({ actor, action: 'messages.send', entityType: input.customerId ? 'customer' : undefined, entityId: input.customerId, meta: { to: input.to ?? null, channels, result }, ip });
    return { result };
  }

  // ───────────── Announcements ─────────────

  private async toAnnouncement(a: Prisma.AnnouncementGetPayload<object>, names: Map<string, string>): Promise<AnnouncementDto> {
    const audience = a.audience as AnnouncementDto['audience'];
    const now = new Date();
    return {
      id: a.id,
      title: a.title,
      body: a.body,
      startsAt: a.startsAt.toISOString(),
      endsAt: a.endsAt?.toISOString() ?? null,
      audience,
      banner: a.banner,
      audienceLabel: await this.audienceLabel(audience),
      active: !a.removedAt && a.startsAt <= now && (!a.endsAt || a.endsAt > now),
      byName: a.createdById ? (names.get(a.createdById) ?? null) : null,
      createdAt: a.createdAt.toISOString(),
    };
  }

  async announcements(): Promise<AnnouncementDto[]> {
    const rows = await this.prisma.announcement.findMany({ where: { removedAt: null }, orderBy: { startsAt: 'desc' }, take: 50 });
    const staff = await this.prisma.staff.findMany({ where: { id: { in: rows.map((r) => r.createdById).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });
    const names = new Map(staff.map((x) => [x.id, x.name]));
    return Promise.all(rows.map((r) => this.toAnnouncement(r, names)));
  }

  async createAnnouncement(actor: AuthUser, input: AnnouncementDtoIn, ip: string | null): Promise<AnnouncementDto> {
    const startsAt = input.startsAt ? new Date(input.startsAt) : new Date();
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw new BadRequestException('The end must be after the start');
    const audience = { planId: input.audience.planId || undefined, branchId: input.audience.branchId || undefined, resellerId: input.audience.resellerId || undefined };
    const a = await this.prisma.announcement.create({ data: { title: input.title.trim(), body: input.body.trim(), audience, banner: input.banner, startsAt, endsAt, createdById: actor.id } });
    await this.audit.log({ actor, action: 'messages.announcement', entityType: 'announcement', entityId: a.id, meta: { title: a.title }, ip });
    return this.toAnnouncement(a, new Map([[actor.id, actor.label]]));
  }

  async removeAnnouncement(actor: AuthUser, id: string, ip: string | null) {
    const a = await this.prisma.announcement.findUnique({ where: { id } });
    if (!a || a.removedAt) throw new NotFoundException('Announcement not found');
    await this.prisma.announcement.update({ where: { id }, data: { removedAt: new Date() } });
    await this.audit.log({ actor, action: 'messages.announcement_removed', entityType: 'announcement', entityId: id, ip });
    return { ok: true };
  }

  // ───────────── Customer portal ─────────────

  private async activeAnnouncementsFor(customerId: string) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { planId: true, branchId: true, resellerId: true } });
    if (!c) return [];
    const now = new Date();
    const rows = await this.prisma.announcement.findMany({ where: { removedAt: null, startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }, orderBy: { startsAt: 'desc' }, take: 20 });
    return rows.filter((a) => {
      const au = a.audience as { planId?: string; branchId?: string; resellerId?: string };
      return (!au.planId || au.planId === c.planId) && (!au.branchId || au.branchId === c.branchId) && (!au.resellerId || au.resellerId === c.resellerId);
    });
  }

  async portalMessages(customerId: string): Promise<{ unread: number; banners: { id: string; title: string; body: string }[]; items: CustomerMessageDto[] }> {
    const [rows, unread, ann] = await Promise.all([
      this.prisma.customerMessage.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.prisma.customerMessage.count({ where: { customerId, readAt: null } }),
      this.activeAnnouncementsFor(customerId),
    ]);
    const items: CustomerMessageDto[] = [
      ...ann.map((a) => ({ id: `a:${a.id}`, title: a.title, body: a.body, kind: 'ANNOUNCEMENT' as const, readAt: null, createdAt: a.startsAt.toISOString() })),
      ...rows.map((m) => ({ id: m.id, title: m.title, body: m.body, kind: m.kind as CustomerMessageDto['kind'], readAt: m.readAt?.toISOString() ?? null, createdAt: m.createdAt.toISOString() })),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { unread, banners: ann.filter((a) => a.banner).map((a) => ({ id: a.id, title: a.title, body: a.body })), items };
  }

  async markRead(customerId: string, id: string) {
    if (id === 'all') await this.prisma.customerMessage.updateMany({ where: { customerId, readAt: null }, data: { readAt: new Date() } });
    else await this.prisma.customerMessage.updateMany({ where: { id, customerId, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  }

  // ───────────── Monthly report ─────────────

  /** Last complete Nepali month by default. */
  async monthlyReport(monthKey?: string): Promise<MonthlyReportData> {
    const key = monthKey ?? shiftMonth(monthOf('BS', nepalToday()), -1);
    const { from, to, label } = monthRange(key);
    const start = new Date(new Date(`${from}T00:00:00Z`).getTime() - NPT);
    const end = new Date(new Date(`${to}T00:00:00Z`).getTime() - NPT + DAY);
    const range = { gte: start, lt: end };
    const [payments, byMethod, renewals, newCustomers, lost, active, open, staffRows, promises] = await Promise.all([
      this.prisma.payment.aggregate({ where: { status: 'COMPLETED', completedAt: range }, _sum: { amount: true }, _count: true }),
      this.prisma.payment.groupBy({ by: ['method'], where: { status: 'COMPLETED', completedAt: range }, _sum: { amount: true } }),
      this.prisma.invoice.count({ where: { kind: 'RENEWAL', status: 'PAID', paidAt: range } }),
      this.prisma.customer.count({ where: { createdAt: range } }),
      // Package ended in the month and still not renewed
      this.prisma.customer.count({ where: { expiresAt: range, status: { in: ['EXPIRED', 'ACTIVE'] }, AND: [{ expiresAt: { lte: new Date() } }] } }),
      this.prisma.customer.count({ where: { status: 'ACTIVE', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }),
      this.prisma.invoice.findMany({ where: { status: { in: ['UNPAID', 'PARTIAL'] } }, select: { total: true, amountPaid: true, dueDate: true, issuedAt: true, customerId: true } }),
      this.prisma.payment.groupBy({ by: ['receivedById'], where: { status: 'COMPLETED', completedAt: range, receivedById: { not: null } }, _sum: { amount: true }, _count: true }),
      this.prisma.customerContact.findMany({ where: { outcome: 'PROMISED', promiseDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) }, promiseCancelledAt: null }, select: { id: true } }),
    ]);
    const buckets = [
      { bucket: 'Not due yet', min: -Infinity, max: 0 },
      { bucket: '1–7 days late', min: 1, max: 7 },
      { bucket: '8–30 days late', min: 8, max: 30 },
      { bucket: '31–60 days late', min: 31, max: 60 },
      { bucket: 'Over 60 days late', min: 61, max: Infinity },
    ].map((b) => ({ ...b, amount: 0, customers: new Set<string>() }));
    for (const i of open) {
      const due = i.dueDate ?? i.issuedAt;
      const late = Math.floor((Date.now() - due.getTime()) / DAY);
      const b = buckets.find((x) => late >= x.min && late <= x.max) ?? buckets[0];
      b.amount += Number(i.total) - Number(i.amountPaid);
      b.customers.add(i.customerId);
    }
    const staff = await this.prisma.staff.findMany({ where: { id: { in: staffRows.map((r) => r.receivedById!).filter(Boolean) } }, select: { id: true, name: true } });
    const names = new Map(staff.map((s) => [s.id, s.name]));
    return {
      monthLabel: `${label}`,
      from,
      to,
      company: await this.company(),
      collected: money(Number(payments._sum.amount ?? 0)),
      payments: payments._count,
      byMethod: byMethod.map((m) => ({ method: m.method, amount: money(Number(m._sum.amount ?? 0)) })).sort((a, b) => Number(b.amount.replace(/,/g, '')) - Number(a.amount.replace(/,/g, ''))),
      renewals,
      newCustomers,
      lostCustomers: lost,
      activeAtEnd: active,
      outstanding: buckets.map((b) => ({ bucket: b.bucket, amount: money(b.amount), customers: b.customers.size })),
      staff: staffRows.map((r) => ({ name: names.get(r.receivedById!) ?? 'Staff', collected: money(Number(r._sum.amount ?? 0)), payments: r._count })).sort((a, b) => Number(b.collected.replace(/,/g, '')) - Number(a.collected.replace(/,/g, ''))),
      promises: { made: promises.length, kept: 0, broken: 0, pending: '—' },
    };
  }

  reportPdf(d: MonthlyReportData): Buffer {
    const pdf = new SimplePdf();
    pdf.text(d.company, { size: 11, color: [0.35, 0.38, 0.45] });
    pdf.gap(22);
    pdf.text(`Monthly report — ${d.monthLabel}`, { size: 20, bold: true });
    pdf.gap(16);
    pdf.text(`${d.from} to ${d.to} (AD) · made ${nepalToday()}`, { size: 10, color: [0.35, 0.38, 0.45] });
    pdf.gap(26);
    const tiles: [string, string][] = [['Money collected', `NPR ${d.collected}`], ['Payments', String(d.payments)], ['Renewals', String(d.renewals)], ['New customers', String(d.newCustomers)], ['Did not renew', String(d.lostCustomers)], ['Active now', String(d.activeAtEnd)]];
    const w = pdf.width / 3;
    tiles.forEach(([k, v], i) => {
      const col = i % 3;
      if (col === 0 && i > 0) pdf.gap(52);
      pdf.box(col * w, pdf.y - 34, w - 8, 46, [0.96, 0.97, 0.98]);
      const y = pdf.y;
      pdf.text(k, { x: col * w + 8, size: 9, color: [0.35, 0.38, 0.45] });
      pdf.y = y - 20;
      pdf.text(v, { x: col * w + 8, size: 14, bold: true });
      pdf.y = y;
    });
    pdf.gap(56);
    pdf.heading('Money collected by method');
    pdf.table(['Method', 'Amount (NPR)'], d.byMethod.length ? d.byMethod.map((m) => [m.method[0] + m.method.slice(1).toLowerCase(), m.amount]) : [['No payments', '0.00']]);
    pdf.heading('Still owed, by how late (today)');
    pdf.table(['How late', 'Customers', 'Amount (NPR)'], d.outstanding.map((o) => [o.bucket, String(o.customers), o.amount]));
    pdf.heading('Collected by staff');
    pdf.table(['Staff', 'Payments', 'Amount (NPR)'], d.staff.length ? d.staff.map((s) => [s.name, String(s.payments), s.collected]) : [['Nobody recorded payments', '0', '0.00']]);
    pdf.gap(6);
    pdf.paragraph(`Promises to pay due in the month: ${d.promises.made}. "Did not renew" counts lines whose package ended in the month and has not been renewed since. Figures are in Nepal time.`, 9, [0.35, 0.38, 0.45]);
    return pdf.toBuffer(`${d.company} · ${d.monthLabel}`);
  }

  async sendMonthlyReport(actor: AuthUser | null, monthKey?: string): Promise<{ ok: boolean; error: string | null; to: string[] }> {
    const gw = await this.notify.getGateways();
    let to = gw.monthlyReport.to;
    if (!to.length) {
      const billing = (await this.prisma.setting.findUnique({ where: { key: 'billing.settings' } }))?.value as { companyEmail?: string; email?: string } | undefined;
      const fallback = billing?.companyEmail ?? billing?.email;
      to = fallback ? [fallback] : [];
    }
    if (!to.length) return { ok: false, error: 'Add who should get the report (Send to), or the ISP e-mail in Settings → General', to };
    const d = await this.monthlyReport(monthKey);
    const r = await this.notify.sendEmail(
      {
        to,
        subject: `${d.company} — monthly report ${d.monthLabel}`,
        text: `Monthly report for ${d.monthLabel} (${d.from} to ${d.to}).\n\nMoney collected: NPR ${d.collected} in ${d.payments} payments\nRenewals: ${d.renewals}\nNew customers: ${d.newCustomers}\nDid not renew: ${d.lostCustomers}\nActive now: ${d.activeAtEnd}\n\nThe full report is attached as a PDF.`,
        attachments: [{ filename: `report-${d.monthLabel.replace(/\s+/g, '-')}.pdf`, contentType: 'application/pdf', content: this.reportPdf(d) }],
      },
      'MONTHLY_REPORT',
    );
    if (actor) await this.audit.log({ actor, action: 'messages.monthly_report', meta: { month: d.monthLabel, to, ok: r.ok }, ip: null });
    return { ...r, to };
  }

  private async once(name: string, fn: () => Promise<void>) {
    if (!env().jobsEnabled || this.running.has(name)) return;
    this.running.add(name);
    try {
      await fn();
    } catch (e) {
      this.logger.error(`${name} failed`, e as Error);
    } finally {
      this.running.delete(name);
    }
  }

  /** Every hour: on the first day of a Nepali month after 7:00, e-mail last month's report once. */
  @Cron(CronExpression.EVERY_HOUR)
  monthlyJob() {
    return this.once('monthly-report', async () => {
      const gw = await this.notify.getGateways();
      if (!gw.monthlyReport.enabled || !(await this.notify.emailConfigured())) return;
      const today = nepalToday();
      const hour = new Date(Date.now() + NPT).getUTCHours();
      if (adToBs(today).day !== 1 || hour < 7) return;
      const month = shiftMonth(monthOf('BS', today), -1);
      if (gw.monthlyReport.lastSentMonth === month) return;
      const r = await this.sendMonthlyReport(null, month);
      if (r.ok) await this.notify.markMonthlyReportSent(month);
    });
  }

  /** Every hour: the 8:00 Telegram summary (if on) and a low SMS-credit warning (once a day). */
  @Cron(CronExpression.EVERY_HOUR)
  morningJob() {
    return this.once('morning', async () => {
      const hour = new Date(Date.now() + NPT).getUTCHours();
      if (hour !== 8) return;
      const tg = await this.notify.telegramSettings();
      const today = nepalToday();
      if (tg.configured && tg.dailySummary) {
        const done = await this.prisma.smsMessage.findFirst({ where: { channel: 'TELEGRAM', purpose: 'DAILY_SUMMARY', createdAt: { gte: new Date(Date.now() - 20 * 3_600_000) } } });
        if (!done) await this.notify.sendTelegramMessage(await this.dailySummary(), 'DAILY_SUMMARY');
      }
      if (tg.lowCreditWarn > 0) {
        const credits = Number(await this.notify.sms.credits().catch(() => null));
        if (Number.isFinite(credits) && credits > 0 && credits < tg.lowCreditWarn) await this.notify.sendStaffAlert(`SMS credit is low: ${credits} left. Recharge your SMS account.`, `lowcredit:${today}`);
      }
    });
  }

  async dailySummary(): Promise<string> {
    const company = await this.company();
    const npToday = nepalToday();
    const start = new Date(new Date(`${npToday}T00:00:00Z`).getTime() - NPT - DAY);
    const end = new Date(start.getTime() + DAY);
    const [paid, renewals, newC, ending, unpaid] = await Promise.all([
      this.prisma.payment.aggregate({ where: { status: 'COMPLETED', completedAt: { gte: start, lt: end } }, _sum: { amount: true }, _count: true }),
      this.prisma.invoice.count({ where: { kind: 'RENEWAL', status: 'PAID', paidAt: { gte: start, lt: end } } }),
      this.prisma.customer.count({ where: { createdAt: { gte: start, lt: end } } }),
      this.prisma.customer.count({ where: { status: 'ACTIVE', expiresAt: { gt: new Date(), lte: new Date(Date.now() + 3 * DAY) } } }),
      this.prisma.customer.count({ where: { invoices: { some: { status: { in: ['UNPAID', 'PARTIAL'] } } } } }),
    ]);
    return [
      `${company} — yesterday (${formatBs(new Date(start.getTime() + NPT).toISOString().slice(0, 10))} BS)`,
      `Collected: NPR ${money(Number(paid._sum.amount ?? 0))} in ${paid._count} payments`,
      `Renewals: ${renewals} · New customers: ${newC}`,
      `Ending in 3 days: ${ending} · Customers with unpaid bills: ${unpaid}`,
    ].join('\n');
  }
}

// ───────────────────────── Controllers ─────────────────────────

const ip = (r: Request) => r.ip ?? null;

@Controller('notifications')
export class MessagingController {
  constructor(
    private readonly m: MessagingService,
    private readonly n: NotificationsService,
  ) {}

  @Get('gateways') @RequirePermissions('settings.manage')
  gateways() { return this.n.getGateways(); }
  @Put('gateways') @RequirePermissions('settings.manage')
  setGateways(@CurrentUser() u: AuthUser, @Body() dto: GatewayDto, @Req() r: Request) { return this.n.setGateways(u, dto, ip(r)); }
  @Get('status') @RequirePermissions('messages.send')
  async status() {
    const [sms, email, tg, pending] = await Promise.all([this.n.status(), this.n.emailConfigured(), this.n.telegramSettings(), this.n.pendingCount()]);
    const credits = sms.credits === null ? null : Number(sms.credits);
    return { sms: { configured: sms.configured, provider: sms.provider, credits: sms.credits, lowCredit: credits !== null && tg.lowCreditWarn > 0 && credits < tg.lowCreditWarn, sentToday: sms.sentToday, failedToday: sms.failedToday }, email: { configured: email }, telegram: { configured: tg.configured }, pending };
  }
  @Post('test/template') @HttpCode(200) @RequirePermissions('settings.manage')
  testTemplate(@CurrentUser() u: AuthUser, @Body() dto: TemplateTestDto, @Req() r: Request) {
    return this.n.testTemplate(u, { ...dto, event: dto.event as never }, ip(r));
  }
  @Post('test/email') @HttpCode(200) @RequirePermissions('settings.manage')
  testEmail(@Body() dto: EmailTestDto) {
    return this.n.sendEmail({ to: [dto.to.trim()], subject: 'Test e-mail from your ISP portal', text: 'If you can read this, e-mail from the ISP portal works.' }, 'TEST');
  }
  @Post('test/telegram') @HttpCode(200) @RequirePermissions('settings.manage')
  testTelegram() { return this.n.sendTelegramMessage('Test message from your ISP portal. Staff alerts will arrive here.', 'TEST', { force: true }); }

  /** SMS the system prepared, waiting for staff to press Send. */
  @Get('pending') @RequirePermissions('messages.send')
  pending(@Query() q: PendingQuery) { return this.n.pending(q); }
  @Post('pending/:id/send') @HttpCode(200) @RequirePermissions('messages.send')
  sendPending(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: PendingSendDto, @Req() r: Request) { return this.n.sendPending(u, id, dto.text, ip(r)); }
  @Post('pending/:id/discard') @HttpCode(200) @RequirePermissions('messages.send')
  discardPending(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.n.discardPending(u, id, ip(r)); }

  @Get('log') @RequirePermissions('messages.send')
  log(@Query() q: PageQuery) { return this.n.log(q); }

  @Post('send') @HttpCode(200) @RequirePermissions('messages.send')
  send(@CurrentUser() u: AuthUser, @Body() dto: SingleDto, @Req() r: Request) { return this.m.sendOne(u, dto, ip(r)); }
  @Post('broadcasts/preview') @HttpCode(200) @RequirePermissions('messages.send')
  preview(@CurrentUser() u: AuthUser, @Body() dto: BroadcastDtoIn) { return this.m.preview(u, dto); }
  @Post('broadcasts') @RequirePermissions('messages.send')
  broadcast(@CurrentUser() u: AuthUser, @Body() dto: BroadcastDtoIn, @Req() r: Request) { return this.m.createBroadcast(u, dto, ip(r)); }
  @Get('broadcasts') @RequirePermissions('messages.send')
  broadcasts() { return this.m.broadcasts(); }
  @Post('broadcasts/:id/cancel') @HttpCode(200) @RequirePermissions('messages.send')
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.m.cancelBroadcast(u, id, ip(r)); }

  @Get('announcements') @RequirePermissions('messages.send')
  announcements() { return this.m.announcements(); }
  @Post('announcements') @RequirePermissions('messages.send')
  addAnnouncement(@CurrentUser() u: AuthUser, @Body() dto: AnnouncementDtoIn, @Req() r: Request) { return this.m.createAnnouncement(u, dto, ip(r)); }
  @Delete('announcements/:id') @RequirePermissions('messages.send')
  removeAnnouncement(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.m.removeAnnouncement(u, id, ip(r)); }

  @Get('monthly-report') @RequirePermissions('reports.read')
  report(@Query() q: ReportQuery) { return this.m.monthlyReport(q.month); }
  @Get('monthly-report.pdf') @RequirePermissions('reports.read')
  async reportPdf(@Query() q: ReportQuery, @Res() res: Response) {
    const d = await this.m.monthlyReport(q.month);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="report-${d.monthLabel.replace(/\s+/g, '-')}.pdf"`);
    res.send(this.m.reportPdf(d));
  }
  @Post('monthly-report/send') @HttpCode(200) @RequirePermissions('settings.manage')
  sendReport(@CurrentUser() u: AuthUser, @Query() q: ReportQuery) { return this.m.sendMonthlyReport(u, q.month); }
}

@Controller('portal/messages')
@Audience('customer')
export class PortalMessagesController {
  constructor(private readonly m: MessagingService) {}
  @Get() list(@CurrentUser() u: AuthUser) { return this.m.portalMessages(u.id); }
  @Post(':id/read') @HttpCode(200) read(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.m.markRead(u.id, id); }
}

@Module({ imports: [NetworkModule], controllers: [MessagingController, PortalMessagesController], providers: [MessagingService] })
export class MessagingModule {}
