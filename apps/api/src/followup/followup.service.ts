import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, type CustomerContact } from '@prisma/client';
import {
  allocatePromises,
  daysBetween,
  formatBs,
  headlinePromise,
  nepalToday,
  type CustomerLedger,
  type CustomerMoneyFlag,
  type LedgerEntry,
  type PromiseDto,
  type PromiseFilter,
  type PromisesReport,
  type ContactChannel,
  type ContactDto,
  type ContactOutcome,
  type CustomerRef,
  type DidNotRenewReport,
  type ForecastReport,
  type ForecastRow,
  type Likelihood,
  type OutstandingReport,
  type PromiseState,
  type RenewalRequestDto,
  type RenewalRequestStatus,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { fmt, money, ZERO } from '../billing/money';
import { assertCustomerInScope, customerScope } from '../billing/scope';
import { env } from '../config/env';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;
const NPT = 345 * 60_000;
const OPEN_INVOICE: Prisma.EnumInvoiceStatusFilter = { in: ['UNPAID', 'PARTIAL'] };
const SETTINGS_KEY = 'followup.settings';

/** Whole Nepal days between two instants (b − a). */
const nepalDays = (a: Date, b: Date) => Math.floor((b.getTime() + NPT) / DAY) - Math.floor((a.getTime() + NPT) / DAY);
const refInclude = { branch: { select: { name: true } }, reseller: { select: { name: true } } } as const;
type RefRow = { id: string; code: string; fullName: string; pppoeUsername: string; phone: string | null; branch: { name: string } | null; reseller: { name: string } | null };

export function toRef(c: RefRow): CustomerRef {
  return { id: c.id, code: c.code, fullName: c.fullName, pppoeUsername: c.pppoeUsername, phone: c.phone, branchName: c.branch?.name ?? null, resellerName: c.reseller?.name ?? null };
}

export interface ContactInput {
  channel: ContactChannel;
  outcome: ContactOutcome;
  note?: string | null;
  promiseDate?: string | null;
  /** Amount promised; defaults to what the customer owes now, else their package price */
  promiseAmount?: number | null;
  invoiceId?: string | null;
}

type PromiseProgress = { paid: number; remaining: number; state: PromiseState; keptAt: Date | null };

@Injectable()
export class FollowupService {
  private readonly logger = new Logger(FollowupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notify: NotificationsService,
  ) {}

  // ───────────────────────── Contacts and promises ─────────────────────────

  async getSettings(): Promise<{ promiseReminderSms: boolean }> {
    const row = await this.prisma.setting.findUnique({ where: { key: SETTINGS_KEY } });
    return { promiseReminderSms: false, ...((row?.value as object) ?? {}) };
  }

  async setSettings(actor: AuthUser, s: { promiseReminderSms: boolean }) {
    await this.prisma.setting.upsert({ where: { key: SETTINGS_KEY }, update: { value: s, updatedById: actor.id }, create: { key: SETTINGS_KEY, value: s, updatedById: actor.id } });
    await this.audit.log({ actor, action: 'settings.followup', meta: s, ip: null });
    return s;
  }

  /**
   * How far each promise to pay has got: payments made after a promise count toward it, oldest promise first,
   * so a part payment leaves the rest pending. Keyed by contact id.
   */
  private async promiseProgress(customerIds: string[], today = nepalToday()): Promise<Map<string, PromiseProgress>> {
    const out = new Map<string, PromiseProgress>();
    if (!customerIds.length) return out;
    const promises = await this.prisma.customerContact.findMany({
      where: { customerId: { in: customerIds }, outcome: 'PROMISED', promiseDate: { not: null } },
      select: { id: true, customerId: true, promiseAmount: true, promiseDate: true, promiseCancelledAt: true, createdAt: true },
    });
    if (!promises.length) return out;
    const since = new Date(Math.min(...promises.map((p) => p.createdAt.getTime())));
    const payments = await this.prisma.payment.findMany({
      where: { customerId: { in: [...new Set(promises.map((p) => p.customerId))] }, status: 'COMPLETED', completedAt: { gte: since } },
      select: { customerId: true, amount: true, completedAt: true },
    });
    const byCustomer = new Map<string, { promises: typeof promises; payments: typeof payments }>();
    for (const p of promises) {
      const e = byCustomer.get(p.customerId) ?? { promises: [], payments: [] };
      e.promises.push(p);
      byCustomer.set(p.customerId, e);
    }
    for (const p of payments) byCustomer.get(p.customerId)?.payments.push(p);
    for (const { promises: list, payments: pays } of byCustomer.values()) {
      const r = allocatePromises(
        list.map((p) => ({ id: p.id, amount: p.promiseAmount === null ? null : Number(p.promiseAmount), date: p.promiseDate!.toISOString().slice(0, 10), createdAt: p.createdAt, cancelled: Boolean(p.promiseCancelledAt) })),
        pays.map((p) => ({ amount: Number(p.amount), at: p.completedAt! })),
        today,
      );
      for (const [id, v] of r) out.set(id, v);
    }
    return out;
  }

  /** Last completed payment time per customer. */
  private async lastPaid(customerIds: string[]): Promise<Map<string, Date>> {
    if (!customerIds.length) return new Map();
    const rows = await this.prisma.payment.groupBy({ by: ['customerId'], where: { customerId: { in: customerIds }, status: 'COMPLETED' }, _max: { completedAt: true } });
    return new Map(rows.filter((r) => r._max.completedAt).map((r) => [r.customerId, r._max.completedAt!]));
  }

  private toPromise(c: CustomerContact, prog: PromiseProgress | undefined, names: Map<string, string>, today = nepalToday()): PromiseDto {
    const date = c.promiseDate!.toISOString().slice(0, 10);
    const amount = c.promiseAmount === null ? null : Number(c.promiseAmount);
    return {
      id: c.id,
      customerId: c.customerId,
      date,
      amount: amount === null ? null : amount.toFixed(2),
      paid: (prog?.paid ?? 0).toFixed(2),
      remaining: (prog?.remaining ?? amount ?? 0).toFixed(2),
      state: prog?.state ?? (c.promiseCancelledAt ? 'cancelled' : date < today ? 'broken' : 'pending'),
      keptAt: prog?.keptAt?.toISOString() ?? null,
      daysLeft: daysBetween(today, date),
      note: c.note,
      staffName: c.staffId ? (names.get(c.staffId) ?? null) : null,
      createdAt: c.createdAt.toISOString(),
    };
  }

  private async staffNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (!list.length) return new Map();
    const rows = await this.prisma.staff.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private toContact(c: CustomerContact, names: Map<string, string>, prog: PromiseProgress | undefined): ContactDto {
    const isPromise = c.outcome === 'PROMISED' && Boolean(c.promiseDate);
    const p = isPromise ? this.toPromise(c, prog, names) : null;
    return {
      id: c.id,
      channel: c.channel,
      outcome: c.outcome,
      note: c.note,
      promiseDate: c.promiseDate?.toISOString().slice(0, 10) ?? null,
      promiseState: p?.state ?? null,
      promiseAmount: p?.amount ?? null,
      promiseRemaining: p ? p.remaining : null,
      staffName: c.staffId ? (names.get(c.staffId) ?? null) : null,
      createdAt: c.createdAt.toISOString(),
    };
  }

  /** Latest contact per customer. */
  private async lastContacts(customerIds: string[]): Promise<Map<string, ContactDto>> {
    if (!customerIds.length) return new Map();
    const rows = await this.prisma.customerContact.findMany({ where: { customerId: { in: customerIds } }, orderBy: { createdAt: 'desc' } });
    const latest = new Map<string, CustomerContact>();
    for (const r of rows) if (!latest.has(r.customerId)) latest.set(r.customerId, r);
    const [names, prog] = await Promise.all([this.staffNames([...latest.values()].map((r) => r.staffId)), this.promiseProgress(customerIds)]);
    return new Map([...latest].map(([id, c]) => [id, this.toContact(c, names, prog.get(c.id))]));
  }

  async contacts(actor: AuthUser, customerId: string): Promise<ContactDto[]> {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) throw new NotFoundException('Customer not found');
    assertCustomerInScope(actor, c);
    const rows = await this.prisma.customerContact.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take: 50 });
    const [names, prog] = await Promise.all([this.staffNames(rows.map((r) => r.staffId)), this.promiseProgress([customerId])]);
    return rows.map((r) => this.toContact(r, names, prog.get(r.id)));
  }

  async logContact(actor: AuthUser, customerId: string, input: ContactInput, ip: string | null): Promise<ContactDto> {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) throw new NotFoundException('Customer not found');
    assertCustomerInScope(actor, c);
    let promiseDate: Date | null = null;
    let promiseAmount: Prisma.Decimal | null = null;
    if (input.outcome === 'PROMISED') {
      if (input.promiseAmount !== undefined && input.promiseAmount !== null) {
        if (!(input.promiseAmount > 0 && input.promiseAmount <= 10_000_000)) throw new BadRequestException('Enter the amount they promised to pay');
        promiseAmount = money(input.promiseAmount);
      } else {
        // Default: what they owe now, else one period of their package.
        const owed = await this.prisma.invoice.aggregate({ where: { customerId, status: OPEN_INVOICE }, _sum: { total: true, amountPaid: true } });
        const due = (owed._sum.total ?? ZERO).minus(owed._sum.amountPaid ?? ZERO);
        const plan = c.planId ? await this.prisma.plan.findUnique({ where: { id: c.planId }, select: { price: true } }) : null;
        promiseAmount = due.greaterThan(0) ? due : plan ? money(plan.price) : null;
      }
      if (!input.promiseDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.promiseDate)) throw new BadRequestException('Enter the date they promised to pay by');
      if (input.promiseDate < nepalToday()) throw new BadRequestException('The promised date is in the past');
      if (input.promiseDate > new Date(Date.now() + 60 * DAY).toISOString().slice(0, 10)) throw new BadRequestException('Pick a date within 60 days');
      promiseDate = new Date(`${input.promiseDate}T00:00:00Z`);
    }
    if (input.invoiceId) {
      const inv = await this.prisma.invoice.findUnique({ where: { id: input.invoiceId } });
      if (!inv || inv.customerId !== customerId) throw new BadRequestException('That invoice is not this customer’s');
    }
    const row = await this.prisma.customerContact.create({
      data: { customerId, staffId: actor.id, channel: input.channel, outcome: input.outcome, note: input.note?.trim() || null, promiseDate, promiseAmount, invoiceId: input.invoiceId || null },
    });
    await this.audit.log({ actor, action: input.outcome === 'PROMISED' ? 'customer.promise' : 'customer.contact', entityType: 'customer', entityId: customerId, meta: { outcome: input.outcome, promiseDate: input.promiseDate ?? null, amount: promiseAmount ? fmt(promiseAmount) : null }, ip });
    return this.toContact(row, new Map([[actor.id, actor.label]]), undefined);
  }

  // ───────────────────────── Ledger ─────────────────────────

  /**
   * Every charge and payment for one customer, oldest first, with a running balance (> 0 owed, < 0 in advance).
   * Voided invoices and payments are listed but don't move the balance.
   */
  async ledger(actor: AuthUser, customerId: string): Promise<CustomerLedger> {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) throw new NotFoundException('Customer not found');
    assertCustomerInScope(actor, c);
    const [invoices, payments] = await Promise.all([
      this.prisma.invoice.findMany({ where: { customerId }, include: { items: { take: 3 } }, orderBy: { issuedAt: 'asc' } }),
      this.prisma.payment.findMany({ where: { customerId, status: { in: ['COMPLETED', 'VOID'] } }, orderBy: { createdAt: 'asc' } }),
    ]);
    const names = await this.staffNames(payments.map((p) => p.receivedById));
    const METHOD: Record<string, string> = { CASH: 'Cash', BANK: 'Bank transfer', ESEWA: 'eSewa', KHALTI: 'Khalti', VOUCHER: 'Recharge card', OTHER: 'Other' };
    type Row = Omit<LedgerEntry, 'balance'> & { t: number; amountC: number };
    const rows: Row[] = [
      ...invoices.map((i) => {
        const what =
          i.kind === 'RENEWAL'
            ? `${i.planName ?? 'Package'} renewal${i.periodDays ? ` (${i.periodDays} days)` : ''}`
            : (i.items.map((x) => x.description).join(', ') || 'Charge');
        const voided = i.status === 'VOID';
        return {
          id: i.id,
          at: i.issuedAt.toISOString(),
          t: i.issuedAt.getTime(),
          kind: 'invoice' as const,
          ref: i.number,
          description: voided ? `${what} — voided${i.voidReason ? `: ${i.voidReason}` : ''}` : what,
          debit: fmt(i.total),
          credit: null,
          voided,
          status: i.status,
          by: null,
          amountC: voided ? 0 : Math.round(Number(i.total) * 100),
        };
      }),
      ...payments.map((p) => {
        const at = p.completedAt ?? p.createdAt;
        const voided = p.status === 'VOID';
        return {
          id: p.id,
          at: at.toISOString(),
          t: at.getTime(),
          kind: 'payment' as const,
          ref: p.receiptNo,
          description: `${METHOD[p.method] ?? p.method} payment${p.reference ? ` · ref ${p.reference}` : ''}${voided ? ' — voided' : ''}`,
          debit: null,
          credit: fmt(p.amount),
          voided,
          status: p.method,
          by: p.receivedById ? (names.get(p.receivedById) ?? null) : null,
          amountC: voided ? 0 : -Math.round(Number(p.amount) * 100),
        };
      }),
    ];
    // Same moment: the charge first, then the payment that settles it.
    rows.sort((a, b) => a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'invoice' ? -1 : 1));
    let bal = 0;
    let charged = 0;
    let paid = 0;
    const entries: LedgerEntry[] = rows.map(({ t: _t, amountC, ...r }) => {
      bal += amountC;
      if (!r.voided) {
        if (r.kind === 'invoice') charged += amountC;
        else paid -= amountC;
      }
      return { ...r, balance: r.voided ? null : (bal / 100).toFixed(2) };
    });
    const lastPay = [...payments].reverse().find((p) => p.status === 'COMPLETED');
    return {
      entries,
      totals: {
        charged: (charged / 100).toFixed(2),
        paid: (paid / 100).toFixed(2),
        balance: (bal / 100).toFixed(2),
        openInvoices: invoices.filter((i) => i.status === 'UNPAID' || i.status === 'PARTIAL').length,
        lastPaymentAt: (lastPay?.completedAt ?? lastPay?.createdAt)?.toISOString() ?? null,
      },
      promises: await this.customerPromises(actor, customerId),
    };
  }

  // ───────────────────────── Promises to pay ─────────────────────────

  /** Every promise this customer made, newest first, with how much is paid and pending. */
  async customerPromises(actor: AuthUser, customerId: string): Promise<PromiseDto[]> {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) throw new NotFoundException('Customer not found');
    assertCustomerInScope(actor, c);
    const rows = await this.prisma.customerContact.findMany({ where: { customerId, outcome: 'PROMISED', promiseDate: { not: null } }, orderBy: { createdAt: 'desc' }, take: 100 });
    const [names, prog] = await Promise.all([this.staffNames(rows.map((r) => r.staffId)), this.promiseProgress([customerId])]);
    return rows.map((r) => this.toPromise(r, prog.get(r.id), names));
  }

  async cancelPromise(actor: AuthUser, id: string, reason: string | null, ip: string | null): Promise<PromiseDto> {
    const row = await this.prisma.customerContact.findUnique({ where: { id }, include: { customer: true } });
    if (!row || row.outcome !== 'PROMISED' || !row.promiseDate) throw new NotFoundException('Promise not found');
    assertCustomerInScope(actor, row.customer);
    if (row.promiseCancelledAt) throw new ConflictException('This promise is already cancelled');
    const prog = (await this.promiseProgress([row.customerId])).get(id);
    if (prog?.state === 'kept') throw new ConflictException('This promise has already been kept');
    const note = [row.note, reason?.trim() ? `Cancelled: ${reason.trim()}` : 'Cancelled'].filter(Boolean).join(' · ').slice(0, 500);
    const updated = await this.prisma.customerContact.update({ where: { id }, data: { promiseCancelledAt: new Date(), note } });
    await this.audit.log({ actor, action: 'customer.promise_cancelled', entityType: 'customer', entityId: row.customerId, meta: { promiseDate: row.promiseDate.toISOString().slice(0, 10), reason }, ip });
    return this.toPromise(updated, { paid: prog?.paid ?? 0, remaining: prog?.remaining ?? 0, state: 'cancelled', keptAt: null }, await this.staffNames([updated.staffId]));
  }

  /** Promises across all customers you can see. */
  async promisesReport(actor: AuthUser, q: { filter: PromiseFilter; q?: string }): Promise<PromisesReport> {
    const today = nepalToday();
    const term = q.q?.trim();
    const monthStart = new Date(`${today.slice(0, 8)}01T00:00:00Z`);
    const rows = await this.prisma.customerContact.findMany({
      where: {
        outcome: 'PROMISED',
        promiseDate: { not: null },
        // Old kept/broken ones don't matter after a while
        createdAt: { gte: new Date(Date.now() - 180 * DAY) },
        customer: { ...customerScope(actor), ...(term ? { OR: [{ fullName: { contains: term } }, { pppoeUsername: { contains: term } }, { phone: { contains: term } }, { code: { contains: term } }] } : {}) },
      },
      include: { customer: { include: refInclude } },
      orderBy: { promiseDate: 'asc' },
    });
    const [names, prog] = await Promise.all([this.staffNames(rows.map((r) => r.staffId)), this.promiseProgress([...new Set(rows.map((r) => r.customerId))], today)]);
    const all = rows.map((r) => ({ ...this.toPromise(r, prog.get(r.id), names, today), customer: toRef(r.customer) }));
    const open = (p: PromiseDto) => p.state === 'pending' || p.state === 'partial';
    const counts = {
      dueToday: all.filter((p) => open(p) && p.date === today).length,
      upcoming: all.filter((p) => open(p) && p.date > today).length,
      broken: all.filter((p) => p.state === 'broken').length,
      partial: all.filter((p) => p.state === 'partial').length,
      keptThisMonth: all.filter((p) => p.state === 'kept' && p.keptAt && new Date(p.keptAt) >= monthStart).length,
    };
    const pendingAmount = all.filter((p) => open(p) || p.state === 'broken').reduce((s, p) => s + Number(p.remaining), 0);
    const keep = (p: PromiseDto) =>
      q.filter === 'all' ? true : q.filter === 'today' ? open(p) && p.date === today : q.filter === 'broken' ? p.state === 'broken' : q.filter === 'kept' ? p.state === 'kept' : open(p) || p.state === 'broken';
    const items = all.filter(keep).sort((a, b) => (a.state === 'broken' ? 0 : 1) - (b.state === 'broken' ? 0 : 1) || a.date.localeCompare(b.date));
    return { counts, pendingAmount: pendingAmount.toFixed(2), items: items.slice(0, 500) };
  }

  /** The ids among `ids` that this staff member may see. */
  async visibleCustomerIds(actor: AuthUser, ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    return (await this.prisma.customer.findMany({ where: { id: { in: ids }, ...customerScope(actor) }, select: { id: true } })).map((c) => c.id);
  }

  /** For the customers list: what each customer owes and their most pressing promise. */
  async moneyFlags(customerIds: string[]): Promise<Map<string, CustomerMoneyFlag>> {
    const out = new Map<string, CustomerMoneyFlag>();
    if (!customerIds.length) return out;
    const today = nepalToday();
    const [owed, promises, prog] = await Promise.all([
      this.prisma.invoice.groupBy({ by: ['customerId'], where: { customerId: { in: customerIds }, status: OPEN_INVOICE }, _sum: { total: true, amountPaid: true } }),
      this.prisma.customerContact.findMany({ where: { customerId: { in: customerIds }, outcome: 'PROMISED', promiseDate: { not: null }, promiseCancelledAt: null, createdAt: { gte: new Date(Date.now() - 180 * DAY) } } }),
      this.promiseProgress(customerIds, today),
    ]);
    const due = new Map(owed.map((o) => [o.customerId, (o._sum.total ?? ZERO).minus(o._sum.amountPaid ?? ZERO)]));
    const byCustomer = new Map<string, PromiseDto[]>();
    for (const p of promises) {
      const list = byCustomer.get(p.customerId) ?? [];
      list.push(this.toPromise(p, prog.get(p.id), new Map(), today));
      byCustomer.set(p.customerId, list);
    }
    for (const id of customerIds) {
      const head = headlinePromise(byCustomer.get(id) ?? []);
      out.set(id, {
        due: fmt(due.get(id) ?? ZERO),
        promise: head ? { id: head.id, state: head.state, date: head.date, remaining: head.remaining, amount: head.amount, daysLeft: head.daysLeft } : null,
      });
    }
    return out;
  }

  /** The day before a promised date (Nepal time), remind the customer once by SMS, if turned on. */
  /**
   * Promise reminders: on the morning of the promised date (from 8:00 Nepal time), and also the day before
   * when "promise reminders" is on under Follow-up. Each goes once, with what is still pending.
   */
  async sendPromiseReminders(now = Date.now()): Promise<number> {
    const npHour = new Date(now + NPT).getUTCHours();
    const today = new Date(`${new Date(now + NPT).toISOString().slice(0, 10)}T00:00:00Z`);
    const tomorrow = new Date(today.getTime() + DAY);
    const dayBefore = (await this.getSettings()).promiseReminderSms;
    const dates = [...(npHour >= 8 ? [today] : []), ...(dayBefore ? [tomorrow] : [])];
    if (!dates.length) return 0;
    const due = await this.prisma.customerContact.findMany({
      where: { outcome: 'PROMISED', promiseDate: { in: dates }, promiseCancelledAt: null },
      include: { customer: { include: { plan: true } } },
    });
    const prog = await this.promiseProgress([...new Set(due.map((d) => d.customerId))]);
    let sent = 0;
    for (const d of due) {
      const p = prog.get(d.id);
      if (p?.state === 'kept' || p?.state === 'cancelled') continue; // nothing left to remind about
      const onTheDay = d.promiseDate!.getTime() === today.getTime();
      let value: Prisma.Decimal;
      if (d.promiseAmount !== null && p) value = money(p.remaining);
      else {
        const owed = await this.prisma.invoice.aggregate({ where: { customerId: d.customerId, status: OPEN_INVOICE }, _sum: { total: true, amountPaid: true } });
        const amount = (owed._sum.total ?? ZERO).minus(owed._sum.amountPaid ?? ZERO);
        value = amount.greaterThan(0) ? amount : money(d.customer.plan?.price ?? 0);
      }
      const r = await this.notify.toCustomer(
        'PROMISE_REMINDER',
        d.customerId,
        { amount: fmt(value), due: onTheDay ? 'today' : `${formatBs(d.promiseDate!.toISOString().slice(0, 10))} BS` },
        { dedupeKey: `${onTheDay ? 'PROMD' : 'PROM'}:${d.id}`, respectQuietHours: true },
      );
      if (!onTheDay && d.promiseRemindedAt === null) await this.prisma.customerContact.update({ where: { id: d.id }, data: { promiseRemindedAt: new Date(now) } });
      if (r === 'sent' || r === 'queued') sent++;
    }
    return sent;
  }

  @Cron(CronExpression.EVERY_HOUR)
  async promiseJob() {
    if (!env().jobsEnabled) return;
    try {
      const n = await this.sendPromiseReminders();
      if (n) this.logger.log(`Sent ${n} promise reminders`);
      await this.closeRenewedRequests();
    } catch (e) {
      this.logger.error('Follow-up job failed', e as Error);
    }
  }

  // ───────────────────────── Did not renew ─────────────────────────

  async didNotRenew(actor: AuthUser, q: { days: number; q?: string; branchId?: string; resellerId?: string; broken?: boolean }): Promise<DidNotRenewReport> {
    const now = new Date();
    const term = q.q?.trim();
    const where: Prisma.CustomerWhereInput = {
      AND: [
        customerScope(actor),
        { status: { in: ['ACTIVE', 'EXPIRED'] }, expiresAt: { lte: now, gte: new Date(now.getTime() - q.days * DAY) } },
        q.branchId ? { branchId: q.branchId === 'none' ? null : q.branchId } : {},
        q.resellerId ? { resellerId: q.resellerId === 'none' ? null : q.resellerId } : {},
        term ? { OR: [{ fullName: { contains: term } }, { code: { contains: term } }, { pppoeUsername: { contains: term } }, { phone: { contains: term } }] } : {},
      ],
    };
    const rows = await this.prisma.customer.findMany({ where, include: { ...refInclude, plan: true }, orderBy: { expiresAt: 'desc' }, take: 2000 });
    const ids = rows.map((r) => r.id);
    const [contacts, paid] = await Promise.all([this.lastContacts(ids), this.lastPaid(ids)]);
    let out = rows.map((c) => ({
      customer: toRef(c),
      planName: c.plan?.name ?? null,
      planPrice: c.plan ? fmt(c.plan.price) : null,
      endedAt: c.expiresAt!.toISOString(),
      daysAgo: nepalDays(c.expiresAt!, now),
      lastPaidAt: paid.get(c.id)?.toISOString() ?? null,
      lastContact: contacts.get(c.id) ?? null,
      monthly: c.plan ? money(c.plan.price).times(30).dividedBy(c.plan.validityDays) : ZERO,
    }));
    const brokenPromises = out.filter((r) => r.lastContact?.promiseState === 'broken').length;
    if (q.broken) out = out.filter((r) => r.lastContact?.promiseState === 'broken');
    return {
      days: q.days,
      lines: out.length,
      monthlyValueLost: fmt(out.reduce((s, r) => s.plus(r.monthly), ZERO)),
      endedThisWeek: out.filter((r) => r.daysAgo <= 7).length,
      ended8to30: out.filter((r) => r.daysAgo >= 8 && r.daysAgo <= 30).length,
      brokenPromises,
      rows: out.map(({ monthly: _m, ...r }) => r),
    };
  }

  /** Sends the "please renew" SMS to the chosen customers whose package has ended (once per customer per day). */
  async remind(actor: AuthUser, customerIds: string[], ip: string | null) {
    const rows = await this.prisma.customer.findMany({ where: { AND: [customerScope(actor), { id: { in: customerIds } }] }, include: { plan: true } });
    const today = nepalToday();
    const results: Record<string, number> = {};
    for (const c of rows) {
      const r = await this.notify.toCustomer('RENEW_REMINDER', c.id, { plan: c.plan?.name ?? '', amount: c.plan ? fmt(c.plan.price) : '' }, { dedupeKey: `RENEW:${c.id}:${today}` });
      results[r] = (results[r] ?? 0) + 1;
    }
    await this.audit.log({ actor, action: 'customer.reminders', meta: { asked: customerIds.length, results }, ip });
    return { results, skipped: customerIds.length - rows.length };
  }

  // ───────────────────────── Renewal requests ─────────────────────────

  /** Requests whose line has been renewed since the customer asked close themselves. */
  async closeRenewedRequests() {
    const open = await this.prisma.renewalRequest.findMany({ where: { status: { in: ['OPEN', 'SCHEDULED'] } }, include: { customer: { select: { expiresAt: true } } } });
    const now = new Date();
    const renewed = open.filter((r) => r.customer.expiresAt && r.customer.expiresAt > now && (!r.expiresAtWhenAsked || r.customer.expiresAt > r.expiresAtWhenAsked));
    if (renewed.length) await this.prisma.renewalRequest.updateMany({ where: { id: { in: renewed.map((r) => r.id) } }, data: { status: 'RENEWED', closedAt: now } });
    return renewed.length;
  }

  async customerRequest(customerId: string, note: string | null) {
    const open = await this.prisma.renewalRequest.findFirst({ where: { customerId, status: { in: ['OPEN', 'SCHEDULED'] } } });
    if (open) throw new ConflictException('We already have your request and will contact you soon');
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id: customerId } });
    const r = await this.prisma.renewalRequest.create({ data: { customerId, note: note?.trim() || null, expiresAtWhenAsked: c.expiresAt } });
    await this.audit.log({ actor: { kind: 'customer', id: customerId, label: c.pppoeUsername }, action: 'customer.renewal_request', entityType: 'customer', entityId: customerId, ip: null });
    return { id: r.id, status: r.status, createdAt: r.createdAt.toISOString() };
  }

  async customerLatestRequest(customerId: string) {
    await this.closeRenewedRequests();
    const r = await this.prisma.renewalRequest.findFirst({ where: { customerId }, orderBy: { createdAt: 'desc' } });
    return r ? { id: r.id, status: r.status as RenewalRequestStatus, scheduledFor: r.scheduledFor?.toISOString() ?? null, createdAt: r.createdAt.toISOString() } : null;
  }

  async requests(actor: AuthUser, status?: string): Promise<{ counts: Record<string, number>; items: RenewalRequestDto[] }> {
    await this.closeRenewedRequests();
    const scope: Prisma.RenewalRequestWhereInput = { customer: customerScope(actor) };
    const grouped = await this.prisma.renewalRequest.groupBy({ by: ['status'], where: scope, _count: { _all: true } });
    const counts = Object.fromEntries(grouped.map((g) => [g.status, g._count._all]));
    const rows = await this.prisma.renewalRequest.findMany({
      where: { ...scope, ...(status && status !== 'ALL' ? { status: status as RenewalRequestStatus } : {}) },
      include: { customer: { include: { ...refInclude, plan: { select: { name: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const names = await this.staffNames(rows.map((r) => r.handledById));
    return {
      counts,
      items: rows.map((r) => ({
        id: r.id,
        customer: toRef(r.customer),
        planName: r.customer.plan?.name ?? null,
        expiresAt: r.customer.expiresAt?.toISOString() ?? null,
        status: r.status,
        note: r.note,
        staffNote: r.staffNote,
        scheduledFor: r.scheduledFor?.toISOString() ?? null,
        handledByName: r.handledById ? (names.get(r.handledById) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
        closedAt: r.closedAt?.toISOString() ?? null,
      })),
    };
  }

  async updateRequest(actor: AuthUser, id: string, input: { status: 'SCHEDULED' | 'CLOSED' | 'OPEN'; scheduledFor?: string | null; staffNote?: string | null }, ip: string | null) {
    const r = await this.prisma.renewalRequest.findUnique({ where: { id }, include: { customer: true } });
    if (!r) throw new NotFoundException('Request not found');
    assertCustomerInScope(actor, r.customer);
    if (r.status === 'RENEWED') throw new ConflictException('This line is already renewed');
    if (input.status === 'SCHEDULED' && !input.scheduledFor) throw new BadRequestException('Pick when you will call or visit');
    await this.prisma.renewalRequest.update({
      where: { id },
      data: {
        status: input.status,
        scheduledFor: input.status === 'SCHEDULED' ? new Date(input.scheduledFor!) : input.status === 'OPEN' ? null : r.scheduledFor,
        staffNote: input.staffNote === undefined ? undefined : input.staffNote?.trim() || null,
        handledById: actor.id,
        closedAt: input.status === 'CLOSED' ? new Date() : null,
      },
    });
    await this.audit.log({ actor, action: 'customer.renewal_request_update', entityType: 'customer', entityId: r.customerId, meta: { status: input.status }, ip });
  }

  // ───────────────────────── Outstanding by age ─────────────────────────

  async outstanding(actor: AuthUser, q: { bucket?: string; q?: string }): Promise<OutstandingReport> {
    const now = new Date();
    const invoices = await this.prisma.invoice.findMany({
      where: { status: OPEN_INVOICE, customer: customerScope(actor) },
      include: { customer: { include: refInclude } },
      orderBy: { dueDate: 'asc' },
    });
    const rows = invoices.map((i) => {
      const due = i.dueDate ?? i.issuedAt;
      return { i, amount: i.total.minus(i.amountPaid), past: nepalDays(due, now), overdue: due < now };
    });
    const bucketOf = (r: { past: number; overdue: boolean }) => (!r.overdue ? 'not_due' : r.past <= 7 ? 'd0_7' : r.past <= 30 ? 'd8_30' : r.past <= 60 ? 'd31_60' : 'd60');
    const defs: [string, string][] = [['all', 'All owed'], ['not_due', 'Not due yet'], ['d0_7', '0–7 days'], ['d8_30', '8–30 days'], ['d31_60', '31–60 days'], ['d60', 'Over 60 days']];
    const buckets = defs.map(([key, label]) => {
      const inB = rows.filter((r) => key === 'all' || bucketOf(r) === key);
      return { key, label, amount: fmt(inB.reduce((s, r) => s.plus(r.amount), ZERO)), invoices: inB.length };
    });
    const group = (name: (r: (typeof rows)[number]) => string) => {
      const m = new Map<string, { name: string; invoices: number; owed: Prisma.Decimal; over30: number }>();
      for (const r of rows) {
        const k = name(r);
        const g = m.get(k) ?? { name: k, invoices: 0, owed: ZERO, over30: 0 };
        g.invoices++;
        g.owed = g.owed.plus(r.amount);
        if (r.past > 30) g.over30++;
        m.set(k, g);
      }
      return [...m.values()].sort((a, b) => b.owed.comparedTo(a.owed)).map((g) => ({ ...g, owed: fmt(g.owed) }));
    };
    const term = q.q?.trim().toLowerCase();
    const shown = rows.filter(
      (r) =>
        (!q.bucket || q.bucket === 'all' || bucketOf(r) === q.bucket) &&
        (!term || [r.i.number, r.i.customer.fullName, r.i.customer.code, r.i.customer.phone ?? '', r.i.customer.pppoeUsername].some((v) => v.toLowerCase().includes(term))),
    );
    const contacts = await this.lastContacts([...new Set(shown.map((r) => r.i.customerId))]);
    return {
      buckets,
      byBranch: group((r) => r.i.customer.branch?.name ?? 'No branch'),
      byReseller: group((r) => r.i.customer.reseller?.name ?? 'ISP direct (no reseller)'),
      rows: shown
        .sort((a, b) => b.past - a.past)
        .slice(0, 500)
        .map((r) => ({
          invoiceId: r.i.id,
          number: r.i.number,
          customer: toRef(r.i.customer),
          amountDue: fmt(r.amount),
          dueDate: (r.i.dueDate ?? r.i.issuedAt).toISOString(),
          pastDueDays: Math.max(0, r.past),
          creditGiven: Boolean(r.i.creditGivenAt),
          lastContact: contacts.get(r.i.customerId) ?? null,
        })),
    };
  }

  // ───────────────────────── Collections forecast ─────────────────────────

  async forecast(actor: AuthUser, days: number): Promise<ForecastReport> {
    const now = new Date();
    const until = new Date(now.getTime() + days * DAY);
    const customers = await this.prisma.customer.findMany({
      where: { AND: [customerScope(actor), { status: { in: ['ACTIVE', 'SUSPENDED'] }, expiresAt: { gt: now, lte: until }, planId: { not: null } }] },
      include: { ...refInclude, plan: true },
      orderBy: { expiresAt: 'asc' },
    });
    const ids = customers.map((c) => c.id);
    const [renewals, overdue, contacts] = await Promise.all([
      this.prisma.invoice.groupBy({ by: ['customerId'], where: { customerId: { in: ids }, kind: 'RENEWAL', appliedAt: { not: null }, status: 'PAID' }, _count: { _all: true } }),
      this.prisma.invoice.groupBy({ by: ['customerId'], where: { customerId: { in: ids }, status: OPEN_INVOICE, dueDate: { lt: now } }, _count: { _all: true } }),
      this.lastContacts(ids),
    ]);
    const renewCount = new Map(renewals.map((r) => [r.customerId, r._count._all]));
    const owing = new Set(overdue.map((r) => r.customerId));
    const rows: ForecastRow[] = customers.map((c) => {
      const n = renewCount.get(c.id) ?? 0;
      let likelihood: Likelihood;
      let why: string;
      if (c.status === 'SUSPENDED') [likelihood, why] = ['at_risk', 'line is suspended'];
      else if (owing.has(c.id)) [likelihood, why] = ['at_risk', 'has an overdue bill'];
      else if (contacts.get(c.id)?.promiseState === 'broken') [likelihood, why] = ['at_risk', 'broke a promise to pay'];
      else if (n >= 2) [likelihood, why] = ['likely', `renewed ${n} times before`];
      else [likelihood, why] = ['uncertain', n === 1 ? 'renewed once before' : 'never renewed yet'];
      return { customer: toRef(c), endsAt: c.expiresAt!.toISOString(), planName: c.plan!.name, amount: fmt(c.plan!.price), likelihood, why };
    });
    const sum = (l?: Likelihood) => {
      const r = rows.filter((x) => !l || x.likelihood === l);
      return { amount: fmt(r.reduce((s, x) => s.plus(money(x.amount)), ZERO)), lines: r.length };
    };
    // Keep rate: of customers whose paid renewal began 1 to 5 months ago, the share still running now.
    const recent = await this.prisma.invoice.findMany({
      where: { kind: 'RENEWAL', status: 'PAID', periodStart: { gte: new Date(now.getTime() - 150 * DAY), lte: new Date(now.getTime() - 30 * DAY) }, customer: customerScope(actor) },
      select: { customerId: true, customer: { select: { expiresAt: true, status: true } } },
      distinct: ['customerId'],
    });
    const kept = recent.filter((r) => r.customer.status === 'ACTIVE' && r.customer.expiresAt && r.customer.expiresAt > now).length;
    const due = sum();
    const byWeek = new Map<number, Record<Likelihood, Prisma.Decimal>>();
    for (const r of rows) {
      const w = Math.floor((new Date(r.endsAt).getTime() - now.getTime()) / (7 * DAY)) + 1;
      const b = byWeek.get(w) ?? { likely: ZERO, uncertain: ZERO, at_risk: ZERO };
      b[r.likelihood] = b[r.likelihood].plus(money(r.amount));
      byWeek.set(w, b);
    }
    return {
      days,
      due,
      likely: sum('likely'),
      uncertain: sum('uncertain'),
      atRisk: sum('at_risk'),
      expected: recent.length >= 10 ? { amount: fmt(money(due.amount).times(kept).dividedBy(recent.length)), keepRate: kept / recent.length } : null,
      byWeek: [...byWeek].sort((a, b) => a[0] - b[0]).map(([week, b]) => ({ week, likely: fmt(b.likely), uncertain: fmt(b.uncertain), atRisk: fmt(b.at_risk) })),
      rows,
    };
  }
}
