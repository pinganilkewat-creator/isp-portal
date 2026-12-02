import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  Get,
  HttpCode,
  HttpException,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { API_SCOPES, type ApiKeyDto, type ApiScope } from '@isp/shared';
import type { ApiKey, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Public, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { fmt } from '../billing/money';
import { PrismaService } from '../prisma/prisma.service';
import { WebhooksService } from './webhooks.service';

const MAX_KEYS = 20;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const SCOPES = API_SCOPES.map((s) => s.scope) as readonly string[];

/** "10.0.0.5" or "10.0.0.0/24" (IPv4). */
function ipMatches(ip: string, rule: string): boolean {
  const clean = ip.replace(/^::ffff:/, '');
  if (!rule.includes('/')) return clean === rule;
  const [base, bitsRaw] = rule.split('/');
  const bits = Number(bitsRaw);
  if (!isIPv4(clean) || !isIPv4(base) || !(bits >= 0 && bits <= 32)) return false;
  const n = (x: string) => x.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (n(clean) & mask) === (n(base) & mask);
}

function checkIps(list: string[]): string[] {
  for (const r of list) {
    const [base, bits] = r.split('/');
    if (!isIPv4(base) || (bits !== undefined && !(Number(bits) >= 8 && Number(bits) <= 32))) throw new BadRequestException(`Not an IPv4 address or range: ${r}`);
  }
  return [...new Set(list)];
}

// ───────────────────────── Keys ─────────────────────────

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  toDto(k: ApiKey): ApiKeyDto {
    return {
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      scopes: k.scopes as ApiScope[],
      allowedIps: k.allowedIps as string[],
      rateLimitPerMin: k.rateLimitPerMin,
      expiresAt: k.expiresAt?.toISOString() ?? null,
      lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      lastUsedIp: k.lastUsedIp,
      revokedAt: k.revokedAt?.toISOString() ?? null,
      createdAt: k.createdAt.toISOString(),
    };
  }

  async list() {
    return (await this.prisma.apiKey.findMany({ orderBy: { createdAt: 'desc' } })).map((k) => this.toDto(k));
  }

  /** The full key is returned once; only its SHA-256 is stored. */
  async create(actor: AuthUser, input: { name: string; scopes: string[]; allowedIps?: string[]; rateLimitPerMin?: number; expiresAt?: string | null }, ip: string | null) {
    if ((await this.prisma.apiKey.count({ where: { revokedAt: null } })) >= MAX_KEYS) throw new BadRequestException(`Up to ${MAX_KEYS} active keys`);
    const scopes = [...new Set(input.scopes)];
    if (!scopes.length || scopes.some((s) => !SCOPES.includes(s))) throw new BadRequestException('Pick at least one valid scope');
    if (input.expiresAt && new Date(input.expiresAt) <= new Date()) throw new BadRequestException('The expiry date must be in the future');
    const prefix = randomBytes(5).toString('hex');
    const key = `isp_${prefix}_${randomBytes(24).toString('base64url')}`;
    const k = await this.prisma.apiKey.create({
      data: {
        name: input.name.trim(),
        prefix,
        keyHash: sha(key),
        scopes,
        allowedIps: checkIps(input.allowedIps ?? []),
        rateLimitPerMin: input.rateLimitPerMin ?? 60,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        createdById: actor.id,
      },
    });
    await this.audit.log({ actor, action: 'api_key.create', entityType: 'api_key', entityId: k.id, meta: { name: k.name, prefix, scopes }, ip });
    return { key, apiKey: this.toDto(k) };
  }

  async update(actor: AuthUser, id: string, input: { name?: string; allowedIps?: string[]; rateLimitPerMin?: number }, ip: string | null) {
    const k = await this.prisma.apiKey.findUnique({ where: { id } });
    if (!k) throw new NotFoundException('Key not found');
    const u = await this.prisma.apiKey.update({
      where: { id },
      data: { ...(input.name ? { name: input.name.trim() } : {}), ...(input.allowedIps ? { allowedIps: checkIps(input.allowedIps) } : {}), ...(input.rateLimitPerMin ? { rateLimitPerMin: input.rateLimitPerMin } : {}) },
    });
    await this.audit.log({ actor, action: 'api_key.update', entityType: 'api_key', entityId: id, meta: { fields: Object.keys(input) }, ip });
    return this.toDto(u);
  }

  async revoke(actor: AuthUser, id: string, ip: string | null) {
    const k = await this.prisma.apiKey.findUnique({ where: { id } });
    if (!k) throw new NotFoundException('Key not found');
    const u = await this.prisma.apiKey.update({ where: { id }, data: { revokedAt: k.revokedAt ?? new Date() } });
    await this.audit.log({ actor, action: 'api_key.revoke', entityType: 'api_key', entityId: id, meta: { name: k.name, prefix: k.prefix }, ip });
    return this.toDto(u);
  }
}

