import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Prisma, type Plan } from '@prisma/client';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { validateRateSpec, type PlanDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { planInclude, toPlanDto } from './mappers';
import { planScope } from './plan-access';
import { currentRateLimit, RadiusSyncService } from './radius-sync.service';
import { SessionControlService } from './session-control.service';

const MAX_KBPS = 10_000_000; // 10 Gbps

class PlanFieldsDto {
  @IsOptional() @IsIn(['PPPOE', 'HOTSPOT']) serviceType?: 'PPPOE' | 'HOTSPOT';
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) burstDownloadKbps?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) burstUploadKbps?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) burstThresholdDownloadKbps?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) burstThresholdUploadKbps?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(3600) burstTimeSec?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(3650) validityDays?: number;
  @IsOptional() @IsInt() @Min(1) dataLimitMb?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) fupDownloadKbps?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) fupUploadKbps?: number | null;
  @IsOptional() @IsString() ipPoolId?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(100) sharedUsers?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(255) description?: string | null;
  @IsOptional() @Matches(/^[A-Za-z0-9-]{1,12}$/, { message: 'Code: up to 12 letters, numbers or dashes' }) code?: string | null;
  @IsOptional() @IsIn(['ALL', 'ISP_ONLY', 'SELECTED']) availability?: 'ALL' | 'ISP_ONLY' | 'SELECTED';
  @IsOptional() @IsArray() @IsString({ each: true }) branchIds?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) resellerIds?: string[];
}

export class CreatePlanDto extends PlanFieldsDto {
  @IsString() @Length(2, 80) name: string;
  @IsInt() @Min(1) @Max(MAX_KBPS) downloadKbps: number;
  @IsInt() @Min(1) @Max(MAX_KBPS) uploadKbps: number;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) price: number;
}

export class UpdatePlanDto extends PlanFieldsDto {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) downloadKbps?: number;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_KBPS) uploadKbps?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) price?: number;
}

const RATE_FIELDS = [
  'downloadKbps',
  'uploadKbps',
  'burstDownloadKbps',
  'burstUploadKbps',
  'burstThresholdDownloadKbps',
  'burstThresholdUploadKbps',
  'burstTimeSec',
  'fupDownloadKbps',
  'fupUploadKbps',
] as const;

@Injectable()
export class PlansService {
  private readonly logger = new Logger(PlansService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly radius: RadiusSyncService,
    private readonly sessions: SessionControlService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, includeInactive: boolean): Promise<PlanDto[]> {
    const plans = await this.prisma.plan.findMany({
      where: { AND: [includeInactive ? {} : { isActive: true }, planScope(actor)] },
      include: planInclude,
      orderBy: [{ isActive: 'desc' }, { downloadKbps: 'asc' }],
    });
    return plans.map(toPlanDto);
  }

  /** Availability fields from a DTO, checked against existing branches and resellers. */
  private async availabilityData(dto: PlanFieldsDto, create: boolean) {
    const out: Prisma.PlanUncheckedUpdateInput = {};
    if (dto.code !== undefined) out.code = dto.code ? dto.code.toUpperCase() : null;
    if (dto.availability !== undefined) out.availability = dto.availability;
    if (dto.branchIds !== undefined) {
      const n = await this.prisma.branch.count({ where: { id: { in: dto.branchIds } } });
      if (n !== new Set(dto.branchIds).size) throw new BadRequestException('One of those branches no longer exists');
      out.branches = create ? { connect: dto.branchIds.map((id) => ({ id })) } : { set: dto.branchIds.map((id) => ({ id })) };
    }
    if (dto.resellerIds !== undefined) {
      const n = await this.prisma.reseller.count({ where: { id: { in: dto.resellerIds } } });
      if (n !== new Set(dto.resellerIds).size) throw new BadRequestException('One of those resellers no longer exists');
      out.resellers = create ? { connect: dto.resellerIds.map((id) => ({ id })) } : { set: dto.resellerIds.map((id) => ({ id })) };
    }
    return out;
  }

  private async validate(p: Omit<Plan, 'id' | 'createdAt' | 'updatedAt' | 'radiusGroup' | 'price' | 'code' | 'availability'>) {
    const errors = validateRateSpec(p);
    const fup = [p.fupDownloadKbps, p.fupUploadKbps].filter((v) => v !== null && v !== undefined).length;
    if (fup === 1) errors.push('Set both FUP speeds, or neither');
    if (p.dataLimitMb && fup !== 2) errors.push('A plan with a data cap needs FUP speeds to drop to');
    if (!p.dataLimitMb && fup === 2) errors.push('FUP speeds only apply with a data cap');
    if (fup === 2 && (p.fupDownloadKbps! >= p.downloadKbps || p.fupUploadKbps! >= p.uploadKbps)) {
      errors.push('FUP speeds must be slower than the normal speeds');
    }
    if (p.ipPoolId) {
      const pool = await this.prisma.ipPool.findUnique({ where: { id: p.ipPoolId } });
      if (!pool) errors.push('That IP pool no longer exists');
      else if (pool.purpose !== 'DYNAMIC') errors.push('Plans can only use dynamic pools (static ranges are assigned per customer)');
    }
    if (errors.length) throw new BadRequestException(errors);
  }

  private conflict(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A plan with that name or code already exists');
    throw e;
  }

