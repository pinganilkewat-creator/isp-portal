import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type Customer, type Invoice, type PaymentMethod, type Plan } from '@prisma/client';
import { formatBs, type BillingSummary, type CustomerBilling, type InvoiceDto, type Paginated, type PaymentDto, type SettlementResult } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { currentRateLimit, hasAccess, RadiusSyncService } from '../network/radius-sync.service';
import { SessionControlService } from '../network/session-control.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { BillingSettingsService } from './billing-settings.service';
import { logMoneyChange } from './money-changes';
import { WalletsService } from './wallets.service';
import { invoiceInclude, paymentInclude, toInvoiceDto, toPaymentDto } from './mappers';
import { fmt, minMoney, money, round2, startOfPeriod, ZERO, type Money } from './money';
import { assertCustomerInScope, customerScope, isReseller } from './scope';
import { nextDocumentNumber } from './sequence';

type Tx = Prisma.TransactionClient;
type Actor = AuthUser | { kind: 'system' | 'customer'; id?: string | null; label?: string | null };
type CustomerWithPlan = Customer & { plan: Plan | null };

const DAY = 86_400_000;
const OPEN: Prisma.EnumInvoiceStatusFilter = { in: ['UNPAID', 'PARTIAL'] };

/** Internal result of applying money; turned into SettlementResult for responses. */
interface Settled {
  invoicesPaid: string[];
  renewedUntil: Date | null;
  reconnected: boolean;
}

export interface ManualPaymentInput {
  amount: number;
  method: Extract<PaymentMethod, 'CASH' | 'BANK' | 'OTHER'>;
  reference?: string | null;
  notes?: string | null;
}

export interface ManualInvoiceInput {
  customerId: string;
  items: { description: string; quantity: number; unitPrice: number }[];
  dueDate?: string | null;
  notes?: string | null;
}

