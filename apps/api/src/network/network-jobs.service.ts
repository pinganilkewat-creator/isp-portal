import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AuditService } from '../audit/audit.service';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CustomersService } from './customers';
import { hasApiAccess } from './router-access';
import { RoutersService } from './routers';
import { currentRateLimit, planHasFup, RadiusSyncService } from './radius-sync.service';
import { SessionControlService } from './session-control.service';

const SYSTEM = { kind: 'system' as const, id: null, label: 'scheduler' };
const BATCH = 200;

/** Background jobs. Each one skips a run if the previous run is still going. */
@Injectable()
export class NetworkJobsService {
  private readonly logger = new Logger(NetworkJobsService.name);
  private running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly radius: RadiusSyncService,
    private readonly sessions: SessionControlService,
    private readonly customers: CustomersService,
    private readonly audit: AuditService,
    private readonly routers: RoutersService,
    private readonly notify: NotificationsService,
  ) {}

  /** Every 5 minutes: health-check routers that have an API login, and alert staff when one goes down or comes back. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  checkRouters() {
    return this.once('router-health', async () => {
      await this.checkRoutersNow();
    });
  }

  async checkRoutersNow() {
    const list = await this.prisma.router.findMany({ where: { apiHost: { not: null } } });
    for (const r of list) {
      if (!hasApiAccess(r)) continue;
      const result = await this.routers.check(r.id).catch((e: Error) => ({ ok: false, message: e.message }));
      if (r.lastCheckOk !== null && r.lastCheckOk !== result.ok) {
        await this.audit.log({ actor: SYSTEM, action: result.ok ? 'router.up' : 'router.down', entityType: 'router', entityId: r.id, meta: { name: r.name, message: result.message } });
      }
      if (!result.ok || r.lastCheckOk === false) await this.notify.routerAlert(r, result.ok, result.message ?? '');
    }
  }

  private async once(name: string, fn: () => Promise<void>) {
    if (!env().jobsEnabled || this.running.has(name)) return;
    this.running.add(name);
    try {
      await fn();
    } catch (e) {
      this.logger.error(`Job ${name} failed`, e as Error);
    } finally {
      this.running.delete(name);
    }
  }

  /** Every minute: block customers whose expiry date has passed and end their sessions. */
  @Cron(CronExpression.EVERY_MINUTE)
  expireCustomers() {
    return this.once('expire', async () => {
      // The Automation page can switch this off; ended lines then stay Active until someone changes them.
      const rule = (await this.prisma.setting.findUnique({ where: { key: 'automation' } }))?.value as { autoExpire?: { enabled?: boolean } } | undefined;
      if (rule?.autoExpire?.enabled === false) return;
      const due = await this.prisma.customer.findMany({
        where: { status: 'ACTIVE', expiresAt: { lte: new Date() } },
        take: BATCH,
        select: { id: true, pppoeUsername: true, expiresAt: true },
      });
      for (const c of due) {
        await this.prisma.$transaction(async (tx) => {
          await tx.customer.update({ where: { id: c.id }, data: { status: 'EXPIRED' } });
          await this.radius.syncCustomer(c.id, {}, tx);
        });
        const results = await this.sessions.disconnectUser(c.pppoeUsername);
        await this.audit.log({
          actor: SYSTEM,
          action: 'customer.expired',
          entityType: 'customer',
          entityId: c.id,
          meta: { expiresAt: c.expiresAt?.toISOString(), disconnected: results.filter((r) => r.ok).length },
        });
      }
      if (due.length) this.logger.log(`Expired ${due.length} customers`);
    });
  }

  /** Every 10 minutes: move customers over their data cap to the plan's FUP speed. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  enforceFup() {
    return this.once('fup', async () => {
      const candidates = await this.prisma.customer.findMany({
        where: { status: 'ACTIVE', fupActive: false, plan: { dataLimitMb: { not: null } } },
        include: { plan: true },
      });
      let moved = 0;
      for (const c of candidates) {
        if (!c.plan) continue;
        const cycle = this.customers.cycleStart(c);
        const used = await this.customers.usageSince(c.pppoeUsername, cycle);
        const limit = c.plan.dataLimitMb! * 1_000_000;
        // 80 % warning, once per package period
        if (used >= limit * 0.8) {
          const pct = Math.min(100, Math.floor((used / limit) * 100));
          await this.notify.toCustomer('QUOTA_80', c.id, { percent: pct >= 100 ? 100 : 80 }, { dedupeKey: `Q80:${c.id}:${cycle.toISOString()}`, respectQuietHours: true }).catch(() => undefined);
        }
        if (used < limit || !planHasFup(c.plan)) continue;

        await this.prisma.$transaction(async (tx) => {
          await tx.customer.update({ where: { id: c.id }, data: { fupActive: true } });
          await this.radius.syncCustomer(c.id, {}, tx);
        });
        await this.sessions.changeUserRate(c.pppoeUsername, currentRateLimit(c.plan, true));
        await this.audit.log({
          actor: SYSTEM,
          action: 'customer.fup_on',
          entityType: 'customer',
          entityId: c.id,
          meta: { usedMb: Math.round(used / 1_000_000), capMb: c.plan.dataLimitMb },
        });
        moved++;
      }
      if (moved) this.logger.log(`Moved ${moved} customers to FUP speed`);
    });
  }
}
