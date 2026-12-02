import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma, type Customer, type Plan } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsIP, IsISO8601, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import bcrypt from 'bcryptjs';
import {
  isValidMac,
  ENDING_SOON_DAYS,
  type CustomerDetail,
  type CustomerListItem,
  type CustomerTab,
  type CustomerTabCounts,
  type DailyUsage,
  type Paginated,
  type SessionActionResult,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { TelegramHub } from '../telegram/telegram.module';
import { customerLine, itemLine } from '../operations/equipment-records';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import { TokenService } from '../auth/token.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { assertCustomerInScope, customerScope, isReseller } from '../billing/scope';
import { IpPoolsService } from './ip-pools';
import { toPlanDto, toSessionDto } from './mappers';
import { currentRateLimit, hasAccess, RadiusSyncService } from './radius-sync.service';
import { logMoneyChange } from '../billing/money-changes';
import { assertPlanAvailable } from './plan-access';
import { SessionControlService } from './session-control.service';
import { NotificationsService } from '../notifications/notifications.service';

const USERNAME = /^[A-Za-z0-9._@-]{3,64}$/;
const USERNAME_MSG = 'Use 3 to 64 letters, numbers, dots, dashes, underscores or @';
const PPPOE_PASSWORD = /^[\x21-\x7e]{6,64}$/;
const PPPOE_PASSWORD_MSG = 'Use 6 to 64 characters with no spaces';

// ───────────────────────── DTOs ─────────────────────────

export class ListCustomersDto {
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'EXPIRED', 'TERMINATED']) status?: Customer['status'];
  @IsOptional() @IsString() planId?: string;
  @IsOptional() @IsIn(['1']) online?: string;
  @IsOptional() @IsString() resellerId?: string;
  /** A branch id, or "none" */
  @IsOptional() @IsString() branchId?: string;
  /** Customers page tabs: online, offline, ending soon, expired, suspended */
  @IsOptional() @IsIn(['all', 'online', 'offline', 'ending', 'expired', 'suspended', 'unpaid']) tab?: CustomerTab;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 25;
}

class CustomerFieldsDto {
  @IsOptional() @IsString() @MaxLength(20) phone?: string | null;
  @IsOptional() @IsEmail() @MaxLength(191) email?: string | null;
  @IsOptional() @IsString() @MaxLength(255) address?: string | null;
  @IsOptional() @IsIP('4') staticIp?: string | null;
  @IsOptional() @IsString() macAddress?: string | null;
  /** House location for the fibre map (decimal degrees) */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(-90) @Max(90) lat?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(-180) @Max(180) lng?: number | null;
  /** Splitter / distribution box and its port */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(30) fiberNodeId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(128) fiberPort?: number | null;
  @IsOptional() @IsISO8601() expiresAt?: string | null;
  /** Why the expiry date is being changed by hand (required when it changes; super admin only) */
  @IsOptional() @IsString() @MaxLength(300) expiryReason?: string;
  @IsOptional() @IsString() @MaxLength(5000) notes?: string | null;
  @IsOptional() @IsBoolean() portalEnabled?: boolean;
  /** Admins only; reseller logins always create customers under their own reseller. */
  @IsOptional() @IsString() resellerId?: string | null;
  /** Defaults to the creating staff member's branch */
  @IsOptional() @IsString() branchId?: string | null;
}

export class CreateCustomerDto extends CustomerFieldsDto {
  @IsString() @Length(2, 120) fullName: string;
  @Matches(USERNAME, { message: USERNAME_MSG }) pppoeUsername: string;
  @Matches(PPPOE_PASSWORD, { message: PPPOE_PASSWORD_MSG }) pppoePassword: string;
  @IsString() planId: string;
  @IsOptional() @IsString() @Length(8, 200, { message: 'Use at least 8 characters for the portal password' }) portalPassword?: string;
}

export class UpdateCustomerDto extends CustomerFieldsDto {
  @IsOptional() @IsString() @Length(2, 120) fullName?: string;
  @IsOptional() @Matches(USERNAME, { message: USERNAME_MSG }) pppoeUsername?: string;
  @IsOptional() @IsString() planId?: string;
  /** EXPIRED is set by the system when the expiry date passes. */
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'TERMINATED']) status?: 'ACTIVE' | 'SUSPENDED' | 'TERMINATED';
}