/**
 * Prepaid billing. Money goes into the customer's credit, credit pays open invoices oldest first,
 * and a fully paid RENEWAL invoice extends the expiry date. Every change to a customer's money
 * happens inside a transaction that holds a row lock on that customer, so two payments arriving
 * together can't both spend the same credit.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: BillingSettingsService,
    private readonly radius: RadiusSyncService,
    private readonly sessions: SessionControlService,
    private readonly audit: AuditService,
    private readonly notify: NotificationsService,
    private readonly wallets: WalletsService,
  ) {}

  // ───────────────────────── Locking and lookups ─────────────────────────

  private async lockCustomer(tx: Tx, customerId: string): Promise<CustomerWithPlan> {
    await tx.$queryRaw`SELECT id FROM customers WHERE id = ${customerId} FOR UPDATE`;
    const c = await tx.customer.findUnique({ where: { id: customerId }, include: { plan: true } });
    if (!c) throw new NotFoundException('Customer not found');
    return c;
  }

  /** Loads a customer the actor is allowed to see. */
  async findCustomer(actor: Actor | undefined, customerId: string) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, include: { plan: true, reseller: true } });
    if (!c) throw new NotFoundException('Customer not found');
    if (actor && 'role' in actor) assertCustomerInScope(actor, c);
    return c;
  }

  private isLapsed(c: Customer, now = new Date()): boolean {
    return c.status === 'EXPIRED' || (c.status === 'ACTIVE' && Boolean(c.expiresAt && c.expiresAt <= now));
  }

  // ───────────────────────── Invoices ─────────────────────────

  /** Returns the customer's open renewal invoice, creating one for their current plan if there is none. */
  private async openRenewalInvoice(tx: Tx, c: CustomerWithPlan, createdById: string | null): Promise<Invoice> {
    const existing = await tx.invoice.findFirst({ where: { customerId: c.id, kind: 'RENEWAL', status: OPEN }, orderBy: { issuedAt: 'asc' } });
    if (existing) return existing;
    if (!c.plan) throw new BadRequestException('This customer has no plan to renew');
    const s = await this.settings.get();
    const price = round2(c.plan.price);
    return tx.invoice.create({
      data: {
        number: await nextDocumentNumber(tx, s.invoicePrefix),
        customerId: c.id,
        kind: 'RENEWAL',
        planId: c.plan.id,
        planName: c.plan.name,
        periodDays: c.plan.validityDays,
        renewsExpiry: c.expiresAt,
        total: price,
        dueDate: c.expiresAt && c.expiresAt > new Date() ? c.expiresAt : new Date(),
        createdById,
        items: { create: [{ description: `${c.plan.name}, ${c.plan.validityDays} days`, quantity: 1, unitPrice: price, amount: price }] },
      },
    });
  }

  /**
   * Extends the expiry date for a paid renewal invoice. Paid early, the new period starts when the
   * current one ends; paid after expiry, it starts now and the usage cycle restarts at full speed.
   */
  private async applyRenewal(tx: Tx, invoiceId: string): Promise<{ until: Date; reconnected: boolean }> {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const c = await tx.customer.findUniqueOrThrow({ where: { id: inv.customerId } });
    const now = new Date();
    const lapsed = this.isLapsed(c, now) || !c.expiresAt;
    const start = lapsed ? now : c.expiresAt!;
    // Days already given on credit come off the period this invoice buys.
    const end = new Date(start.getTime() + Math.max(0, (inv.periodDays ?? 30) - (inv.creditGraceDays ?? 0)) * DAY);

    const data: Prisma.CustomerUncheckedUpdateInput = { expiresAt: end };
    if (c.status === 'EXPIRED') data.status = 'ACTIVE';
    if (lapsed) {
      data.cycleStartedAt = now;
      data.fupActive = false;
    }
    if (inv.planId && inv.planId !== c.planId) {
      data.planId = inv.planId;
      data.fupActive = false;
    }
    await tx.customer.update({ where: { id: c.id }, data });
    await tx.invoice.update({ where: { id: inv.id }, data: { periodStart: start, periodEnd: end, appliedAt: now } });
    const reconnected = lapsed && (c.status === 'EXPIRED' || c.status === 'ACTIVE');
    return { until: end, reconnected };
  }

  /**
   * Spends credit on open invoices (oldest first) and applies paid renewals. Then, if the customer
   * has lapsed and their credit covers a renewal, renews them. Caller must hold the customer lock.
   */
  private async settle(tx: Tx, customerId: string, allowAutoRenew = true): Promise<Settled> {
    const out: Settled = { invoicesPaid: [], renewedUntil: null, reconnected: false };
    let c = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, include: { plan: true } });
    let credit = c.creditBalance;

    const open = await tx.invoice.findMany({ where: { customerId, status: OPEN }, orderBy: { issuedAt: 'asc' } });
    for (const inv of open) {
      if (credit.lessThanOrEqualTo(0)) break;
      const pay = minMoney(inv.total.minus(inv.amountPaid), credit);
      credit = credit.minus(pay);
      const paid = inv.amountPaid.plus(pay);
      const full = paid.greaterThanOrEqualTo(inv.total);
      await tx.invoice.update({
        where: { id: inv.id },
        data: { amountPaid: paid, status: full ? 'PAID' : 'PARTIAL', paidAt: full ? new Date() : null },
      });
      if (full) {
        out.invoicesPaid.push(inv.number);
        if (inv.kind === 'RENEWAL' && !inv.appliedAt) {
          const r = await this.applyRenewal(tx, inv.id);
          out.renewedUntil = r.until;
          out.reconnected ||= r.reconnected;
        }
      }
    }
    await tx.customer.update({ where: { id: customerId }, data: { creditBalance: credit } });

    // Auto-renew a lapsed customer whose leftover credit covers their plan.
    c = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, include: { plan: true } });
    if (allowAutoRenew && c.plan && this.isLapsed(c) && credit.greaterThanOrEqualTo(c.plan.price) && (await this.settings.get()).autoRenewFromCredit) {
      await this.openRenewalInvoice(tx, c, null);
      const again = await this.settle(tx, customerId, false);
      out.invoicesPaid.push(...again.invoicesPaid);
      out.renewedUntil = again.renewedUntil ?? out.renewedUntil;
      out.reconnected ||= again.reconnected;
    }
    return out;
  }

  /** After a settlement commits: push the new speed to live sessions if it changed. */
  private async afterSettle(before: CustomerWithPlan, settled: Settled) {
    if (!settled.renewedUntil) return;
    const after = await this.prisma.customer.findUnique({ where: { id: before.id }, include: { plan: true } });
    if (!after?.plan || !hasAccess(after)) return;
    const oldRate = before.plan ? currentRateLimit(before.plan, before.fupActive) : null;
    const newRate = currentRateLimit(after.plan, after.fupActive);
    if (oldRate !== newRate) {
      await this.sessions.changeUserRate(after.pppoeUsername, newRate).catch((e) => this.logger.warn(`Speed update after renewal failed: ${e}`));
    }
  }

  private async toSettlement(customerId: string, s: Settled): Promise<SettlementResult> {
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id: customerId } });
    return { invoicesPaid: s.invoicesPaid, renewedUntil: s.renewedUntil?.toISOString() ?? null, reconnected: s.reconnected, creditBalance: fmt(c.creditBalance) };
  }

  /**
   * Adds money to a customer's credit as a completed payment, settles, and re-syncs RADIUS.
   * `extra` runs inside the same transaction (used for reseller wallet and voucher updates).
   */
  async creditCustomer(
    customerId: string,
    payment: { amount: Money; method: PaymentMethod; reference?: string | null; notes?: string | null; receivedById?: string | null; resellerId?: string | null },
    extra?: (tx: Tx, paymentId: string) => Promise<void>,
  ): Promise<{ paymentId: string; settled: Settled; before: CustomerWithPlan }> {
    const s = await this.settings.get();
    const result = await this.prisma.$transaction(async (tx) => {
      const before = await this.lockCustomer(tx, customerId);
      const p = await tx.payment.create({
        data: {
          customerId,
          amount: round2(payment.amount),
          method: payment.method,
          status: 'COMPLETED',
          reference: payment.reference || null,
          notes: payment.notes || null,
          receivedById: payment.receivedById ?? null,
          resellerId: payment.resellerId ?? null,
          branchId: before.branchId,
          receiptNo: await nextDocumentNumber(tx, s.receiptPrefix),
          completedAt: new Date(),
        },
      });
      if (extra) await extra(tx, p.id);
      await tx.customer.update({ where: { id: customerId }, data: { creditBalance: { increment: round2(payment.amount) } } });
      const settled = await this.settle(tx, customerId);
      await this.radius.syncCustomer(customerId, {}, tx);
      return { paymentId: p.id, settled, before };
    });
    void this.notify.paymentReceived(result.paymentId);
    return result;
  }

  // ───────────────────────── Staff actions ─────────────────────────

  async recordPayment(actor: AuthUser, customerId: string, input: ManualPaymentInput, ip: string | null) {
    const c = await this.findCustomer(actor, customerId);
    const amount = round2(money(input.amount));
    if (amount.lessThanOrEqualTo(0)) throw new BadRequestException('Enter an amount above zero');

    let extra: ((tx: Tx, paymentId: string) => Promise<void>) | undefined;
    let resellerId: string | null = null;
    if (isReseller(actor)) {
      if (input.method !== 'CASH') throw new ForbiddenException('Resellers record cash collections only');
      resellerId = actor.resellerId!;
      // The reseller keeps their commission; the rest comes out of their prepaid wallet.
      extra = async (tx, paymentId) => {
        const r = await tx.reseller.findUniqueOrThrow({ where: { id: resellerId! } });
        const cost = round2(amount.times(money(100).minus(r.commissionPercent)).dividedBy(100));
        const w = await this.wallets.ensure(tx, 'RESELLER', r.id);
        // Goes through the wallet so its credit limit applies; the wallet also keeps reseller.walletBalance in step.
        const { wallet } = await this.wallets.apply(tx, w.id, cost.negated(), 'COLLECTION', { paymentId, note: `Collection from ${c.code}`, createdById: actor.id }).catch((e: Error) => {
          throw new BadRequestException(`${e.message} Ask the ISP to top up your wallet.`);
        });
        await tx.resellerTransaction.create({
          data: { resellerId: r.id, type: 'DEDUCTION', amount: cost.negated(), balanceAfter: wallet.balance, paymentId, note: `Collection from ${c.code}`, createdById: actor.id },
        });
      };
    } else if (input.method === 'CASH') {
      // Staff with a cash wallet: the cash they take is theirs to hand over at the daily close.
      const w = await this.prisma.wallet.findUnique({ where: { ownerType_ownerId: { ownerType: 'STAFF', ownerId: actor.id } } });
      if (w && w.status === 'ACTIVE') {
        extra = async (tx, paymentId) => {
          await this.wallets.apply(tx, w.id, amount, 'COLLECTION', { paymentId, note: `Cash from ${c.code}`, createdById: actor.id });
        };
      }
    }

    const { paymentId, settled, before } = await this.creditCustomer(
      customerId,
      { amount, method: input.method, reference: input.reference, notes: input.notes, receivedById: actor.id, resellerId },
      extra,
    );
    await this.afterSettle(before, settled);
    await this.audit.log({
      actor,
      action: 'payment.record',
      entityType: 'customer',
      entityId: customerId,
      meta: { amount: amount.toFixed(2), method: input.method, paymentId, renewedUntil: settled.renewedUntil?.toISOString() ?? null },
      ip,
    });
    return { payment: await this.getPayment(actor, paymentId), settlement: await this.toSettlement(customerId, settled) };
  }

  /** Makes sure the customer has an open renewal invoice, paying it from credit if possible. */
  async createRenewalInvoice(actor: Actor, customerId: string, ip: string | null = null) {
    await this.findCustomer(actor, customerId);
    const { invoiceId, settled, before } = await this.prisma.$transaction(async (tx) => {
      const before = await this.lockCustomer(tx, customerId);
      const inv = await this.openRenewalInvoice(tx, before, 'role' in actor ? actor.id : null);
      const settled = await this.settle(tx, customerId);
      if (settled.renewedUntil) await this.radius.syncCustomer(customerId, {}, tx);
      return { invoiceId: inv.id, settled, before };
    });
    await this.afterSettle(before, settled);
    await this.audit.log({ actor, action: 'invoice.renewal', entityType: 'invoice', entityId: invoiceId, meta: { customerId, paidFromCredit: settled.invoicesPaid.length > 0 }, ip });
    return { invoice: await this.getInvoice(undefined, invoiceId), settlement: await this.toSettlement(customerId, settled) };
  }

  async createManualInvoice(actor: AuthUser, input: ManualInvoiceInput, ip: string | null) {
    await this.findCustomer(actor, input.customerId);
    if (!input.items.length) throw new BadRequestException('Add at least one line');
    const items = input.items.map((it) => {
      const unitPrice = round2(money(it.unitPrice));
      return { description: it.description.trim(), quantity: it.quantity, unitPrice, amount: round2(unitPrice.times(it.quantity)) };
    });
    const total = items.reduce((s, it) => s.plus(it.amount), ZERO);
    if (total.lessThanOrEqualTo(0)) throw new BadRequestException('The invoice total must be above zero');
    const s = await this.settings.get();
    const { id, settled, before } = await this.prisma.$transaction(async (tx) => {
      const before = await this.lockCustomer(tx, input.customerId);
      const inv = await tx.invoice.create({
        data: {
          number: await nextDocumentNumber(tx, s.invoicePrefix),
          customerId: input.customerId,
          kind: 'MANUAL',
          total,
          dueDate: input.dueDate ? new Date(input.dueDate) : new Date(Date.now() + s.invoiceDueDays * DAY),
          notes: input.notes || null,
          createdById: actor.id,
          items: { create: items },
        },
      });
      await logMoneyChange(tx, { kind: 'MANUAL_INVOICE', amount: total, staffId: actor.id, customerId: input.customerId, detail: `Invoice ${inv.number} to ${before.fullName}: ${items.map((i) => i.description).join(', ')}` });
      const settled = await this.settle(tx, input.customerId);
      if (settled.renewedUntil) await this.radius.syncCustomer(input.customerId, {}, tx);
      return { id: inv.id, settled, before };
    });
    await this.afterSettle(before, settled);
    await this.audit.log({ actor, action: 'invoice.create', entityType: 'invoice', entityId: id, meta: { total: total.toFixed(2) }, ip });
    void this.notify.chargeAdded(id);
    return this.getInvoice(actor, id);
  }

  /** Only invoices with nothing paid can be voided (there are no refunds yet). */
  async voidInvoice(actor: AuthUser, id: string, reason: string, ip: string | null) {
    const inv = await this.prisma.invoice.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Invoice not found');
    if (inv.status === 'VOID') throw new ConflictException('Already void');
    if (inv.amountPaid.greaterThan(0)) throw new ConflictException('Part of this invoice is paid, so it can’t be voided');
    await this.prisma.$transaction([
      this.prisma.invoice.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), voidReason: reason } }),
      logMoneyChange(this.prisma, {
        kind: 'INVOICE_VOID',
        amount: inv.total.negated(),
        staffId: actor.id,
        customerId: inv.customerId,
        detail: `Voided invoice ${inv.number} (${fmt(inv.total)})${inv.creditGivenAt ? ', given on credit' : ''}: ${reason}`,
      }),
    ]);
    await this.audit.log({ actor, action: 'invoice.void', entityType: 'invoice', entityId: id, meta: { number: inv.number, reason }, ip });
    return this.getInvoice(actor, id);
  }

  /**
   * Reverses a staff-recorded payment that hasn't been spent yet (still sitting in credit).
   * A reseller collection also gives the reseller their wallet deduction back.
   */
  async voidPayment(actor: AuthUser, id: string, reason: string, ip: string | null) {
    const p = await this.prisma.payment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Payment not found');
    if (p.status !== 'COMPLETED') throw new ConflictException('Only completed payments can be voided');
    if (!['CASH', 'BANK', 'OTHER'].includes(p.method)) throw new ConflictException('Online and recharge-card payments can’t be voided here');
    await this.prisma.$transaction(async (tx) => {
      const c = await this.lockCustomer(tx, p.customerId);
      if (c.creditBalance.lessThan(p.amount)) {
        throw new ConflictException('This payment has already been used on an invoice or renewal, so it can’t be voided');
      }
      await tx.customer.update({ where: { id: c.id }, data: { creditBalance: c.creditBalance.minus(p.amount) } });
      await tx.payment.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), notes: [p.notes, `Voided: ${reason}`].filter(Boolean).join(' · ').slice(0, 500) } });
      await logMoneyChange(tx, { kind: 'PAYMENT_VOID', amount: p.amount.negated(), staffId: actor.id, customerId: c.id, resellerId: p.resellerId, detail: `Voided payment ${p.receiptNo} from ${c.fullName} (${fmt(p.amount)} ${p.method.toLowerCase()}): ${reason}` });
      const deduction = p.resellerId ? await tx.resellerTransaction.findFirst({ where: { paymentId: id, type: 'DEDUCTION' } }) : null;
      if (deduction) {
        const w = await this.wallets.ensure(tx, 'RESELLER', deduction.resellerId);
        const { wallet } = await this.wallets.apply(tx, w.id, deduction.amount.negated(), 'REFUND', { paymentId: id, note: `Payment ${p.receiptNo} voided`, createdById: actor.id, force: true });
        await tx.resellerTransaction.create({
          data: { resellerId: deduction.resellerId, type: 'ADJUSTMENT', amount: deduction.amount.negated(), balanceAfter: wallet.balance, paymentId: id, note: `Payment ${p.receiptNo} voided`, createdById: actor.id },
        });
      }
      // Cash a staff member took for this payment no longer has to be handed over.
      const held = await tx.walletTxn.findFirst({ where: { paymentId: id, type: 'COLLECTION', wallet: { ownerType: 'STAFF' } } });
      if (held) await this.wallets.apply(tx, held.walletId, held.amount.negated(), 'REFUND', { paymentId: id, note: `Payment ${p.receiptNo} voided`, createdById: actor.id, force: true });
    });
    await this.audit.log({ actor, action: 'payment.void', entityType: 'payment', entityId: id, meta: { receiptNo: p.receiptNo, amount: p.amount.toFixed(2), reason }, ip });
    return this.getPayment(actor, id);
  }

  // ───────────────────────── Recharge on credit ─────────────────────────

  /**
   * Gives a customer whose package has ended a few days of service before they pay. Their renewal invoice
   * stays unpaid; when it is paid, the grace days come off the period it buys. If it isn't paid, the
   * line simply expires again at the end of the grace.
   */
  async renewOnCredit(actor: AuthUser, customerId: string, input: { graceDays?: number; note?: string | null }, ip: string | null) {
    const s = await this.settings.get();
    if (!s.creditRenewalEnabled) throw new ForbiddenException('Credit recharge is turned off in billing settings');
    const grace = input.graceDays ?? s.creditGraceDays;
    if (!Number.isInteger(grace) || grace < 1 || grace > s.creditMaxGraceDays) throw new BadRequestException(`Give 1 to ${s.creditMaxGraceDays} days of grace`);
    await this.findCustomer(actor, customerId);
    const result = await this.prisma.$transaction(async (tx) => {
      const before = await this.lockCustomer(tx, customerId);
      if (before.status === 'SUSPENDED' || before.status === 'TERMINATED') throw new ConflictException(`This customer is ${before.status.toLowerCase()}`);
      if (!this.isLapsed(before)) throw new ConflictException("This customer's package hasn't ended yet");
      const open = await tx.invoice.findFirst({ where: { customerId, creditGivenAt: { not: null }, status: OPEN } });
      if (open) throw new ConflictException(`${before.fullName} already had credit on invoice ${open.number}; it must be paid first`);
      const inv = await this.openRenewalInvoice(tx, before, actor.id);
      // Credit they already hold is used first; if it pays the invoice, this is a normal renewal.
      const pre = await this.settle(tx, customerId, false);
      const fresh = await tx.invoice.findUniqueOrThrow({ where: { id: inv.id } });
      if (fresh.status === 'PAID') {
        await this.radius.syncCustomer(customerId, {}, tx);
        return { invoiceId: inv.id, settled: pre, before, until: null as Date | null, owed: ZERO };
      }
      const now = new Date();
      const until = new Date(now.getTime() + grace * DAY);
      const owed = fresh.total.minus(fresh.amountPaid);
      await tx.customer.update({ where: { id: customerId }, data: { status: 'ACTIVE', expiresAt: until } });
      await tx.invoice.update({
        where: { id: inv.id },
        data: {
          creditGivenAt: now,
          creditGivenById: actor.id,
          creditGraceDays: grace,
          dueDate: until,
          notes: [fresh.notes, input.note && `Credit: ${input.note}`].filter(Boolean).join(' · ').slice(0, 500) || null,
        },
      });
      await logMoneyChange(tx, {
        kind: 'CREDIT_GIVEN',
        amount: owed.negated(),
        staffId: actor.id,
        customerId,
        resellerId: before.resellerId,
        detail: `Credit given to ${before.pppoeUsername}: ${fresh.planName ?? 'renewal'}, ${grace} days grace, invoice ${fresh.number} (${fmt(owed)}) unpaid${input.note ? ` · ${input.note}` : ''}`,
      });
      await this.radius.syncCustomer(customerId, {}, tx);
      return { invoiceId: inv.id, settled: { invoicesPaid: [], renewedUntil: until, reconnected: true }, before, until, owed };
    });
    await this.afterSettle(result.before, result.settled);
    await this.audit.log({ actor, action: 'invoice.credit_given', entityType: 'invoice', entityId: result.invoiceId, meta: { customerId, graceDays: grace, owed: fmt(result.owed) }, ip });
    if (result.until) {
      const dueNp = formatBs(new Date(result.until.getTime() + 345 * 60_000).toISOString().slice(0, 10));
      void this.notify.toCustomer('CREDIT_GIVEN', customerId, { amount: fmt(result.owed), due: `${dueNp} BS`, plan: result.before.plan?.name ?? '' }, { dedupeKey: `CREDIT:${result.invoiceId}` });
    }
    return {
      invoice: await this.getInvoice(undefined, result.invoiceId),
      settlement: await this.toSettlement(customerId, result.settled),
      givenOnCredit: Boolean(result.until),
      graceUntil: result.until?.toISOString() ?? null,
    };
  }

  // ───────────────────────── Online payments (called by gateway handlers) ─────────────────────────

  async createPendingPayment(customerId: string, amount: Money, method: 'ESEWA' | 'KHALTI', gatewayId: string | null) {
    return this.prisma.payment.create({ data: { customerId, amount: round2(amount), method, status: 'PENDING', gatewayId } });
  }

  /** Marks a gateway payment completed exactly once, then credits and settles. Safe to call repeatedly. */
  async completeGatewayPayment(paymentId: string, reference: string | null, gatewayData: Prisma.InputJsonValue): Promise<'completed' | 'already'> {
    const s = await this.settings.get();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId} FOR UPDATE`;
      const p = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      if (p.status === 'COMPLETED') return null;
      const before = await this.lockCustomer(tx, p.customerId);
      await tx.payment.update({
        where: { id: p.id },
        data: { status: 'COMPLETED', reference, gatewayData, completedAt: new Date(), failedReason: null, receiptNo: await nextDocumentNumber(tx, s.receiptPrefix) },
      });
      await tx.customer.update({ where: { id: p.customerId }, data: { creditBalance: { increment: p.amount } } });
      const settled = await this.settle(tx, p.customerId);
      await this.radius.syncCustomer(p.customerId, {}, tx);
      return { before, settled, p };
    });
    if (!result) return 'already';
    void this.notify.paymentReceived(paymentId);
    await this.afterSettle(result.before, result.settled);
    await this.audit.log({
      actor: { kind: 'customer', id: result.p.customerId, label: result.before.pppoeUsername },
      action: 'payment.online_completed',
      entityType: 'payment',
      entityId: paymentId,
      meta: { method: result.p.method, amount: result.p.amount.toFixed(2), reference, renewedUntil: result.settled.renewedUntil?.toISOString() ?? null },
    });
    return 'completed';
  }

  async failPayment(paymentId: string, reason: string) {
    const { count } = await this.prisma.payment.updateMany({ where: { id: paymentId, status: 'PENDING' }, data: { status: 'FAILED', failedReason: reason.slice(0, 255) } });
    if (count) await this.audit.log({ actor: { kind: 'system', label: 'payments' }, action: 'payment.online_failed', entityType: 'payment', entityId: paymentId, meta: { reason } });
  }

  // ───────────────────────── Reads ─────────────────────────

  async getInvoice(actor: AuthUser | undefined, id: string): Promise<InvoiceDto> {
    const inv = await this.prisma.invoice.findUnique({ where: { id }, include: { ...invoiceInclude, customer: { select: { fullName: true, code: true, resellerId: true } } } });
    if (!inv) throw new NotFoundException('Invoice not found');
    if (actor) assertCustomerInScope(actor, inv.customer);
    return toInvoiceDto(inv);
  }

  async getPayment(actor: AuthUser | undefined, id: string): Promise<PaymentDto> {
    const p = await this.prisma.payment.findUnique({ where: { id }, include: { customer: { select: { fullName: true, code: true, resellerId: true } } } });
    if (!p) throw new NotFoundException('Payment not found');
    if (actor) assertCustomerInScope(actor, p.customer);
    const staff = p.receivedById ? await this.prisma.staff.findUnique({ where: { id: p.receivedById }, select: { name: true } }) : null;
    return toPaymentDto(p, staff?.name ?? null);
  }

  async listInvoices(
    actor: AuthUser,
    q: { status?: string; customerId?: string; q?: string; page: number; pageSize: number },
  ): Promise<Paginated<InvoiceDto>> {
    const term = q.q?.trim();
    const where: Prisma.InvoiceWhereInput = {
      customer: { ...customerScope(actor), ...(term ? { OR: [{ fullName: { contains: term } }, { code: { contains: term } }, { pppoeUsername: { contains: term } }] } : {}) },
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.status === 'OPEN'
        ? { status: OPEN }
        : q.status === 'OVERDUE'
          ? { status: OPEN, dueDate: { lt: new Date() } }
          : q.status === 'CREDIT'
            ? { status: OPEN, creditGivenAt: { not: null } }
            : q.status
              ? { status: q.status as Invoice['status'] }
              : {}),
    };
    if (term && /^[A-Z]{2,6}-\d{4}-\d+$/i.test(term)) {
      where.customer = customerScope(actor);
      where.number = term.toUpperCase();
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({ where, include: invoiceInclude, orderBy: { issuedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.invoice.count({ where }),
    ]);
    return { items: rows.map(toInvoiceDto), total, page: q.page, pageSize: q.pageSize };
  }

  async listPayments(
    actor: AuthUser,
    q: { status?: string; method?: string; customerId?: string; q?: string; from?: string; to?: string; page: number; pageSize: number },
  ): Promise<Paginated<PaymentDto>> {
    const term = q.q?.trim();
    const where: Prisma.PaymentWhereInput = {
      customer: { ...customerScope(actor), ...(term ? { OR: [{ fullName: { contains: term } }, { code: { contains: term } }, { pppoeUsername: { contains: term } }] } : {}) },
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.status ? { status: q.status as PaymentDto['status'] } : {}),
      ...(q.method ? { method: q.method as PaymentMethod } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    if (term && /^[A-Z]{2,6}-\d{4}-\d+$/i.test(term)) {
      where.customer = customerScope(actor);
      where.receiptNo = term.toUpperCase();
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({ where, include: paymentInclude, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.payment.count({ where }),
    ]);
    const staffIds = [...new Set(rows.map((r) => r.receivedById).filter((x): x is string => Boolean(x)))];
    const staff = new Map((await this.prisma.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    return { items: rows.map((r) => toPaymentDto(r, r.receivedById ? (staff.get(r.receivedById) ?? null) : null)), total, page: q.page, pageSize: q.pageSize };
  }

  async customerBilling(actor: Actor | undefined, customerId: string): Promise<CustomerBilling> {
    const c = await this.findCustomer(actor, customerId);
    const [invoices, payments] = await Promise.all([
      this.prisma.invoice.findMany({ where: { customerId }, include: invoiceInclude, orderBy: { issuedAt: 'desc' }, take: 50 }),
      this.prisma.payment.findMany({ where: { customerId, status: { not: 'PENDING' } }, include: paymentInclude, orderBy: { createdAt: 'desc' }, take: 50 }),
    ]);
    const due = invoices.filter((i) => i.status === 'UNPAID' || i.status === 'PARTIAL').reduce((s, i) => s.plus(i.total.minus(i.amountPaid)), ZERO);
    return {
      creditBalance: fmt(c.creditBalance),
      amountDue: fmt(due),
      renewalPrice: c.plan ? fmt(c.plan.price) : null,
      invoices: invoices.map(toInvoiceDto),
      payments: payments.map((p) => toPaymentDto(p)),
      resellerName: c.reseller?.name ?? null,
    };
  }

  /** What an online payment should charge when the customer doesn't choose: what they owe, else one renewal. */
  async suggestedAmount(customerId: string): Promise<Money> {
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id: customerId }, include: { plan: true } });
    const open = await this.prisma.invoice.findMany({ where: { customerId, status: OPEN } });
    const due = open.reduce((s, i) => s.plus(i.total.minus(i.amountPaid)), ZERO).minus(c.creditBalance);
    if (due.greaterThan(0)) return round2(due);
    if (!c.plan) return ZERO;
    // Nothing owed: one renewal, less any credit already on the account.
    const topUp = c.plan.price.minus(c.creditBalance);
    return round2(topUp.greaterThan(0) ? topUp : c.plan.price);
  }

  async summary(actor: AuthUser): Promise<BillingSummary> {
    const tz = env().businessTimeZone;
    const now = new Date();
    const scope = { customer: customerScope(actor) };
    const completed = { ...scope, status: 'COMPLETED' as const };
    const [today, month, byMethod, openInvoices, pending] = await Promise.all([
      this.prisma.payment.aggregate({ where: { ...completed, completedAt: { gte: startOfPeriod(now, tz, 'day') } }, _sum: { amount: true } }),
      this.prisma.payment.aggregate({ where: { ...completed, completedAt: { gte: startOfPeriod(now, tz, 'month') } }, _sum: { amount: true } }),
      this.prisma.payment.groupBy({
        by: ['method'],
        where: { ...completed, completedAt: { gte: startOfPeriod(now, tz, 'month') } },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.invoice.findMany({ where: { ...scope, status: OPEN }, select: { total: true, amountPaid: true } }),
      this.prisma.payment.count({ where: { ...scope, status: 'PENDING' } }),
    ]);
    return {
      collectedToday: fmt(today._sum.amount),
      collectedThisMonth: fmt(month._sum.amount),
      outstanding: fmt(openInvoices.reduce((s, i) => s.plus(i.total.minus(i.amountPaid)), ZERO)),
      unpaidInvoices: openInvoices.length,
      pendingOnline: pending,
      byMethodThisMonth: byMethod.map((m) => ({ method: m.method, total: fmt(m._sum.amount), count: m._count._all })),
    };
  }

  // ───────────────────────── Scheduled work ─────────────────────────

  /** Creates renewal invoices for customers expiring within the lead time (and pays them from credit). */
  async generateRenewalInvoices(): Promise<number> {
    const s = await this.settings.get();
    const horizon = new Date(Date.now() + s.renewalLeadDays * DAY);
    const recentlyLapsed = new Date(Date.now() - 60 * DAY);
    const due = await this.prisma.customer.findMany({
      where: {
        planId: { not: null },
        OR: [
          { status: 'ACTIVE', expiresAt: { lte: horizon } },
          { status: 'EXPIRED', expiresAt: { gte: recentlyLapsed } },
        ],
      },
      select: { id: true, expiresAt: true },
      take: 500,
    });
    let created = 0;
    for (const c of due) {
      const exists = await this.prisma.invoice.findFirst({
        where: { customerId: c.id, kind: 'RENEWAL', status: { not: 'VOID' }, OR: [{ status: OPEN }, { renewsExpiry: c.expiresAt }] },
        select: { id: true },
      });
      if (exists) continue;
      try {
        await this.createRenewalInvoice({ kind: 'system', label: 'scheduler' }, c.id);
        created++;
      } catch (e) {
        this.logger.warn(`Renewal invoice for ${c.id} failed: ${(e as Error).message}`);
      }
    }
    return created;
  }

  /**
   * When a period paid in advance begins, start a new usage cycle at full speed.
   * (Early renewals don't reset the cycle when they're paid, only when the paid period starts.)
   */
  async rollOverCycles(): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ customerId: string; periodStart: Date }[]>`
      SELECT i.customerId, MAX(i.periodStart) AS periodStart
      FROM invoices i JOIN customers c ON c.id = i.customerId
      WHERE i.kind = 'RENEWAL' AND i.appliedAt IS NOT NULL AND i.periodStart <= UTC_TIMESTAMP(3)
        AND (c.cycleStartedAt IS NULL OR c.cycleStartedAt < i.periodStart)
      GROUP BY i.customerId
      LIMIT 500`;
    for (const r of rows) {
      const before = await this.prisma.customer.findUniqueOrThrow({ where: { id: r.customerId }, include: { plan: true } });
      await this.prisma.$transaction(async (tx) => {
        await tx.customer.update({ where: { id: r.customerId }, data: { cycleStartedAt: r.periodStart, fupActive: false } });
        await this.radius.syncCustomer(r.customerId, {}, tx);
      });
      if (before.fupActive && before.plan && hasAccess(before)) {
        await this.sessions.changeUserRate(before.pppoeUsername, currentRateLimit(before.plan, false)).catch(() => undefined);
      }
    }
    return rows.length;
  }
}
