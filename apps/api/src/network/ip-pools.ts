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
import { Prisma, type IpPool } from '@prisma/client';
import { IsIn, IsIP, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { intToIp, ipInRange, ipToInt, rangeSize, type IpPoolDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';

const MAX_POOL_SIZE = 65_536;

export class CreatePoolDto {
  @IsString() @Length(1, 64) @Matches(/^[\w.-]+$/, { message: 'Use the exact /ip pool name: letters, numbers, dots, dashes or underscores' })
  name: string;
  @IsIn(['DYNAMIC', 'STATIC']) purpose: 'DYNAMIC' | 'STATIC';
  @IsIP('4') rangeStart: string;
  @IsIP('4') rangeEnd: string;
  @IsOptional() @IsString() @MaxLength(255) description?: string | null;
}

export class UpdatePoolDto {
  @IsOptional() @IsString() @Length(1, 64) @Matches(/^[\w.-]+$/) name?: string;
  @IsOptional() @IsIP('4') rangeStart?: string;
  @IsOptional() @IsIP('4') rangeEnd?: string;
  @IsOptional() @IsString() @MaxLength(255) description?: string | null;
}

@Injectable()
export class IpPoolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<IpPoolDto[]> {
    const [pools, statics, online] = await Promise.all([
      this.prisma.ipPool.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.customer.findMany({ where: { staticIp: { not: null } }, select: { staticIp: true } }),
      this.prisma.radAcct.findMany({ where: { acctstoptime: null, framedipaddress: { not: '' } }, select: { framedipaddress: true } }),
    ]);
    const staticIps = statics.map((s) => s.staticIp!);
    const onlineIps = online.map((s) => s.framedipaddress);
    return pools.map((p) => {
      const ips = p.purpose === 'STATIC' ? staticIps : onlineIps;
      return {
        id: p.id,
        name: p.name,
        purpose: p.purpose,
        rangeStart: p.rangeStart,
        rangeEnd: p.rangeEnd,
        size: rangeSize(p.rangeStart, p.rangeEnd),
        used: ips.filter((ip) => ipInRange(ip, p.rangeStart, p.rangeEnd)).length,
        description: p.description,
      };
    });
  }

  private async validateRange(start: string, end: string, excludeId?: string) {
    if (ipToInt(start) > ipToInt(end)) throw new BadRequestException('The range must start before it ends');
    if (rangeSize(start, end) > MAX_POOL_SIZE) throw new BadRequestException('Keep each pool to 65,536 addresses (a /16) or fewer');
    const others = await this.prisma.ipPool.findMany({ where: excludeId ? { id: { not: excludeId } } : {} });
    const clash = others.find((o) => ipToInt(start) <= ipToInt(o.rangeEnd) && ipToInt(end) >= ipToInt(o.rangeStart));
    if (clash) throw new BadRequestException(`This range overlaps pool "${clash.name}" (${clash.rangeStart} to ${clash.rangeEnd})`);
  }

  private conflict(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A pool with that name already exists');
    throw e;
  }

  async create(actor: AuthUser, dto: CreatePoolDto, ip: string | null) {
    await this.validateRange(dto.rangeStart, dto.rangeEnd);
    try {
      const pool = await this.prisma.ipPool.create({ data: { ...dto, description: dto.description || null } });
      await this.audit.log({ actor, action: 'ip_pool.create', entityType: 'ip_pool', entityId: pool.id, meta: { ...dto }, ip });
      return pool;
    } catch (e) {
      this.conflict(e);
    }
  }

  private async find(id: string): Promise<IpPool> {
    const p = await this.prisma.ipPool.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('IP pool not found');
    return p;
  }

  private async staticIpsIn(start: string, end: string) {
    const statics = await this.prisma.customer.findMany({ where: { staticIp: { not: null } }, select: { staticIp: true } });
    return statics.map((s) => s.staticIp!).filter((x) => ipInRange(x, start, end));
  }

  async update(actor: AuthUser, id: string, dto: UpdatePoolDto, ip: string | null) {
    const p = await this.find(id);
    const start = dto.rangeStart ?? p.rangeStart;
    const end = dto.rangeEnd ?? p.rangeEnd;
    await this.validateRange(start, end, id);
    if (p.purpose === 'STATIC') {
      const stranded = (await this.staticIpsIn(p.rangeStart, p.rangeEnd)).filter((x) => !ipInRange(x, start, end));
      if (stranded.length) throw new BadRequestException(`${stranded.length} customers have fixed IPs outside the new range (for example ${stranded[0]})`);
    }
    try {
      const updated = await this.prisma.ipPool.update({
        where: { id },
        data: { ...dto, description: dto.description === undefined ? undefined : dto.description || null },
      });
      await this.audit.log({ actor, action: 'ip_pool.update', entityType: 'ip_pool', entityId: id, meta: { ...dto }, ip });
      return updated;
    } catch (e) {
      this.conflict(e);
    }
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const p = await this.find(id);
    const plans = await this.prisma.plan.count({ where: { ipPoolId: id } });
    if (plans) throw new ConflictException(`${plans} plans use this pool. Change those plans first.`);
    if (p.purpose === 'STATIC' && (await this.staticIpsIn(p.rangeStart, p.rangeEnd)).length) {
      throw new ConflictException('Customers still have fixed IPs from this range');
    }
    await this.prisma.ipPool.delete({ where: { id } });
    await this.audit.log({ actor, action: 'ip_pool.delete', entityType: 'ip_pool', entityId: id, meta: { name: p.name }, ip });
  }

  /** First unassigned address in a STATIC range, skipping .0 and .255. */
  async nextFree(id: string): Promise<{ ip: string | null }> {
    const p = await this.find(id);
    if (p.purpose !== 'STATIC') throw new BadRequestException('Only static ranges hand out fixed addresses');
    const used = new Set(await this.staticIpsIn(p.rangeStart, p.rangeEnd));
    for (let n = ipToInt(p.rangeStart); n <= ipToInt(p.rangeEnd); n++) {
      const last = n % 256;
      if (last === 0 || last === 255) continue;
      const candidate = intToIp(n);
      if (!used.has(candidate)) return { ip: candidate };
    }
    return { ip: null };
  }

  /** Throws unless `ip` sits in a STATIC range. */
  async assertStaticIpAllowed(ip: string) {
    const pools = await this.prisma.ipPool.findMany({ where: { purpose: 'STATIC' } });
    if (!pools.some((p) => ipInRange(ip, p.rangeStart, p.rangeEnd))) {
      throw new BadRequestException(`${ip} isn't inside any static IP range. Add a static range under IP pools first.`);
    }
  }
}

@Controller('ip-pools')
export class IpPoolsController {
  constructor(private readonly pools: IpPoolsService) {}

  @Get()
  @RequirePermissions('customers.read')
  list() {
    return this.pools.list();
  }

  @Get(':id/next-free')
  @RequirePermissions('customers.write')
  nextFree(@Param('id') id: string) {
    return this.pools.nextFree(id);
  }

  @Post()
  @RequirePermissions('network.write')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreatePoolDto, @Req() req: Request) {
    return this.pools.create(u, dto, req.ip ?? null);
  }

  @Patch(':id')
  @RequirePermissions('network.write')
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdatePoolDto, @Req() req: Request) {
    return this.pools.update(u, id, dto, req.ip ?? null);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('network.write')
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.pools.remove(u, id, req.ip ?? null);
  }
}
