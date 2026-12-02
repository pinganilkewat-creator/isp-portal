import { BadRequestException, Injectable } from '@nestjs/common';
import type { ReportPeriodRow, ReportSummary } from '@isp/shared';
import { env } from '../config/env';
import { fmt, money, ZERO } from '../billing/money';
import { PrismaService } from '../prisma/prisma.service';

/** Minutes the business time zone is ahead of UTC right now (Nepal: +345, no daylight saving). */
function offsetMinutes(tz: string, at = new Date()): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

const n = (v: unknown) => Number(v ?? 0);

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** `from`/`to` are local dates (YYYY-MM-DD, inclusive). */
  async summary(fromDate: string, toDate: string, groupBy: 'day' | 'month'): Promise<ReportSummary> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) throw new BadRequestException('Dates must be YYYY-MM-DD');
    const tz = env().businessTimeZone;
    const off = offsetMinutes(tz);
    const toUtc = (d: string, addDays = 0) => {
      const [y, m, day] = d.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, day + addDays) - off * 60_000);
    };
    const from = toUtc(fromDate);
    const to = toUtc(toDate, 1);
    if (to <= from) throw new BadRequestException('The end date must be on or after the start date');
    if (to.getTime() - from.getTime() > 3 * 366 * 86_400_000) throw new BadRequestException('Choose at most 3 years');
    const fmtStr = groupBy === 'day' ? '%Y-%m-%d' : '%Y-%m';

    const [pay, newC, lapsed, renew] = await Promise.all([
      this.prisma.$queryRaw<{ p: string; method: string; s: unknown; c: unknown }[]>`
        SELECT DATE_FORMAT(DATE_ADD(completedAt, INTERVAL ${off} MINUTE), ${fmtStr}) AS p, method, SUM(amount) AS s, COUNT(*) AS c
        FROM payments WHERE status = 'COMPLETED' AND completedAt >= ${from} AND completedAt < ${to} GROUP BY p, method`,
      this.prisma.$queryRaw<{ p: string; c: unknown }[]>`
        SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL ${off} MINUTE), ${fmtStr}) AS p, COUNT(*) AS c
        FROM customers WHERE createdAt >= ${from} AND createdAt < ${to} GROUP BY p`,
      // "Lapsed": the expiry date fell in the period and the customer still hasn't renewed.
      this.prisma.$queryRaw<{ p: string; c: unknown }[]>`
        SELECT DATE_FORMAT(DATE_ADD(expiresAt, INTERVAL ${off} MINUTE), ${fmtStr}) AS p, COUNT(*) AS c
        FROM customers WHERE status IN ('EXPIRED', 'TERMINATED') AND expiresAt >= ${from} AND expiresAt < ${to} GROUP BY p`,
      this.prisma.$queryRaw<{ p: string; c: unknown }[]>`
        SELECT DATE_FORMAT(DATE_ADD(appliedAt, INTERVAL ${off} MINUTE), ${fmtStr}) AS p, COUNT(*) AS c
        FROM invoices WHERE kind = 'RENEWAL' AND appliedAt >= ${from} AND appliedAt < ${to} GROUP BY p`,
    ]);

    // Every period in the range, so gaps show as zero rather than disappearing.
    const periods: string[] = [];
    const cursor = new Date(Date.UTC(+fromDate.slice(0, 4), +fromDate.slice(5, 7) - 1, groupBy === 'day' ? +fromDate.slice(8, 10) : 1));
    const end = new Date(Date.UTC(+toDate.slice(0, 4), +toDate.slice(5, 7) - 1, +toDate.slice(8, 10)));
    while (cursor <= end && periods.length < 1200) {
      periods.push(groupBy === 'day' ? cursor.toISOString().slice(0, 10) : cursor.toISOString().slice(0, 7));
      if (groupBy === 'day') cursor.setUTCDate(cursor.getUTCDate() + 1);
      else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    const rows: ReportPeriodRow[] = periods.map((period) => {
      const ps = pay.filter((r) => r.p === period);
      return {
        period,
        collected: fmt(ps.reduce((s, r) => s.plus(money(String(r.s ?? 0))), ZERO)),
        payments: ps.reduce((s, r) => s + n(r.c), 0),
        byMethod: Object.fromEntries(ps.map((r) => [r.method, fmt(money(String(r.s ?? 0)))])),
        newCustomers: n(newC.find((r) => r.p === period)?.c),
        churned: n(lapsed.find((r) => r.p === period)?.c),
        renewals: n(renew.find((r) => r.p === period)?.c),
      };
    });
    const collected = rows.reduce((s, r) => s.plus(r.collected), ZERO);

    const [active, payers, planActive, planRevenue, resellerRows, openInvoices, ticketStats] = await Promise.all([
      this.prisma.customer.count({ where: { status: 'ACTIVE' } }),
      this.prisma.payment.findMany({ where: { status: 'COMPLETED', completedAt: { gte: from, lt: to } }, select: { customerId: true }, distinct: ['customerId'] }),
      this.prisma.customer.groupBy({ by: ['planId'], where: { status: 'ACTIVE' }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ plan: string | null; s: unknown }[]>`
        SELECT planName AS plan, SUM(total) AS s FROM invoices WHERE kind = 'RENEWAL' AND appliedAt >= ${from} AND appliedAt < ${to} GROUP BY planName`,
      this.prisma.$queryRaw<{ reseller: string | null; s: unknown; c: unknown }[]>`
        SELECT r.name AS reseller, SUM(p.amount) AS s, COUNT(*) AS c
        FROM payments p JOIN customers c ON c.id = p.customerId LEFT JOIN resellers r ON r.id = c.resellerId
        WHERE p.status = 'COMPLETED' AND p.completedAt >= ${from} AND p.completedAt < ${to} GROUP BY r.name`,
      this.prisma.invoice.findMany({ where: { status: { in: ['UNPAID', 'PARTIAL'] } }, select: { total: true, amountPaid: true, dueDate: true, issuedAt: true } }),
      this.ticketStats(from, to),
    ]);
    const plans = new Map((await this.prisma.plan.findMany({ select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    const byPlanMap = new Map<string, { customers: number; revenue: string }>();
    for (const g of planActive) byPlanMap.set(plans.get(g.planId ?? '') ?? 'No plan', { customers: g._count._all, revenue: '0.00' });
    for (const r of planRevenue) {
      const k = r.plan ?? 'Unknown';
      byPlanMap.set(k, { customers: byPlanMap.get(k)?.customers ?? 0, revenue: fmt(money(String(r.s ?? 0))) });
    }

    const buckets = [
      { bucket: 'Not yet due', test: (d: number) => d <= 0 },
      { bucket: '1–30 days overdue', test: (d: number) => d > 0 && d <= 30 },
      { bucket: '31–60 days overdue', test: (d: number) => d > 30 && d <= 60 },
      { bucket: '61–90 days overdue', test: (d: number) => d > 60 && d <= 90 },
      { bucket: 'Over 90 days overdue', test: (d: number) => d > 90 },
    ];
    const now = Date.now();
    const aging = buckets.map(({ bucket, test }) => {
      const hit = openInvoices.filter((i) => test(Math.floor((now - (i.dueDate ?? i.issuedAt).getTime()) / 86_400_000)));
      return { bucket, invoices: hit.length, amount: fmt(hit.reduce((s, i) => s.plus(i.total.minus(i.amountPaid)), ZERO)) };
    });

    return {
      from: fromDate,
      to: toDate,
      groupBy,
      rows,
      totals: {
        collected: fmt(collected),
        payments: rows.reduce((s, r) => s + r.payments, 0),
        newCustomers: rows.reduce((s, r) => s + r.newCustomers, 0),
        churned: rows.reduce((s, r) => s + r.churned, 0),
        renewals: rows.reduce((s, r) => s + r.renewals, 0),
      },
      activeCustomers: active,
      arpu: payers.length ? fmt(collected.dividedBy(payers.length)) : '0.00',
      byPlan: [...byPlanMap.entries()].map(([plan, v]) => ({ plan, ...v })).sort((a, b) => Number(b.revenue) - Number(a.revenue)),
      byReseller: resellerRows.map((r) => ({ reseller: r.reseller ?? 'Direct', collected: fmt(money(String(r.s ?? 0))), payments: n(r.c) })).sort((a, b) => Number(b.collected) - Number(a.collected)),
      aging,
      tickets: ticketStats,
    };
  }

  private async ticketStats(from: Date, to: Date) {
    const open = ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'] as const;
    const [openCount, overdue, resolved, byCategory] = await Promise.all([
      this.prisma.ticket.count({ where: { status: { in: [...open] } } }),
      this.prisma.ticket.count({ where: { status: { in: [...open] }, dueAt: { lt: new Date() } } }),
      this.prisma.ticket.findMany({ where: { resolvedAt: { gte: from, lt: to } }, select: { createdAt: true, resolvedAt: true } }),
      this.prisma.ticket.groupBy({ by: ['category'], where: { createdAt: { gte: from, lt: to } }, _count: { _all: true } }),
    ]);
    const hours = resolved.map((t) => (t.resolvedAt!.getTime() - t.createdAt.getTime()) / 3_600_000);
    return {
      open: openCount,
      overdue,
      resolvedInPeriod: resolved.length,
      avgResolutionHours: hours.length ? Math.round((hours.reduce((a, b) => a + b, 0) / hours.length) * 10) / 10 : null,
      byCategory: byCategory.map((c) => ({ category: c.category, count: c._count._all })).sort((a, b) => b.count - a.count),
    };
  }

  csv(r: ReportSummary): string {
    const methods = [...new Set(r.rows.flatMap((x) => Object.keys(x.byMethod)))].sort();
    const head = ['period', 'collected', 'payments', ...methods.map((m) => `collected_${m.toLowerCase()}`), 'new_customers', 'renewals', 'lapsed'];
    const lines = r.rows.map((x) => [x.period, x.collected, x.payments, ...methods.map((m) => x.byMethod[m] ?? '0.00'), x.newCustomers, x.renewals, x.churned].join(','));
    return [head.join(','), ...lines].join('\n') + '\n';
  }
}
