/**
 * Network status (ping monitoring of routers, OLTs and other devices) and IP address management.
 */
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Logger, Module, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { execFile } from 'node:child_process';
import { isIP } from 'node:net';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,190}$/;
const DOWN_AFTER = 3;

/** One ICMP ping with the system ping (no shell; the host is checked first). Resolves the round trip in ms, or null. */
export function ping(host: string, timeoutMs = 1000): Promise<number | null> {
  if (!HOST.test(host)) return Promise.resolve(null);
  const args = process.platform === 'darwin' ? ['-c', '1', '-W', String(timeoutMs), host] : ['-c', '1', '-W', String(Math.max(1, Math.round(timeoutMs / 1000))), '-n', host];
  return new Promise((resolve) => {
    execFile('ping', args, { timeout: timeoutMs + 1500 }, (err, stdout) => {
      if (err) return resolve(null);
      const m = /time[=<]([\d.]+)\s*ms/.exec(stdout);
      resolve(m ? Number(m[1]) : null);
    });
  });
}

// ───────────────────────── IP helpers ─────────────────────────

const toInt = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const toIp = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');

export function parseCidr(cidr: string): { network: number; prefix: number; first: number; last: number; size: number } | null {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!m || isIP(m[1]) !== 4) return null;
  const prefix = Number(m[2]);
  if (prefix < 8 || prefix > 32) return null;
  const block = 2 ** (32 - prefix);
  const network = Math.floor(toInt(m[1]) / block) * block;
  const first = prefix >= 31 ? network : network + 1;
  const last = prefix >= 31 ? network + block - 1 : network + block - 2;
  return { network, prefix, first, last, size: last - first + 1 };
}

// ───────────────────────── Service ─────────────────────────

@Injectable()
export class InfraService {
  private readonly logger = new Logger(InfraService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notify: NotificationsService,
  ) {}

  /** Keeps a monitor entry for every router and OLT. */
  private async syncTargets() {
    const [routers, olts, existing] = await Promise.all([
      this.prisma.router.findMany({ where: { isActive: true }, select: { id: true, name: true, nasIp: true, apiHost: true } }),
      this.prisma.olt.findMany({ where: { isActive: true }, select: { id: true, name: true, host: true } }),
      this.prisma.monitorTarget.findMany({ where: { kind: { in: ['ROUTER', 'OLT'] } } }),
    ]);
    const want = [...routers.map((r) => ({ kind: 'ROUTER', refId: r.id, name: r.name, host: r.apiHost || r.nasIp })), ...olts.map((o) => ({ kind: 'OLT', refId: o.id, name: o.name, host: o.host }))];
    for (const w of want) {
      const e = existing.find((x) => x.kind === w.kind && x.refId === w.refId);
      if (!e) await this.prisma.monitorTarget.create({ data: w });
      else if (e.name !== w.name || e.host !== w.host) await this.prisma.monitorTarget.update({ where: { id: e.id }, data: { name: w.name, host: w.host } });
    }
    const gone = existing.filter((e) => !want.some((w) => w.kind === e.kind && w.refId === e.refId));
    if (gone.length) await this.prisma.monitorTarget.deleteMany({ where: { id: { in: gone.map((g) => g.id) } } });
  }

