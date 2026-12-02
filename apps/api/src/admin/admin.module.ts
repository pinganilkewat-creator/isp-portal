import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Injectable, Module, NotFoundException, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Throttle } from '@nestjs/throttler';
import bcrypt from 'bcryptjs';
import { IsISO8601, IsString, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { DEFAULT_BILLING_SETTINGS, nepalToday, STAFF_ROLE_LABELS, STAFF_ROLES, type BillingSettings, type StaffRole } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { clearRulesCache, loadRules, RULES_KEY } from '../auth/two-factor-policy';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

/** Keys that never leave the server in a backup. */
const SECRET = /(passwordHash|totpSecretEnc|apiPasswordEnc|secret|codeHash|tokenHash)$/i;
const strip = <T extends object>(rows: T[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !SECRET.test(k))));
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2);

class BackupDto {
  @IsString() @MaxLength(200) password: string;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notify: NotificationsService,
  ) {}

  private async company(): Promise<BillingSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: 'billing.settings' } });
    return { ...DEFAULT_BILLING_SETTINGS, ...((row?.value as Partial<BillingSettings>) ?? {}) };
  }

  /** Customers who can't sign in to the portal yet but could get the link by SMS. */
  private noPasswordWhere() {
    return { portalPasswordHash: null, portalEnabled: true, status: { not: 'TERMINATED' as const }, phone: { not: null } };
  }

  async general() {
    const month = nepalToday().slice(0, 7);
    const [c, withoutPassword, total, invited] = await Promise.all([
      this.company(),
      this.prisma.customer.count({ where: this.noPasswordWhere() }),
      this.prisma.customer.count({ where: { status: { not: 'TERMINATED' } } }),
      this.prisma.smsMessage.count({ where: { purpose: 'PORTAL_INVITE', dedupeKey: { endsWith: `:${month}` } } }),
    ]);
    return {
      companyName: c.companyName,
      pan: c.pan,
      phone: c.phone,
      email: c.email,
      address: c.address,
      portalUrl: env().portalUrl,
      customers: total,
      withoutPassword,
      invitedThisMonth: invited,
    };
  }

  /** Texts the portal link to customers without a portal password, at most once a month each. */
  async inviteToPortal(actor: AuthUser, ip: string | null) {
    const month = nepalToday().slice(0, 7);
    const rows = await this.prisma.customer.findMany({ where: this.noPasswordWhere(), select: { id: true, pppoeUsername: true }, take: 5000 });
    const results: Record<string, number> = {};
    for (const c of rows) {
      const r = await this.notify.toCustomer('PORTAL_INVITE', c.id, { link: env().portalUrl, username: c.pppoeUsername }, { dedupeKey: `INVITE:${c.id}:${month}`, respectQuietHours: true });
      results[r] = (results[r] ?? 0) + 1;
    }
    await this.audit.log({ actor, action: 'settings.portal_invite', meta: { customers: rows.length, results }, ip });
    return { customers: rows.length, results };
  }

  /** Everything needed to rebuild this ISP's data, minus staff and router secrets. Super admins only, password re-checked. */
  async backup(actor: AuthUser, password: string, ip: string | null): Promise<string> {
    if (actor.role !== 'SUPER_ADMIN') throw new ForbiddenException('Only a super admin can download a backup');
    const me = await this.prisma.staff.findUnique({ where: { id: actor.id } });
    if (!me || !(await bcrypt.compare(password, me.passwordHash))) {
      await this.audit.log({ actor, action: 'settings.backup_failed', ip });
      throw new UnauthorizedException('That password is not right');
    }
    const [customers, secrets, plans, branches, resellers, routers, ipPools, invoices, payments, vouchers, staff, roles, settings, devices, tickets, inventory, serials] = await Promise.all([
      this.prisma.customer.findMany(),
      this.prisma.radCheck.findMany({ where: { attribute: 'Cleartext-Password' }, select: { username: true, value: true } }),
      this.prisma.plan.findMany({ include: { branches: { select: { id: true } }, resellers: { select: { id: true } } } }),
      this.prisma.branch.findMany(),
      this.prisma.reseller.findMany({ include: { transactions: true } }),
      this.prisma.router.findMany(),
      this.prisma.ipPool.findMany(),
      this.prisma.invoice.findMany({ include: { items: true } }),
      this.prisma.payment.findMany(),
      this.prisma.voucher.findMany(),
      this.prisma.staff.findMany(),
      this.prisma.customRole.findMany(),
      this.prisma.setting.findMany({ where: { key: { not: 'alerts.sent' } } }),
      this.prisma.device.findMany(),
      this.prisma.ticket.findMany({ include: { messages: true } }),
      this.prisma.inventoryItem.findMany(),
      this.prisma.inventorySerial.findMany(),
    ]);
    const pw = new Map(secrets.map((s) => [s.username, s.value]));
    await this.audit.log({ actor, action: 'settings.backup', meta: { customers: customers.length }, ip });
    return json({
      kind: 'isp-portal-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      note: 'Contains customer details and PPPoE passwords. Staff password hashes, two-factor secrets and router/RADIUS secrets are not included; re-enter them after a restore.',
      customers: strip(customers).map((c) => ({ ...c, pppoePassword: pw.get(String(c.pppoeUsername)) ?? null })),
      plans,
      branches,
      resellers,
      routers: strip(routers),
      ipPools,
      invoices,
      payments: strip(payments),
      vouchers: strip(vouchers),
      staff: strip(staff),
      customRoles: roles,
      settings,
      devices,
      tickets,
      inventory: { items: inventory, serials },
    });
  }
}