export class MovePlanDto {
  @IsString() fromPlanId: string;
  @IsString() toPlanId: string;
  /** Only these customers; omit to move everyone on fromPlanId that you can see */
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @IsString({ each: true }) customerIds?: string[];
}

export class PppoePasswordDto {
  @Matches(PPPOE_PASSWORD, { message: PPPOE_PASSWORD_MSG }) password: string;
}

export class PortalPasswordDto {
  @IsOptional() @IsString() @Length(8, 200, { message: 'Use at least 8 characters' }) password?: string | null;
}

export class UsageQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(366) days = 30;
}

// ───────────────────────── Service ─────────────────────────

type CustomerWithPlan = Customer & { plan: Plan | null };

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly radius: RadiusSyncService,
    private readonly sessions: SessionControlService,
    private readonly pools: IpPoolsService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly notify: NotificationsService,
    private readonly hub: TelegramHub,
  ) {}

  private async onlineSet(usernames: string[]): Promise<Set<string>> {
    if (!usernames.length) return new Set();
    const rows = await this.prisma.radAcct.findMany({
      where: { acctstoptime: null, username: { in: usernames } },
      select: { username: true },
      distinct: ['username'],
    });
    return new Set(rows.map((r) => r.username));
  }

  private toListItem(c: CustomerWithPlan, online: boolean, names: { branches?: Map<string, string>; resellers?: Map<string, string> } = {}): CustomerListItem {
    return {
      id: c.id,
      code: c.code,
      fullName: c.fullName,
      phone: c.phone,
      pppoeUsername: c.pppoeUsername,
      status: c.status,
      planId: c.planId,
      planName: c.plan?.name ?? null,
      expiresAt: c.expiresAt?.toISOString() ?? null,
      staticIp: c.staticIp,
      fupActive: c.fupActive,
      online,
      branchId: c.branchId,
      branchName: c.branchId ? (names.branches?.get(c.branchId) ?? null) : null,
      resellerId: c.resellerId,
      resellerName: c.resellerId ? (names.resellers?.get(c.resellerId) ?? null) : null,
    };
  }

  /** Branch and reseller names for a page of customers. */
  async ownerNames(rows: { branchId: string | null; resellerId: string | null }[]) {
    const bIds = [...new Set(rows.map((r) => r.branchId).filter((x): x is string => Boolean(x)))];
    const rIds = [...new Set(rows.map((r) => r.resellerId).filter((x): x is string => Boolean(x)))];
    const [branches, resellers] = await Promise.all([
      bIds.length ? this.prisma.branch.findMany({ where: { id: { in: bIds } }, select: { id: true, name: true } }) : [],
      rIds.length ? this.prisma.reseller.findMany({ where: { id: { in: rIds } }, select: { id: true, name: true } }) : [],
    ]);
    return { branches: new Map(branches.map((b) => [b.id, b.name])), resellers: new Map(resellers.map((r) => [r.id, r.name])) };
  }

  private async onlineUsernames(): Promise<string[]> {
    const rows = await this.prisma.radAcct.findMany({ where: { acctstoptime: null }, select: { username: true }, distinct: ['username'] });
    return rows.map((r) => r.username);
  }

  /** Extra conditions for one of the Customers page tabs. */
  private tabWhere(tab: CustomerTab | undefined, online: string[]): Prisma.CustomerWhereInput {
    const now = new Date();
    switch (tab) {
      case 'online':
        return { pppoeUsername: { in: online } };
      case 'offline':
        return { status: 'ACTIVE', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], pppoeUsername: { notIn: online } };
      case 'ending':
        return { status: 'ACTIVE', expiresAt: { gt: now, lte: new Date(now.getTime() + ENDING_SOON_DAYS * 86_400_000) } };
      case 'expired':
        return { OR: [{ status: 'EXPIRED' }, { status: 'ACTIVE', expiresAt: { lte: now } }] };
      case 'suspended':
        return { status: 'SUSPENDED' };
      case 'unpaid':
        return { invoices: { some: { status: { in: ['UNPAID', 'PARTIAL'] } } } };
      default:
        return {};
    }
  }

  /** The filters shared by the list, the tab counts and the export (everything except the tab). */
  baseWhere(actor: AuthUser, q: Pick<ListCustomersDto, 'q' | 'status' | 'planId' | 'resellerId' | 'branchId'>): Prisma.CustomerWhereInput {
    const term = q.q?.trim();
    return {
      ...customerScope(actor),
      ...(q.resellerId && !isReseller(actor) ? { resellerId: q.resellerId === 'none' ? null : q.resellerId } : {}),
      ...(q.branchId ? { branchId: q.branchId === 'none' ? null : q.branchId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.planId ? { planId: q.planId } : {}),
      ...(term
        ? {
            OR: [
              { fullName: { contains: term } },
              { pppoeUsername: { contains: term } },
              { phone: { contains: term } },
              { code: { contains: term } },
              { email: { contains: term } },
              { macAddress: { contains: term.toUpperCase().replace(/-/g, ':') } },
              { staticIp: { startsWith: term } },
            ],
          }
        : {}),
    };
  }

  /** Full where clause for a list/export request, including the tab and the old "online" switch. */
  async listWhere(actor: AuthUser, q: ListCustomersDto): Promise<Prisma.CustomerWhereInput> {
    const tab = q.tab ?? (q.online ? 'online' : 'all');
    const online = tab === 'online' || tab === 'offline' ? await this.onlineUsernames() : [];
    return { AND: [this.baseWhere(actor, q), this.tabWhere(tab, online)] };
  }

  async tabCounts(actor: AuthUser, q: ListCustomersDto): Promise<CustomerTabCounts> {
    const base = this.baseWhere(actor, q);
    const online = await this.onlineUsernames();
    const tabs: CustomerTab[] = ['all', 'online', 'offline', 'ending', 'expired', 'suspended', 'unpaid'];
    const counts = await this.prisma.$transaction(tabs.map((t) => this.prisma.customer.count({ where: { AND: [base, this.tabWhere(t, online)] } })));
    return Object.fromEntries(tabs.map((t, i) => [t, counts[i]])) as CustomerTabCounts;
  }

  async list(actor: AuthUser, q: ListCustomersDto): Promise<Paginated<CustomerListItem>> {
    const where = await this.listWhere(actor, q);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.customer.findMany({
        where,
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.customer.count({ where }),
    ]);
    const [online, names] = await Promise.all([this.onlineSet(rows.map((r) => r.pppoeUsername)), this.ownerNames(rows)]);
    return { items: rows.map((r) => this.toListItem(r, online.has(r.pppoeUsername), names)), total, page: q.page, pageSize: q.pageSize };
  }

  /** Loads a customer, refusing ones outside a reseller login's own customers. */
  private async find(id: string, actor?: AuthUser): Promise<CustomerWithPlan> {
    const c = await this.prisma.customer.findUnique({ where: { id }, include: { plan: true } });
    if (!c) throw new NotFoundException('Customer not found');
    if (actor) assertCustomerInScope(actor, c);
    return c;
  }

  /** Start of the current usage cycle. */
  cycleStart(c: CustomerWithPlan): Date {
    if (c.cycleStartedAt) return c.cycleStartedAt;
    if (c.expiresAt && c.plan) return new Date(c.expiresAt.getTime() - c.plan.validityDays * 86_400_000);
    return c.createdAt;
  }

  /**
   * Bytes used since `since`: sessions that started in the cycle, plus sessions still open.
   * A session that began before the cycle and is still running is counted whole (slight over-count).
   */
  async usageSince(username: string, since: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ total: bigint | null }[]>`
      SELECT SUM(COALESCE(acctinputoctets, 0) + COALESCE(acctoutputoctets, 0)) AS total
      FROM radacct
      WHERE username = ${username} AND (acctstarttime >= ${since} OR acctstoptime IS NULL)`;
    return Number(rows[0]?.total ?? 0);
  }

  async get(id: string, actor?: AuthUser): Promise<CustomerDetail> {
    const c = await this.find(id, actor);
    const reseller = c.resellerId ? await this.prisma.reseller.findUnique({ where: { id: c.resellerId }, select: { name: true } }) : null;
    const branch = c.branchId ? await this.prisma.branch.findUnique({ where: { id: c.branchId }, select: { name: true } }) : null;
    const [open, planFull, usage] = await Promise.all([
      this.sessions.openSessions(c.pppoeUsername),
      c.planId
        ? this.prisma.plan.findUnique({ where: { id: c.planId }, include: { ipPool: true, _count: { select: { customers: true } } } })
        : null,
      this.usageSince(c.pppoeUsername, this.cycleStart(c)),
    ]);
    const routers = await this.prisma.router.findMany({
      where: { nasIp: { in: [...new Set(open.map((s) => s.nasipaddress))] } },
      select: { id: true, name: true, nasIp: true },
    });
    const byIp = new Map(routers.map((r) => [r.nasIp, r]));
    return {
      ...this.toListItem(c, open.length > 0),
      email: c.email,
      address: c.address,
      macAddress: c.macAddress,
      lat: c.lat,
      lng: c.lng,
      fiberNodeId: c.fiberNodeId,
      fiberPort: c.fiberPort,
      notes: c.notes,
      portalEnabled: c.portalEnabled,
      hasPortalPassword: Boolean(c.portalPasswordHash),
      cycleStartedAt: this.cycleStart(c).toISOString(),
      cycleUsageBytes: usage,
      dataLimitBytes: c.plan?.dataLimitMb ? c.plan.dataLimitMb * 1_000_000 : null,
      plan: planFull ? toPlanDto(planFull) : null,
      sessions: open.map((s) => toSessionDto(s, { id: c.id, fullName: c.fullName }, byIp.get(s.nasipaddress))),
      hasAccess: hasAccess(c),
      resellerId: c.resellerId,
      resellerName: reseller?.name ?? null,
      branchId: c.branchId,
      branchName: branch?.name ?? null,
      creditBalance: c.creditBalance.toFixed(2),
      createdAt: c.createdAt.toISOString(),
    };
  }

  private normalizeMac(mac: string | null | undefined): string | null | undefined {
    if (mac === undefined || mac === null || mac === '') return mac === '' ? null : mac;
    const m = mac.trim().replace(/-/g, ':').toUpperCase();
    if (!isValidMac(m)) throw new BadRequestException('Enter the MAC address like AA:BB:CC:DD:EE:FF');
    return m;
  }

  private async nextCode(tx: Prisma.TransactionClient): Promise<string> {
    const last = await tx.customer.findFirst({ where: { code: { startsWith: 'C' } }, orderBy: { code: 'desc' }, select: { code: true } });
    const n = last ? Number(last.code.slice(1)) + 1 : 1;
    return `C${String(Number.isFinite(n) ? n : Date.now()).padStart(6, '0')}`;
  }

  private uniqueError(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const target = String((e.meta as { target?: unknown } | undefined)?.target ?? '');
      if (target.includes('pppoe')) throw new ConflictException('That PPPoE username is taken');
      if (target.includes('static')) throw new ConflictException('That static IP is already assigned to another customer');
      throw new ConflictException('That value is already in use');
    }
    throw e;
  }

  private async checkBranch(id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    const b = await this.prisma.branch.findUnique({ where: { id } });
    if (!b || !b.isActive) throw new BadRequestException('Choose an active branch');
    return b.id;
  }

  private async checkReseller(id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    const r = await this.prisma.reseller.findUnique({ where: { id } });
    if (!r || !r.isActive) throw new BadRequestException('Choose an active reseller');
    return r.id;
  }

  async create(actor: AuthUser, dto: CreateCustomerDto, ip: string | null): Promise<CustomerDetail> {
    return this.get(await this.createRecord(actor, dto, ip), actor);
  }

  /**
   * Creates the customer and its RADIUS rows; returns the new id. `status` is for imports (e.g. SUSPENDED);
   * a past expiry date always makes the line EXPIRED.
   */
  /** Expiry dates set by hand (corrections, free days, migration) are a super-admin decision; payments renew through Billing. */
  assertCanSetExpiry(actor: AuthUser) {
    if (actor.role !== 'SUPER_ADMIN') throw new ForbiddenException('Only a super admin can change an expiry date by hand. To renew, record the payment in Billing.');
  }

  /** Map location and splitter port: both coordinates or neither, and a free port on a real box. */
  private async placement(db: Pick<PrismaService, 'fiberNode' | 'fiberNode' | 'customer'> | Prisma.TransactionClient, dto: { lat?: number | null; lng?: number | null; fiberNodeId?: string | null; fiberPort?: number | null }, customerId: string | null) {
    const out: { lat?: number | null; lng?: number | null; fiberNodeId?: string | null; fiberPort?: number | null } = {};
    if (dto.lat !== undefined || dto.lng !== undefined) {
      if ((dto.lat == null) !== (dto.lng == null)) throw new BadRequestException('Give both latitude and longitude, or neither');
      out.lat = dto.lat ?? null;
      out.lng = dto.lng ?? null;
    }
    if (dto.fiberNodeId !== undefined || dto.fiberPort !== undefined) {
      const nodeId = dto.fiberNodeId ?? null;
      const port = nodeId ? (dto.fiberPort ?? null) : null;
      if (nodeId) {
        const node = await db.fiberNode.findUnique({ where: { id: nodeId } });
        if (!node) throw new BadRequestException('That splitter / box is not on the fibre map');
        if (port !== null) {
          if (!node.ratio || port > node.ratio) throw new BadRequestException(`${node.name} has ports 1 to ${node.ratio ?? 0}`);
          const [cust, kid] = await Promise.all([
            db.customer.findFirst({ where: { fiberNodeId: nodeId, fiberPort: port, ...(customerId ? { id: { not: customerId } } : {}) }, select: { code: true } }),
            db.fiberNode.findFirst({ where: { parentId: nodeId, parentPort: port }, select: { name: true } }),
          ]);
          if (cust || kid) throw new BadRequestException(`Port ${port} on ${node.name} is already used by ${cust?.code ?? kid?.name}`);
        }
      }
      out.fiberNodeId = nodeId;
      out.fiberPort = port;
    }
    return out;
  }

  async createRecord(actor: AuthUser, dto: CreateCustomerDto, ip: string | null, opts: { status?: 'ACTIVE' | 'SUSPENDED'; source?: string } = {}): Promise<string> {
    const plan = await this.prisma.plan.findUnique({ where: { id: dto.planId } });
    if (!plan || !plan.isActive) throw new BadRequestException('Choose an active plan');
    if (dto.staticIp) await this.pools.assertStaticIpAllowed(dto.staticIp);
    const resellerId = isReseller(actor) ? actor.resellerId! : await this.checkReseller(dto.resellerId);
    await assertPlanAvailable(this.prisma, actor, plan);
    // Branch staff always add customers to their own branch.
    const branchId = actor.branchId
      ? actor.branchId
      : dto.branchId !== undefined
        ? await this.checkBranch(dto.branchId)
        : ((await this.prisma.staff.findUnique({ where: { id: actor.id }, select: { branchId: true } }))?.branchId ?? null);
    const mac = this.normalizeMac(dto.macAddress);
    const now = new Date();
    if (dto.expiresAt) this.assertCanSetExpiry(actor);
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : new Date(now.getTime() + plan.validityDays * 86_400_000);
    const portalHash = dto.portalPassword ? await bcrypt.hash(dto.portalPassword, 12) : null;

    // Retry a few times in case two staff create customers at the same moment and race for a code.
    for (let attempt = 0; ; attempt++) {
      try {
        const id = await this.prisma.$transaction(async (tx) => {
          const c = await tx.customer.create({
            data: {
              code: await this.nextCode(tx),
              fullName: dto.fullName.trim(),
              phone: dto.phone || null,
              email: dto.email || null,
              address: dto.address || null,
              pppoeUsername: dto.pppoeUsername,
              portalPasswordHash: portalHash,
              portalEnabled: dto.portalEnabled ?? true,
              planId: plan.id,
              expiresAt,
              cycleStartedAt: now,
              staticIp: dto.staticIp || null,
              macAddress: mac ?? null,
              ...(await this.placement(tx, dto, null)),
              notes: dto.notes || null,
              resellerId,
              branchId,
              status: expiresAt <= now ? 'EXPIRED' : (opts.status ?? 'ACTIVE'),
            },
          });
          await this.radius.syncCustomer(c.id, { password: dto.pppoePassword }, tx);
          return c.id;
        });
        await this.audit.log({
          actor,
          action: 'customer.create',
          entityType: 'customer',
          entityId: id,
          meta: { username: dto.pppoeUsername, plan: plan.name, ...(opts.source ? { source: opts.source } : {}) },
          ip,
        });
        return id;
      } catch (e) {
        const codeClash =
          e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && String(e.meta?.target ?? '').includes('code');
        if (codeClash && attempt < 4) continue;
        this.uniqueError(e);
      }
    }
  }

  async update(actor: AuthUser, id: string, dto: UpdateCustomerDto, ip: string | null): Promise<CustomerDetail & { actions: SessionActionResult[] }> {
    const before = await this.find(id, actor);
    const data: Prisma.CustomerUncheckedUpdateInput = {};
    if (dto.resellerId !== undefined) {
      if (isReseller(actor)) throw new BadRequestException('Resellers can’t move customers');
      data.resellerId = await this.checkReseller(dto.resellerId);
    }

    if (dto.branchId !== undefined) {
      if (actor.branchId) throw new BadRequestException('Branch staff can’t move customers to another branch');
      data.branchId = await this.checkBranch(dto.branchId);
    }
    if (dto.fullName !== undefined) data.fullName = dto.fullName.trim();
    for (const k of ['phone', 'email', 'address', 'notes'] as const) if (dto[k] !== undefined) data[k] = dto[k] || null;
    if (dto.portalEnabled !== undefined) data.portalEnabled = dto.portalEnabled;
    if (dto.pppoeUsername !== undefined) data.pppoeUsername = dto.pppoeUsername;
    if (dto.macAddress !== undefined) data.macAddress = this.normalizeMac(dto.macAddress) ?? null;
    Object.assign(data, await this.placement(this.prisma, dto, id));
    if (dto.staticIp !== undefined) {
      if (dto.staticIp) await this.pools.assertStaticIpAllowed(dto.staticIp);
      data.staticIp = dto.staticIp || null;
    }

    let plan = before.plan;
    if (dto.planId !== undefined && dto.planId !== before.planId) {
      plan = await this.prisma.plan.findUnique({ where: { id: dto.planId } });
      if (!plan || !plan.isActive) throw new BadRequestException('Choose an active plan');
      await assertPlanAvailable(this.prisma, actor, plan);
      data.planId = plan.id;
      data.fupActive = false; // the FUP job re-checks usage against the new plan's cap
    }

    const newExpiry = dto.expiresAt === undefined ? undefined : dto.expiresAt ? new Date(dto.expiresAt) : null;
    const expiryChanged = newExpiry !== undefined && (newExpiry?.getTime() ?? null) !== (before.expiresAt?.getTime() ?? null);
    const reason = dto.expiryReason?.trim() ?? '';
    if (expiryChanged) {
      this.assertCanSetExpiry(actor);
      if (reason.length < 3) throw new BadRequestException('Write why the expiry date is changing (for example: 3 free days for the outage on 2 Dec)');
      const d = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : 'none');
      const line = `[${new Date().toISOString().slice(0, 10)}] Expiry changed ${d(before.expiresAt)} → ${d(newExpiry!)} by ${actor.label}: ${reason}`;
      const baseNotes = dto.notes !== undefined ? dto.notes || '' : before.notes || '';
      data.notes = `${baseNotes ? `${baseNotes}\n` : ''}${line}`.slice(-5000);
    }
    if (newExpiry !== undefined) data.expiresAt = newExpiry;
    const expiry = newExpiry === undefined ? before.expiresAt : newExpiry;
    const future = !expiry || expiry > new Date();

    // Expired = marked EXPIRED by the job, or past the date but the job hasn't run yet.
    const wasExpired = before.status === 'EXPIRED' || (before.status === 'ACTIVE' && Boolean(before.expiresAt && before.expiresAt <= new Date()));
    let renewal = false;
    if (dto.status !== undefined) {
      if (dto.status === 'ACTIVE' && !future) throw new BadRequestException('Set an expiry date in the future to reactivate this customer');
      data.status = dto.status;
      renewal = dto.status === 'ACTIVE' && wasExpired;
    } else if (wasExpired && newExpiry !== undefined && future) {
      // Moving an expired customer's date forward is a manual renewal.
      data.status = 'ACTIVE';
      renewal = true;
    }
    if (renewal) {
      // A renewal starts a fresh usage cycle at full speed.
      data.cycleStartedAt = new Date();
      data.fupActive = false;
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.customer.update({ where: { id }, data });
        if (newExpiry !== undefined && (newExpiry?.getTime() ?? null) !== (before.expiresAt?.getTime() ?? null)) {
          const d = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : 'none');
          await logMoneyChange(tx, {
            kind: 'EXPIRY_SET',
            amount: 0,
            staffId: actor.id,
            customerId: id,
            resellerId: before.resellerId,
            detail: `Expiry of ${before.pppoeUsername} set by hand from ${d(before.expiresAt)} to ${d(newExpiry)}: ${reason}`.slice(0, 500),
          });
        }
        await this.radius.syncCustomer(id, { previousUsername: before.pppoeUsername }, tx);
      });
    } catch (e) {
      this.uniqueError(e);
    }

    const after = await this.find(id);
    const actions = await this.applyLiveChanges(before, after);
    const fields = Object.keys(data);
    await this.audit.log({ actor, action: 'customer.update', entityType: 'customer', entityId: id, meta: { fields, liveActions: actions.length, ...(expiryChanged ? { expiryFrom: before.expiresAt?.toISOString() ?? null, expiryTo: newExpiry?.toISOString() ?? null, expiryReason: reason } : {}) }, ip });
    // Staff pressing Suspend / Activate tells the customer (if those messages are switched on).
    if (before.status !== after.status) {
      const key = `${id}:${new Date().toISOString().slice(0, 16)}`;
      if (after.status === 'TERMINATED') void this.recoveryAlert(id, actor).catch(() => undefined);
      if (after.status === 'SUSPENDED') void this.notify.toCustomer('SUSPENDED', id, {}, { dedupeKey: `SUS:${key}` }).catch(() => undefined);
      else if (after.status === 'ACTIVE' && (before.status === 'SUSPENDED' || before.status === 'EXPIRED' || before.status === 'TERMINATED'))
        void this.notify.toCustomer('RESTORED', id, {}, { dedupeKey: `RES:${key}` }).catch(() => undefined);
    }
    return { ...(await this.get(id, actor)), actions };
  }

  /** Terminated with our router / wire still at the house: tell the equipment recovery Telegram group. */
  private async recoveryAlert(id: string, actor: AuthUser) {
    const items = await this.prisma.customerEquipment.findMany({ where: { customerId: id, status: 'WITH_CUSTOMER' } });
    if (!items.length) return;
    await this.hub.event('equipment_recovery', `📦 To be collected (customer terminated by ${(await this.prisma.staff.findUnique({ where: { id: actor.id }, select: { name: true } }))?.name ?? actor.label})\n${await customerLine(this.prisma, id)}\n${items.map((i) => `• ${itemLine(i)}`).join('\n')}`);
  }

  /** Moves customers from one plan to another; each move goes through update() so speeds and RADIUS follow. */
  async movePlan(actor: AuthUser, dto: MovePlanDto, ip: string | null) {
    if (dto.fromPlanId === dto.toPlanId) throw new BadRequestException('Pick a different plan to move to');
    const ids = await this.prisma.customer.findMany({
      where: { AND: [customerScope(actor), { planId: dto.fromPlanId }, dto.customerIds ? { id: { in: dto.customerIds } } : {}] },
      select: { id: true },
    });
    let moved = 0;
    const failed: { id: string; message: string }[] = [];
    for (const { id } of ids) {
      try {
        await this.update(actor, id, { planId: dto.toPlanId } as UpdateCustomerDto, ip);
        moved++;
      } catch (e) {
        failed.push({ id, message: (e as Error).message });
        if (failed.length === 1 && moved === 0) break; // the same reason (e.g. plan not available) would fail them all
      }
    }
    await this.audit.log({ actor, action: 'plan.move_customers', entityType: 'plan', entityId: dto.toPlanId, meta: { from: dto.fromPlanId, moved, failed: failed.length }, ip });
    return { moved, failed };
  }

  /** Makes online sessions match the new settings. */
  private async applyLiveChanges(before: CustomerWithPlan, after: CustomerWithPlan): Promise<SessionActionResult[]> {
    const lostAccess = hasAccess(before) && !hasAccess(after);
    const needsReconnect =
      before.pppoeUsername !== after.pppoeUsername || before.staticIp !== after.staticIp || before.macAddress !== after.macAddress;
    if (lostAccess || needsReconnect) return this.sessions.disconnectUser(before.pppoeUsername);

    if (after.plan && hasAccess(after)) {
      const oldRate = before.plan ? currentRateLimit(before.plan, before.fupActive) : null;
      const newRate = currentRateLimit(after.plan, after.fupActive);
      if (oldRate !== newRate) return this.sessions.changeUserRate(after.pppoeUsername, newRate);
    }
    return [];
  }

  async setPppoePassword(actor: AuthUser, id: string, password: string, ip: string | null) {
    const c = await this.find(id, actor);
    await this.radius.syncCustomer(c.id, { password });
    await this.audit.log({ actor, action: 'customer.pppoe_password_set', entityType: 'customer', entityId: id, ip });
  }

  async revealPppoePassword(actor: AuthUser, id: string, ip: string | null): Promise<{ password: string | null }> {
    const c = await this.find(id, actor);
    const password = await this.radius.readPassword(c.pppoeUsername);
    await this.audit.log({ actor, action: 'customer.pppoe_password_viewed', entityType: 'customer', entityId: id, ip });
    return { password };
  }

  async setPortalPassword(actor: AuthUser, id: string, password: string | null | undefined, ip: string | null) {
    await this.find(id, actor);
    await this.prisma.customer.update({
      where: { id },
      data: { portalPasswordHash: password ? await bcrypt.hash(password, 12) : null },
    });
    await this.tokens.revokeAll('customer', id);
    await this.audit.log({ actor, action: password ? 'customer.portal_password_set' : 'customer.portal_password_removed', entityType: 'customer', entityId: id, ip });
  }

  async disconnect(actor: AuthUser, id: string, ip: string | null): Promise<SessionActionResult[]> {
    const c = await this.find(id, actor);
    const results = await this.sessions.disconnectUser(c.pppoeUsername);
    await this.audit.log({
      actor,
      action: 'customer.disconnect',
      entityType: 'customer',
      entityId: id,
      meta: { results: results.map((r) => ({ nas: r.nasIp, method: r.method, ok: r.ok })) },
      ip,
    });
    return results;
  }

  async dailyUsage(id: string, days: number, actor?: AuthUser): Promise<DailyUsage[]> {
    const c = await this.find(id, actor);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<{ day: Date | string; up: bigint | null; down: bigint | null }[]>`
      SELECT DATE(acctstarttime) AS day,
             SUM(COALESCE(acctinputoctets, 0)) AS up,
             SUM(COALESCE(acctoutputoctets, 0)) AS down
      FROM radacct
      WHERE username = ${c.pppoeUsername} AND acctstarttime >= ${since}
      GROUP BY DATE(acctstarttime)
      ORDER BY day`;
    return rows.map((r) => ({
      date: typeof r.day === 'string' ? r.day.slice(0, 10) : r.day.toISOString().slice(0, 10),
      uploadBytes: Number(r.up ?? 0),
      downloadBytes: Number(r.down ?? 0),
    }));
  }
}