  /** Pings everything once. A device is down after 3 failed checks in a row, up again at the first answer. */
  async checkAll() {
    await this.syncTargets();
    const targets = await this.prisma.monitorTarget.findMany({ where: { enabled: true } });
    const now = new Date();
    for (let i = 0; i < targets.length; i += 20) {
      await Promise.all(
        targets.slice(i, i + 20).map(async (t) => {
          const rtt = await ping(t.host);
          if (rtt !== null) {
            const changed = t.state !== 'UP';
            await this.prisma.monitorTarget.update({ where: { id: t.id }, data: { state: 'UP', failures: 0, lastCheckAt: now, lastRttMs: rtt, ...(changed ? { since: now } : {}) } });
            if (changed) {
              await this.prisma.monitorEvent.create({ data: { targetId: t.id, state: 'UP', detail: `Answering (${rtt} ms)` } });
              if (t.state === 'DOWN') void this.notify.sendStaffAlert(`${t.name} (${t.host}) is back up.`, `mon:${t.id}:up:${now.toISOString().slice(0, 16)}`).catch(() => undefined);
            }
          } else {
            const failures = t.failures + 1;
            const goesDown = failures >= DOWN_AFTER && t.state !== 'DOWN';
            await this.prisma.monitorTarget.update({ where: { id: t.id }, data: { failures, lastCheckAt: now, lastRttMs: null, ...(goesDown ? { state: 'DOWN', since: now } : {}) } });
            if (goesDown) {
              await this.prisma.monitorEvent.create({ data: { targetId: t.id, state: 'DOWN', detail: `No answer to ${failures} pings in a row` } });
              void this.notify.sendStaffAlert(`${t.name} (${t.host}) is down: no answer to ${failures} pings.`, `mon:${t.id}:down:${now.toISOString().slice(0, 16)}`).catch(() => undefined);
            }
          }
        }),
      );
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async job() {
    if (!env().jobsEnabled || this.running) return;
    this.running = true;
    try {
      await this.checkAll();
    } catch (e) {
      this.logger.error('Network check failed', e as Error);
    } finally {
      this.running = false;
    }
  }

  async status() {
    await this.syncTargets();
    const rows = await this.prisma.monitorTarget.findMany({ orderBy: [{ state: 'asc' }, { name: 'asc' }] });
    const items = rows.map((t) => ({ id: t.id, kind: t.kind, deviceType: t.deviceType, name: t.name, host: t.host, enabled: t.enabled, state: t.enabled ? t.state : 'OFF', since: t.since.toISOString(), lastCheckAt: t.lastCheckAt?.toISOString() ?? null, rttMs: t.lastRttMs, failures: t.failures, note: t.note, refId: t.refId }));
    const on = items.filter((x) => x.enabled);
    return { counts: { all: items.length, up: on.filter((x) => x.state === 'UP').length, down: on.filter((x) => x.state === 'DOWN').length, unknown: on.filter((x) => x.state === 'UNKNOWN').length, off: items.length - on.length }, items };
  }

  async history(q: { targetId?: string; days: number }) {
    const rows = await this.prisma.monitorEvent.findMany({ where: { at: { gte: new Date(Date.now() - q.days * 86_400_000) }, ...(q.targetId ? { targetId: q.targetId } : {}) }, include: { target: { select: { name: true, host: true, kind: true } } }, orderBy: { at: 'desc' }, take: 500 });
    return rows.map((e) => ({ id: e.id, targetId: e.targetId, name: e.target.name, host: e.target.host, kind: e.target.kind, state: e.state, at: e.at.toISOString(), detail: e.detail }));
  }

  async addDevice(actor: AuthUser, d: { name: string; host: string; deviceType: string; note?: string }, ip: string | null) {
    if (!HOST.test(d.host.trim())) throw new BadRequestException('Address: an IP or host name');
    const t = await this.prisma.monitorTarget.create({ data: { kind: 'CUSTOM', name: d.name.trim(), host: d.host.trim(), deviceType: d.deviceType, note: d.note?.trim() || null } });
    await this.audit.log({ actor, action: 'monitor.add', entityType: 'monitor', entityId: t.id, meta: { name: t.name, host: t.host }, ip });
    return t;
  }

  async updateTarget(actor: AuthUser, id: string, d: { enabled?: boolean; note?: string | null; name?: string; host?: string }, ip: string | null) {
    const t = await this.prisma.monitorTarget.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Not found');
    if ((d.name !== undefined || d.host !== undefined) && t.kind !== 'CUSTOM') throw new BadRequestException('Routers and OLTs are renamed on their own pages');
    if (d.host !== undefined && !HOST.test(d.host.trim())) throw new BadRequestException('Address: an IP or host name');
    const next = await this.prisma.monitorTarget.update({ where: { id }, data: { ...(d.enabled !== undefined ? { enabled: d.enabled, ...(d.enabled ? { state: 'UNKNOWN', failures: 0, since: new Date() } : {}) } : {}), ...(d.note !== undefined ? { note: d.note?.trim() || null } : {}), ...(d.name !== undefined ? { name: d.name.trim() } : {}), ...(d.host !== undefined ? { host: d.host.trim() } : {}) } });
    await this.audit.log({ actor, action: 'monitor.update', entityType: 'monitor', entityId: id, meta: d, ip });
    return next;
  }

  async removeTarget(actor: AuthUser, id: string, ip: string | null) {
    const t = await this.prisma.monitorTarget.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Not found');
    if (t.kind !== 'CUSTOM') throw new BadRequestException('Routers and OLTs are monitored while they exist; switch monitoring off instead');
    await this.prisma.monitorTarget.delete({ where: { id } });
    await this.audit.log({ actor, action: 'monitor.remove', entityType: 'monitor', entityId: id, meta: { name: t.name }, ip });
    return { ok: true };
  }

  // ───────────── IP address management ─────────────

  /** Every address in use, with what uses it. */
  private async usage() {
    const [customers, routers, olts, reservations, monitors] = await Promise.all([
      this.prisma.customer.findMany({ where: { staticIp: { not: null } }, select: { id: true, fullName: true, staticIp: true } }),
      this.prisma.router.findMany({ select: { id: true, name: true, nasIp: true, apiHost: true } }),
      this.prisma.olt.findMany({ select: { id: true, name: true, host: true } }),
      this.prisma.ipReservation.findMany(),
      this.prisma.monitorTarget.findMany({ where: { kind: 'CUSTOM' }, select: { name: true, host: true } }),
    ]);
    const used: { address: string; label: string; kind: string; link: string | null; reservationId?: string }[] = [];
    for (const c of customers) used.push({ address: c.staticIp!, label: c.fullName, kind: 'Customer static IP', link: `/customers/${c.id}` });
    for (const r of routers) {
      used.push({ address: r.nasIp, label: r.name, kind: 'Router (NAS IP)', link: '/routers' });
      if (r.apiHost && r.apiHost !== r.nasIp && isIP(r.apiHost) === 4) used.push({ address: r.apiHost, label: r.name, kind: 'Router (API address)', link: '/routers' });
    }
    for (const o of olts) if (isIP(o.host) === 4) used.push({ address: o.host, label: o.name, kind: 'OLT', link: '/olts' });
    for (const m of monitors) if (isIP(m.host) === 4) used.push({ address: m.host, label: m.name, kind: 'Monitored device', link: '/network-status' });
    for (const r of reservations) used.push({ address: r.address, label: r.label, kind: 'Reserved', link: null, reservationId: r.id });
    return used;
  }

  async networks() {
    const [nets, used] = await Promise.all([this.prisma.ipNetwork.findMany({ orderBy: { cidr: 'asc' } }), this.usage()]);
    return nets.map((n) => {
      const c = parseCidr(n.cidr)!;
      const inside = new Set(used.filter((u) => isIP(u.address) === 4 && toInt(u.address) >= c.first && toInt(u.address) <= c.last).map((u) => u.address));
      if (n.gateway) inside.add(n.gateway);
      return { id: n.id, cidr: n.cidr, role: n.role, gateway: n.gateway, vlan: n.vlan, description: n.description, isActive: n.isActive, size: c.size, used: inside.size, pct: c.size ? Math.round((inside.size / c.size) * 1000) / 10 : 0, firstHost: toIp(c.first), lastHost: toIp(c.last) };
    });
  }

  async network(id: string) {
    const n = await this.prisma.ipNetwork.findUnique({ where: { id } });
    if (!n) throw new NotFoundException('Network not found');
    const c = parseCidr(n.cidr)!;
    const used = (await this.usage()).filter((u) => isIP(u.address) === 4 && toInt(u.address) >= c.first && toInt(u.address) <= c.last);
    if (n.gateway && !used.some((u) => u.address === n.gateway)) used.push({ address: n.gateway, label: 'Gateway', kind: 'Gateway', link: null });
    used.sort((a, b) => toInt(a.address) - toInt(b.address));
    const taken = new Set(used.map((u) => u.address));
    const free: string[] = [];
    for (let a = c.first; a <= c.last && free.length < 10; a++) if (!taken.has(toIp(a))) free.push(toIp(a));
    const dupes = used.filter((u, i) => used.findIndex((x) => x.address === u.address) !== i).map((u) => u.address);
    return { network: (await this.networks()).find((x) => x.id === id)!, used, nextFree: free, conflicts: [...new Set(dupes)] };
  }

  async addNetwork(actor: AuthUser, d: { cidr: string; role: string; gateway?: string; vlan?: number | null; description?: string }, ip: string | null) {
    const c = parseCidr(d.cidr);
    if (!c) throw new BadRequestException('Network like 10.20.0.0/24 (prefix 8–32)');
    const cidr = `${toIp(c.network)}/${c.prefix}`;
    if (d.gateway && (isIP(d.gateway) !== 4 || toInt(d.gateway) < c.first || toInt(d.gateway) > c.last)) throw new BadRequestException('The gateway must be an address inside the network');
    const others = await this.prisma.ipNetwork.findMany();
    const overlap = others.find((o) => { const x = parseCidr(o.cidr)!; return c.network <= x.network + 2 ** (32 - x.prefix) - 1 && x.network <= c.network + 2 ** (32 - c.prefix) - 1; });
    if (overlap) throw new BadRequestException(`Overlaps ${overlap.cidr}`);
    const n = await this.prisma.ipNetwork.create({ data: { cidr, role: d.role, gateway: d.gateway || null, vlan: d.vlan ?? null, description: d.description?.trim() || null } });
    await this.audit.log({ actor, action: 'ipam.add', entityType: 'ipam', entityId: n.id, meta: { cidr }, ip });
    return n;
  }

  async updateNetwork(actor: AuthUser, id: string, d: { role?: string; gateway?: string | null; vlan?: number | null; description?: string | null; isActive?: boolean }, ip: string | null) {
    const n = await this.prisma.ipNetwork.findUnique({ where: { id } });
    if (!n) throw new NotFoundException('Network not found');
    const c = parseCidr(n.cidr)!;
    if (d.gateway && (isIP(d.gateway) !== 4 || toInt(d.gateway) < c.first || toInt(d.gateway) > c.last)) throw new BadRequestException('The gateway must be an address inside the network');
    const next = await this.prisma.ipNetwork.update({ where: { id }, data: { ...(d.role !== undefined ? { role: d.role } : {}), ...(d.gateway !== undefined ? { gateway: d.gateway || null } : {}), ...(d.vlan !== undefined ? { vlan: d.vlan } : {}), ...(d.description !== undefined ? { description: d.description?.trim() || null } : {}), ...(d.isActive !== undefined ? { isActive: d.isActive } : {}) } });
    await this.audit.log({ actor, action: 'ipam.update', entityType: 'ipam', entityId: id, meta: d, ip });
    return next;
  }

  async removeNetwork(actor: AuthUser, id: string, ip: string | null) {
    await this.prisma.ipNetwork.delete({ where: { id } }).catch(() => { throw new NotFoundException('Network not found'); });
    await this.audit.log({ actor, action: 'ipam.remove', entityType: 'ipam', entityId: id, ip });
    return { ok: true };
  }

  async reserve(actor: AuthUser, networkId: string, d: { address: string; label: string; note?: string }, ip: string | null) {
    const n = await this.prisma.ipNetwork.findUnique({ where: { id: networkId } });
    if (!n) throw new NotFoundException('Network not found');
    const c = parseCidr(n.cidr)!;
    if (isIP(d.address) !== 4 || toInt(d.address) < c.first || toInt(d.address) > c.last) throw new BadRequestException(`The address must be inside ${n.cidr}`);
    const inUse = (await this.usage()).find((u) => u.address === d.address);
    if (inUse) throw new BadRequestException(`${d.address} is already used by ${inUse.label} (${inUse.kind})`);
    const r = await this.prisma.ipReservation.create({ data: { networkId, address: d.address, label: d.label.trim(), note: d.note?.trim() || null, createdBy: actor.id } });
    await this.audit.log({ actor, action: 'ipam.reserve', entityType: 'ipam', entityId: networkId, meta: { address: d.address, label: d.label }, ip });
    return r;
  }

  async unreserve(actor: AuthUser, id: string, ip: string | null) {
    const r = await this.prisma.ipReservation.delete({ where: { id } }).catch(() => { throw new NotFoundException('Not found'); });
    await this.audit.log({ actor, action: 'ipam.unreserve', entityType: 'ipam', entityId: r.networkId, meta: { address: r.address }, ip });
    return { ok: true };
  }
}

// ───────────────────────── Controller ─────────────────────────

const ROLES = ['CUSTOMER', 'MANAGEMENT', 'INFRASTRUCTURE', 'P2P', 'PUBLIC', 'OTHER'];
const ip = (r: Request) => r.ip ?? null;

class DeviceDto {
  @IsString() @MaxLength(64) name: string;
  @IsString() @MaxLength(191) host: string;
  @IsIn(['SWITCH', 'SERVER', 'AP', 'OTHER']) deviceType: string;
  @IsOptional() @IsString() @MaxLength(255) note?: string;
}
class TargetPatchDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsString() @MaxLength(255) note?: string | null;
  @IsOptional() @IsString() @MaxLength(64) name?: string;
  @IsOptional() @IsString() @MaxLength(191) host?: string;
}
class HistoryQuery {
  @IsOptional() @IsString() targetId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days = 7;
}
class NetworkDto {
  @IsString() @MaxLength(43) cidr: string;
  @IsIn(ROLES) role: string;
  @IsOptional() @IsString() @MaxLength(45) gateway?: string;
  @IsOptional() @IsInt() @Min(1) @Max(4094) vlan?: number | null;
  @IsOptional() @IsString() @MaxLength(255) description?: string;
}
class NetworkPatchDto {
  @IsOptional() @IsIn(ROLES) role?: string;
  @IsOptional() @IsString() @MaxLength(45) gateway?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(4094) vlan?: number | null;
  @IsOptional() @IsString() @MaxLength(255) description?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class ReserveDto {
  @IsString() @MaxLength(45) address: string;
  @IsString() @MaxLength(80) label: string;
  @IsOptional() @IsString() @MaxLength(255) note?: string;
}

@Controller()
export class InfraController {
  constructor(private readonly s: InfraService) {}

