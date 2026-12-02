import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { EsewaCheckout, KhaltiCheckout } from '@isp/shared';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { BillingService } from './billing.service';
import { buildEsewaForm, esewaStatus, parseEsewaAmount, verifyEsewaCallback } from './gateways/esewa';
import { KHALTI_FINAL_FAILURES, khaltiInitiate, khaltiLookup } from './gateways/khalti';
import { money, round2, toPaisa } from './money';

const MIN_AMOUNT = 10;
const MAX_AMOUNT = 100_000;

export type ReturnOutcome = { paymentId: string | null; status: 'success' | 'failed' | 'pending' };

/**
 * eSewa and Khalti checkouts. The browser redirect only tells us where to look:
 * every payment is confirmed with a server-to-server status call before it counts,
 * and the paid amount must match what we asked for.
 */
@Injectable()
export class OnlinePaymentsService {
  private readonly logger = new Logger(OnlinePaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  private async amountFor(customerId: string, requested?: number) {
    const amount = round2(money(requested ?? (await this.billing.suggestedAmount(customerId))));
    if (amount.lessThan(MIN_AMOUNT)) throw new BadRequestException(`Online payments must be at least NPR ${MIN_AMOUNT}`);
    if (amount.greaterThan(MAX_AMOUNT)) throw new BadRequestException(`Online payments can be at most NPR ${MAX_AMOUNT.toLocaleString()}`);
    return amount;
  }

  // ───────────────────────── eSewa ─────────────────────────

  async startEsewa(customerId: string, requested?: number): Promise<EsewaCheckout> {
    const cfg = env().esewa;
    if (!cfg.enabled) throw new ServiceUnavailableException('eSewa payments are turned off');
    const amount = await this.amountFor(customerId, requested);
    // Alphanumeric and hyphens only, unique per attempt.
    const uuid = `ISP-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const p = await this.billing.createPendingPayment(customerId, amount, 'ESEWA', uuid);
    const api = env().publicApiUrl;
    return {
      paymentId: p.id,
      url: cfg.formUrl,
      fields: buildEsewaForm(cfg, {
        amount: amount.toFixed(2),
        transactionUuid: uuid,
        successUrl: `${api}/api/payments/esewa/return`,
        failureUrl: `${api}/api/payments/esewa/failure?pid=${encodeURIComponent(uuid)}`,
      }),
    };
  }

  /** Confirms an eSewa payment by its transaction_uuid using the status API. */
  private async confirmEsewa(uuid: string): Promise<ReturnOutcome> {
    const p = await this.prisma.payment.findUnique({ where: { gatewayId: uuid } });
    if (!p || p.method !== 'ESEWA') return { paymentId: null, status: 'failed' };
    if (p.status === 'COMPLETED') return { paymentId: p.id, status: 'success' };
    if (p.status !== 'PENDING') return { paymentId: p.id, status: 'failed' };

    const st = await esewaStatus(env().esewa, uuid, p.amount.toFixed(2));
    if (st.status === 'COMPLETE') {
      if (Math.abs(st.totalAmount - p.amount.toNumber()) > 0.001) {
        await this.billing.failPayment(p.id, `Amount mismatch: eSewa reports ${st.totalAmount}, expected ${p.amount.toFixed(2)}`);
        this.logger.error(`eSewa amount mismatch on ${uuid}`);
        return { paymentId: p.id, status: 'failed' };
      }
      await this.billing.completeGatewayPayment(p.id, st.refId, { gateway: 'esewa', status: st.status, refId: st.refId, totalAmount: st.totalAmount });
      return { paymentId: p.id, status: 'success' };
    }
    if (['NOT_FOUND', 'CANCELED', 'FULL_REFUND'].includes(st.status)) {
      await this.billing.failPayment(p.id, `eSewa status ${st.status}`);
      return { paymentId: p.id, status: 'failed' };
    }
    return { paymentId: p.id, status: 'pending' }; // PENDING, AMBIGUOUS: check again later
  }

  async handleEsewaReturn(data: string | undefined): Promise<ReturnOutcome> {
    if (!data) return { paymentId: null, status: 'failed' };
    const v = verifyEsewaCallback(env().esewa, data);
    if (!v.ok) {
      this.logger.warn(`Rejected eSewa callback: ${v.reason}`);
      return { paymentId: null, status: 'failed' };
    }
    // The signed callback says COMPLETE, but we still ask eSewa directly before giving service.
    if (parseEsewaAmount(v.body.total_amount) <= 0) return { paymentId: null, status: 'failed' };
    return this.confirmEsewa(v.body.transaction_uuid).catch((e) => {
      this.logger.warn(`eSewa status check failed: ${(e as Error).message}`);
      return this.pendingOutcome(v.body.transaction_uuid);
    });
  }

  /** eSewa sends both failed and still-pending payments to failure_url, so check before deciding. */
  async handleEsewaFailure(uuid: string | undefined): Promise<ReturnOutcome> {
    if (!uuid) return { paymentId: null, status: 'failed' };
    return this.confirmEsewa(uuid).catch(() => this.pendingOutcome(uuid));
  }

  private async pendingOutcome(gatewayId: string): Promise<ReturnOutcome> {
    const p = await this.prisma.payment.findUnique({ where: { gatewayId } });
    return { paymentId: p?.id ?? null, status: p ? 'pending' : 'failed' };
  }

  // ───────────────────────── Khalti ─────────────────────────

  async startKhalti(customerId: string, requested?: number): Promise<KhaltiCheckout> {
    const cfg = env().khalti;
    if (!cfg.enabled) throw new ServiceUnavailableException('Khalti payments are turned off');
    const amount = await this.amountFor(customerId, requested);
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id: customerId } });
    const p = await this.billing.createPendingPayment(customerId, amount, 'KHALTI', null);
    try {
      const init = await khaltiInitiate(cfg, {
        amountPaisa: toPaisa(amount),
        purchaseOrderId: p.id,
        purchaseOrderName: `Internet payment ${c.code}`,
        returnUrl: `${env().publicApiUrl}/api/payments/khalti/return`,
        websiteUrl: env().portalUrl,
        customer: { name: c.fullName, email: c.email ?? undefined, phone: c.phone ?? undefined },
      });
      await this.prisma.payment.update({ where: { id: p.id }, data: { gatewayId: init.pidx } });
      return { paymentId: p.id, paymentUrl: init.paymentUrl };
    } catch (e) {
      await this.billing.failPayment(p.id, (e as Error).message);
      throw new BadRequestException((e as Error).message);
    }
  }

  private async confirmKhalti(pidx: string): Promise<ReturnOutcome> {
    const p = await this.prisma.payment.findUnique({ where: { gatewayId: pidx } });
    if (!p || p.method !== 'KHALTI') return { paymentId: null, status: 'failed' };
    if (p.status === 'COMPLETED') return { paymentId: p.id, status: 'success' };
    if (p.status !== 'PENDING') return { paymentId: p.id, status: 'failed' };

    const st = await khaltiLookup(env().khalti, pidx);
    if (st.status === 'Completed') {
      if (st.totalAmountPaisa !== toPaisa(p.amount)) {
        await this.billing.failPayment(p.id, `Amount mismatch: Khalti reports ${st.totalAmountPaisa} paisa, expected ${toPaisa(p.amount)}`);
        this.logger.error(`Khalti amount mismatch on ${pidx}`);
        return { paymentId: p.id, status: 'failed' };
      }
      await this.billing.completeGatewayPayment(p.id, st.transactionId, { gateway: 'khalti', status: st.status, pidx, transactionId: st.transactionId });
      return { paymentId: p.id, status: 'success' };
    }
    if (KHALTI_FINAL_FAILURES.has(st.status)) {
      await this.billing.failPayment(p.id, `Khalti status ${st.status}`);
      return { paymentId: p.id, status: 'failed' };
    }
    return { paymentId: p.id, status: 'pending' }; // Pending, Initiated: Khalti says hold and re-check
  }

  async handleKhaltiReturn(pidx: string | undefined): Promise<ReturnOutcome> {
    if (!pidx) return { paymentId: null, status: 'failed' };
    return this.confirmKhalti(pidx).catch((e) => {
      this.logger.warn(`Khalti lookup failed: ${(e as Error).message}`);
      return this.pendingOutcome(pidx);
    });
  }

  // ───────────────────────── Reconciliation ─────────────────────────

  /** Re-checks a pending payment on demand (staff "Check again" button). */
  async recheck(paymentId: string): Promise<ReturnOutcome> {
    const p = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!p) throw new NotFoundException('Payment not found');
    if (!p.gatewayId) return { paymentId: p.id, status: p.status === 'COMPLETED' ? 'success' : 'failed' };
    return p.method === 'ESEWA' ? this.confirmEsewa(p.gatewayId) : this.confirmKhalti(p.gatewayId);
  }

  /**
   * Customers sometimes close the browser before returning. Re-check pending online payments
   * from the last 3 days; give up on ones that never reached the gateway after 3 days.
   */
  async reconcile(): Promise<{ checked: number; completed: number; failed: number }> {
    const now = Date.now();
    const pending = await this.prisma.payment.findMany({
      where: { status: 'PENDING', method: { in: ['ESEWA', 'KHALTI'] }, createdAt: { lte: new Date(now - 3 * 60_000) } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    const out = { checked: 0, completed: 0, failed: 0 };
    for (const p of pending) {
      if (!p.gatewayId) {
        await this.billing.failPayment(p.id, 'Never reached the gateway');
        out.failed++;
        continue;
      }
      try {
        out.checked++;
        const r = p.method === 'ESEWA' ? await this.confirmEsewa(p.gatewayId) : await this.confirmKhalti(p.gatewayId);
        if (r.status === 'success') out.completed++;
        else if (r.status === 'failed') out.failed++;
        else if (now - p.createdAt.getTime() > 3 * 86_400_000) {
          await this.billing.failPayment(p.id, 'Still unconfirmed after 3 days; check with the gateway');
          out.failed++;
        }
      } catch (e) {
        this.logger.warn(`Reconcile ${p.id} failed: ${(e as Error).message}`);
      }
    }
    return out;
  }
}
