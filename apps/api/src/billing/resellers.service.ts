import { logMoneyChange } from './money-changes';
import { WalletsService } from './wallets.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type Reseller } from '@prisma/client';
import type { ResellerDto, ResellerTransactionDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { fmt, money, round2 } from './money';

export interface ResellerInput {
  name?: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  commissionPercent?: number;
  isActive?: boolean;
  code?: string | null;
  branchId?: string | null;
}

@Injectable()
export class ResellersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly wallets: WalletsService,
  ) {}

  private readonly include = { _count: { select: { customers: true, staff: true } }, branch: { select: { name: true } } } as const;

  private toDto(r: Reseller & { _count?: { customers: number; staff?: number }; branch?: { name: string } | null }): ResellerDto {
    return {
      id: r.id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      address: r.address,
      commissionPercent: r.commissionPercent.toFixed(2),
      walletBalance: fmt(r.walletBalance),
      isActive: r.isActive,
      customerCount: r._count?.customers ?? 0,
      code: r.code,
      branchId: r.branchId,
      branchName: r.branch?.name ?? null,
      staffCount: r._count?.staff ?? 0,
    };
  }

  async list(): Promise<ResellerDto[]> {
    const rows = await this.prisma.reseller.findMany({ orderBy: { name: 'asc' }, include: this.include });
    return rows.map((r) => this.toDto(r));
  }

  async get(id: string): Promise<ResellerDto> {
    const r = await this.prisma.reseller.findUnique({ where: { id }, include: this.include });
    if (!r) throw new NotFoundException('Reseller not found');
    return this.toDto(r);
  }

  private async branchOf(input: ResellerInput) {
    if (input.branchId === undefined) return undefined;
    if (!input.branchId) return null;
    if (!(await this.prisma.branch.findUnique({ where: { id: input.branchId } }))) throw new BadRequestException('That branch no longer exists');
    return input.branchId;
  }

  private check(input: ResellerInput) {
    if (input.commissionPercent !== undefined && (input.commissionPercent < 0 || input.commissionPercent > 100)) {
      throw new BadRequestException('Commission must be between 0 and 100%');
    }
  }

  async create(actor: AuthUser, input: ResellerInput & { name: string }, ip: string | null) {
    this.check(input);
    try {
      const r = await this.prisma.reseller.create({
        data: {
          name: input.name.trim(),
          phone: input.phone || null,
          email: input.email || null,
          address: input.address || null,
          commissionPercent: money(input.commissionPercent ?? 0),
          isActive: input.isActive ?? true,
          code: input.code ? input.code.toUpperCase() : null,
          branchId: (await this.branchOf(input)) ?? null,
        },
      });
      await this.audit.log({ actor, action: 'reseller.create', entityType: 'reseller', entityId: r.id, meta: { name: r.name }, ip });
      return this.get(r.id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A reseller with that name or code exists');
      throw e;
    }
  }

  async update(actor: AuthUser, id: string, input: ResellerInput, ip: string | null) {
    this.check(input);
    await this.get(id);
    await this.prisma.reseller.update({
      where: { id },
      data: {
        name: input.name?.trim(),
        phone: input.phone === undefined ? undefined : input.phone || null,
        email: input.email === undefined ? undefined : input.email || null,
        address: input.address === undefined ? undefined : input.address || null,
        commissionPercent: input.commissionPercent === undefined ? undefined : money(input.commissionPercent),
        isActive: input.isActive,
        code: input.code === undefined ? undefined : input.code ? input.code.toUpperCase() : null,
        branchId: await this.branchOf(input),
      },
    });
    await this.audit.log({ actor, action: 'reseller.update', entityType: 'reseller', entityId: id, meta: { fields: Object.keys(input) }, ip });
    return this.get(id);
  }

  /** Adds (or with a negative amount, removes) wallet money. */
  async adjustWallet(actor: AuthUser, id: string, input: { amount: number; type: 'TOPUP' | 'ADJUSTMENT'; note?: string | null }, ip: string | null) {
    const amount = round2(money(input.amount));
    if (amount.isZero()) throw new BadRequestException('Enter an amount');
    if (input.type === 'TOPUP' && amount.isNegative()) throw new BadRequestException('A top-up must be positive');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.reseller.findUnique({ where: { id } });
      if (!r) throw new NotFoundException('Reseller not found');
      const w = await this.wallets.ensure(tx, 'RESELLER', id);
      const cur = await tx.wallet.findUniqueOrThrow({ where: { id: w.id } });
      if (cur.balance.plus(amount).isNegative()) throw new BadRequestException(`The wallet only has ${fmt(cur.balance)}`);
      const { wallet } = await this.wallets.apply(tx, w.id, amount, input.type === 'TOPUP' ? 'TOPUP' : 'ADJUSTMENT', { note: input.note || null, createdById: actor.id, force: true });
      await tx.resellerTransaction.create({ data: { resellerId: id, type: input.type, amount, balanceAfter: wallet.balance, note: input.note || null, createdById: actor.id } });
      await logMoneyChange(tx, {
        kind: input.type === 'TOPUP' ? 'WALLET_TOPUP' : 'WALLET_ADJUST',
        amount,
        staffId: actor.id,
        resellerId: id,
        detail: `${input.type === 'TOPUP' ? 'Wallet top-up' : 'Wallet adjustment'} for ${r.name}: ${fmt(amount)}${input.note ? ` · ${input.note}` : ''}`,
      });
    });
    await this.audit.log({ actor, action: `reseller.${input.type.toLowerCase()}`, entityType: 'reseller', entityId: id, meta: { amount: amount.toFixed(2), note: input.note }, ip });
    return this.get(id);
  }

  async transactions(id: string): Promise<ResellerTransactionDto[]> {
    const rows = await this.prisma.resellerTransaction.findMany({ where: { resellerId: id }, orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((t) => ({ id: t.id, type: t.type, amount: fmt(t.amount), balanceAfter: fmt(t.balanceAfter), note: t.note, createdAt: t.createdAt.toISOString() }));
  }
}