// ───────────────────────── Public API guard ─────────────────────────

type KeyRequest = Request & { apiKey?: ApiKey; requestId?: string };
const fail = (status: number, code: string, message: string, requestId: string) => new HttpException({ error: { code, message, request_id: requestId } }, status);

/** Checks the Bearer key, its address list, expiry and per-key rate limit. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<KeyRequest>();
    const rid = randomUUID();
    req.requestId = rid;
    const raw = /^Bearer\s+(isp_[A-Za-z0-9_-]+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!raw) throw fail(401, 'invalid_api_key', 'Send the key as Authorization: Bearer <key>', rid);
    const key = await this.prisma.apiKey.findUnique({ where: { keyHash: sha(raw) } });
    if (!key || key.revokedAt) throw fail(401, 'invalid_api_key', 'This key is not valid', rid);
    if (key.expiresAt && key.expiresAt <= new Date()) throw fail(401, 'invalid_api_key', 'This key has expired', rid);
    const ip = req.ip ?? '';
    const allowed = key.allowedIps as string[];
    if (allowed.length && !allowed.some((r) => ipMatches(ip, r))) throw fail(403, 'ip_not_allowed', `Requests from ${ip} are not allowed for this key`, rid);
    const now = Date.now();
    const w = this.windows.get(key.id);
    if (!w || now - w.start >= 60_000) this.windows.set(key.id, { start: now, count: 1 });
    else if (++w.count > key.rateLimitPerMin) {
      const res = ctx.switchToHttp().getResponse();
      res.setHeader('Retry-After', String(Math.ceil((w.start + 60_000 - now) / 1000)));
      throw fail(429, 'rate_limited', `More than ${key.rateLimitPerMin} requests a minute`, rid);
    }
    req.apiKey = key;
    if (!key.lastUsedAt || now - key.lastUsedAt.getTime() > 60_000 || key.lastUsedIp !== ip) {
      void this.prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date(), lastUsedIp: ip } }).catch(() => undefined);
    }
    return true;
  }
}

function need(req: KeyRequest, scope: ApiScope) {
  if (!(req.apiKey!.scopes as string[]).includes(scope)) throw fail(403, 'insufficient_scope', `This key needs the ${scope} scope`, req.requestId!);
}

class ListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 50;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'EXPIRED', 'TERMINATED', 'UNPAID', 'PARTIAL', 'PAID', 'VOID', 'COMPLETED']) status?: string;
  @IsOptional() @IsString() plan_id?: string;
  @IsOptional() @IsString() customer_id?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}

const customerOut = (c: Prisma.CustomerGetPayload<{ include: { plan: true; branch: true; reseller: true } }>) => ({
  id: c.id,
  code: c.code,
  name: c.fullName,
  phone: c.phone,
  email: c.email,
  address: c.address,
  username: c.pppoeUsername,
  status: c.status,
  plan: c.plan ? { id: c.plan.id, name: c.plan.name, code: c.plan.code, price: fmt(c.plan.price), validity_days: c.plan.validityDays } : null,
  expires_at: c.expiresAt?.toISOString() ?? null,
  credit_balance: fmt(c.creditBalance),
  branch: c.branch?.name ?? null,
  reseller: c.reseller?.name ?? null,
  created_at: c.createdAt.toISOString(),
});
const invoiceOut = (i: Prisma.InvoiceGetPayload<{ include: { items: true; customer: { select: { code: true } } } }>) => ({
  id: i.id,
  number: i.number,
  customer_id: i.customerId,
  customer_code: i.customer.code,
  kind: i.kind,
  status: i.status,
  total: fmt(i.total),
  amount_paid: fmt(i.amountPaid),
  due_date: i.dueDate?.toISOString() ?? null,
  issued_at: i.issuedAt.toISOString(),
  paid_at: i.paidAt?.toISOString() ?? null,
  items: i.items.map((x) => ({ description: x.description, quantity: x.quantity, unit_price: fmt(x.unitPrice), amount: fmt(x.amount) })),
});
const range = (q: ListQuery, field: string) => (q.from || q.to ? { [field]: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {});

/** Read-only API for the ISP's own systems. Dates are ISO 8601. */
@Controller('v1')
@Public()
@UseGuards(ApiKeyGuard)
export class PublicApiController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me') me(@Req() req: KeyRequest) {
    const k = req.apiKey!;
    return { key: { name: k.name, prefix: k.prefix, scopes: k.scopes, rate_limit_per_min: k.rateLimitPerMin, expires_at: k.expiresAt?.toISOString() ?? null } };
  }

  @Get('customers') async customers(@Req() req: KeyRequest, @Query() q: ListQuery) {
    need(req, 'customers:read');
    const term = q.q?.trim();
    const where: Prisma.CustomerWhereInput = {
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.plan_id ? { planId: q.plan_id } : {}),
      ...(term ? { OR: [{ fullName: { contains: term } }, { code: { contains: term } }, { pppoeUsername: { contains: term } }, { phone: { contains: term } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.customer.findMany({ where, include: { plan: true, branch: true, reseller: true }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      this.prisma.customer.count({ where }),
    ]);
    return { data: rows.map(customerOut), page: q.page, limit: q.limit, total };
  }

  @Get('customers/:id') async customer(@Req() req: KeyRequest, @Param('id') id: string) {
    need(req, 'customers:read');
    const c = await this.prisma.customer.findFirst({ where: { OR: [{ id }, { code: id }] }, include: { plan: true, branch: true, reseller: true } });
    if (!c) throw fail(404, 'not_found', 'No customer with that id', req.requestId!);
    return { data: customerOut(c) };
  }

  @Get('invoices') async invoices(@Req() req: KeyRequest, @Query() q: ListQuery) {
    need(req, 'invoices:read');
    const where: Prisma.InvoiceWhereInput = { ...(q.status ? { status: q.status as never } : {}), ...(q.customer_id ? { customerId: q.customer_id } : {}), ...range(q, 'issuedAt') };
    const [rows, total] = await Promise.all([
      this.prisma.invoice.findMany({ where, include: { items: true, customer: { select: { code: true } } }, orderBy: { issuedAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      this.prisma.invoice.count({ where }),
    ]);
    return { data: rows.map(invoiceOut), page: q.page, limit: q.limit, total };
  }

  @Get('invoices/:id') async invoice(@Req() req: KeyRequest, @Param('id') id: string) {
    need(req, 'invoices:read');
    const i = await this.prisma.invoice.findFirst({ where: { OR: [{ id }, { number: id }] }, include: { items: true, customer: { select: { code: true } } } });
    if (!i) throw fail(404, 'not_found', 'No invoice with that id', req.requestId!);
    return { data: invoiceOut(i) };
  }

  @Get('payments') async payments(@Req() req: KeyRequest, @Query() q: ListQuery) {
    need(req, 'payments:read');
    const where: Prisma.PaymentWhereInput = { status: (q.status as never) ?? 'COMPLETED', ...(q.customer_id ? { customerId: q.customer_id } : {}), ...range(q, 'completedAt') };
    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({ where, include: { customer: { select: { code: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      this.prisma.payment.count({ where }),
    ]);
    return {
      data: rows.map((p) => ({ id: p.id, receipt_no: p.receiptNo, customer_id: p.customerId, customer_code: p.customer.code, amount: fmt(p.amount), method: p.method, status: p.status, reference: p.reference, completed_at: p.completedAt?.toISOString() ?? null })),
      page: q.page,
      limit: q.limit,
      total,
    };
  }
}

// ───────────────────────── Admin endpoints ─────────────────────────

class EndpointDto {
  @IsOptional() @IsString() @MaxLength(500) url?: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) events?: string[];
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class CreateEndpointDto extends EndpointDto {
  @IsString() @MaxLength(500) declare url: string;
  @IsArray() @IsString({ each: true }) declare events: string[];
}
class DeliveriesQuery {
  @IsOptional() @IsString() endpointId?: string;
  @IsOptional() @IsIn(['PENDING', 'SUCCESS', 'FAILED']) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
}
class KeyDto {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) allowedIps?: string[];
  @IsOptional() @IsInt() @Min(1) @Max(600) rateLimitPerMin?: number;
}
class CreateKeyDto extends KeyDto {
  @IsString() @Length(2, 80) declare name: string;
  @IsArray() @IsString({ each: true }) scopes: string[];
  @IsOptional() @IsISO8601() expiresAt?: string | null;
}

const ip = (r: Request) => r.ip ?? null;

@Controller('settings')
@RequirePermissions('settings.manage')
export class IntegrationsAdminController {
  constructor(
    private readonly hooks: WebhooksService,
    private readonly keys: ApiKeysService,
  ) {}

  @Get('webhooks') listHooks() {
    return this.hooks.list();
  }
  @Post('webhooks') createHook(@CurrentUser() u: AuthUser, @Body() dto: CreateEndpointDto, @Req() r: Request) {
    return this.hooks.create(u, dto, ip(r));
  }
  @Patch('webhooks/:id') updateHook(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: EndpointDto, @Req() r: Request) {
    return this.hooks.update(u, id, dto, ip(r));
  }
  @Post('webhooks/:id/rotate-secret') @HttpCode(200) rotate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) {
    return this.hooks.rotateSecret(u, id, ip(r));
  }
  @Post('webhooks/:id/test') @HttpCode(200) testHook(@Param('id') id: string) {
    return this.hooks.test(id);
  }
  @Delete('webhooks/:id') @HttpCode(204) removeHook(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) {
    return this.hooks.remove(u, id, ip(r));
  }
  @Get('webhook-deliveries') deliveries(@Query() q: DeliveriesQuery) {
    return this.hooks.deliveries(q);
  }
  @Post('webhook-deliveries/:id/redeliver') @HttpCode(200) redeliver(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.hooks.redeliver(u, id);
  }

  @Get('api-keys') listKeys() {
    return this.keys.list();
  }
  @Post('api-keys') createKey(@CurrentUser() u: AuthUser, @Body() dto: CreateKeyDto, @Req() r: Request) {
    return this.keys.create(u, dto, ip(r));
  }
  @Patch('api-keys/:id') updateKey(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: KeyDto, @Req() r: Request) {
    return this.keys.update(u, id, dto, ip(r));
  }
  @Post('api-keys/:id/revoke') @HttpCode(200) revokeKey(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) {
    return this.keys.revoke(u, id, ip(r));
  }
}

@Module({ controllers: [PublicApiController, IntegrationsAdminController], providers: [WebhooksService, ApiKeysService, ApiKeyGuard], exports: [WebhooksService] })
export class IntegrationsModule {}