  async create(actor: AuthUser, dto: CreatePlanDto, ip: string | null): Promise<PlanDto> {
    const data = {
      name: dto.name.trim(),
      serviceType: dto.serviceType ?? 'PPPOE',
      downloadKbps: dto.downloadKbps,
      uploadKbps: dto.uploadKbps,
      burstDownloadKbps: dto.burstDownloadKbps ?? null,
      burstUploadKbps: dto.burstUploadKbps ?? null,
      burstThresholdDownloadKbps: dto.burstThresholdDownloadKbps ?? null,
      burstThresholdUploadKbps: dto.burstThresholdUploadKbps ?? null,
      burstTimeSec: dto.burstTimeSec ?? null,
      validityDays: dto.validityDays ?? 30,
      dataLimitMb: dto.dataLimitMb ?? null,
      fupDownloadKbps: dto.fupDownloadKbps ?? null,
      fupUploadKbps: dto.fupUploadKbps ?? null,
      ipPoolId: dto.ipPoolId || null,
      sharedUsers: dto.sharedUsers ?? 1,
      isActive: dto.isActive ?? true,
      description: dto.description || null,
    } as const;
    await this.validate(data);
    try {
      const plan = await this.prisma.$transaction(async (tx) => {
        const created = await tx.plan.create({
          data: {
            ...data,
            ...((await this.availabilityData(dto, true)) as Prisma.PlanUncheckedCreateInput),
            price: new Prisma.Decimal(dto.price),
            radiusGroup: `plan_${randomBytes(6).toString('hex')}`,
          },
        });
        await this.radius.syncPlan(created.id, tx);
        return created;
      });
      await this.audit.log({ actor, action: 'plan.create', entityType: 'plan', entityId: plan.id, meta: { name: plan.name }, ip });
      return this.get(plan.id);
    } catch (e) {
      this.conflict(e);
    }
  }

  async get(id: string): Promise<PlanDto> {
    const p = await this.prisma.plan.findUnique({ where: { id }, include: planInclude });
    if (!p) throw new NotFoundException('Plan not found');
    return toPlanDto(p);
  }

  async update(actor: AuthUser, id: string, dto: UpdatePlanDto, ip: string | null): Promise<PlanDto & { liveUpdates: number }> {
    const existing = await this.prisma.plan.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Plan not found');
    const { price, code, availability, branchIds, resellerIds, ...rest } = dto;
    const access = await this.availabilityData({ code, availability, branchIds, resellerIds }, false);
    const merged = { ...existing, ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) };
    if (merged.ipPoolId === '') merged.ipPoolId = null;
    await this.validate(merged);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.plan.update({
          where: { id },
          data: {
            ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
            ...access,
            ipPoolId: rest.ipPoolId === undefined ? undefined : rest.ipPoolId || null,
            ...(price !== undefined ? { price: new Prisma.Decimal(price) } : {}),
          },
        });
        await this.radius.syncPlan(id, tx);
      });
    } catch (e) {
      this.conflict(e);
    }
    const changes = Object.keys(dto).filter((k) => dto[k as keyof UpdatePlanDto] !== undefined);
    await this.audit.log({ actor, action: 'plan.update', entityType: 'plan', entityId: id, meta: { fields: changes }, ip });

    // Push the new speed to customers who are online now. Runs in the background.
    const rateChanged = RATE_FIELDS.some((f) => dto[f] !== undefined && dto[f] !== existing[f]);
    let liveUpdates = 0;
    if (rateChanged) {
      const online = await this.onlineCustomers(id);
      liveUpdates = online.length;
      void this.pushRates(id, online).catch((e) => this.logger.error(`Pushing plan ${id} speeds failed`, e));
    }
    return { ...(await this.get(id)), liveUpdates };
  }

  private async onlineCustomers(planId: string) {
    const customers = await this.prisma.customer.findMany({
      where: { planId, status: 'ACTIVE' },
      select: { pppoeUsername: true, fupActive: true },
    });
    if (!customers.length) return [];
    const online = await this.prisma.radAcct.findMany({
      where: { acctstoptime: null, username: { in: customers.map((c) => c.pppoeUsername) } },
      select: { username: true },
      distinct: ['username'],
    });
    const set = new Set(online.map((o) => o.username));
    return customers.filter((c) => set.has(c.pppoeUsername));
  }

  private async pushRates(planId: string, customers: { pppoeUsername: string; fupActive: boolean }[]) {
    const plan = await this.prisma.plan.findUniqueOrThrow({ where: { id: planId } });
    for (const c of customers) {
      await this.sessions.changeUserRate(c.pppoeUsername, currentRateLimit(plan, c.fupActive));
    }
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const p = await this.prisma.plan.findUnique({ where: { id }, include: { _count: { select: { customers: true } } } });
    if (!p) throw new NotFoundException('Plan not found');
    if (p._count.customers > 0) {
      throw new ConflictException(`${p._count.customers} customers use this plan. Move them to another plan, or turn this one off instead.`);
    }
    await this.prisma.$transaction(async (tx) => {
      await this.radius.deletePlanGroups(p.radiusGroup, tx);
      await tx.plan.delete({ where: { id } });
    });
    await this.audit.log({ actor, action: 'plan.delete', entityType: 'plan', entityId: id, meta: { name: p.name }, ip });
  }
}

@Controller('plans')
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  /** Every role that can see customers can see plans (needed to assign one). */
  @Get()
  @RequirePermissions('customers.read')
  list(@CurrentUser() u: AuthUser, @Query('all') all?: string) {
    return this.plans.list(u, all === '1');
  }

  @Post()
  @RequirePermissions('network.write')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreatePlanDto, @Req() req: Request) {
    return this.plans.create(u, dto, req.ip ?? null);
  }

  @Patch(':id')
  @RequirePermissions('network.write')
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdatePlanDto, @Req() req: Request) {
    return this.plans.update(u, id, dto, req.ip ?? null);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('network.write')
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.plans.remove(u, id, req.ip ?? null);
  }
}
