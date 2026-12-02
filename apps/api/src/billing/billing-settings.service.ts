import { BadRequestException, Injectable } from '@nestjs/common';
import { DEFAULT_BILLING_SETTINGS, type BillingSettings, type GatewayStatus } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

const KEY = 'billing.settings';

@Injectable()
export class BillingSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(): Promise<BillingSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } });
    return { ...DEFAULT_BILLING_SETTINGS, ...((row?.value as Partial<BillingSettings>) ?? {}) };
  }

  async set(actor: AuthUser, raw: Partial<BillingSettings>, ip: string | null): Promise<BillingSettings> {
    // Validated DTOs carry every declared field, unset ones as undefined; drop those so they don't wipe saved values.
    const input = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)) as Partial<BillingSettings>;
    const next = { ...(await this.get()), ...input };
    if (!/^[A-Z]{2,6}$/.test(next.invoicePrefix) || !/^[A-Z]{2,6}$/.test(next.receiptPrefix)) {
      throw new BadRequestException('Prefixes must be 2 to 6 capital letters');
    }
    if (next.invoicePrefix === next.receiptPrefix) throw new BadRequestException('Invoice and receipt prefixes must differ');
    if (!Number.isInteger(next.renewalLeadDays) || next.renewalLeadDays < 0 || next.renewalLeadDays > 30) {
      throw new BadRequestException('Renewal invoices can be created 0 to 30 days before expiry');
    }
    if (!Number.isInteger(next.creditMaxGraceDays) || next.creditMaxGraceDays < 1 || next.creditMaxGraceDays > 30) {
      throw new BadRequestException('Credit grace can be 1 to 30 days');
    }
    if (!Number.isInteger(next.creditGraceDays) || next.creditGraceDays < 1 || next.creditGraceDays > next.creditMaxGraceDays) {
      throw new BadRequestException('The usual credit grace must be between 1 day and the longest grace');
    }
    if (!Number.isInteger(next.invoiceDueDays) || next.invoiceDueDays < 0 || next.invoiceDueDays > 60) {
      throw new BadRequestException('Invoices can fall due 0 to 60 days after issue');
    }
    await this.prisma.setting.upsert({
      where: { key: KEY },
      update: { value: { ...next }, updatedById: actor.id },
      create: { key: KEY, value: { ...next }, updatedById: actor.id },
    });
    await this.audit.log({ actor, action: 'settings.billing', entityType: 'setting', entityId: KEY, meta: { fields: Object.keys(input) }, ip });
    return next;
  }

  gateways(): GatewayStatus {
    const e = env();
    return {
      esewa: { enabled: e.esewa.enabled, mode: e.esewa.mode },
      khalti: { enabled: e.khalti.enabled, mode: e.khalti.mode },
    };
  }
}
