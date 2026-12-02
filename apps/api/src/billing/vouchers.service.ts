import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { formatVoucherCode, normalizeVoucherCode, VOUCHER_ALPHABET, type VoucherBatchDto, type VoucherDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { BillingService } from './billing.service';
import { fmt, money, round2 } from './money';

function randomCode(): string {
  let s = '';
  for (let i = 0; i < 12; i++) s += VOUCHER_ALPHABET[randomInt(VOUCHER_ALPHABET.length)];
  return s;
}

/** Recharge cards: printed codes worth a fixed amount, redeemed into a customer's credit. */
@Injectable()
export class VouchersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
  ) {}

  async listBatches(): Promise<VoucherBatchDto[]> {
    const batches = await this.prisma.voucherBatch.findMany({ orderBy: { createdAt: 'desc' } });
    const counts = await this.prisma.voucher.groupBy({ by: ['batchId', 'status'], _count: { _all: true } });
    const count = (batchId: string, status: string) => counts.find((c) => c.batchId === batchId && c.status === status)?._count._all ?? 0;
    return batches.map((b) => ({
      id: b.id,
      name: b.name,
      value: fmt(b.value),
      count: b.count,
      used: count(b.id, 'USED'),
      disabled: count(b.id, 'DISABLED'),
      expiresAt: b.expiresAt?.toISOString() ?? null,
      createdAt: b.createdAt.toISOString(),
    }));
  }

  async createBatch(actor: AuthUser, input: { name: string; value: number; count: number; expiresAt?: string | null }, ip: string | null) {
    const value = round2(money(input.value));
    if (value.lessThan(1)) throw new BadRequestException('Card value must be at least NPR 1');
    const batch = await this.prisma.voucherBatch.create({
      data: { name: input.name.trim(), value, count: input.count, expiresAt: input.expiresAt ? new Date(input.expiresAt) : null, createdById: actor.id },
    });
    // Insert in chunks; on the rare duplicate code, retry that chunk with fresh codes.
    let made = 0;
    while (made < input.count) {
      const n = Math.min(500, input.count - made);
      const rows = Array.from({ length: n }, () => ({ code: randomCode(), batchId: batch.id, value }));
      try {
        await this.prisma.voucher.createMany({ data: rows });
        made += n;
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    await this.audit.log({ actor, action: 'voucher.batch_create', entityType: 'voucher_batch', entityId: batch.id, meta: { count: input.count, value: value.toFixed(2) }, ip });
    return batch;
  }

  async listCodes(actor: AuthUser, batchId: string, ip: string | null): Promise<VoucherDto[]> {
    const vouchers = await this.prisma.voucher.findMany({ where: { batchId }, orderBy: { id: 'asc' } });
    if (!vouchers.length && !(await this.prisma.voucherBatch.findUnique({ where: { id: batchId } }))) throw new NotFoundException('Batch not found');
    // Card codes are as good as cash, so record who looked at them.
    await this.audit.log({ actor, action: 'voucher.codes_viewed', entityType: 'voucher_batch', entityId: batchId, ip });
    return vouchers.map((v) => ({
      code: formatVoucherCode(v.code),
      value: fmt(v.value),
      status: v.status,
      usedByCustomerId: v.usedByCustomerId,
      usedAt: v.usedAt?.toISOString() ?? null,
    }));
  }

  async disable(actor: AuthUser, rawCode: string, ip: string | null) {
    const code = normalizeVoucherCode(rawCode);
    if (!code) throw new BadRequestException('That isn’t a valid card code');
    const { count } = await this.prisma.voucher.updateMany({ where: { code, status: 'UNUSED' }, data: { status: 'DISABLED' } });
    if (!count) throw new ConflictException('No unused card with that code');
    await this.audit.log({ actor, action: 'voucher.disable', entityType: 'voucher', entityId: code, ip });
  }

  /**
   * Redeems a card into the customer's credit (which may renew them straight away).
   * The card is claimed with a conditional update so it can only ever be used once.
   */
  async redeem(actorLabel: { kind: 'staff' | 'customer'; id: string; label: string }, customerId: string, rawCode: string, ip: string | null) {
    const code = normalizeVoucherCode(rawCode);
    const fail = async (reason: string) => {
      await this.audit.log({ actor: actorLabel, action: 'voucher.redeem_failed', entityType: 'customer', entityId: customerId, meta: { reason }, ip });
      return new BadRequestException('That card code isn’t valid or has already been used');
    };
    if (!code) throw await fail('malformed');
    const v = await this.prisma.voucher.findUnique({ where: { code }, include: { batch: true } });
    if (!v || v.status !== 'UNUSED') throw await fail(v ? v.status.toLowerCase() : 'unknown');
    if (v.batch.expiresAt && v.batch.expiresAt < new Date()) throw await fail('expired');

    const { paymentId, settled } = await this.billing.creditCustomer(
      customerId,
      { amount: v.value, method: 'VOUCHER', reference: formatVoucherCode(code), receivedById: actorLabel.kind === 'staff' ? actorLabel.id : null },
      async (tx, pid) => {
        const claimed = await tx.voucher.updateMany({
          where: { id: v.id, status: 'UNUSED' },
          data: { status: 'USED', usedAt: new Date(), usedByCustomerId: customerId, paymentId: pid },
        });
        if (!claimed.count) throw new BadRequestException('That card code isn’t valid or has already been used');
      },
    );
    await this.audit.log({ actor: actorLabel, action: 'voucher.redeem', entityType: 'customer', entityId: customerId, meta: { value: v.value.toFixed(2), paymentId }, ip });
    return { paymentId, value: fmt(v.value), renewedUntil: settled.renewedUntil?.toISOString() ?? null };
  }
}