  @Get('network-status') @RequirePermissions('network.read') status() { return this.s.status(); }
  @Get('network-status/history') @RequirePermissions('network.read') history(@Query() q: HistoryQuery) { return this.s.history(q); }
  @Post('network-status/check') @HttpCode(200) @RequirePermissions('network.read') async check() { await this.s.checkAll(); return this.s.status(); }
  @Post('network-status/devices') @RequirePermissions('network.write') add(@CurrentUser() u: AuthUser, @Body() d: DeviceDto, @Req() r: Request) { return this.s.addDevice(u, d, ip(r)); }
  @Patch('network-status/:id') @RequirePermissions('network.write') patch(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: TargetPatchDto, @Req() r: Request) { return this.s.updateTarget(u, id, d, ip(r)); }
  @Delete('network-status/:id') @RequirePermissions('network.write') remove(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.s.removeTarget(u, id, ip(r)); }

  @Get('ipam') @RequirePermissions('network.read') networks() { return this.s.networks(); }
  @Get('ipam/:id') @RequirePermissions('network.read') network(@Param('id') id: string) { return this.s.network(id); }
  @Post('ipam') @RequirePermissions('network.write') addNetwork(@CurrentUser() u: AuthUser, @Body() d: NetworkDto, @Req() r: Request) { return this.s.addNetwork(u, d, ip(r)); }
  @Patch('ipam/:id') @RequirePermissions('network.write') updateNetwork(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: NetworkPatchDto, @Req() r: Request) { return this.s.updateNetwork(u, id, d, ip(r)); }
  @Delete('ipam/:id') @RequirePermissions('network.write') removeNetwork(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.s.removeNetwork(u, id, ip(r)); }
  @Post('ipam/:id/reservations') @RequirePermissions('network.write') reserve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: ReserveDto, @Req() r: Request) { return this.s.reserve(u, id, d, ip(r)); }
  @Delete('ipam/reservations/:id') @RequirePermissions('network.write') unreserve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.s.unreserve(u, id, ip(r)); }
}

@Module({ controllers: [InfraController], providers: [InfraService], exports: [InfraService] })
export class InfraModule {}
