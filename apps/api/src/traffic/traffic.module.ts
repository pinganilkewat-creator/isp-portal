/**
 * Live bandwidth from the MikroTik routers (RouterOS API: /interface/monitor-traffic) and
 * top data users from RADIUS accounting.
 */
import { BadRequestException, Controller, Get, Injectable, Module, NotFoundException, Param, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import type { LiveRate, RouterTraffic, TopUser } from '@isp/shared';
import { RequirePermissions } from '../auth/decorators';
import { withRouterOs } from '../lib/routeros/client';
import { hasApiAccess, routerOsOptions } from '../network/router-access';
import { PrismaService } from '../prisma/prisma.service';

const num = (v: string | undefined) => (v === undefined || v === '' ? 0 : Number(v) || 0);
/** Interfaces worth graphing on a router (not the hundreds of dynamic PPPoE ones). */
const GRAPH_TYPES = /^(ether|vlan|bridge|bond|sfp|wlan|wireguard|eoip|gre|l2tp-out|pppoe-out|ovpn-out|lte|vrrp)/;

@Injectable()
export class TrafficService {
  constructor(private readonly prisma: PrismaService) {}

  private async router(where: { id?: string; nasIp?: string }) {
    const r = await this.prisma.router.findFirst({ where });
    if (!r) throw new NotFoundException('Router not found');
    if (!hasApiAccess(r)) throw new BadRequestException(`${r.name} has no API login set up (Routers → edit → API), so live traffic can't be read`);
    return r;
  }

  /** The customer's PPPoE interface on the router their session is on, measured right now. */
  async customer(id: string): Promise<LiveRate> {
    const c = await this.prisma.customer.findUnique({ where: { id }, select: { pppoeUsername: true } });
    if (!c) throw new NotFoundException('Customer not found');
    const s = await this.prisma.radAcct.findFirst({ where: { username: c.pppoeUsername, acctstoptime: null }, orderBy: { acctstarttime: 'desc' } });
    if (!s) throw new BadRequestException('The customer is not online');
    if (!(await this.prisma.router.findFirst({ where: { nasIp: s.nasipaddress } }))) throw new BadRequestException(`The session is on ${s.nasipaddress}, which isn't added under Routers (NAS)`);
    const r = await this.router({ nasIp: s.nasipaddress });
    const iface = `<pppoe-${c.pppoeUsername}>`;
    try {
      const row = await withRouterOs(routerOsOptions(r), async (api) => (await api.run('/interface/monitor-traffic', { interface: iface, once: '' }))[0]);
      if (!row) throw new Error('no reading');
      // On the router's PPPoE interface: tx goes to the customer (their download), rx comes from them.
      return { at: new Date().toISOString(), downloadBps: num(row['tx-bits-per-second']), uploadBps: num(row['rx-bits-per-second']), interface: iface, router: r.name };
    } catch (e) {
      throw new BadRequestException(`${r.name}: ${(e as Error).message}`.slice(0, 200));
    }
  }

  async routerTraffic(id: string): Promise<RouterTraffic> {
    const r = await this.router({ id });
    try {
      return await withRouterOs(routerOsOptions(r), async (api) => {
        const all = await api.run('/interface/print');
        const pick = all.filter((i) => GRAPH_TYPES.test(i.type ?? '') && i.disabled !== 'true').slice(0, 32);
        const pppoeActive = all.filter((i) => (i.type ?? '') === 'pppoe-in' && i.running === 'true').length;
        const rows = pick.length ? await api.run('/interface/monitor-traffic', { interface: pick.map((i) => i.name).join(','), once: '' }) : [];
        const byName = new Map(rows.map((x) => [x.name, x]));
        return {
          at: new Date().toISOString(),
          router: r.name,
          pppoeActive,
          interfaces: pick.map((i) => ({ name: i.name, type: i.type ?? '', running: i.running === 'true', rxBps: num(byName.get(i.name)?.['rx-bits-per-second']), txBps: num(byName.get(i.name)?.['tx-bits-per-second']) })),
        };
      });
    } catch (e) {
      throw new BadRequestException(`${r.name}: ${(e as Error).message}`.slice(0, 200));
    }
  }

  /** Who used the most data: sessions that were running at any time in the window. */
  async top(days: number, limit: number): Promise<TopUser[]> {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<{ username: string; up: bigint | null; down: bigint | null }[]>`
      SELECT username, SUM(COALESCE(acctinputoctets, 0)) AS up, SUM(COALESCE(acctoutputoctets, 0)) AS down
      FROM radacct
      WHERE acctstoptime IS NULL OR acctstoptime >= ${since} OR acctstarttime >= ${since}
      GROUP BY username
      ORDER BY SUM(COALESCE(acctinputoctets, 0) + COALESCE(acctoutputoctets, 0)) DESC
      LIMIT ${limit}`;
    const cs = await this.prisma.customer.findMany({ where: { pppoeUsername: { in: rows.map((r) => r.username) } }, select: { id: true, pppoeUsername: true, fullName: true, plan: { select: { name: true } } } });
    const by = new Map(cs.map((c) => [c.pppoeUsername, c]));
    // NAS input octets = data from the customer (upload); output = to the customer (download)
    return rows.map((r) => ({ customerId: by.get(r.username)?.id ?? null, username: r.username, name: by.get(r.username)?.fullName ?? null, planName: by.get(r.username)?.plan?.name ?? null, downloadBytes: Number(r.down ?? 0), uploadBytes: Number(r.up ?? 0) }));
  }
}

class TopQuery {
  @IsOptional() @Type(() => Number) @IsIn([1, 7, 30]) days = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(200) limit = 50;
}

@Controller('traffic')
export class TrafficController {
  constructor(private readonly s: TrafficService) {}

  @Get('customer/:id') @Throttle({ default: { limit: 40, ttl: 60_000 } }) @RequirePermissions('customers.read') customer(@Param('id') id: string) { return this.s.customer(id); }
  @Get('router/:id') @Throttle({ default: { limit: 40, ttl: 60_000 } }) @RequirePermissions('network.read') router(@Param('id') id: string) { return this.s.routerTraffic(id); }
  @Get('top') @RequirePermissions('reports.read') top(@Query() q: TopQuery) { return this.s.top(q.days, q.limit); }
}

@Module({ controllers: [TrafficController], providers: [TrafficService] })
export class TrafficModule {}
