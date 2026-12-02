import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { env } from '../config/env';
import { BillingService } from './billing.service';
import { OnlinePaymentsService } from './online-payments.service';

@Injectable()
export class BillingJobsService {
  private readonly logger = new Logger(BillingJobsService.name);
  private running = new Set<string>();

  constructor(
    private readonly billing: BillingService,
    private readonly online: OnlinePaymentsService,
  ) {}

  private async once(name: string, fn: () => Promise<void>) {
    if (!env().jobsEnabled || this.running.has(name)) return;
    this.running.add(name);
    try {
      await fn();
    } catch (e) {
      this.logger.error(`Job ${name} failed`, e as Error);
    } finally {
      this.running.delete(name);
    }
  }

  /** Every 30 minutes: renewal invoices for customers expiring soon (paid from credit when possible). */
  @Cron(CronExpression.EVERY_30_MINUTES)
  renewalInvoices() {
    return this.once('renewal-invoices', async () => {
      const n = await this.billing.generateRenewalInvoices();
      if (n) this.logger.log(`Created ${n} renewal invoices`);
    });
  }

  /** Every 2 minutes: confirm online payments whose customers never came back from the gateway. */
  @Cron('0 */2 * * * *')
  reconcileOnline() {
    return this.once('reconcile', async () => {
      const r = await this.online.reconcile();
      if (r.completed || r.failed) this.logger.log(`Online payments: ${r.completed} confirmed, ${r.failed} failed`);
    });
  }

  /** Every minute: start a new usage cycle when a period paid in advance begins. */
  @Cron(CronExpression.EVERY_MINUTE)
  cycles() {
    return this.once('cycles', async () => {
      await this.billing.rollOverCycles();
    });
  }
}
