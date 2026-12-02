import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsBoolean, IsIn, IsInt, IsIP, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import type { LiveRouterSession, RouterCheckResult, RouterDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { encrypt } from '../common/crypto';
import { env } from '../config/env';
import { withRouterOs } from '../lib/routeros/client';
import { PrismaService } from '../prisma/prisma.service';
import { toRouterDto } from './mappers';
import { hasApiAccess, routerOsOptions } from './router-access';
import { WireGuardService } from './wireguard';

// ───────────────────────── DTOs ─────────────────────────

class RouterBaseDto {
  @IsOptional() @IsInt() @Min(1) @Max(65535) coaPort?: number;
  @IsOptional() @IsString() @MaxLength(255) apiHost?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(65535) apiPort?: number;
  @IsOptional() @IsBoolean() apiTls?: boolean;
  @IsOptional() @IsString() @MaxLength(64) apiUsername?: string | null;
  /** Leave out to keep the current password; send null to remove it. */
  @IsOptional() @IsString() @MaxLength(128) apiPassword?: string | null;
  @IsOptional() @IsIn(['6', '7']) routerosVersion?: '6' | '7';
  @IsOptional() @IsString() @MaxLength(120) location?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateRouterDto extends RouterBaseDto {
  @IsString() @Length(2, 64) @Matches(/^[\w .-]+$/, { message: 'Use letters, numbers, spaces, dots, dashes or underscores' })
  name: string;
  /** Not needed with wireguard: the router's tunnel address becomes its NAS IP. */
  @ValidateIf((o: CreateRouterDto) => !o.wireguard) @IsIP('4') nasIp?: string;
  /** Connect over a WireGuard tunnel to this server instead of a direct route. */
  @IsOptional() @IsBoolean() wireguard?: boolean;
  @IsString() @Length(6, 60, { message: 'Use a RADIUS secret of 6 to 60 characters' }) @Matches(/^\S+$/, { message: "The RADIUS secret can't contain spaces" })
  radiusSecret: string;
}

export class UpdateRouterDto extends RouterBaseDto {
  @IsOptional() @IsString() @Length(2, 64) @Matches(/^[\w .-]+$/) name?: string;
  @IsOptional() @IsIP('4') nasIp?: string;
  /** Leave out to keep the current secret. */
  @IsOptional() @IsString() @Length(6, 60) @Matches(/^\S+$/) radiusSecret?: string;
}

// ───────────────────────── Service ─────────────────────────

@Injectable()
export class RoutersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly wg: WireGuardService,
  ) {}

  async list(): Promise<RouterDto[]> {
    const [routers, counts] = await Promise.all([
      this.prisma.router.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.radAcct.groupBy({ by: ['nasipaddress'], where: { acctstoptime: null }, _count: { _all: true } }),
    ]);
    const online = new Map(counts.map((c) => [c.nasipaddress, c._count._all]));
    return routers.map((r) => toRouterDto(r, online.get(r.nasIp) ?? 0));
  }

  private async find(id: string) {
    const r = await this.prisma.router.findUnique({ where: { id }, include: { nas: true } });
    if (!r) throw new NotFoundException('Router not found');
    return r;
  }

  private conflict(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ConflictException('Another router already uses that name or NAS IP');
    }
    throw e;
  }

  async create(actor: AuthUser, dto: CreateRouterDto, ip: string | null): Promise<RouterDto> {
    if (dto.wireguard && (dto.routerosVersion ?? '7') !== '7') throw new BadRequestException('WireGuard needs RouterOS 7');
    try {
      const router = await this.prisma.$transaction(async (tx) => {
        const tunnel = dto.wireguard ? await this.wg.tunnelFields(tx) : null;
        const nasIp = tunnel?.tunnelIp ?? dto.nasIp!;
        const nas = await tx.nas.create({
          data: {
            nasname: nasIp,
            shortname: dto.name.slice(0, 32),
            type: 'other',
            secret: dto.radiusSecret,
            description: `ISP portal router ${dto.name}`,
          },
        });
        return tx.router.create({
          data: {
            name: dto.name,
            nasIp,
            coaPort: dto.coaPort ?? 3799,
            apiHost: tunnel ? nasIp : dto.apiHost || null,
            apiPort: dto.apiPort ?? (dto.apiTls ? 8729 : 8728),
            apiTls: dto.apiTls ?? false,
            apiUsername: dto.apiUsername || null,
            apiPasswordEnc: dto.apiPassword ? encrypt(dto.apiPassword) : null,
            routerosVersion: dto.routerosVersion ?? '7',
            location: dto.location || null,
            isActive: dto.isActive ?? true,
            nasId: nas.id,
            // With a tunnel, the generated isp-portal API login wins over anything typed in the form.
            ...(tunnel?.data ?? {}),
          },
        });
      });
      await this.audit.log({ actor, action: 'router.create', entityType: 'router', entityId: router.id, meta: { name: router.name, nasIp: router.nasIp, wireguard: Boolean(dto.wireguard) }, ip });
      if (dto.wireguard) await this.wg.sync();
      return toRouterDto(router);
    } catch (e) {
      this.conflict(e);
    }
  }

  async update(actor: AuthUser, id: string, dto: UpdateRouterDto, ip: string | null): Promise<RouterDto> {
    const existing = await this.find(id);
    try {
      const router = await this.prisma.$transaction(async (tx) => {
        const nasData = {
          ...(dto.nasIp ? { nasname: dto.nasIp } : {}),
          ...(dto.name ? { shortname: dto.name.slice(0, 32) } : {}),
          ...(dto.radiusSecret ? { secret: dto.radiusSecret } : {}),
        };
        let nasId = existing.nasId;
        if (nasId && Object.keys(nasData).length) await tx.nas.update({ where: { id: nasId }, data: nasData });
        if (!nasId && dto.radiusSecret) {
          nasId = (
            await tx.nas.create({
              data: { nasname: dto.nasIp ?? existing.nasIp, shortname: (dto.name ?? existing.name).slice(0, 32), secret: dto.radiusSecret },
            })
          ).id;
        }
        return tx.router.update({
          where: { id },
          data: {
            name: dto.name,
            nasIp: dto.nasIp,
            coaPort: dto.coaPort,
            apiHost: dto.apiHost === undefined ? undefined : dto.apiHost || null,
            apiPort: dto.apiPort,
            apiTls: dto.apiTls,
            apiUsername: dto.apiUsername === undefined ? undefined : dto.apiUsername || null,
            apiPasswordEnc: dto.apiPassword === undefined ? undefined : dto.apiPassword ? encrypt(dto.apiPassword) : null,
            routerosVersion: dto.routerosVersion,
            location: dto.location === undefined ? undefined : dto.location || null,
            isActive: dto.isActive,
            nasId,
          },
        });
      });
      const changed = Object.keys(dto).map((k) => (k === 'apiPassword' || k === 'radiusSecret' ? `${k} (changed)` : k));
      await this.audit.log({ actor, action: 'router.update', entityType: 'router', entityId: id, meta: { fields: changed }, ip });
      return toRouterDto(router);
    } catch (e) {
      this.conflict(e);
    }
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const r = await this.find(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.router.delete({ where: { id } });
      if (r.nasId) await tx.nas.delete({ where: { id: r.nasId } });
    });
    if (r.wgTunnelIp) await this.wg.sync();
    await this.audit.log({ actor, action: 'router.delete', entityType: 'router', entityId: id, meta: { name: r.name, nasIp: r.nasIp }, ip });
  }

  async check(id: string): Promise<RouterCheckResult> {
    const r = await this.find(id);
    let result: RouterCheckResult;
    if (!hasApiAccess(r)) {
      result = { ok: false, message: 'Add the API host, username and password to test this router' };
    } else {
      try {
        result = await withRouterOs(routerOsOptions(r), async (c) => {
          const [res] = await c.run('/system/resource/print');
          const [ident] = await c.run('/system/identity/print');
          return {
            ok: true,
            message: 'Connected',
            boardName: res?.['board-name'],
            version: res?.version,
            uptime: res?.uptime,
            identity: ident?.name,
          };
        });
      } catch (e) {
        result = { ok: false, message: (e as Error).message };
      }
    }
    const summary = result.ok ? `${result.identity ?? ''} ${result.boardName ?? ''} RouterOS ${result.version ?? ''}`.trim() : result.message;
    await this.prisma.router.update({
      where: { id },
      data: { lastCheckAt: new Date(), lastCheckOk: result.ok, lastCheckMessage: summary.slice(0, 255) },
    });
    return result;
  }

  async live(id: string): Promise<LiveRouterSession[]> {
    const r = await this.find(id);
    if (!hasApiAccess(r)) throw new BadRequestException('This router has no API login configured');
    try {
      return await withRouterOs(routerOsOptions(r), async (c) => {
        const ppp = await c.run('/ppp/active/print');
        const hotspot = await c.run('/ip/hotspot/active/print').catch(() => []);
        return [
          ...ppp.map((x) => ({
            id: x['.id'],
            service: 'pppoe' as const,
            username: x.name,
            address: x.address ?? null,
            callerId: x['caller-id'] ?? null,
            uptime: x.uptime ?? null,
          })),
          ...hotspot.map((x) => ({
            id: x['.id'],
            service: 'hotspot' as const,
            username: x.user,
            address: x.address ?? null,
            callerId: x['mac-address'] ?? null,
            uptime: x.uptime ?? null,
          })),
        ];
      });
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  /** RouterOS commands that point the router at this system. Contains the RADIUS secret. */
  async setupScript(actor: AuthUser, id: string, ip: string | null): Promise<{ script: string }> {
    const r = await this.find(id);
    const radiusIp = env().radiusServerIp ?? '<RADIUS_SERVER_IP>';
    const secret = r.nas?.secret ?? '<radius-secret>';
    const script = [
      `# ISP portal setup for ${r.name} (RouterOS v${r.routerosVersion})`,
      `# 1. Send PPPoE and hotspot logins to FreeRADIUS`,
      `/radius add address=${radiusIp} secret="${secret}" service=ppp,hotspot src-address=${r.nasIp} timeout=3s comment="ISP portal"`,
      `# 2. Accept disconnect and speed-change requests (CoA) from the portal`,
      `/radius incoming set accept=yes port=${r.coaPort}`,
      `# 3. Use RADIUS for PPPoE, with accounting updates every 5 minutes`,
      `/ppp aaa set use-radius=yes accounting=yes interim-update=5m`,
      `# 4. Hotspot servers (skip if you don't use hotspot)`,
      `/ip hotspot profile set [find] use-radius=yes radius-accounting=yes radius-interim-update=5m`,
      `# 5. A limited API user for the portal (change the password)`,
      `/user group add name=isp-portal policy=read,write,api,test,!ftp,!ssh,!telnet,!winbox,!web,!reboot,!policy,!sensitive,!sniff,!password`,
      `/user add name=isp-portal group=isp-portal password="change-this-password" address=<PORTAL_SERVER_IP>/32`,
      `/ip service set api disabled=no address=<PORTAL_SERVER_IP>/32`,
    ].join('\n');
    await this.audit.log({ actor, action: 'router.setup_script_viewed', entityType: 'router', entityId: id, ip });
    return { script };
  }
}

// ───────────────────────── Controller ─────────────────────────

@Controller('routers')
export class RoutersController {
  constructor(private readonly routers: RoutersService) {}

  @Get()
  @RequirePermissions('network.read')
  list() {
    return this.routers.list();
  }

  @Post()
  @RequirePermissions('network.write')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateRouterDto, @Req() req: Request) {
    return this.routers.create(u, dto, req.ip ?? null);
  }

  @Patch(':id')
  @RequirePermissions('network.write')
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdateRouterDto, @Req() req: Request) {
    return this.routers.update(u, id, dto, req.ip ?? null);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('network.write')
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.routers.remove(u, id, req.ip ?? null);
  }

  @Post(':id/check')
  @HttpCode(200)
  @RequirePermissions('network.read')
  check(@Param('id') id: string) {
    return this.routers.check(id);
  }

  @Get(':id/live')
  @RequirePermissions('network.read')
  live(@Param('id') id: string) {
    return this.routers.live(id);
  }

  @Get(':id/setup-script')
  @RequirePermissions('network.write')
  setupScript(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.routers.setupScript(u, id, req.ip ?? null);
  }
}
