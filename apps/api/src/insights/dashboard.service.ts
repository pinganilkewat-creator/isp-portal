import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { monthOf, monthRange, nepalToday, parseMonthKey, shiftMonth, type DashboardCollections, type DashboardOverview } from '@isp/shared';
import type { AuthUser } from '../auth/types';
import { fmt, ZERO } from '../billing/money';
import { customerScope } from '../billing/scope';
import { PrismaService } from '../prisma/prisma.service';
import { rejectReason } from './logs.service';

const DAY = 86_400_000;
const NPT = 345 * 60_000;
const OPEN: Prisma.EnumInvoiceStatusFilter = { in: ['UNPAID', 'PARTIAL'] };
const can = (u: AuthUser, p: string) => Boolean(u.permissions?.includes(p as never));

/** UTC instants covering a month key's Nepal days. */
function bounds(key: string) {
  const r = monthRange(key);
  return { ...r, start: new Date(Date.parse(`${r.from}T00:00:00Z`) - NPT), end: new Date(Date.parse(`${r.to}T00:00:00Z`) + DAY - NPT) };
}

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(u: AuthUser, usageDays: number): Promise<DashboardOverview> {
    const now = new Date();
    const scope = customerScope(u);
    const month = monthOf('BS', nepalToday());
    const cur = bounds(month);
    const prev = bounds(shiftMonth(month, -1));
    const [total, active, expired, suspended, newThis, newLast, openUsers] = await Promise.all([
      this.prisma.customer.count({ where: { AND: [scope, { status: { not: 'TERMINATED' } }] } }),
      this.prisma.customer.count({ where: { AND: [scope, { status: 'ACTIVE', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] } }),
      this.prisma.customer.count({ where: { AND: [scope, { OR: [{ status: 'EXPIRED' }, { status: 'ACTIVE', expiresAt: { lte: now } }] }] } }),
      this.prisma.customer.count({ where: { AND: [scope, { status: 'SUSPENDED' }] } }),
      this.prisma.customer.count({ where: { AND: [scope, { createdAt: { gte: cur.start, lt: cur.end } }] } }),
      this.prisma.customer.count({ where: { AND: [scope, { createdAt: { gte: prev.start, lt: prev.end } }] } }),
      this.prisma.radAcct.findMany({ where: { acctstoptime: null }, select: { username: true }, distinct: ['username'] }),
    ]);
    // Online = customers in scope with an open session.
    const online = await this.prisma.customer.count({ where: { AND: [scope, { pppoeUsername: { in: openUsers.map((o) => o.username) } }] } });

    let radius: DashboardOverview['radius'] = null;
    let recentLogins: DashboardOverview['recentLogins'] = null;
    if (can(u, 'logs.read')) {
      const rows = await this.prisma.radPostAuth.findMany({ where: { authdate: { gte: new Date(now.getTime() - DAY) } }, orderBy: { id: 'desc' }, take: 20_000 });
      const customers = new Map(
        (await this.prisma.customer.findMany({ where: { pppoeUsername: { in: [...new Set(rows.map((r) => r.username))] } }, select: { pppoeUsername: true, macAddress: true } })).map((c) => [c.pppoeUsername, c]),
      );
      const refused = new Map<string, { username: string; reason: string; attempts: number }>();
      for (const r of rows.filter((x) => x.reply !== 'Access-Accept')) {
        const g = refused.get(r.username) ?? { username: r.username, reason: rejectReason(r, customers.get(r.username)), attempts: 0 };
        g.attempts++;
        refused.set(r.username, g);
      }
      const accepted = rows.filter((r) => r.reply === 'Access-Accept');
      radius = {
        accepted: accepted.length,
        rejected: rows.length - accepted.length,
        usersLoggedIn: new Set(accepted.map((r) => r.username)).size,
        attempts: rows.length,
        topRefused: [...refused.values()].sort((a, b) => b.attempts - a.attempts).slice(0, 3),
      };
      recentLogins = rows.slice(0, 10).map((r) => ({ at: r.authdate.toISOString(), username: r.username, accepted: r.reply === 'Access-Accept', reason: rejectReason(r, customers.get(r.username)) }));
    }

    let topUsage: DashboardOverview['topUsage'] = null;
    if (can(u, 'network.read')) {
      const since = new Date(now.getTime() - usageDays * DAY);
      const rows = await this.prisma.$queryRaw<{ username: string; bytes: unknown }[]>`
        SELECT username, SUM(IFNULL(acctinputoctets,0) + IFNULL(acctoutputoctets,0)) AS bytes
        FROM radacct WHERE acctstarttime >= ${since} OR acctstoptime IS NULL OR acctstoptime >= ${since}
        GROUP BY username ORDER BY bytes DESC LIMIT 50`;
      const customers = await this.prisma.customer.findMany({ where: { AND: [scope, { pppoeUsername: { in: rows.map((r) => r.username) } }] }, select: { id: true, fullName: true, pppoeUsername: true } });
      const byUser = new Map(customers.map((c) => [c.pppoeUsername, c]));
      topUsage = rows
        .filter((r) => Number(r.bytes) > 0 && (byUser.has(r.username) || Object.keys(scope).length === 0))
        .slice(0, 5)
        .map((r) => ({ customerId: byUser.get(r.username)?.id ?? null, name: byUser.get(r.username)?.fullName ?? r.username, username: r.username, bytes: Number(r.bytes) }));
    }

    const attention: DashboardOverview['attention'] = [];
    const push = (key: string, label: string, count: number, to: string) => count > 0 && attention.push({ key, label, count, to });
    if (can(u, 'billing.read')) {
      const [overdue, credit] = await Promise.all([
        this.prisma.invoice.count({ where: { status: OPEN, dueDate: { lt: now }, customer: scope } }),
        this.prisma.invoice.count({ where: { status: OPEN, creditGivenAt: { not: null }, customer: scope } }),
      ]);
      push('overdue', `overdue invoice${overdue === 1 ? '' : 's'}`, overdue, '/reports/outstanding');
      push('credit', `credit recharge${credit === 1 ? '' : 's'} not paid yet`, credit, '/billing');
    }
    if (can(u, 'reports.read')) {
      const requests = await this.prisma.renewalRequest.count({ where: { status: 'OPEN', customer: scope } });
      push('requests', `renewal request${requests === 1 ? '' : 's'} waiting`, requests, '/reports/renewal-requests');
    }
    if (can(u, 'tickets.read')) {
      const late = await this.prisma.ticket.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'] }, dueAt: { lt: now } } });
      push('tickets', `overdue ticket${late === 1 ? '' : 's'}`, late, '/tickets');
    }
    if (can(u, 'network.read')) {
      const incidents = await this.prisma.incident.count({ where: { state: 'OPEN' } });
      push('incidents', `open network incident${incidents === 1 ? '' : 's'}`, incidents, '/');
    }

    let staffToday: DashboardOverview['staffToday'] = null;
    if (can(u, 'billing.read')) {
      const today = nepalToday();
      const start = new Date(Date.parse(`${today}T00:00:00Z`) - NPT);
      const pays = await this.prisma.payment.findMany({
        where: { status: 'COMPLETED', completedAt: { gte: start }, receivedById: { not: null }, customer: scope },
        select: { receivedById: true, amount: true, method: true },
      });
      const names = new Map((await this.prisma.staff.findMany({ where: { id: { in: [...new Set(pays.map((p) => p.receivedById!))] } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
      const g = new Map<string, { payments: number; amount: Prisma.Decimal; cash: Prisma.Decimal }>();
      for (const p of pays) {
        const x = g.get(p.receivedById!) ?? { payments: 0, amount: ZERO, cash: ZERO };
        x.payments++;
        x.amount = x.amount.plus(p.amount);
        if (p.method === 'CASH') x.cash = x.cash.plus(p.amount);
        g.set(p.receivedById!, x);
      }
      staffToday = [...g].map(([id, x]) => ({ staffId: id, name: names.get(id) ?? 'Removed', payments: x.payments, amount: fmt(x.amount), cash: fmt(x.cash) })).sort((a, b) => Number(b.amount) - Number(a.amount));
    }

    return { customers: { total, active, online, expired, suspended, newThisMonth: newThis, newLastMonth: newLast, monthLabel: cur.label }, radius, topUsage, attention, staffToday, recentLogins };
  }

  async collections(u: AuthUser, month: string): Promise<DashboardCollections> {
    if (!parseMonthKey(month)) throw new BadRequestException('Bad month');
    const scope = customerScope(u);
    const b = bounds(month);
    const prevKey = shiftMonth(month, -1);
    const p = bounds(prevKey);
    const today = nepalToday();
    const days = Math.round((Date.parse(b.to) - Date.parse(b.from)) / DAY) + 1;
    const todayIdx = today >= b.from && today <= b.to ? Math.round((Date.parse(today) - Date.parse(b.from)) / DAY) + 1 : null;
    const sixStart = bounds(shiftMonth(month, -5)).start;
    const [pays, prevSum, owed] = await Promise.all([
      this.prisma.payment.findMany({ where: { status: 'COMPLETED', completedAt: { gte: sixStart, lt: b.end }, customer: scope }, select: { amount: true, method: true, completedAt: true } }),
      this.prisma.payment.aggregate({ where: { status: 'COMPLETED', completedAt: { gte: p.start, lt: p.end }, customer: scope }, _sum: { amount: true } }),
      this.prisma.invoice.aggregate({ where: { status: OPEN, customer: scope }, _sum: { total: true, amountPaid: true }, _count: { _all: true } }),
    ]);
    const inMonth = pays.filter((x) => x.completedAt! >= b.start);
    const collected = inMonth.reduce((s, x) => s.plus(x.amount), ZERO);
    const byDay = Array.from({ length: days }, (_, i) => ({ day: i + 1, date: new Date(Date.parse(b.from) + i * DAY).toISOString().slice(0, 10), amount: ZERO, payments: 0 }));
    for (const x of inMonth) {
      const d = Math.floor((x.completedAt!.getTime() + NPT - Date.parse(b.from)) / DAY);
      if (byDay[d]) {
        byDay[d].amount = byDay[d].amount.plus(x.amount);
        byDay[d].payments++;
      }
    }
    const methods = new Map<string, { amount: Prisma.Decimal; payments: number }>();
    for (const x of inMonth) {
      const m = methods.get(x.method) ?? { amount: ZERO, payments: 0 };
      m.amount = m.amount.plus(x.amount);
      m.payments++;
      methods.set(x.method, m);
    }
    const last6 = Array.from({ length: 6 }, (_, i) => {
      const key = shiftMonth(month, i - 5);
      const r = bounds(key);
      return { month: key, label: r.label, amount: fmt(pays.filter((x) => x.completedAt! >= r.start && x.completedAt! < r.end).reduce((s, x) => s.plus(x.amount), ZERO)) };
    });
    const prevCollected = prevSum._sum.amount ?? ZERO;
    const elapsed = todayIdx ?? days;
    return {
      month,
      label: b.label,
      from: b.from,
      to: b.to,
      today: todayIdx,
      days,
      collected: fmt(collected),
      payments: inMonth.length,
      perDay: fmt(collected.dividedBy(elapsed)),
      prevLabel: p.label,
      prevCollected: fmt(prevCollected),
      changePct: prevCollected.greaterThan(0) ? Number(collected.minus(prevCollected).dividedBy(prevCollected).times(100).toFixed(1)) : null,
      stillOwed: fmt((owed._sum.total ?? ZERO).minus(owed._sum.amountPaid ?? ZERO)),
      owedInvoices: owed._count._all,
      byDay: byDay.map((d) => ({ ...d, amount: fmt(d.amount) })),
      byMethod: [...methods].map(([method, m]) => ({ method, amount: fmt(m.amount), payments: m.payments })).sort((a, c) => Number(c.amount) - Number(a.amount)),
      last6,
    };
  }
}
