/**
 * Alerts for staff: shown under the bell in the admin and sent to the Telegram "Router / NAS / network alerts"
 * group. Each alert is visible only to staff holding its permission.
 */
import { Controller, ForbiddenException, Get, Global, HttpCode, Injectable, Logger, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Permission, StaffAlertDto } from '@isp/shared';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { TelegramHub } from '../telegram/telegram.module';

@Injectable()
export class StaffAlertsService {
  private readonly log = new Logger('StaffAlerts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly hub: TelegramHub,
  ) {}

  /** Records an alert and sends it to Telegram. Never throws: an alert must not break the action that raised it. */
  async raise(a: { kind: string; title: string; body: string; permission: Permission; meta?: Record<string, unknown>; telegram?: string }) {
    try {
      await this.prisma.staffAlert.create({
        data: { kind: a.kind, title: a.title.slice(0, 200), body: a.body.slice(0, 60_000), permission: a.permission, meta: (a.meta ?? undefined) as Prisma.InputJsonValue | undefined },
      });
    } catch (e) {
      this.log.error(`Could not save alert "${a.title}": ${(e as Error).message}`);
    }
    try {
      await this.hub.event('nas_alerts', a.telegram ?? `⚠️ ${a.title}\n${a.body}`.slice(0, 3900));
    } catch {
      /* Telegram is optional */
    }
  }

  private visible(u: AuthUser): Prisma.StaffAlertWhereInput {
    if (u.kind !== 'staff') throw new ForbiddenException('Staff access only');
    return { permission: { in: [...(u.permissions ?? [])] } };
  }

  async list(u: AuthUser, show: 'open' | 'all'): Promise<{ open: number; items: StaffAlertDto[] }> {
    const where = { ...this.visible(u), ...(show === 'open' ? { resolvedAt: null } : {}) };
    const [open, rows] = await Promise.all([
      this.prisma.staffAlert.count({ where: { ...this.visible(u), resolvedAt: null } }),
      this.prisma.staffAlert.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 }),
    ]);
    const staffIds = [...new Set(rows.map((r) => r.resolvedById).filter(Boolean) as string[])];
    const names = new Map((await this.prisma.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    return {
      open,
      items: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body,
        meta: (r.meta as Record<string, unknown> | null) ?? null,
        createdAt: r.createdAt.toISOString(),
        resolvedAt: r.resolvedAt?.toISOString() ?? null,
        resolvedBy: r.resolvedById ? names.get(r.resolvedById) ?? null : null,
      })),
    };
  }

  async count(u: AuthUser) {
    return { open: await this.prisma.staffAlert.count({ where: { ...this.visible(u), resolvedAt: null } }) };
  }

  async resolve(u: AuthUser, id: string) {
    const a = await this.prisma.staffAlert.findFirst({ where: { id, ...this.visible(u) } });
    if (!a) throw new NotFoundException('Alert not found');
    if (!a.resolvedAt) await this.prisma.staffAlert.update({ where: { id }, data: { resolvedAt: new Date(), resolvedById: u.id } });
    return { ok: true };
  }
}

@Controller('staff-alerts')
export class StaffAlertsController {
  constructor(private readonly alerts: StaffAlertsService) {}

  @Get()
  @RequirePermissions()
  list(@CurrentUser() u: AuthUser, @Query('show') show?: string) {
    return this.alerts.list(u, show === 'all' ? 'all' : 'open');
  }

  @Get('count')
  @RequirePermissions()
  count(@CurrentUser() u: AuthUser) {
    return this.alerts.count(u);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequirePermissions()
  resolve(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.alerts.resolve(u, id);
  }
}

@Global()
@Module({ controllers: [StaffAlertsController], providers: [StaffAlertsService], exports: [StaffAlertsService] })
export class StaffAlertsModule {}
