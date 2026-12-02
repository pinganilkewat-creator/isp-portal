import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  humanSpeed,
  monthRange,
  nepalToday,
  parseMonthKey,
  STAFF_ROLE_LABELS,
  type MoneyChangeKind,
  type MoneyChangesReport,
  type RevenueReport,
  type RevenueRow,
  type StaffActivityReport,
  type UpgradeReport,
  type UpgradeRow,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { fmt, money, ZERO } from '../billing/money';
import { customerScope } from '../billing/scope';
import { toRef } from '../followup/followup.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;
const NPT = 345 * 60_000;
const GB = 1024 ** 3;
type Dec = Prisma.Decimal;

/** UTC instants for a month key's Nepal-time days [from 00:00, to+1 00:00). */
function monthBounds(key: string) {
  if (!parseMonthKey(key)) throw new BadRequestException('Month must look like BS:2083-08 or AD:2026-11');
  const r = monthRange(key);
  return { ...r, start: new Date(Date.parse(`${r.from}T00:00:00Z`) - NPT), end: new Date(Date.parse(`${r.to}T00:00:00Z`) + DAY - NPT) };
}

@Injectable()
export class InsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notify: NotificationsService,
  ) {}

  // ───────────────────────── Targets ─────────────────────────

  private async targets(period: string) {
    const rows = await this.prisma.target.findMany({ where: { period } });
    return (scope: string, refId = '') => {
      const t = rows.find((r) => r.scope === scope && r.refId === refId);
      return t ? fmt(t.amount) : null;
    };
  }

  async setTarget(actor: AuthUser, input: { scope: 'ISP' | 'BRANCH' | 'RESELLER' | 'STAFF'; refId?: string | null; period: string; amount: number | null }, ip: string | null) {
    if (!parseMonthKey(input.period)) throw new BadRequestException('Bad month');
    const refId = input.scope === 'ISP' ? '' : (input.refId ?? '');
    if (input.scope !== 'ISP' && !refId) throw new BadRequestException('Say whose target this is');
    const key = { scope_refId_period: { scope: input.scope, refId, period: input.period } };
    if (input.amount === null || input.amount === 0) await this.prisma.target.deleteMany({ where: { scope: input.scope, refId, period: input.period } });
    else {
      if (input.amount < 0) throw new BadRequestException('A target can’t be negative');
      await this.prisma.target.upsert({ where: key, update: { amount: input.amount, updatedById: actor.id }, create: { scope: input.scope, refId, period: input.period, amount: input.amount, updatedById: actor.id } });
    }
    await this.audit.log({ actor, action: 'target.set', entityType: 'target', entityId: `${input.scope}:${refId}`, meta: { period: input.period, amount: input.amount }, ip });
  }

  // ───────────────────────── Branch and reseller revenue ─────────────────────────

  async revenue(actor: AuthUser, month: string): Promise<RevenueReport> {
    const b = monthBounds(month);
    const scope = customerScope(actor);
    const [payments, renewals, created, lost, branches, resellers, deductions] = await Promise.all([
      this.prisma.payment.findMany({
        where: { status: 'COMPLETED', completedAt: { gte: b.start, lt: b.end }, customer: scope },
        select: { amount: true, branchId: true, resellerId: true, customer: { select: { branchId: true, resellerId: true } } },
      }),
      this.prisma.invoice.findMany({ where: { kind: 'RENEWAL', appliedAt: { gte: b.start, lt: b.end }, customer: scope }, select: { customer: { select: { branchId: true, resellerId: true } } } }),
      this.prisma.customer.findMany({ where: { AND: [scope, { createdAt: { gte: b.start, lt: b.end } }] }, select: { branchId: true, resellerId: true } }),
      // Lost: the package ended this month and the line hasn't been renewed since.
      this.prisma.customer.findMany({
        where: { AND: [scope, { status: { in: ['EXPIRED', 'ACTIVE', 'TERMINATED'] }, expiresAt: { gte: b.start, lt: b.end, lte: new Date() } }] },
        select: { branchId: true, resellerId: true },
      }),
      this.prisma.branch.findMany({ select: { id: true, name: true } }),
      this.prisma.reseller.findMany({ select: { id: true, name: true } }),
      this.prisma.resellerTransaction.findMany({ where: { type: 'DEDUCTION', createdAt: { gte: b.start, lt: b.end } }, select: { resellerId: true, amount: true } }),
    ]);
    const target = await this.targets(month);
    type Acc = { collected: Dec; payments: number; renewals: number; newCustomers: number; lost: number };
    const blank = (): Acc => ({ collected: ZERO, payments: 0, renewals: 0, newCustomers: 0, lost: 0 });
    const byB = new Map<string, Acc>();
    const byR = new Map<string, Acc>();
    const add = (m: Map<string, Acc>, k: string | null, f: (a: Acc) => void) => {
      const key = k ?? '';
      const a = m.get(key) ?? blank();
      f(a);
      m.set(key, a);
    };
    for (const p of payments) {
      const fn = (a: Acc) => {
        a.collected = a.collected.plus(p.amount);
        a.payments++;
      };
      add(byB, p.branchId ?? p.customer.branchId, fn);
      add(byR, p.resellerId ?? p.customer.resellerId, fn);
    }
    for (const r of renewals) {
      add(byB, r.customer.branchId, (a) => a.renewals++);
      add(byR, r.customer.resellerId, (a) => a.renewals++);
    }
    for (const c of created) {
      add(byB, c.branchId, (a) => a.newCustomers++);
      add(byR, c.resellerId, (a) => a.newCustomers++);
    }
    for (const c of lost) {
      add(byB, c.branchId, (a) => a.lost++);
      add(byR, c.resellerId, (a) => a.lost++);
    }
    // Commission = what resellers collected minus what came out of their wallets for it.
    const commission = new Map<string, Dec>();
    for (const [rid, a] of byR) if (rid) commission.set(rid, a.collected);
    for (const d of deductions) commission.set(d.resellerId, (commission.get(d.resellerId) ?? ZERO).plus(d.amount));
    const row = (id: string, name: string, a: Acc, scopeKey: 'BRANCH' | 'RESELLER'): RevenueRow => ({
      id: id || null,
      name,
      collected: fmt(a.collected),
      payments: a.payments,
      renewals: a.renewals,
      newCustomers: a.newCustomers,
      lost: a.lost,
      ...(scopeKey === 'RESELLER' ? { commission: fmt(id ? (commission.get(id) ?? ZERO) : ZERO) } : {}),
      target: id ? target(scopeKey, id) : null,
    });
    const name = (list: { id: string; name: string }[], id: string, none: string) => (id ? (list.find((x) => x.id === id)?.name ?? 'Removed') : none);
    // Show every branch/reseller with a target even if nothing happened.
    for (const t of await this.prisma.target.findMany({ where: { period: month, scope: { in: ['BRANCH', 'RESELLER'] } } })) {
      const m = t.scope === 'BRANCH' ? byB : byR;
      if (!m.has(t.refId)) m.set(t.refId, blank());
    }
    const sortRows = (rows: RevenueRow[]) => rows.sort((x, y) => Number(y.collected) - Number(x.collected));
    const totals = payments.reduce((s, p) => s.plus(p.amount), ZERO);
    let commissionTotal = ZERO;
    for (const v of commission.values()) commissionTotal = commissionTotal.plus(v);
    return {
      month,
      label: b.label,
      from: b.from,
      to: b.to,
      totals: { collected: fmt(totals), payments: payments.length, renewals: renewals.length, newCustomers: created.length, lost: lost.length, commission: fmt(commissionTotal) },
      ispTarget: target('ISP'),
      byBranch: sortRows([...byB].map(([id, a]) => row(id, name(branches, id, 'No branch'), a, 'BRANCH'))),
      byReseller: sortRows([...byR].map(([id, a]) => row(id, name(resellers, id, 'ISP direct (no reseller)'), a, 'RESELLER'))),
    };
  }

  // ───────────────────────── Staff activity ─────────────────────────

  async staffActivity(month: string): Promise<StaffActivityReport> {
    const b = monthBounds(month);
    const [staff, payments, contacts, requests, credits] = await Promise.all([
      this.prisma.staff.findMany({ include: { customRole: { select: { name: true } }, branch: { select: { name: true } }, reseller: { select: { name: true } } } }),
      this.prisma.payment.groupBy({ by: ['receivedById'], where: { status: 'COMPLETED', completedAt: { gte: b.start, lt: b.end }, receivedById: { not: null } }, _count: { _all: true }, _sum: { amount: true } }),
      this.prisma.customerContact.findMany({ where: { createdAt: { gte: b.start, lt: b.end }, staffId: { not: null } }, select: { staffId: true, outcome: true, promiseDate: true, createdAt: true, customerId: true } }),
      this.prisma.renewalRequest.groupBy({ by: ['handledById'], where: { handledById: { not: null }, OR: [{ closedAt: { gte: b.start, lt: b.end } }, { scheduledFor: { gte: b.start, lt: b.end } }] }, _count: { _all: true } }),
      this.prisma.invoice.groupBy({ by: ['creditGivenById'], where: { creditGivenAt: { gte: b.start, lt: b.end }, creditGivenById: { not: null } }, _count: { _all: true } }),
    ]);
    const paidAt = new Map(
      (await this.prisma.payment.groupBy({ by: ['customerId'], where: { customerId: { in: [...new Set(contacts.map((c) => c.customerId))] }, status: 'COMPLETED' }, _max: { completedAt: true } })).map((p) => [
        p.customerId,
        p._max.completedAt,
      ]),
    );
    const today = nepalToday();
    const target = await this.targets(month);
    const rows = staff
      .map((s) => {
        const p = payments.find((x) => x.receivedById === s.id);
        const mine = contacts.filter((c) => c.staffId === s.id);
        const promises = mine.filter((c) => c.outcome === 'PROMISED');
        const kept = promises.filter((c) => (paidAt.get(c.customerId) ?? new Date(0)) > c.createdAt).length;
        const broken = promises.filter((c) => !((paidAt.get(c.customerId) ?? new Date(0)) > c.createdAt) && c.promiseDate!.toISOString().slice(0, 10) < today).length;
        return {
          staffId: s.id,
          name: s.name,
          roleName: s.customRole?.name ?? STAFF_ROLE_LABELS[s.role],
          scope: s.reseller ? `Reseller: ${s.reseller.name}` : s.branch ? `Branch: ${s.branch.name}` : null,
          recharges: p?._count._all ?? 0,
          recharged: fmt(p?._sum.amount ?? ZERO),
          credits: credits.find((c) => c.creditGivenById === s.id)?._count._all ?? 0,
          contacts: mine.length,
          promises: promises.length,
          kept,
          broken,
          requests: requests.find((r) => r.handledById === s.id)?._count._all ?? 0,
          target: target('STAFF', s.id),
        };
      })
      .filter((r) => r.recharges || r.contacts || r.requests || r.credits || r.target);
    const sum = (k: 'recharges' | 'contacts' | 'promises' | 'kept' | 'requests' | 'credits') => rows.reduce((t, r) => t + r[k], 0);
    return {
      month,
      label: b.label,
      totals: {
        recharges: sum('recharges'),
        recharged: fmt(rows.reduce((t, r) => t.plus(money(r.recharged)), ZERO)),
        contacts: sum('contacts'),
        promises: sum('promises'),
        kept: sum('kept'),
        requests: sum('requests'),
        credits: sum('credits'),
      },
      rows: rows.sort((x, y) => Number(y.recharged) - Number(x.recharged)),
    };
  }

  // ───────────────────────── Manual money changes ─────────────────────────

  async moneyChanges(q: { from: string; to: string; kind?: string; staffId?: string }): Promise<MoneyChangesReport> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(q.from) || !/^\d{4}-\d{2}-\d{2}$/.test(q.to)) throw new BadRequestException('Dates must be YYYY-MM-DD');
    const start = new Date(Date.parse(`${q.from}T00:00:00Z`) - NPT);
    const end = new Date(Date.parse(`${q.to}T00:00:00Z`) + DAY - NPT);
    if (end <= start) throw new BadRequestException('The end date must be on or after the start date');
    const rows = await this.prisma.moneyChange.findMany({
      where: { createdAt: { gte: start, lt: end }, ...(q.kind ? { kind: q.kind as MoneyChangeKind } : {}), ...(q.staffId ? { staffId: q.staffId === 'system' ? null : q.staffId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 2000,
    });
    const names = new Map((await this.prisma.staff.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.staffId).filter((x): x is string => Boolean(x)))] } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const groups = new Map<string, { day: string; staffName: string; changes: number; moved: Dec; net: Dec }>();
    for (const r of rows) {
      const day = new Date(r.createdAt.getTime() + NPT).toISOString().slice(0, 10);
      const staffName = r.staffId ? (names.get(r.staffId) ?? 'Removed') : 'System';
      const k = `${day}|${staffName}`;
      const g = groups.get(k) ?? { day, staffName, changes: 0, moved: ZERO, net: ZERO };
      g.changes++;
      g.moved = g.moved.plus(r.amount.abs());
      g.net = g.net.plus(r.amount);
      groups.set(k, g);
    }
    return {
      perDay: [...groups.values()].sort((a, b) => b.day.localeCompare(a.day)).map((g) => ({ ...g, moved: fmt(g.moved), net: fmt(g.net) })),
      rows: rows.map((r) => ({ id: r.id, kind: r.kind, amount: fmt(r.amount), staffName: r.staffId ? (names.get(r.staffId) ?? null) : null, customerId: r.customerId, detail: r.detail, createdAt: r.createdAt.toISOString() })),
    };
  }

  // ───────────────────────── Upgrade suggestions ─────────────────────────

  async upgrades(actor: AuthUser): Promise<UpgradeReport> {
    const since = new Date(Date.now() - 30 * DAY);
    const customers = await this.prisma.customer.findMany({
      where: { AND: [customerScope(actor), { status: 'ACTIVE', planId: { not: null } }] },
      include: { plan: true, branch: { select: { name: true } }, reseller: { select: { name: true } } },
    });
    if (!customers.length) return { total: 0, quota: 0, heavy: 0, extraIfAllUpgraded: '0.00', withBiggerPlan: 0, rows: [] };
    const usage = await this.prisma.$queryRaw<{ username: string; bytes: unknown; cycle: unknown }[]>`
      SELECT a.username,
        SUM(IFNULL(a.acctinputoctets,0) + IFNULL(a.acctoutputoctets,0)) AS bytes,
        SUM(CASE WHEN a.acctstarttime >= IFNULL(c.cycleStartedAt, '1970-01-01') THEN IFNULL(a.acctinputoctets,0) + IFNULL(a.acctoutputoctets,0) ELSE 0 END) AS cycle
      FROM radacct a JOIN customers c ON c.pppoeUsername = a.username
      WHERE a.acctstarttime >= ${since} OR a.acctstoptime IS NULL OR a.acctstoptime >= ${since}
      GROUP BY a.username`;
    const used = new Map(usage.map((u) => [u.username, { bytes: Number(u.bytes), cycle: Number(u.cycle) }]));
    const plans = await this.prisma.plan.findMany({ where: { isActive: true } });
    // Typical use on each plan: the median of its customers.
    const byPlan = new Map<string, number[]>();
    for (const c of customers) byPlan.set(c.planId!, [...(byPlan.get(c.planId!) ?? []), used.get(c.pppoeUsername)?.bytes ?? 0]);
    const median = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
    };
    const rows: UpgradeRow[] = [];
    for (const c of customers) {
      const plan = c.plan!;
      const u = used.get(c.pppoeUsername) ?? { bytes: 0, cycle: 0 };
      const typical = median(byPlan.get(plan.id) ?? []);
      let reason: 'quota' | 'heavy' | null = null;
      let why = '';
      if (plan.dataLimitMb && u.cycle >= plan.dataLimitMb * 1024 * 1024 * 0.8) {
        reason = 'quota';
        why = `used ${(u.cycle / GB).toFixed(1)} GB of the ${(plan.dataLimitMb / 1024).toFixed(0)} GB cap this cycle`;
      } else if (u.bytes >= Math.max(2 * typical, 50 * GB)) {
        reason = 'heavy';
        why = `used ${(u.bytes / GB).toFixed(1)} GB in 30 days (most on this plan use about ${(typical / GB).toFixed(1)} GB)`;
      }
      if (!reason) continue;
      // Next plan up: faster, same service type, same length if there is one, cheapest first.
      const faster = plans.filter((p) => p.serviceType === plan.serviceType && p.downloadKbps > plan.downloadKbps && p.id !== plan.id);
      const sameLength = faster.filter((p) => p.validityDays === plan.validityDays);
      const pick = (sameLength.length ? sameLength : faster).sort((a, b) => a.downloadKbps - b.downloadKbps || Number(a.price) - Number(b.price))[0];
      rows.push({
        customer: toRef(c),
        planName: plan.name,
        planSpeedKbps: plan.downloadKbps,
        planPrice: fmt(plan.price),
        usedBytes: u.bytes,
        why,
        reason,
        next: pick ? { id: pick.id, name: pick.name, downloadKbps: pick.downloadKbps, price: fmt(pick.price) } : null,
        difference: pick ? fmt(money(pick.price).minus(plan.price)) : null,
      });
    }
    rows.sort((a, b) => b.usedBytes - a.usedBytes);
    const withNext = rows.filter((r) => r.next);
    return {
      total: rows.length,
      quota: rows.filter((r) => r.reason === 'quota').length,
      heavy: rows.filter((r) => r.reason === 'heavy').length,
      extraIfAllUpgraded: fmt(withNext.reduce((s, r) => s.plus(money(r.difference!)), ZERO)),
      withBiggerPlan: withNext.length,
      rows,
    };
  }

  /** Texts the upgrade offer to chosen customers, at most once a month each. */
  async sendOffers(actor: AuthUser, customerIds: string[], ip: string | null) {
    const report = await this.upgrades(actor);
    const month = nepalToday().slice(0, 7);
    const results: Record<string, number> = {};
    for (const r of report.rows.filter((x) => customerIds.includes(x.customer.id) && x.next)) {
      const out = await this.notify.toCustomer(
        'UPGRADE_OFFER',
        r.customer.id,
        { plan: r.planName, next: r.next!.name, speed: humanSpeed(r.next!.downloadKbps), price: r.next!.price },
        { dedupeKey: `UPG:${r.customer.id}:${month}`, respectQuietHours: true },
      );
      results[out] = (results[out] ?? 0) + 1;
    }
    await this.audit.log({ actor, action: 'customer.upgrade_offers', meta: { asked: customerIds.length, results }, ip });
    return { results };
  }
}
