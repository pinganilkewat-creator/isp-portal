/**
 * Mass outage detection. Every minute, looks at PPPoE sessions that ended in the last few minutes
 * for line reasons (lost carrier / service, router reboot) and groups them by router, OLT PON port
 * and fibre box. When enough customers in one place drop at once, it opens an incident, alerts the
 * Telegram group and marks the place on the fibre map. It closes the incident when most are back.
 */
import { Controller, Get, Injectable, Logger, Module } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import type { OutageDto } from '@isp/shared';
import { RequirePermissions } from '../auth/decorators';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { TelegramHub } from '../telegram/telegram.module';

const MIN = 60_000;
const WINDOW_MIN = 5;
const LINE_CAUSES = ['Lost-Carrier', 'Lost-Service', 'NAS-Reboot', 'Admin-Reboot', 'Port-Error', 'NAS-Error', ''];
/** Thresholds: at least this many customers, and this share of the ones that were online there */
export const OUTAGE_RULES = { router: { min: 10, share: 0.3 }, pon: { min: 4, share: 0.6 }, node: { min: 3, share: 0.6 } };

interface Group {
  kind: 'router' | 'pon' | 'node';
  key: string;
  label: string;
  routerId: string | null;
  nodeId: string | null;
  dropped: Set<string>;
  base: number;
}
interface Details {
  kind: Group['kind'];
  key: string;
  nodeId: string | null;
  usernames: string[];
  base: number;
}

