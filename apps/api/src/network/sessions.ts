import { Body, Controller, Get, HttpCode, Injectable, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import type { DashboardStats, Paginated, SessionDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { customerScope, isReseller } from '../billing/scope';
import { STALE_AFTER_MS, toSessionDto } from './mappers';
import { SessionControlService } from './session-control.service';

export class ListSessionsDto {
  @IsOptional() @IsString() @MaxLength(64) q?: string;
  @IsOptional() @IsString() routerId?: string;
  @IsOptional() @IsIn(['1']) staleOnly?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize = 50;
}

export class DisconnectDto {
  @IsString() @MaxLength(64) username: string;
}

@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly control: SessionControlService,
    private readonly audit: AuditService,
  ) {}

  private staleWhere(): Prisma.RadAcctWhereInput {
    const cutoff = new Date(Date.now() - STALE_AFTER_MS);
    return {
      acctstoptime: null,
      OR: [{ acctupdatetime: { lt: cutoff } }, { acctupdatetime: null, acctstarttime: { lt: cutoff } }],
    };
  }

  async list(q: ListSessionsDto): Promise<Paginated<SessionDto>> {
    let nasIp: string | undefined;
    if (q.routerId) {
      const r = await this.prisma.router.findUnique({ where: { id: q.routerId }, select: { nasIp: true } });
      nasIp = r?.nasIp ?? '__none__';
    }
    const term = q.q?.trim();
    const where: Prisma.RadAcctWhereInput = {
      AND: [
        q.staleOnly ? this.staleWhere() : { acctstoptime: null },
        nasIp ? { nasipaddress: nasIp } : {},
        term
          ? { OR: [{ username: { contains: term } }, { framedipaddress: { startsWith: term } }, { callingstationid: { contains: term } }] }
          : {},
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.radAcct.findMany({ where, orderBy: { acctstarttime: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.radAcct.count({ where }),
    ]);
    const [customers, routers] = await Promise.all([
      this.prisma.customer.findMany({
        where: { pppoeUsername: { in: [...new Set(rows.map((r) => r.username))] } },
        select: { id: true, fullName: true, pppoeUsername: true },
      }),
      this.prisma.router.findMany({ where: { nasIp: { in: [...new Set(rows.map((r) => r.nasipaddress))] } }, select: { id: true, name: true, nasIp: true } }),
    ]);
    const byUser = new Map(customers.map((c) => [c.pppoeUsername, c]));
    const byIp = new Map(routers.map((r) => [r.nasIp, r]));
    const now = Date.now();
    return {
      items: rows.map((s) => toSessionDto(s, byUser.get(s.username), byIp.get(s.nasipaddress), now)),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async disconnect(actor: AuthUser, username: string, ip: string | null) {
    const results = await this.control.disconnectUser(username);
    await this.audit.log({
      actor,
      action: 'session.disconnect',
      entityType: 'pppoe_user',
      entityId: username,
      meta: { results: results.map((r) => ({ nas: r.nasIp, method: r.method, ok: r.ok })) },
      ip,
    });
    return results;
  }

  /**
   * Closes sessions the router stopped reporting (for example after a router reboot without
   * an Accounting-Stop). Without this, those users look online forever and Simultaneous-Use blocks them.
   */
  async closeStale(actor: AuthUser, ip: string | null): Promise<{ closed: number }> {
    const { count } = await this.prisma.radAcct.updateMany({
      where: this.staleWhere(),
      data: { acctstoptime: new Date(), acctterminatecause: 'Admin-Reset' },
    });
    await this.audit.log({ actor, action: 'session.close_stale', meta: { closed: count }, ip });
    return { closed: count };
  }

  /** Reseller logins get numbers for their own customers only, and no router figures. */
  async stats(actor: AuthUser): Promise<DashboardStats> {
    const now = new Date();
    const soon = new Date(now.getTime() + 3 * 86_400_000);
    const scope = customerScope(actor);
    const reseller = isReseller(actor);
    const onlineWhere: Prisma.RadAcctWhereInput = reseller
      ? { acctstoptime: null, username: { in: (await this.prisma.customer.findMany({ where: scope, select: { pppoeUsername: true } })).map((c) => c.pppoeUsername) } }
      : { acctstoptime: null };
    const [online, active, expiringSoon, expired, routers, routersDown, fup] = await Promise.all([
      this.prisma.radAcct.count({ where: onlineWhere }),
      this.prisma.customer.count({ where: { ...scope, status: 'ACTIVE' } }),
      this.prisma.customer.count({ where: { ...scope, status: 'ACTIVE', expiresAt: { gte: now, lte: soon } } }),
      this.prisma.customer.count({ where: { ...scope, status: 'EXPIRED' } }),
      reseller ? 0 : this.prisma.router.count({ where: { isActive: true } }),
      reseller ? 0 : this.prisma.router.count({ where: { isActive: true, lastCheckOk: false } }),
      this.prisma.customer.count({ where: { ...scope, fupActive: true, status: 'ACTIVE' } }),
    ]);
    return {
      onlineSessions: online,
      activeCustomers: active,
      expiringSoon,
      expired,
      routersTotal: routers,
      routersDown,
      fupActive: fup,
    };
  }
}

@Controller()
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Get('sessions')
  @RequirePermissions('network.read')
  list(@Query() q: ListSessionsDto) {
    return this.sessions.list(q);
  }

  @Post('sessions/disconnect')
  @HttpCode(200)
  @RequirePermissions('network.write')
  disconnect(@CurrentUser() u: AuthUser, @Body() dto: DisconnectDto, @Req() req: Request) {
    return this.sessions.disconnect(u, dto.username, req.ip ?? null);
  }

  @Post('sessions/close-stale')
  @HttpCode(200)
  @RequirePermissions('network.write')
  closeStale(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.sessions.closeStale(u, req.ip ?? null);
  }

  /** Any signed-in staff member can see the dashboard numbers. */
  @Get('dashboard/stats')
  stats(@CurrentUser() u: AuthUser) {
    return this.sessions.stats(u);
  }
}
