/**
 * Scheduled plan changes: move a customer to another plan on a date, or when their current period ends.
 * Applied by a job every 5 minutes through the normal customer update, so RADIUS and live sessions
 * (speed change on the router) follow exactly as if staff changed it by hand.
 */
import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Logger, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { IsIn, IsISO8601, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { PERMISSIONS, type ScheduledPlanChangeDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { CustomersService, type UpdateCustomerDto } from './customers';

type Row = Awaited<ReturnType<PrismaService['scheduledPlanChange']['findMany']>>[number];

@Injectable()
export class PlanScheduleService {
  private readonly log = new Logger('PlanSchedule');
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomersService,
    private readonly audit: AuditService,
  ) {}

  private async dtos(rows: Row[]): Promise<ScheduledPlanChangeDto[]> {
    const planIds = [...new Set(rows.flatMap((r) => [r.toPlanId, r.fromPlanId]).filter((x): x is string => Boolean(x)))];
    const plans = new Map((await this.prisma.plan.findMany({ where: { id: { in: planIds } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    const staff = new Map((await this.prisma.staff.findMany({ where: { id: { in: rows.map((r) => r.createdById).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    return rows.map((r) => ({
      id: r.id,
      customerId: r.customerId,
      fromPlan: r.fromPlanId ? (plans.get(r.fromPlanId) ?? null) : null,
      toPlanId: r.toPlanId,
      toPlan: plans.get(r.toPlanId) ?? '(deleted plan)',
      applyAt: r.applyAt.toISOString(),
      atExpiry: r.atExpiry,
      status: r.status as ScheduledPlanChangeDto['status'],
      note: r.note,
      error: r.error,
      createdBy: r.createdById ? (staff.get(r.createdById) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      appliedAt: r.appliedAt?.toISOString() ?? null,
    }));
  }

  async forCustomer(actor: AuthUser, customerId: string) {
    await this.customers.get(customerId, actor); // scope check (branch / reseller)
    return this.dtos(await this.prisma.scheduledPlanChange.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take: 20 }));
  }

  async schedule(actor: AuthUser, customerId: string, d: { toPlanId: string; when: 'date' | 'expiry'; applyAt?: string; note?: string }, ip: string | null) {
    const c = await this.customers.get(customerId, actor);
    const plan = await this.prisma.plan.findUnique({ where: { id: d.toPlanId } });
    if (!plan) throw new BadRequestException('That plan does not exist');
    if (plan.id === c.planId) throw new BadRequestException('The customer is already on that plan');
    let applyAt: Date;
    if (d.when === 'expiry') {
      if (!c.expiresAt) throw new BadRequestException('This customer has no expiry date; pick a date instead');
      applyAt = new Date(c.expiresAt);
      if (applyAt.getTime() < Date.now()) throw new BadRequestException('The current period has already ended: change the plan now instead');
    } else {
      if (!d.applyAt) throw new BadRequestException('Pick the date and time');
      applyAt = new Date(d.applyAt);
      if (!(applyAt.getTime() > Date.now() + 60_000)) throw new BadRequestException('Pick a time in the future');
      if (applyAt.getTime() > Date.now() + 366 * 86_400_000) throw new BadRequestException('Pick a date within a year');
    }
    const pending = await this.prisma.scheduledPlanChange.findFirst({ where: { customerId, status: 'PENDING' } });
    if (pending) throw new BadRequestException('A plan change is already scheduled for this customer; cancel it first');
    const row = await this.prisma.scheduledPlanChange.create({ data: { customerId, fromPlanId: c.planId, toPlanId: plan.id, applyAt, atExpiry: d.when === 'expiry', note: d.note?.trim() || null, createdById: actor.id } });
    await this.audit.log({ actor, action: 'plan.schedule', entityType: 'customer', entityId: customerId, meta: { to: plan.name, applyAt: applyAt.toISOString(), atExpiry: d.when === 'expiry' }, ip });
    return (await this.dtos([row]))[0];
  }

  async cancel(actor: AuthUser, id: string, ip: string | null) {
    const r = await this.prisma.scheduledPlanChange.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Not found');
    await this.customers.get(r.customerId, actor);
    if (r.status !== 'PENDING') throw new BadRequestException(`It is already ${r.status.toLowerCase()}`);
    await this.prisma.scheduledPlanChange.update({ where: { id }, data: { status: 'CANCELLED' } });
    await this.audit.log({ actor, action: 'plan.schedule.cancel', entityType: 'customer', entityId: r.customerId, ip });
    return { ok: true };
  }

  /** Every 5 minutes: apply the changes that are due. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick() {
    if (!env().jobsEnabled || this.running) return;
    this.running = true;
    try {
      await this.applyDue();
    } finally {
      this.running = false;
    }
  }

  async applyDue(now = new Date()) {
    const due = await this.prisma.scheduledPlanChange.findMany({ where: { status: 'PENDING', applyAt: { lte: now } }, orderBy: { applyAt: 'asc' }, take: 200 });
    let applied = 0;
    for (const r of due) {
      // Claim it, so two servers never apply the same change
      const claimed = await this.prisma.scheduledPlanChange.updateMany({ where: { id: r.id, status: 'PENDING' }, data: { status: 'APPLIED', appliedAt: new Date() } });
      if (!claimed.count) continue;
      const creator = r.createdById ? await this.prisma.staff.findUnique({ where: { id: r.createdById }, select: { name: true } }) : null;
      const actor: AuthUser = { id: r.createdById ?? 'system', kind: 'staff', role: 'SUPER_ADMIN', label: `Scheduled plan change (by ${creator?.name ?? 'staff'})`, permissions: [...PERMISSIONS] };
      try {
        const c = await this.prisma.customer.findUnique({ where: { id: r.customerId }, select: { planId: true } });
        if (!c) throw new Error('Customer no longer exists');
        if (c.planId !== r.toPlanId) await this.customers.update(actor, r.customerId, { planId: r.toPlanId } as UpdateCustomerDto, null);
        applied++;
      } catch (e) {
        await this.prisma.scheduledPlanChange.update({ where: { id: r.id }, data: { status: 'FAILED', error: (e as Error).message.slice(0, 255) } });
        this.log.warn(`plan change ${r.id} failed: ${(e as Error).message}`);
      }
    }
    return { due: due.length, applied };
  }
}

class ScheduleDto {
  @IsString() toPlanId: string;
  @IsIn(['date', 'expiry']) when: 'date' | 'expiry';
  @IsOptional() @IsISO8601() applyAt?: string;
  @IsOptional() @IsString() @MaxLength(255) note?: string;
}

@Controller('plan-changes')
export class PlanScheduleController {
  constructor(private readonly s: PlanScheduleService) {}

  @Get('customer/:id') @RequirePermissions('customers.read') list(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.s.forCustomer(u, id); }
  @Post('customer/:id') @RequirePermissions('customers.write') schedule(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: ScheduleDto, @Req() r: Request) { return this.s.schedule(u, id, d, r.ip ?? null); }
  @Post(':id/cancel') @HttpCode(200) @RequirePermissions('customers.write') cancel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.s.cancel(u, id, r.ip ?? null); }
}