@Injectable()
export class OutageService {
  private readonly log = new Logger('Outage');
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly hub: TelegramHub,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick() {
    if (!env().jobsEnabled || this.running) return;
    this.running = true;
    try {
      await this.detect();
      await this.recover();
    } catch (e) {
      this.log.warn(`outage check failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Exposed for tests and for "check now". */
  async detect(now = new Date()): Promise<OutageDto[]> {
    const since = new Date(now.getTime() - WINDOW_MIN * MIN);
    const ended = await this.prisma.radAcct.findMany({ where: { acctstoptime: { gte: since, lte: now }, acctterminatecause: { in: LINE_CAUSES } }, select: { username: true, nasipaddress: true } });
    if (ended.length < Math.min(OUTAGE_RULES.node.min, OUTAGE_RULES.pon.min)) return [];
    // Who reconnected already doesn't count as down
    const back = new Set((await this.prisma.radAcct.findMany({ where: { username: { in: ended.map((e) => e.username) }, acctstoptime: null }, select: { username: true } })).map((r) => r.username));
    const down = ended.filter((e) => !back.has(e.username));
    if (!down.length) return [];
    const downUsers = [...new Set(down.map((d) => d.username))];
    // Who was online shortly before (the base each group is measured against)
    const wasOnline = await this.prisma.radAcct.findMany({
      where: { acctstarttime: { lt: since }, OR: [{ acctstoptime: null }, { acctstoptime: { gte: since } }] },
      select: { username: true, nasipaddress: true },
      distinct: ['username'],
    });
    const routers = await this.prisma.router.findMany({ select: { id: true, name: true, nasIp: true } });
    const groups = new Map<string, Group>();
    const add = (g: Omit<Group, 'dropped' | 'base'>, user: string) => {
      const k = `${g.kind}:${g.key}`;
      const cur = groups.get(k) ?? { ...g, dropped: new Set<string>(), base: 0 };
      cur.dropped.add(user);
      groups.set(k, cur);
    };
    for (const d of down) {
      const r = routers.find((x) => x.nasIp === d.nasipaddress);
      add({ kind: 'router', key: d.nasipaddress, label: r?.name ?? d.nasipaddress, routerId: r?.id ?? null, nodeId: null }, d.username);
    }
    const custs = await this.prisma.customer.findMany({ where: { pppoeUsername: { in: [...new Set([...downUsers, ...wasOnline.map((w) => w.username)])] } }, select: { id: true, pppoeUsername: true, fiberNodeId: true } });
    const byUser = new Map(custs.map((c) => [c.pppoeUsername, c]));
    const onts = await this.prisma.oltOnt.findMany({ where: { customerId: { in: custs.map((c) => c.id) } }, select: { customerId: true, frame: true, slot: true, port: true, olt: { select: { id: true, name: true } } } });
    const ponOf = new Map(onts.map((o) => [o.customerId!, { key: `${o.olt.id}:${o.frame}/${o.slot}/${o.port}`, label: `${o.olt.name} PON ${o.frame}/${o.slot}/${o.port}` }]));
    const nodes = await this.prisma.fiberNode.findMany({ select: { id: true, name: true, parentId: true } });
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const chain = (id: string | null) => {
      const out: { id: string; name: string }[] = [];
      for (let at = id, hops = 0; at && hops < 20; hops++) {
        const n = nodeById.get(at);
        if (!n) break;
        out.push(n);
        at = n.parentId;
      }
      return out;
    };
    for (const u of downUsers) {
      const c = byUser.get(u);
      if (!c) continue;
      const pon = ponOf.get(c.id);
      if (pon) add({ kind: 'pon', key: pon.key, label: pon.label, routerId: null, nodeId: null }, u);
      for (const n of chain(c.fiberNodeId)) add({ kind: 'node', key: n.id, label: n.name, routerId: null, nodeId: n.id }, u);
    }
    // Bases
    for (const g of groups.values()) {
      const users = new Set<string>();
      for (const w of wasOnline) {
        const c = byUser.get(w.username);
        if (g.kind === 'router' && w.nasipaddress === g.key) users.add(w.username);
        if (g.kind === 'pon' && c && ponOf.get(c.id)?.key === g.key) users.add(w.username);
        if (g.kind === 'node' && c && chain(c.fiberNodeId).some((n) => n.id === g.key)) users.add(w.username);
      }
      for (const u of g.dropped) users.add(u);
      g.base = users.size;
    }
    const hits = [...groups.values()].filter((g) => g.dropped.size >= OUTAGE_RULES[g.kind].min && g.dropped.size / Math.max(1, g.base) >= OUTAGE_RULES[g.kind].share);
    // Report the biggest place that explains the drop: a router beats a PON beats a box; a parent box beats its children
    hits.sort((a, b) => b.dropped.size - a.dropped.size || ['router', 'pon', 'node'].indexOf(a.kind) - ['router', 'pon', 'node'].indexOf(b.kind));
    const covered = new Set<string>();
    const out: OutageDto[] = [];
    for (const g of hits) {
      const newOnes = [...g.dropped].filter((u) => !covered.has(u));
      if (newOnes.length < OUTAGE_RULES[g.kind].min) continue;
      g.dropped.forEach((u) => covered.add(u));
      out.push(await this.open(g));
    }
    return out;
  }

  private async open(g: Group): Promise<OutageDto> {
    const externalId = `${g.kind}:${g.key}`.slice(0, 120);
    const details: Details = { kind: g.kind, key: g.key, nodeId: g.nodeId, usernames: [...g.dropped].slice(0, 2000), base: g.base };
    const what = g.kind === 'router' ? 'router' : g.kind === 'pon' ? 'PON port' : 'fibre box';
    const title = `Mass disconnect: ${g.dropped.size} of ${g.base} customers on ${what} ${g.label}`.slice(0, 255);
    const existing = await this.prisma.incident.findFirst({ where: { source: 'auto', externalId, state: 'OPEN' } });
    if (existing) {
      const prev = (existing.details as unknown as Details | null)?.usernames ?? [];
      const merged = [...new Set([...prev, ...details.usernames])];
      const inc = await this.prisma.incident.update({ where: { id: existing.id }, data: { title: `Mass disconnect: ${merged.length} of ${Math.max(g.base, existing.details ? (existing.details as unknown as Details).base : 0)} customers on ${what} ${g.label}`.slice(0, 255), details: { ...details, usernames: merged } as unknown as Prisma.InputJsonValue } });
      return this.dto(inc);
    }
    // The unique key is (source, externalId): reuse a resolved row for the same place
    const inc = await this.prisma.incident.upsert({
      where: { source_externalId: { source: 'auto', externalId } },
      update: { title, severity: g.kind === 'router' ? 'critical' : 'major', state: 'OPEN', routerId: g.routerId, host: g.label.slice(0, 191), details: details as unknown as Prisma.InputJsonValue, startedAt: new Date(), resolvedAt: null, notifiedAt: null, notifiedCount: 0 },
      create: { source: 'auto', externalId, title, severity: g.kind === 'router' ? 'critical' : 'major', routerId: g.routerId, host: g.label.slice(0, 191), details: details as unknown as Prisma.InputJsonValue },
    });
    this.log.warn(title);
    await this.hub.event('nas_alerts', `🚨 ${title}. Opened ${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kathmandu' })} (Nepal time).`).catch(() => undefined);
    return this.dto(inc);
  }

  /** Closes auto incidents once at least 70% of the customers who dropped are back online. */
  async recover() {
    const open = await this.prisma.incident.findMany({ where: { source: 'auto', state: 'OPEN' } });
    for (const inc of open) {
      const d = inc.details as unknown as Details | null;
      const users = d?.usernames ?? [];
      if (!users.length) continue;
      const back = await this.prisma.radAcct.findMany({ where: { username: { in: users }, acctstoptime: null }, select: { username: true }, distinct: ['username'] });
      if (back.length / users.length >= 0.7) {
        await this.prisma.incident.update({ where: { id: inc.id }, data: { state: 'RESOLVED', resolvedAt: new Date() } });
        const mins = Math.round((Date.now() - inc.startedAt.getTime()) / MIN);
        await this.hub.event('nas_alerts', `✅ Recovered after ${mins} min: ${inc.host ?? inc.title} (${back.length} of ${users.length} back online).`).catch(() => undefined);
      }
    }
  }

  async active(): Promise<OutageDto[]> {
    return (await this.prisma.incident.findMany({ where: { source: 'auto', state: 'OPEN' }, orderBy: { startedAt: 'desc' } })).map((i) => this.dto(i));
  }

  private dto(i: { id: string; title: string; severity: string; host: string | null; routerId: string | null; startedAt: Date; details: Prisma.JsonValue }): OutageDto {
    const d = i.details as unknown as Details | null;
    return { id: i.id, title: i.title, severity: i.severity, place: i.host, kind: d?.kind ?? 'router', nodeId: d?.nodeId ?? null, routerId: i.routerId, customers: d?.usernames.length ?? 0, startedAt: i.startedAt.toISOString() };
  }
}

@Controller('outages')
export class OutageController {
  constructor(private readonly s: OutageService) {}

  @Get() @RequirePermissions('network.read') list() { return this.s.active(); }
}

@Module({ controllers: [OutageController], providers: [OutageService], exports: [OutageService] })
export class OutageModule {}