const ipOf = (r: Request) => r.ip ?? null;

@Controller('settings')
@RequirePermissions('settings.manage')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('general') general() {
    return this.admin.general();
  }

  @Post('general/portal-invite') @HttpCode(200) @Throttle({ default: { limit: 2, ttl: 3_600_000 } })
  invite(@CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.admin.inviteToPortal(u, ipOf(r));
  }

  @Post('backup') @HttpCode(200) @Throttle({ default: { limit: 5, ttl: 3_600_000 } }) @Header('Content-Type', 'application/json; charset=utf-8')
  async backup(@CurrentUser() u: AuthUser, @Body() dto: BackupDto, @Req() r: Request, @Res({ passthrough: true }) res: Response) {
    const body = await this.admin.backup(u, dto.password, ipOf(r));
    res.setHeader('Content-Disposition', `attachment; filename="isp-backup-${nepalToday()}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    return body;
  }
}

class TwoFactorRuleDto {
  @IsString() @MaxLength(60) who: string;
  @IsISO8601() from: string;
}

/** Who must use two-factor, from when; and how many already do. */
@Controller('security/2fa-rules')
@RequirePermissions('staff.manage')
export class TwoFactorRulesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async whoLabel(who: string) {
    if (who === 'ALL') return 'All staff';
    if (who.startsWith('custom:')) return (await this.prisma.customRole.findUnique({ where: { id: who.slice(7) } }))?.name ?? 'Removed role';
    return STAFF_ROLE_LABELS[who as StaffRole] ?? who;
  }

  @Get()
  async list() {
    const [rules, staff, roles, recent] = await Promise.all([
      loadRules(this.prisma, true),
      this.prisma.staff.findMany({ where: { isActive: true }, select: { role: true, customRoleId: true, totpEnabled: true } }),
      this.prisma.customRole.findMany({ select: { id: true, name: true } }),
      this.prisma.auditLog.findMany({ where: { action: { in: ['security.2fa_rule_add', 'security.2fa_rule_remove'] } }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    const groups = new Map<string, { key: string; label: string; staff: number; on: number }>();
    for (const s of staff) {
      const key = s.customRoleId ? `custom:${s.customRoleId}` : s.role;
      const label = s.customRoleId ? (roles.find((r) => r.id === s.customRoleId)?.name ?? 'Removed role') : STAFF_ROLE_LABELS[s.role];
      const g = groups.get(key) ?? { key, label, staff: 0, on: 0 };
      g.staff++;
      if (s.totpEnabled) g.on++;
      groups.set(key, g);
    }
    const now = new Date();
    return {
      rules: await Promise.all(rules.map(async (r) => ({ ...r, whoLabel: await this.whoLabel(r.who), inForce: new Date(r.from) <= now }))),
      totals: { staff: staff.length, on: staff.filter((s) => s.totpEnabled).length },
      byRole: [...groups.values()].sort((a, b) => b.staff - a.staff),
      recent: recent.map((a) => ({ at: a.createdAt.toISOString(), by: a.actorLabel, action: a.action, meta: a.meta })),
    };
  }

  @Post()
  async add(@CurrentUser() u: AuthUser, @Body() dto: TwoFactorRuleDto, @Req() r: Request) {
    const valid = dto.who === 'ALL' || (STAFF_ROLES as readonly string[]).includes(dto.who) || (dto.who.startsWith('custom:') && (await this.prisma.customRole.count({ where: { id: dto.who.slice(7) } })) > 0);
    if (!valid) throw new BadRequestException('Choose all staff or a role');
    const rules = await loadRules(this.prisma, true);
    const rule = { id: randomUUID(), who: dto.who, from: new Date(dto.from).toISOString(), setBy: u.label, createdAt: new Date().toISOString() };
    const next = [...rules.filter((x) => x.who !== dto.who), rule];
    await this.prisma.setting.upsert({ where: { key: RULES_KEY }, update: { value: next as unknown as object, updatedById: u.id }, create: { key: RULES_KEY, value: next as unknown as object, updatedById: u.id } });
    clearRulesCache();
    await this.audit.log({ actor: u, action: 'security.2fa_rule_add', meta: { who: await this.whoLabel(dto.who), from: rule.from }, ip: r.ip ?? null });
    return this.list();
  }

  @Delete(':id') @HttpCode(200)
  async remove(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) {
    const rules = await loadRules(this.prisma, true);
    const gone = rules.find((x) => x.id === id);
    if (!gone) throw new NotFoundException('Rule not found');
    const next = rules.filter((x) => x.id !== id);
    await this.prisma.setting.upsert({ where: { key: RULES_KEY }, update: { value: next as unknown as object, updatedById: u.id }, create: { key: RULES_KEY, value: next as unknown as object, updatedById: u.id } });
    clearRulesCache();
    await this.audit.log({ actor: u, action: 'security.2fa_rule_remove', meta: { who: await this.whoLabel(gone.who), from: gone.from }, ip: r.ip ?? null });
    return this.list();
  }
}

@Module({ controllers: [AdminController, TwoFactorRulesController], providers: [AdminService] })
export class AdminModule {}