// ───────────────────────── Controller ─────────────────────────

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermissions('customers.read')
  list(@CurrentUser() u: AuthUser, @Query() q: ListCustomersDto) {
    return this.customers.list(u, q);
  }

  @Get(':id')
  @RequirePermissions('customers.read')
  get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.customers.get(id, u);
  }

  @Get(':id/usage')
  @RequirePermissions('customers.read')
  usage(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query() q: UsageQueryDto) {
    return this.customers.dailyUsage(id, q.days, u);
  }

  @Post()
  @RequirePermissions('customers.write')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateCustomerDto, @Req() req: Request) {
    return this.customers.create(u, dto, req.ip ?? null);
  }

  @Post('move-plan')
  @HttpCode(200)
  @RequirePermissions('customers.write')
  movePlan(@CurrentUser() u: AuthUser, @Body() dto: MovePlanDto, @Req() req: Request) {
    return this.customers.movePlan(u, dto, req.ip ?? null);
  }

  @Patch(':id')
  @RequirePermissions('customers.write')
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdateCustomerDto, @Req() req: Request) {
    return this.customers.update(u, id, dto, req.ip ?? null);
  }

  @Post(':id/pppoe-password')
  @HttpCode(204)
  @RequirePermissions('customers.write')
  setPppoe(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: PppoePasswordDto, @Req() req: Request) {
    return this.customers.setPppoePassword(u, id, dto.password, req.ip ?? null);
  }

  @Get(':id/pppoe-password')
  @RequirePermissions('customers.write')
  revealPppoe(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.customers.revealPppoePassword(u, id, req.ip ?? null);
  }

  @Post(':id/portal-password')
  @HttpCode(204)
  @RequirePermissions('customers.write')
  setPortal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: PortalPasswordDto, @Req() req: Request) {
    return this.customers.setPortalPassword(u, id, dto.password, req.ip ?? null);
  }

  @Post(':id/disconnect')
  @HttpCode(200)
  @RequirePermissions('network.write')
  disconnect(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.customers.disconnect(u, id, req.ip ?? null);
  }
}
