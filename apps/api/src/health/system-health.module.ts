/**
 * System health: database, RADIUS activity, GenieACS, routers and OLTs, background jobs, disk and backups.
 * Every 5 minutes the checks run in the background; a check that turns bad (or recovers) is posted to
 * the Telegram network-alerts group once.
 */
import { Controller, Get, Injectable, Logger, Module, Query } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { statfsSync, readdirSync, statSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import type { HealthCheck, SystemHealth } from '@isp/shared';
import { RequirePermissions } from '../auth/decorators';
import { env } from '../config/env';
import { AcsService } from '../devices/acs.service';
import { DevicesModule } from '../devices/devices.module';
import { PrismaService } from '../prisma/prisma.service';
import { TelegramHub } from '../telegram/telegram.module';

const MIN = 60_000;
const STATE_KEY = 'health.state';
const backupDir = () => process.env.BACKUP_DIR || '/var/backups/isp-portal';
const ago = (ms: number) => (ms < MIN ? 'just now' : ms < 3_600_000 ? `${Math.round(ms / MIN)} min ago` : ms < 172_800_000 ? `${Math.round(ms / 3_600_000)} h ago` : `${Math.round(ms / 86_400_000)} days ago`);

@Injectable()
export class SystemHealthService {
  private readonly log = new Logger('Health');

  constructor(
    private readonly prisma: PrismaService,
    private readonly acs: AcsService,
    private readonly hub: TelegramHub,
  ) {}

  async run(): Promise<SystemHealth> {
    const checks: HealthCheck[] = [];
    const now = Date.now();
    const add = (c: HealthCheck) => checks.push(c);

    // Database
    const t0 = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const ms = Date.now() - t0;
      add({ key: 'db', group: 'core', label: 'Database (MariaDB)', state: ms > 500 ? 'warn' : 'ok', detail: `Answers in ${ms} ms`, value: ms });
      const off = await this.prisma.dbTimeOffsetSeconds();
      add({ key: 'db-tz', group: 'core', label: 'Database time zone', state: off === 0 ? 'ok' : 'fail', detail: off === 0 ? 'UTC (correct)' : `Offset ${off / 3600} h: session times and usage will be wrong. Set default-time-zone='+00:00'.` });
      const size = await this.prisma.$queryRaw<{ mb: number | null }[]>(Prisma.sql`SELECT ROUND(SUM(data_length + index_length) / 1048576) AS mb FROM information_schema.tables WHERE table_schema = DATABASE()`);
      const acctRows = await this.prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT TABLE_ROWS AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'radacct'`);
      add({ key: 'db-size', group: 'storage', label: 'Database size', state: 'ok', detail: `${Number(size[0]?.mb ?? 0)} MB · about ${Number(acctRows[0]?.n ?? 0).toLocaleString()} session records`, value: Number(size[0]?.mb ?? 0) });
    } catch (e) {
      add({ key: 'db', group: 'core', label: 'Database (MariaDB)', state: 'fail', detail: (e as Error).message.slice(0, 200) });
    }

    // RADIUS: judged by activity, since FreeRADIUS writes every login and interim update to the database
    const [lastAuth, lastAcct, online] = await Promise.all([
      this.prisma.radPostAuth.findFirst({ orderBy: { id: 'desc' }, select: { authdate: true } }).catch(() => null),
      this.prisma.radAcct.findFirst({ where: { acctstoptime: null }, orderBy: { acctupdatetime: 'desc' }, select: { acctupdatetime: true, acctstarttime: true } }).catch(() => null),
      this.prisma.radAcct.count({ where: { acctstoptime: null } }).catch(() => 0),
    ]);
    const acctAt = lastAcct?.acctupdatetime ?? lastAcct?.acctstarttime ?? null;
    if (!acctAt && !lastAuth) add({ key: 'radius', group: 'core', label: 'RADIUS (FreeRADIUS)', state: 'off', detail: 'No RADIUS activity recorded yet.' });
    else {
      const quiet = acctAt ? now - acctAt.getTime() : Infinity;
      add({
        key: 'radius',
        group: 'core',
        label: 'RADIUS (FreeRADIUS)',
        state: online > 0 && quiet > 30 * MIN ? 'fail' : quiet > 15 * MIN && online > 0 ? 'warn' : 'ok',
        detail: `${online} sessions online · last accounting update ${acctAt ? ago(quiet) : 'never'} · last login ${lastAuth ? ago(now - lastAuth.authdate.getTime()) : 'never'}${online > 0 && quiet > 30 * MIN ? '. Routers stopped sending updates: is FreeRADIUS running, or did routers lose it?' : ''}`,
        value: Math.round(quiet / MIN),
      });
    }

    // GenieACS
    if (!this.acs.enabled) add({ key: 'acs', group: 'network', label: 'GenieACS (TR-069)', state: 'off', detail: 'Not configured' });
    else {
      const a0 = Date.now();
      try {
        await this.acs.acs.ping();
        add({ key: 'acs', group: 'network', label: 'GenieACS (TR-069)', state: 'ok', detail: `NBI answers in ${Date.now() - a0} ms`, value: Date.now() - a0 });
      } catch (e) {
        add({ key: 'acs', group: 'network', label: 'GenieACS (TR-069)', state: 'fail', detail: (e as Error).message.slice(0, 200) });
      }
    }

    // Routers and OLTs (from the monitor and the OLT poller)
    const [mon, olts] = await Promise.all([
      this.prisma.monitorTarget.findMany({ where: { enabled: true }, select: { kind: true, name: true, state: true, lastCheckAt: true } }),
      this.prisma.olt.findMany({ where: { isActive: true }, select: { name: true, status: true, lastPollAt: true } }),
    ]);
    const routersDown = mon.filter((m) => m.kind === 'ROUTER' && m.state === 'DOWN');
    const routersAll = mon.filter((m) => m.kind === 'ROUTER');
    add({ key: 'routers', group: 'network', label: 'Routers (NAS)', state: routersAll.length === 0 ? 'off' : routersDown.length ? 'fail' : 'ok', detail: routersAll.length === 0 ? 'None monitored' : routersDown.length ? `Down: ${routersDown.map((r) => r.name).join(', ')}` : `All ${routersAll.length} answering` });
    const oltBad = olts.filter((o) => o.status !== 'ONLINE' && o.status !== 'UNKNOWN');
    add({ key: 'olts', group: 'network', label: 'OLTs', state: olts.length === 0 ? 'off' : oltBad.length ? 'warn' : 'ok', detail: olts.length === 0 ? 'None added' : oltBad.length ? oltBad.map((o) => `${o.name}: ${o.status.toLowerCase()}`).join(', ') : `All ${olts.length} reachable` });
    const otherDown = mon.filter((m) => m.kind !== 'ROUTER' && m.state === 'DOWN');
    if (otherDown.length) add({ key: 'devices', group: 'network', label: 'Other monitored devices', state: 'warn', detail: `Down: ${otherDown.map((m) => m.name).slice(0, 8).join(', ')}` });

    // Background jobs
    if (!env().jobsEnabled) add({ key: 'jobs', group: 'jobs', label: 'Background jobs', state: 'warn', detail: 'Switched off on this server (JOBS_ENABLED=0): no expiry, sync, alerts or polling here.' });
    else {
      const lastPing = mon.reduce<Date | null>((m, x) => (x.lastCheckAt && (!m || x.lastCheckAt > m) ? x.lastCheckAt : m), null);
      if (mon.length) add({ key: 'job-monitor', group: 'jobs', label: 'Ping monitor (every minute)', state: lastPing && now - lastPing.getTime() < 5 * MIN ? 'ok' : 'fail', detail: lastPing ? `Last ran ${ago(now - lastPing.getTime())}` : 'Never ran' });
      const sync = (await this.prisma.setting.findUnique({ where: { key: 'acs.sync' } }))?.value as { at?: string; error?: string | null } | undefined;
      if (this.acs.enabled) add({ key: 'job-acs', group: 'jobs', label: 'ONT sync (GenieACS)', state: sync?.error ? 'fail' : sync?.at && now - Date.parse(sync.at) < 30 * MIN ? 'ok' : 'warn', detail: sync?.at ? `Last ${ago(now - Date.parse(sync.at))}${sync.error ? `: ${sync.error}` : ''}` : 'Not run yet' });
      const lastPoll = olts.reduce<Date | null>((m, x) => (x.lastPollAt && (!m || x.lastPollAt > m) ? x.lastPollAt : m), null);
      if (olts.length) add({ key: 'job-olt', group: 'jobs', label: 'OLT poller (every 5 minutes)', state: lastPoll && now - lastPoll.getTime() < 20 * MIN ? 'ok' : 'warn', detail: lastPoll ? `Last ${ago(now - lastPoll.getTime())}` : 'Not run yet' });
      const bots = await this.prisma.telegramBot.findMany({ where: { isActive: true }, select: { name: true, lastError: true } });
      if (bots.length) add({ key: 'telegram', group: 'jobs', label: 'Telegram bots', state: bots.some((b) => b.lastError) ? 'warn' : 'ok', detail: bots.some((b) => b.lastError) ? bots.filter((b) => b.lastError).map((b) => `${b.name}: ${b.lastError}`).join('; ').slice(0, 200) : `${bots.length} connected` });
      const smsFailed = await this.prisma.smsMessage.count({ where: { status: 'FAILED', createdAt: { gte: new Date(now - 3_600_000) } } });
      const smsSent = await this.prisma.smsMessage.count({ where: { status: 'SENT', createdAt: { gte: new Date(now - 3_600_000) } } });
      add({ key: 'sms', group: 'jobs', label: 'SMS sending (last hour)', state: smsFailed > 5 && smsFailed > smsSent ? 'fail' : smsFailed > 0 ? 'warn' : 'ok', detail: `${smsSent} sent, ${smsFailed} failed` });
    }

    // Disk and backups
    try {
      const s = statfsSync(process.cwd());
      const freePct = Math.round((Number(s.bavail) / Number(s.blocks)) * 100);
      const freeGb = (Number(s.bavail) * Number(s.bsize)) / 1e9;
      add({ key: 'disk', group: 'storage', label: 'Disk space', state: freePct < 5 ? 'fail' : freePct < 15 ? 'warn' : 'ok', detail: `${freeGb.toFixed(1)} GB free (${freePct}%)`, value: freePct });
    } catch {
      /* statfs not available */
    }
    const BACKUP_DIR = backupDir();
    if (!existsSync(BACKUP_DIR)) add({ key: 'backup', group: 'storage', label: 'Backups', state: 'warn', detail: `No backup folder at ${BACKUP_DIR}. Set up deploy/raspberry-pi/backup.sh (daily cron) or BACKUP_DIR.` });
    else {
      let names: string[] = [];
      try {
        names = readdirSync(BACKUP_DIR);
      } catch {
        add({ key: 'backup', group: 'storage', label: 'Backups', state: 'warn', detail: `Can't read ${BACKUP_DIR}: let the API user list it (backup.sh sets this).` });
      }
      const files = names.filter((f) => /^isp-.*\.sql\.gz$/.test(f)).map((f) => ({ f, t: statSync(`${BACKUP_DIR}/${f}`).mtimeMs, size: statSync(`${BACKUP_DIR}/${f}`).size }));
      const newest = files.sort((a, b) => b.t - a.t)[0];
      if (names.length || !checks.some((c) => c.key === 'backup')) add({ key: 'backup', group: 'storage', label: 'Backups', state: !newest ? 'fail' : now - newest.t > 36 * 3_600_000 ? 'warn' : newest.size < 1024 ? 'fail' : 'ok', detail: newest ? `Newest ${newest.f} (${(newest.size / 1e6).toFixed(1)} MB), ${ago(now - newest.t)}; ${files.length} kept` : 'No database backup files found' });
    }

    const overall = checks.some((c) => c.state === 'fail') ? 'fail' : checks.some((c) => c.state === 'warn') ? 'warn' : 'ok';
    const mem = process.memoryUsage().rss / 1048576;
    return { at: new Date().toISOString(), overall, checks, server: { node: process.version, uptimeSec: Math.round(process.uptime()), memoryMb: Math.round(mem), host: hostname(), jobsEnabled: env().jobsEnabled } };
  }

  /** Every 5 minutes: tell the NOC group about checks that just went bad or came back. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async watch() {
    if (!env().jobsEnabled) return;
    try {
      const h = await this.run();
      const prev = ((await this.prisma.setting.findUnique({ where: { key: STATE_KEY } }))?.value as Record<string, string> | undefined) ?? {};
      const next: Record<string, string> = {};
      const bad: string[] = [];
      const good: string[] = [];
      for (const c of h.checks) {
        next[c.key] = c.state;
        if (c.state === 'fail' && prev[c.key] !== 'fail') bad.push(`${c.label}: ${c.detail}`);
        if (prev[c.key] === 'fail' && c.state !== 'fail') good.push(c.label);
      }
      await this.prisma.setting.upsert({ where: { key: STATE_KEY }, update: { value: next }, create: { key: STATE_KEY, value: next } });
      if (bad.length) await this.hub.event('nas_alerts', `⚠️ System health on ${h.server.host}:\n${bad.map((b) => `• ${b}`).join('\n')}`).catch(() => undefined);
      if (good.length) await this.hub.event('nas_alerts', `✅ Back to normal: ${good.join(', ')}`).catch(() => undefined);
    } catch (e) {
      this.log.warn(`health watch failed: ${(e as Error).message}`);
    }
  }
}

@Controller('system/health')
export class SystemHealthController {
  constructor(private readonly s: SystemHealthService) {}

  @Get() @RequirePermissions('settings.manage') health(@Query('_') _?: string) { return this.s.run(); }
}

@Module({ imports: [DevicesModule], controllers: [SystemHealthController], providers: [SystemHealthService] })
export class SystemHealthModule {}
