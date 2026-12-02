import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type Wallet, type WalletOwner, type WalletTxnType } from '@prisma/client';
import type { CloseSummary, WalletDto, WalletRequestDto, WalletTxnDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { fmt, money, round2, ZERO, type Money } from './money';

type Tx = Prisma.TransactionClient;
const NPT = 345 * 60_000;
const canAdmin = (u: AuthUser) => Boolean(u.permissions?.includes('billing.admin'));

/**
 * Wallets: the ISP's main float, branch and reseller prepaid floats, and staff cash drawers.
 * Every change goes through apply(), which locks the row, checks the limit and writes the ledger.
 */
@Injectable()
export class WalletsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Changes a balance by `amount` (signed) inside the caller's transaction. Money going out may take the
   * balance down to minus the credit limit, no further, unless `force` (admin corrections, refunds).
   * Reseller wallets also keep the reseller's walletBalance column in step.
   */
  async apply(
    tx: Tx,
    walletId: string,
    amount: Money,
    type: WalletTxnType,
    extra: { note?: string | null; counterpartyId?: string | null; paymentId?: string | null; requestId?: string | null; createdById?: string | null; force?: boolean } = {},
  ) {
    await tx.$queryRaw`SELECT id FROM wallets WHERE id = ${walletId} FOR UPDATE`;
    const w = await tx.wallet.findUniqueOrThrow({ where: { id: walletId } });
    const amt = round2(amount);
    if (!extra.force && w.status !== 'ACTIVE') throw new ConflictException(`${w.name} is suspended`);
    const after = w.balance.plus(amt);
    if (!extra.force && amt.isNegative() && after.lessThan(w.creditLimit.negated())) {
      throw new BadRequestException(`${w.name} has ${fmt(w.balance.plus(w.creditLimit))} available; this needs ${fmt(amt.negated())}.`);
    }
    await tx.wallet.update({ where: { id: w.id }, data: { balance: after } });
    const txn = await tx.walletTxn.create({
      data: { walletId: w.id, type, amount: amt, balanceAfter: after, note: extra.note ?? null, counterpartyId: extra.counterpartyId ?? null, paymentId: extra.paymentId ?? null, requestId: extra.requestId ?? null, createdById: extra.createdById ?? null },
    });
    if (w.ownerType === 'RESELLER') await tx.reseller.update({ where: { id: w.ownerId }, data: { walletBalance: after } });
    return { wallet: { ...w, balance: after }, txn };
  }

  /** The wallet for an owner, created at zero if it doesn't exist yet. */
  async ensure(tx: Tx | PrismaService, ownerType: WalletOwner, ownerId: string): Promise<Wallet> {
    const found = await tx.wallet.findUnique({ where: { ownerType_ownerId: { ownerType, ownerId } } });
    if (found) return found;
    const name = await this.ownerName(ownerType, ownerId);
    const balance = ownerType === 'RESELLER' ? ((await tx.reseller.findUnique({ where: { id: ownerId } }))?.walletBalance ?? ZERO) : ZERO;
    return tx.wallet.create({ data: { ownerType, ownerId, name, balance } });
  }

  private async ownerName(ownerType: WalletOwner, ownerId: string): Promise<string> {
    if (ownerType === 'ISP') return 'ISP main wallet';
    if (ownerType === 'BRANCH') return `Branch: ${(await this.prisma.branch.findUnique({ where: { id: ownerId } }))?.name ?? '?'}`;
    if (ownerType === 'RESELLER') return (await this.prisma.reseller.findUnique({ where: { id: ownerId } }))?.name ?? 'Reseller';
    return `${(await this.prisma.staff.findUnique({ where: { id: ownerId } }))?.name ?? 'Staff'} (staff)`;
  }

  private async toDto(w: Wallet, pending = 0): Promise<WalletDto> {
    const available = w.balance.plus(w.creditLimit);
    return {
      id: w.id,
      ownerType: w.ownerType,
      ownerId: w.ownerId,
      name: w.name,
      kind: w.ownerType === 'STAFF' ? 'cash' : 'float',
      status: w.status,
      balance: fmt(w.balance),
      creditLimit: fmt(w.creditLimit),
      available: fmt(available),
      lowBalanceAlert: w.lowBalanceAlert ? fmt(w.lowBalanceAlert) : null,
      low: Boolean(w.lowBalanceAlert && w.balance.lessThan(w.lowBalanceAlert)),
      pendingRequests: pending,
    };
  }

  /** Wallets this person can see: everything for billing admins, else their own reseller or staff wallet. */
  private async visibleIds(u: AuthUser): Promise<string[] | null> {
    if (canAdmin(u)) return null;
    const own = await this.prisma.wallet.findMany({
      where: { OR: [{ ownerType: 'STAFF', ownerId: u.id }, ...(u.resellerId ? [{ ownerType: 'RESELLER' as const, ownerId: u.resellerId }] : [])] },
      select: { id: true },
    });
    return own.map((w) => w.id);
  }

  async list(u: AuthUser) {
    await this.ensure(this.prisma, 'ISP', '');
    const ids = await this.visibleIds(u);
    const rows = await this.prisma.wallet.findMany({ where: ids ? { id: { in: ids } } : {}, orderBy: [{ ownerType: 'asc' }, { name: 'asc' }] });
    const pending = await this.prisma.walletRequest.groupBy({ by: ['walletId'], where: { status: 'PENDING', walletId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
    const items = await Promise.all(rows.map((w) => this.toDto(w, pending.find((p) => p.walletId === w.id)?._count._all ?? 0)));
    const sum = (k: 'balance' | 'available') => fmt(items.reduce((s, x) => s.plus(money(x[k])), ZERO));
    return { items, totals: { balance: sum('balance'), available: sum('available'), wallets: items.length, waiting: await this.prisma.walletRequest.count({ where: { status: 'PENDING', ...(ids ? { walletId: { in: ids } } : {}) } }) } };
  }

  async create(actor: AuthUser, ownerType: WalletOwner, ownerId: string, ip: string | null) {
    if (ownerType === 'ISP') throw new BadRequestException('There is one ISP wallet already');
    const exists = await this.prisma.wallet.findUnique({ where: { ownerType_ownerId: { ownerType, ownerId } } });
    if (exists) throw new ConflictException('That owner already has a wallet');
    const ok =
      ownerType === 'BRANCH' ? await this.prisma.branch.count({ where: { id: ownerId } }) : ownerType === 'RESELLER' ? await this.prisma.reseller.count({ where: { id: ownerId } }) : await this.prisma.staff.count({ where: { id: ownerId } });
    if (!ok) throw new NotFoundException('Owner not found');
    const w = await this.ensure(this.prisma, ownerType, ownerId);
    await this.audit.log({ actor, action: 'wallet.create', entityType: 'wallet', entityId: w.id, meta: { name: w.name }, ip });
    return this.toDto(w);
  }

  async update(actor: AuthUser, id: string, input: { status?: 'ACTIVE' | 'SUSPENDED'; creditLimit?: number; lowBalanceAlert?: number | null }, ip: string | null) {
    const w = await this.prisma.wallet.findUnique({ where: { id } });
    if (!w) throw new NotFoundException('Wallet not found');
    if (input.creditLimit !== undefined && input.creditLimit < 0) throw new BadRequestException('A credit limit can’t be negative');
    const u = await this.prisma.wallet.update({
      where: { id },
      data: {
        ...(input.status ? { status: input.status } : {}),
        ...(input.creditLimit !== undefined ? { creditLimit: round2(money(input.creditLimit)) } : {}),
        ...(input.lowBalanceAlert !== undefined ? { lowBalanceAlert: input.lowBalanceAlert === null ? null : round2(money(input.lowBalanceAlert)) } : {}),
      },
    });
    await this.audit.log({ actor, action: 'wallet.update', entityType: 'wallet', entityId: id, meta: { name: w.name, ...input }, ip });
    return this.toDto(u);
  }

  async transfer(actor: AuthUser, input: { fromId: string; toId: string; amount: number; note?: string | null }, ip: string | null) {
    if (input.fromId === input.toId) throw new BadRequestException('Pick two different wallets');
    const amt = round2(money(input.amount));
    if (amt.lessThanOrEqualTo(0)) throw new BadRequestException('Enter an amount above zero');
    await this.prisma.$transaction(async (tx) => {
      // Lock in a fixed order so two opposite transfers can't deadlock.
      const [a, b] = [input.fromId, input.toId].sort();
      await tx.$queryRaw`SELECT id FROM wallets WHERE id IN (${a}, ${b}) ORDER BY id FOR UPDATE`;
      const to = await tx.wallet.findUnique({ where: { id: input.toId } });
      if (!to) throw new NotFoundException('Wallet not found');
      const out = await this.apply(tx, input.fromId, amt.negated(), 'TRANSFER_OUT', { note: input.note, counterpartyId: input.toId, createdById: actor.id });
      await this.apply(tx, input.toId, amt, 'TRANSFER_IN', { note: input.note, counterpartyId: input.fromId, createdById: actor.id });
      if (to.ownerType === 'RESELLER') {
        const after = (await tx.wallet.findUniqueOrThrow({ where: { id: to.id } })).balance;
        await tx.resellerTransaction.create({ data: { resellerId: to.ownerId, type: 'TOPUP', amount: amt, balanceAfter: after, note: `Transfer from ${out.wallet.name}${input.note ? ` · ${input.note}` : ''}`, createdById: actor.id } });
      }
    });
    await this.audit.log({ actor, action: 'wallet.transfer', entityType: 'wallet', entityId: input.toId, meta: { from: input.fromId, amount: fmt(amt), note: input.note ?? null }, ip });
    return { ok: true };
  }

  /** Money in or out that isn't a transfer (cash added to the ISP float, corrections). */
  async adjust(actor: AuthUser, id: string, amount: number, note: string, ip: string | null) {
    const amt = round2(money(amount));
    if (amt.isZero()) throw new BadRequestException('Enter an amount');
    if (!note.trim()) throw new BadRequestException('Say why');
    await this.prisma.$transaction(async (tx) => {
      const { wallet } = await this.apply(tx, id, amt, amt.isPositive() ? 'TOPUP' : 'ADJUSTMENT', { note, createdById: actor.id, force: true });
      if (wallet.ownerType === 'RESELLER') await tx.resellerTransaction.create({ data: { resellerId: wallet.ownerId, type: amt.isPositive() ? 'TOPUP' : 'ADJUSTMENT', amount: amt, balanceAfter: wallet.balance, note, createdById: actor.id } });
    });
    await this.audit.log({ actor, action: 'wallet.adjust', entityType: 'wallet', entityId: id, meta: { amount: fmt(amt), note }, ip });
  }

  async ledger(u: AuthUser, q: { walletId?: string; type?: string; from?: string; to?: string; page: number; pageSize: number }) {
    const ids = await this.visibleIds(u);
    if (q.walletId && ids && !ids.includes(q.walletId)) throw new ForbiddenException('Not your wallet');
    const where: Prisma.WalletTxnWhereInput = {
      ...(q.walletId ? { walletId: q.walletId } : ids ? { walletId: { in: ids } } : {}),
      ...(q.type ? { type: q.type as WalletTxnType } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(Date.parse(`${q.from}T00:00:00Z`) - NPT) } : {}), ...(q.to ? { lt: new Date(Date.parse(`${q.to}T00:00:00Z`) + 86_400_000 - NPT) } : {}) } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.walletTxn.findMany({ where, include: { wallet: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.walletTxn.count({ where }),
    ]);
    const others = new Map((await this.prisma.wallet.findMany({ where: { id: { in: rows.map((r) => r.counterpartyId).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } })).map((w) => [w.id, w.name]));
    const staff = new Map((await this.prisma.staff.findMany({ where: { id: { in: rows.map((r) => r.createdById).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const items: WalletTxnDto[] = rows.map((r) => ({
      id: r.id,
      walletId: r.walletId,
      walletName: r.wallet.name,
      type: r.type,
      amount: fmt(r.amount),
      balanceAfter: fmt(r.balanceAfter),
      counterpartyName: r.counterpartyId ? (others.get(r.counterpartyId) ?? null) : null,
      note: r.note,
      byName: r.createdById ? (staff.get(r.createdById) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
    }));
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  // ───────────────────────── Requests and daily close ─────────────────────────

  private async ownWallet(u: AuthUser): Promise<Wallet | null> {
    if (u.resellerId) return this.prisma.wallet.findUnique({ where: { ownerType_ownerId: { ownerType: 'RESELLER', ownerId: u.resellerId } } });
    return this.prisma.wallet.findUnique({ where: { ownerType_ownerId: { ownerType: 'STAFF', ownerId: u.id } } });
  }

  async closeSummary(u: AuthUser): Promise<CloseSummary> {
    const w = await this.prisma.wallet.findUnique({ where: { ownerType_ownerId: { ownerType: 'STAFF', ownerId: u.id } } });
    const start = new Date(Math.floor((Date.now() + NPT) / 86_400_000) * 86_400_000 - NPT);
    const today = await this.prisma.payment.aggregate({ where: { receivedById: u.id, method: 'CASH', status: 'COMPLETED', completedAt: { gte: start } }, _sum: { amount: true }, _count: { _all: true } });
    const last = w ? await this.prisma.walletRequest.findFirst({ where: { walletId: w.id, kind: 'DAILY_CLOSE' }, orderBy: { createdAt: 'desc' } }) : null;
    return {
      walletId: w?.id ?? null,
      expected: fmt(w?.balance ?? ZERO),
      cashToday: fmt(today._sum.amount ?? ZERO),
      paymentsToday: today._count._all,
      lastClose: last ? { at: last.createdAt.toISOString(), counted: fmt(last.amount), expected: fmt(last.expected ?? ZERO), status: last.status } : null,
      pending: last?.status === 'PENDING',
    };
  }

  async request(u: AuthUser, input: { kind: 'TOPUP' | 'CREDIT_LIMIT' | 'DAILY_CLOSE'; amount: number; note?: string | null }, ip: string | null) {
    const w = input.kind === 'DAILY_CLOSE' ? await this.prisma.wallet.findUnique({ where: { ownerType_ownerId: { ownerType: 'STAFF', ownerId: u.id } } }) : await this.ownWallet(u);
    if (!w) throw new BadRequestException(input.kind === 'DAILY_CLOSE' ? 'You have no cash wallet; ask an admin to create one' : 'You have no wallet');
    const amt = round2(money(input.amount));
    if (amt.isNegative() || (input.kind !== 'DAILY_CLOSE' && amt.isZero())) throw new BadRequestException('Enter an amount');
    if (await this.prisma.walletRequest.count({ where: { walletId: w.id, kind: input.kind, status: 'PENDING' } })) throw new ConflictException('You already have one waiting for approval');
    const r = await this.prisma.walletRequest.create({
      data: { walletId: w.id, kind: input.kind, amount: amt, expected: input.kind === 'DAILY_CLOSE' ? w.balance : null, note: input.note?.trim() || null, createdById: u.id },
    });
    await this.audit.log({ actor: u, action: `wallet.request_${input.kind.toLowerCase()}`, entityType: 'wallet', entityId: w.id, meta: { amount: fmt(amt) }, ip });
    return this.requestDto(r.id);
  }

  private async requestDto(id: string): Promise<WalletRequestDto> {
    return (await this.requests({ id }))[0];
  }

  async requests(filter: { status?: string; id?: string } = {}, u?: AuthUser): Promise<WalletRequestDto[]> {
    const ids = u ? await this.visibleIds(u) : null;
    const rows = await this.prisma.walletRequest.findMany({
      where: { ...(filter.id ? { id: filter.id } : {}), ...(filter.status && filter.status !== 'ALL' ? { status: filter.status as 'PENDING' } : {}), ...(ids ? { walletId: { in: ids } } : {}) },
      include: { wallet: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const names = new Map((await this.prisma.staff.findMany({ where: { id: { in: rows.flatMap((r) => [r.createdById, r.decidedById]).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    return rows.map((r) => ({
      id: r.id,
      walletId: r.walletId,
      walletName: r.wallet.name,
      kind: r.kind,
      amount: fmt(r.amount),
      expected: r.expected ? fmt(r.expected) : null,
      difference: r.kind === 'DAILY_CLOSE' && r.expected ? fmt(r.amount.minus(r.expected)) : null,
      note: r.note,
      status: r.status,
      byName: r.createdById ? (names.get(r.createdById) ?? null) : null,
      decidedByName: r.decidedById ? (names.get(r.decidedById) ?? null) : null,
      decisionNote: r.decisionNote,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
    }));
  }

  /**
   * Approve or reject. A top-up moves money from the ISP wallet; a credit limit is set; a daily close
   * empties the staff cash wallet and puts the counted cash into the ISP wallet (the difference is kept on the request).
   */
  async decide(actor: AuthUser, id: string, approve: boolean, note: string | null, ip: string | null) {
    const r = await this.prisma.walletRequest.findUnique({ where: { id }, include: { wallet: true } });
    if (!r) throw new NotFoundException('Request not found');
    if (r.status !== 'PENDING') throw new ConflictException('Already decided');
    if (r.createdById === actor.id) throw new ForbiddenException("You can't approve your own request");
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.walletRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: actor.id, decidedAt: new Date(), decisionNote: note } });
      if (!claimed.count) throw new ConflictException('Already decided');
      if (!approve) return;
      const isp = await this.ensure(tx, 'ISP', '');
      if (r.kind === 'TOPUP') {
        await this.apply(tx, isp.id, r.amount.negated(), 'TRANSFER_OUT', { counterpartyId: r.walletId, requestId: id, note: `Top-up request for ${r.wallet.name}`, createdById: actor.id });
        const { wallet } = await this.apply(tx, r.walletId, r.amount, 'TRANSFER_IN', { counterpartyId: isp.id, requestId: id, note: r.note, createdById: actor.id });
        if (wallet.ownerType === 'RESELLER') await tx.resellerTransaction.create({ data: { resellerId: wallet.ownerId, type: 'TOPUP', amount: r.amount, balanceAfter: wallet.balance, note: 'Approved top-up request', createdById: actor.id } });
      } else if (r.kind === 'CREDIT_LIMIT') {
        await tx.wallet.update({ where: { id: r.walletId }, data: { creditLimit: r.amount } });
      } else {
        const w = await tx.wallet.findUniqueOrThrow({ where: { id: r.walletId } });
        if (!w.balance.isZero()) await this.apply(tx, w.id, w.balance.negated(), 'DAILY_CLOSE', { requestId: id, note: `Handed over ${fmt(r.amount)} of ${fmt(r.expected ?? w.balance)} expected`, createdById: actor.id, force: true });
        if (r.amount.greaterThan(0)) await this.apply(tx, isp.id, r.amount, 'TRANSFER_IN', { counterpartyId: w.id, requestId: id, note: `Daily close from ${w.name}`, createdById: actor.id, force: true });
      }
    });
    await this.audit.log({ actor, action: approve ? 'wallet.request_approved' : 'wallet.request_rejected', entityType: 'wallet', entityId: r.walletId, meta: { kind: r.kind, amount: fmt(r.amount) }, ip });
    return this.requestDto(id);
  }

  // ───────────────────────── Reports ─────────────────────────

  /** Collections per wallet and, for resellers, what they kept as commission. */
  async report(from: string, to: string) {
    const start = new Date(Date.parse(`${from}T00:00:00Z`) - NPT);
    const end = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000 - NPT);
    const [txns, resellerPays, staffPays] = await Promise.all([
      this.prisma.walletTxn.groupBy({ by: ['walletId', 'type'], where: { createdAt: { gte: start, lt: end } }, _sum: { amount: true }, _count: { _all: true } }),
      this.prisma.payment.groupBy({ by: ['resellerId'], where: { status: 'COMPLETED', completedAt: { gte: start, lt: end }, resellerId: { not: null } }, _sum: { amount: true }, _count: { _all: true } }),
      this.prisma.payment.groupBy({ by: ['receivedById'], where: { status: 'COMPLETED', completedAt: { gte: start, lt: end }, receivedById: { not: null } }, _sum: { amount: true }, _count: { _all: true } }),
    ]);
    const wallets = await this.prisma.wallet.findMany();
    const rows = wallets.map((w) => {
      const sum = (t: WalletTxnType) => txns.filter((x) => x.walletId === w.id && x.type === t).reduce((s, x) => s.plus(x._sum.amount ?? ZERO), ZERO);
      const pays = w.ownerType === 'RESELLER' ? resellerPays.find((p) => p.resellerId === w.ownerId) : w.ownerType === 'STAFF' ? staffPays.find((p) => p.receivedById === w.ownerId) : undefined;
      const collected = pays?._sum.amount ?? ZERO;
      const deducted = sum('COLLECTION').negated();
      return {
        walletId: w.id,
        name: w.name,
        ownerType: w.ownerType,
        payments: pays?._count._all ?? 0,
        collected: fmt(collected),
        walletIn: fmt(sum('TRANSFER_IN').plus(sum('TOPUP'))),
        walletOut: fmt(sum('TRANSFER_OUT').negated()),
        commission: w.ownerType === 'RESELLER' ? fmt(collected.minus(deducted.isNegative() ? ZERO : deducted)) : null,
        closed: fmt(sum('DAILY_CLOSE').negated()),
      };
    });
    return { from, to, rows: rows.filter((r) => r.payments || Number(r.walletIn) || Number(r.walletOut) || Number(r.closed)) };
  }
}
