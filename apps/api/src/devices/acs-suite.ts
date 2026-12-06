/**
 * GenieACS management beyond single-device pages: fleet overview, faults, bulk actions, tags,
 * Wi-Fi state, ping/traceroute diagnostics, raw presets and provisions, connection settings,
 * and Telegram alerts for weak signal and new faults.
 */
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Logger, NotFoundException, Param, Post, Put, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import {
  ACS_TAG_RE,
  DIAG_HOST_RE,
  diagnosticPaths,
  getOpticalStatus,
  INFORM_BUCKETS,
  informRange,
  parseWifiSecurity,
  readParam,
  readParams,
  validateAcsTag,
  wifiPaths,
  type AcsBulkAction,
  type AcsBulkResult,
  type AcsFaultDto,
  type AcsOverview,
  type AcsPresetDto,
  type AcsProvisionDto,
  type AcsSettingsDto,
  type DiagnosticKind,
  type DiagnosticResult,
  type InformBucket,
  type OpticalStatus,
  type NewWanInput,
  type WebLoginAccount,
  type WifiBandState,
  type WifiClient,
  resolveIndexedPath,
  validatePppPassword,
  validatePppUsername,
  validateVlan,
  WAN_CONNECTION_TYPES,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { AcsError, type AcsFault } from '../lib/genieacs/client';
import { tgEsc as esc } from '../lib/telegram';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { TelegramHub } from '../telegram/telegram.module';
import { AcsService } from './acs.service';
import { DevicesService } from './devices.service';

const SYNC_KEY = 'acs.sync';
const MANAGED = /^isp-portal-/;
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const str = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v));
const num = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const bool = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v) === 'true' || String(v) === '1');

async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

@Injectable()
export class AcsSuiteService {
  private readonly log = new Logger('ACS');
  private syncing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly acs: AcsService,
    private readonly devices: DevicesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly hub: TelegramHub,
  ) {
    this.hub.registerDigest('acs_faults', async () => this.faultDigest(await this.prisma.acsFault.findMany({ orderBy: { timestamp: 'desc' }, take: 2000 }), false));
  }

  // ───────────────────────── Sync ─────────────────────────

  private async weakThreshold(): Promise<number> {
    const rule = await this.prisma.notificationRule.findUnique({ where: { taskKey: 'power_high_users' } });
    return rule ? Number(rule.powerThresholdDbm) : (await this.settings.getOpticalThresholds()).weakBelow;
  }

  async lastSync(): Promise<{ at: string | null; error: string | null }> {
    const v = (await this.prisma.setting.findUnique({ where: { key: SYNC_KEY } }))?.value as { at?: string; error?: string | null } | undefined;
    return { at: v?.at ?? null, error: v?.error ?? null };
  }

  private async recordSync(error: string | null) {
    const value = { at: new Date().toISOString(), error } as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: SYNC_KEY }, update: { value }, create: { key: SYNC_KEY, value } }).catch(() => undefined);
  }

  /** Is the background sync due (Devices → Settings → sync every N minutes)? */
  async syncDue(): Promise<boolean> {
    const [{ syncMinutes }, last] = await Promise.all([this.devices.getSettings(), this.lastSync()]);
    return !last.at || Date.now() - Date.parse(last.at) >= syncMinutes * 60_000 - 20_000;
  }

  /** Devices, then faults; sends Telegram alerts for ONTs that newly dropped to the weak threshold and for new faults. */
  async runSync() {
    if (this.syncing) throw new BadRequestException('A sync is already running');
    this.syncing = true;
    try {
      const weakAt = await this.weakThreshold();
      const r = await this.devices.sync({ weakAt });
      const fresh = await this.syncFaults();
      await this.recordSync(null);
      if (r.droppedIds.length) await this.hub.event('power_high_users', await this.hub.powerHigh(weakAt, r.droppedIds)).catch(() => undefined);
      if (fresh.length) await this.hub.event('acs_faults', await this.faultDigest(fresh, true)).catch(() => undefined);
      return { devices: r.devices, linked: r.linked, readings: r.readings, missing: r.missing, weakDropped: r.droppedIds.length, newFaults: fresh.length };
    } catch (e) {
      await this.recordSync((e as Error).message.slice(0, 300));
      throw e;
    } finally {
      this.syncing = false;
    }
  }

  /** Copies GenieACS faults; returns the ones not seen before. */
  async syncFaults() {
    const live = await this.acs.acs.faults();
    const before = new Set((await this.prisma.acsFault.findMany({ select: { id: true } })).map((f) => f.id));
    const toRow = (f: AcsFault) => ({
      acsDeviceId: String(f.device).slice(0, 191),
      channel: String(f.channel ?? '').slice(0, 64),
      code: String(f.code ?? '').slice(0, 64),
      message: String(f.message ?? ''),
      detail: f.detail === undefined || f.detail === null ? null : (typeof f.detail === 'string' ? f.detail : JSON.stringify(f.detail)).slice(0, 4000),
      timestamp: new Date(f.timestamp),
      retries: Number(f.retries ?? 0),
    });
    for (const f of live) {
      const id = String(f._id).slice(0, 255);
      await this.prisma.acsFault.upsert({ where: { id }, update: toRow(f), create: { id, ...toRow(f) } });
    }
    await this.prisma.acsFault.deleteMany({ where: { id: { notIn: live.map((f) => String(f._id).slice(0, 255)) } } });
    return this.prisma.acsFault.findMany({ where: { id: { in: live.map((f) => String(f._id)).filter((id) => !before.has(id)) } } });
  }

  private async faultDigest(rows: { acsDeviceId: string; code: string; message: string; retries: number; timestamp: Date }[], isNew: boolean) {
    const devs = await this.prisma.device.findMany({ where: { acsId: { in: [...new Set(rows.map((r) => r.acsDeviceId))] } }, select: { acsId: true, serialNumber: true, productClass: true, customer: { select: { fullName: true, pppoeUsername: true } } } });
    const by = new Map(devs.map((d) => [d.acsId, d]));
    return {
      title: isNew ? '⚠️ New ACS (TR-069) faults' : '⚠️ ACS (TR-069) faults',
      lines: [`Unresolved: <b>${rows.length}</b>`],
      headers: ['Serial', 'Model', 'Customer', 'Username', 'Code', 'Message', 'Retries', 'Time (UTC)'],
      rows: rows.map((r) => {
        const d = by.get(r.acsDeviceId);
        return [d?.serialNumber ?? r.acsDeviceId, d?.productClass ?? null, d?.customer?.fullName ?? null, d?.customer?.pppoeUsername ?? null, r.code, r.message.slice(0, 120), r.retries, r.timestamp.toISOString().slice(0, 16).replace('T', ' ')];
      }),
      item: (r: (string | number | null)[]) => `• <code>${esc(r[0])}</code>${r[2] ? ` ${esc(r[2])}` : ''} — <b>${esc(r[4])}</b> ${esc(r[5])}${Number(r[6]) ? ` (×${esc(r[6])})` : ''}`,
      empty: 'No unresolved faults.',
      file: 'acs-faults',
    };
  }

  // ───────────────────────── Overview ─────────────────────────

  async overview(): Promise<AcsOverview> {
    const s = await this.devices.getSettings();
    const t = await this.settings.getOpticalThresholds();
    const now = Date.now();
    const live = { missingSince: null } as const;
    const bucketWhere = (b: InformBucket): Prisma.DeviceWhereInput => {
      const r = informRange(b, s.onlineMinutes);
      return r ? { ...live, lastInformAt: { lte: new Date(now - r[0]), ...(r[1] !== null ? { gt: new Date(now - r[1]) } : {}) } } : { ...live, lastInformAt: null };
    };
    const counts = await Promise.all(INFORM_BUCKETS.map((b) => this.prisma.device.count({ where: bucketWhere(b.key) })));
    const buckets = Object.fromEntries(INFORM_BUCKETS.map((b, i) => [b.key, counts[i]])) as Record<InformBucket, number>;
    const [total, missing, unlinked, faults, models, rx, tagRows, last] = await Promise.all([
      this.prisma.device.count({ where: live }),
      this.prisma.device.count({ where: { missingSince: { not: null } } }),
      this.prisma.device.count({ where: { ...live, customerId: null } }),
      this.prisma.acsFault.count(),
      this.prisma.device.groupBy({ by: ['productClass'], where: live, _count: { _all: true }, orderBy: { _count: { productClass: 'desc' } }, take: 30 }),
      this.prisma.device.findMany({ where: live, select: { rxPowerDbm: true } }),
      this.prisma.device.findMany({ where: { ...live, NOT: { tags: { equals: Prisma.AnyNull } } }, select: { tags: true } }),
      this.lastSync(),
    ]);
    const signal: Record<OpticalStatus, number> = { good: 0, maintenance: 0, weak: 0, overload: 0, unknown: 0 };
    for (const d of rx) signal[getOpticalStatus(d.rxPowerDbm, t)]++;
    const tagCount = new Map<string, number>();
    for (const r of tagRows) for (const tag of Array.isArray(r.tags) ? (r.tags as string[]) : []) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
    return {
      acsEnabled: this.acs.enabled,
      total,
      missing,
      unlinked,
      onlineMinutes: s.onlineMinutes,
      buckets,
      signal,
      faults,
      models: models.map((m) => ({ model: m.productClass || '(unknown)', count: m._count._all })),
      tags: [...tagCount.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count })),
      lastSyncAt: last.at,
      lastSyncError: last.error,
    };
  }

  // ───────────────────────── Faults ─────────────────────────

  async faults(): Promise<{ items: AcsFaultDto[]; live: boolean; error: string | null }> {
    let live = false;
    let error: string | null = null;
    if (this.acs.enabled) {
      try {
        await this.syncFaults();
        live = true;
      } catch (e) {
        error = (e as Error).message;
      }
    } else error = 'GenieACS is not configured';
    const rows = await this.prisma.acsFault.findMany({ orderBy: { timestamp: 'desc' }, take: 2000 });
    const devs = await this.prisma.device.findMany({ where: { acsId: { in: [...new Set(rows.map((r) => r.acsDeviceId))] } }, select: { id: true, acsId: true, serialNumber: true, productClass: true, customer: { select: { id: true, fullName: true } } } });
    const by = new Map(devs.map((d) => [d.acsId, d]));
    return {
      live,
      error,
      items: rows.map((f) => {
        const d = by.get(f.acsDeviceId);
        return {
          id: f.id,
          acsDeviceId: f.acsDeviceId,
          deviceId: d?.id ?? null,
          serial: d?.serialNumber ?? null,
          model: d?.productClass ?? null,
          customerId: d?.customer?.id ?? null,
          customerName: d?.customer?.fullName ?? null,
          channel: f.channel,
          code: f.code,
          message: f.message,
          detail: f.detail,
          timestamp: f.timestamp.toISOString(),
          retries: f.retries,
        };
      }),
    };
  }

  /**
   * retry: deletes the fault so GenieACS tries again, and pokes the ONT.
   * clear: deletes the fault and, for a task fault, the task too (it will not run again).
   */
  async resolveFaults(actor: AuthUser, ids: string[], mode: 'retry' | 'clear', ip: string | null) {
    const rows = await this.prisma.acsFault.findMany({ where: { id: { in: ids } } });
    const results = await pool(rows, 4, async (f) => {
      try {
        await this.acs.acs.deleteFault(f.id).catch((e) => {
          if ((e as AcsError).status !== 404) throw e;
        });
        const task = /^task_(.+)$/.exec(f.channel)?.[1];
        if (mode === 'clear' && task) await this.acs.acs.deleteTask(task);
        if (mode === 'retry') {
          const d = await this.prisma.device.findUnique({ where: { acsId: f.acsDeviceId }, select: { dataModel: true } });
          const root = d?.dataModel === 'TR181' ? 'Device' : 'InternetGatewayDevice';
          await this.acs.acs.createTask(f.acsDeviceId, { name: 'getParameterValues', parameterNames: [`${root}.DeviceInfo.UpTime`] }, { timeoutMs: 3000 }).catch(() => undefined);
        }
        await this.prisma.acsFault.delete({ where: { id: f.id } }).catch(() => undefined);
        return { id: f.id, ok: true, message: null as string | null };
      } catch (e) {
        return { id: f.id, ok: false, message: (e as Error).message.slice(0, 200) };
      }
    });
    await this.audit.log({ actor, action: `acs.fault.${mode}`, entityType: 'acs_fault', meta: { count: rows.length, failed: results.filter((r) => !r.ok).length }, ip });
    return { ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  }

  // ───────────────────────── Bulk and tags ─────────────────────────

  async bulk(actor: AuthUser, d: { ids: string[]; action: AcsBulkAction; tag?: string; fileId?: string; confirm?: boolean }, ip: string | null): Promise<AcsBulkResult> {
    if ((d.action === 'tag' || d.action === 'untag') && (!d.tag || validateAcsTag(d.tag))) throw new BadRequestException(validateAcsTag(d.tag ?? '') ?? 'Enter a tag');
    if (d.action === 'firmware' && !d.fileId) throw new BadRequestException('Choose a firmware file');
    if ((d.action === 'delete' || d.action === 'reboot' || d.action === 'firmware') && !d.confirm) throw new BadRequestException('Confirm this action first');
    const devs = await this.prisma.device.findMany({ where: { id: { in: d.ids } }, select: { id: true, acsId: true, serialNumber: true, tags: true } });
    const results = await pool(devs, 4, async (dev) => {
      try {
        let message: string | null = null;
        switch (d.action) {
          case 'summon':
          case 'reboot':
          case 'firmware': {
            const t = await this.devices.runTask(actor, dev.id, d.action === 'summon' ? { type: 'refresh' } : d.action === 'reboot' ? { type: 'reboot' } : { type: 'download', fileId: d.fileId! }, ip, { timeoutMs: 3000 });
            if (t.status === 'FAILED' || t.status === 'FAULT') return { id: dev.id, serial: dev.serialNumber, ok: false, message: t.message };
            message = t.status === 'DONE' ? 'Done' : 'Queued for next contact';
            break;
          }
          case 'tag':
          case 'untag':
            await this.setTag(dev, d.tag!, d.action === 'tag');
            break;
          case 'delete':
            await this.acs.acs.deleteDevice(dev.acsId).catch((e) => {
              if ((e as AcsError).status !== 404) throw e;
            });
            await this.prisma.device.delete({ where: { id: dev.id } });
            break;
        }
        return { id: dev.id, serial: dev.serialNumber, ok: true, message };
      } catch (e) {
        return { id: dev.id, serial: dev.serialNumber, ok: false, message: (e as Error).message.slice(0, 200) };
      }
    });
    if (d.action !== 'summon' && d.action !== 'reboot' && d.action !== 'firmware') {
      await this.audit.log({ actor, action: `acs.bulk.${d.action}`, entityType: 'device', meta: { count: devs.length, tag: d.tag, serials: devs.slice(0, 50).map((x) => x.serialNumber) }, ip });
    }
    return { ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  }

  private async setTag(dev: { id: string; acsId: string; tags: Prisma.JsonValue }, tag: string, add: boolean) {
    if (add) await this.acs.acs.addTag(dev.acsId, tag);
    else
      await this.acs.acs.removeTag(dev.acsId, tag).catch((e) => {
        if ((e as AcsError).status !== 404) throw e;
      });
    const cur = Array.isArray(dev.tags) ? (dev.tags as string[]) : [];
    const next = add ? [...new Set([...cur, tag])] : cur.filter((x) => x !== tag);
    await this.prisma.device.update({ where: { id: dev.id }, data: { tags: next } });
    return next;
  }

  async tag(actor: AuthUser, id: string, tag: string, add: boolean, ip: string | null) {
    const err = validateAcsTag(tag);
    if (err) throw new BadRequestException(err);
    const dev = await this.prisma.device.findUnique({ where: { id }, select: { id: true, acsId: true, serialNumber: true, tags: true } });
    if (!dev) throw new NotFoundException('Device not found');
    const tags = await this.setTag(dev, tag, add);
    await this.audit.log({ actor, action: add ? 'acs.tag.add' : 'acs.tag.remove', entityType: 'device', entityId: id, meta: { serial: dev.serialNumber, tag }, ip });
    return { tags };
  }

  // ───────────────────────── Wi-Fi state ─────────────────────────

  async wifi(id: string): Promise<WifiBandState[]> {
    const d = await this.prisma.device.findUnique({ where: { id }, include: { profile: true } });
    if (!d) throw new NotFoundException('Device not found');
    const bands: [WifiBandState['band'], string | null | undefined][] = [
      ['2.4', d.profile?.wifi24SsidPath],
      ['5', d.profile?.wifi5SsidPath],
    ];
    const bases = bands.filter(([, p]) => p).map(([, p]) => p!.replace(/\.SSID$/, ''));
    const tr181 = bases.some((b) => b.startsWith('Device.'));
    const projection = tr181 ? ['Device.WiFi'] : bases;
    const doc = bases.length ? await this.acs.acs.getDevice(d.acsId, projection) : null;
    return bands.map(([band, ssidPath]) => {
      if (!ssidPath || !doc) return { band, available: false, ssid: null, enabled: null, channel: null, autoChannel: null, security: null, securityRaw: null, at: null, broadcast: null, associated: null };
      const base = ssidPath.replace(/\.SSID$/, '');
      const radioRef = str(readParam(doc, `${base}.LowerLayers`))?.split(',')[0]?.trim() ?? null;
      const p = wifiPaths(ssidPath, radioRef);
      const ssid = readParam(doc, ssidPath);
      let node: unknown = doc;
      for (const k of ssidPath.split('.')) node = (node as Record<string, unknown> | undefined)?.[k];
      const ts = (node as { _timestamp?: string } | undefined)?._timestamp ?? null;
      const secRaw = str(readParam(doc, p.security));
      return {
        band,
        available: ssid !== undefined,
        ssid: str(ssid),
        enabled: bool(readParam(doc, p.enable)),
        channel: num(readParam(doc, p.channel)),
        autoChannel: bool(readParam(doc, p.autoChannel)),
        security: parseWifiSecurity(secRaw),
        securityRaw: secRaw,
        at: ts,
        broadcast: bool(readParam(doc, p.broadcast)),
        associated: num(readParam(doc, p.associated)) ?? (readParams(doc, `${p.clients}.*.*`).length ? new Set(readParams(doc, `${p.clients}.*.*`).map((x) => x.path.split('.')[p.clients.split('.').length])).size : null),
      };
    });
  }

  /** Devices on the ONT's Wi-Fi with signal (RSSI/SNR), rates and uptime. `refresh` asks the ONT first. */
  async wifiClients(id: string, refresh: boolean): Promise<{ clients: WifiClient[]; at: string | null }> {
    const d = await this.prisma.device.findUnique({ where: { id }, include: { profile: true } });
    if (!d) throw new NotFoundException('Device not found');
    const bands = ([['2.4', d.profile?.wifi24SsidPath], ['5', d.profile?.wifi5SsidPath]] as const).filter(([, p]) => p).map(([band, p]) => ({ band, wp: wifiPaths(p!) }));
    if (!bands.length) throw new BadRequestException("This ONT's profile has no Wi-Fi paths");
    if (refresh) {
      for (const b of bands) await this.acs.acs.createTask(d.acsId, { name: 'refreshObject', objectName: b.wp.clients }, { timeoutMs: 10_000 }).catch(() => undefined);
      if (d.profile?.hostsPath) await this.acs.acs.createTask(d.acsId, { name: 'refreshObject', objectName: d.profile.hostsPath }, { timeoutMs: 10_000 }).catch(() => undefined);
    }
    const doc = await this.acs.acs.getDevice(d.acsId, [...bands.map((b) => b.wp.clients), ...(d.profile?.hostsPath ? [d.profile.hostsPath] : [])]);
    if (!doc) return { clients: [], at: null };
    const hosts = new Map<string, { name: string | null; ip: string | null }>();
    if (d.profile?.hostsPath) {
      const hp = d.profile.hostsPath;
      for (const i of new Set(readParams(doc, `${hp}.*.*`).map((x) => x.path.split('.')[hp.split('.').length]))) {
        const mac = str(readParam(doc, `${hp}.${i}.MACAddress`) ?? readParam(doc, `${hp}.${i}.PhysAddress`));
        if (mac) hosts.set(mac.toLowerCase(), { name: str(readParam(doc, `${hp}.${i}.HostName`)), ip: str(readParam(doc, `${hp}.${i}.IPAddress`)) });
      }
    }
    const clients: WifiClient[] = [];
    let at: string | null = null;
    for (const { band, wp } of bands) {
      const depth = wp.clients.split('.').length;
      for (const i of new Set(readParams(doc, `${wp.clients}.*.*`).map((x) => x.path.split('.')[depth]))) {
        const v = (...keys: string[]) => {
          for (const k of keys) {
            const x = readParam(doc, `${wp.clients}.${i}.${k}`);
            if (x !== undefined) return x;
          }
          return undefined;
        };
        const mac = str(v('AssociatedDeviceMACAddress', 'MACAddress'));
        const host = mac ? hosts.get(mac.toLowerCase()) : undefined;
        let node: unknown = doc;
        for (const k of `${wp.clients}.${i}`.split('.')) node = (node as Record<string, unknown> | undefined)?.[k];
        const ts = Object.values((node as Record<string, { _timestamp?: string }>) ?? {}).find((x) => x && typeof x === 'object' && x._timestamp)?._timestamp;
        if (ts && (!at || ts > at)) at = ts;
        clients.push({
          band,
          mac,
          ip: str(v('AssociatedDeviceIPAddress', 'X_HW_IPAddress', 'IPAddress')) ?? host?.ip ?? null,
          hostName: host?.name ?? str(v('X_HW_HostName', 'X_HW_DeviceName', 'HostName')),
          rssi: num(v('X_HW_RSSI', 'SignalStrength', 'X_ZTE-COM_RSSI', 'X_TP_RSSI', 'X_ALU_RSSI')),
          snr: num(v('X_HW_SNR', 'X_ZTE-COM_SNR', 'X_TP_SNR')),
          noise: num(v('X_HW_Noise', 'X_HW_NoiseFloor', 'Noise')),
          rxRate: num(v('X_HW_RxRate', 'LastDataUplinkRate', 'X_ZTE-COM_RxRate')),
          txRate: num(v('X_HW_TxRate', 'LastDataDownlinkRate', 'X_ZTE-COM_TxRate')),
          mode: str(v('X_HW_WorkingMode', 'OperatingStandard', 'X_ZTE-COM_WLANMode')),
          uptimeSec: num(v('X_HW_Uptime', 'X_HW_AssociatedTime', 'AssociationTime', 'X_ZTE-COM_AssociatedTime')),
        });
      }
    }
    return { clients, at };
  }

  // ───────────────────────── WAN connections: add / remove ─────────────────────────

  private async mustRun(acsId: string, task: Parameters<AcsService['acs']['createTask']>[1], what: string) {
    const r = await this.acs.acs.createTask(acsId, task, { timeoutMs: 15_000 });
    if (!r.done) {
      const fault = (await this.acs.acs.faults(acsId)).find((f) => f.channel === `task_${r.taskId}`);
      if (r.taskId) await this.acs.acs.deleteTask(r.taskId).catch(() => undefined);
      throw new BadRequestException(fault ? `${what}: the ONT refused it (${fault.code} ${fault.message})` : `${what}: the ONT did not answer. It must be online to add or remove a WAN connection.`);
    }
  }

  private async childIndexes(acsId: string, objectPath: string): Promise<string[]> {
    await this.mustRun(acsId, { name: 'refreshObject', objectName: objectPath }, 'Reading the WAN list');
    const doc = await this.acs.acs.getDevice(acsId, [objectPath]);
    let node: unknown = doc;
    for (const k of objectPath.split('.')) node = (node as Record<string, unknown> | undefined)?.[k];
    return Object.keys((node as Record<string, unknown>) ?? {}).filter((k) => /^\d+$/.test(k));
  }

  /** Creates a WAN connection (TR-098): a new WANConnectionDevice with one PPP or IP connection, then its settings. */
  async addWan(actor: AuthUser, id: string, input: NewWanInput, ip: string | null) {
    const d = await this.prisma.device.findUnique({ where: { id }, include: { profile: true } });
    if (!d) throw new NotFoundException('Device not found');
    if (d.dataModel === 'TR181' || d.profile?.dataModel === 'TR181') throw new BadRequestException('Adding WAN connections is supported on TR-098 ONTs (InternetGatewayDevice.*) only');
    if (!(WAN_CONNECTION_TYPES[input.kind] as readonly string[]).includes(input.connectionType)) throw new BadRequestException(`Connection type: ${WAN_CONNECTION_TYPES[input.kind].join(' or ')}`);
    if (input.vlan !== undefined && validateVlan(input.vlan)) throw new BadRequestException(validateVlan(input.vlan)!);
    const { managementVlan } = await this.devices.getSettings();
    if (managementVlan && input.vlan === managementVlan) throw new BadRequestException(`VLAN ${managementVlan} is the TR-069 management VLAN; the ONT already has its management connection there`);
    if (input.services !== undefined && /TR069/i.test(input.services)) throw new BadRequestException("Don't add another TR069 connection; the ONT has its management connection already");
    if (input.services !== undefined && !/^[A-Z0-9_]{1,40}$/.test(input.services)) throw new BadRequestException('Service list like INTERNET or TR069_INTERNET');
    if (input.name !== undefined && !/^[\w.-]{1,64}$/.test(input.name)) throw new BadRequestException('Name: letters, numbers, dots, dashes, underscores');
    let { username, password } = input;
    if (input.kind === 'ppp') {
      if (input.useCustomerLogin) {
        if (!d.customerId) throw new BadRequestException('Link this ONT to a customer first');
        const c = await this.prisma.customer.findUnique({ where: { id: d.customerId }, select: { pppoeUsername: true } });
        const secret = c && (await this.prisma.radCheck.findFirst({ where: { username: c.pppoeUsername, attribute: 'Cleartext-Password' } }));
        if (!c || !secret) throw new BadRequestException("The customer's PPPoE account has no password set");
        username = c.pppoeUsername;
        password = secret.value;
      }
      if (input.connectionType === 'IP_Routed' && (!username || !password)) throw new BadRequestException('A routed PPPoE connection needs a username and password');
      if (username && validatePppUsername(username)) throw new BadRequestException(validatePppUsername(username)!);
      if (password && validatePppPassword(password)) throw new BadRequestException(validatePppPassword(password)!);
    }
    const wcdRoot = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice';
    const before = await this.childIndexes(d.acsId, wcdRoot);
    await this.mustRun(d.acsId, { name: 'addObject', objectName: wcdRoot }, 'Creating the connection device');
    const wcd = (await this.childIndexes(d.acsId, wcdRoot)).find((i) => !before.includes(i));
    if (!wcd) throw new BadRequestException('The ONT did not report the new connection device');
    const connRoot = `${wcdRoot}.${wcd}.${input.kind === 'ppp' ? 'WANPPPConnection' : 'WANIPConnection'}`;
    await this.mustRun(d.acsId, { name: 'addObject', objectName: connRoot }, 'Creating the connection');
    const idx = (await this.childIndexes(d.acsId, connRoot))[0];
    if (!idx) throw new BadRequestException('The ONT did not report the new connection');
    const path = `${connRoot}.${idx}`;
    const values: [string, string | number, string][] = [
      [`${path}.ConnectionType`, input.connectionType, 'xsd:string'],
      ...(input.name ? ([[`${path}.Name`, input.name, 'xsd:string']] as [string, string, string][]) : []),
      ...(input.nat !== undefined ? ([[`${path}.NATEnabled`, String(input.nat), 'xsd:boolean']] as [string, string, string][]) : []),
      ...(username ? ([[`${path}.Username`, username, 'xsd:string']] as [string, string, string][]) : []),
    ];
    if (password) {
      const pw = d.profile?.pppPasswordPath ? resolveIndexedPath(d.profile.pppPasswordPath, path) : `${path}.Password`;
      values.push([pw ?? `${path}.Password`, password, 'xsd:string']);
    }
    if (input.vlan !== undefined) {
      const vp = d.profile?.wanVlanPath ? resolveIndexedPath(d.profile.wanVlanPath, path) : null;
      if (!vp) throw new BadRequestException("The connection was created, but this ONT's profile has no VLAN path; set the VLAN in the parameter tree");
      values.push([vp, input.vlan, 'xsd:unsignedInt']);
    }
    if (input.services) values.push([/zte/i.test(d.manufacturer) ? `${path}.X_ZTE-COM_ServiceList` : `${path}.X_HW_SERVICELIST`, input.services, 'xsd:string']);
    values.push([`${path}.Enable`, 'true', 'xsd:boolean']);
    await this.mustRun(d.acsId, { name: 'setParameterValues', parameterValues: values }, 'Applying the settings');
    await this.audit.log({ actor, action: 'device.wan.add', entityType: 'device', entityId: id, meta: { serial: d.serialNumber, path, kind: input.kind, connectionType: input.connectionType, vlan: input.vlan, username: input.useCustomerLogin ? '(customer login)' : username, services: input.services, nat: input.nat }, ip });
    await this.devices.syncOne(d.acsId).catch(() => undefined);
    return { path };
  }

  async deleteWan(actor: AuthUser, id: string, path: string, ip: string | null) {
    const d = await this.prisma.device.findUnique({ where: { id }, include: { profile: true } });
    if (!d) throw new NotFoundException('Device not found');
    if (path.startsWith('Device.')) throw new BadRequestException('Removing WAN connections is supported on TR-098 ONTs only');
    const conns = await this.devices.wanConnections(d);
    const conn = conns.find((c) => c.path === path);
    if (!conn) throw new BadRequestException('That WAN connection is not on this ONT (sync it and try again)');
    if (conn.management) throw new BadRequestException(`This is the TR-069 management connection (${conn.management}): removing it would cut the ONT off from GenieACS`);
    const wcd = path.split('.').slice(0, 5).join('.');
    const siblings = conns.filter((c) => c.path.startsWith(`${wcd}.`));
    const target = siblings.length <= 1 ? wcd : path;
    await this.mustRun(d.acsId, { name: 'deleteObject', objectName: target }, 'Removing the connection');
    await this.audit.log({ actor, action: 'device.wan.delete', entityType: 'device', entityId: id, meta: { serial: d.serialNumber, path: target, username: conn.username, vlan: conn.vlan }, ip });
    return { removed: target };
  }

  // ───────────────────────── ONT web login ─────────────────────────

  async webLogins(id: string): Promise<WebLoginAccount[]> {
    const d = await this.prisma.device.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Device not found');
    const doc = await this.acs.acs.getDevice(d.acsId, ['VirtualParameters', 'InternetGatewayDevice.UserInterface']);
    if (!doc) return [];
    const out: WebLoginAccount[] = [];
    const has = (p: string) => readParam(doc, p) !== undefined || readParams(doc, p).length > 0;
    for (const [user, pass, label] of [['AdminUser', 'AdminPassword', 'User account'], ['SuperAdminUser', 'SuperAdminPassword', 'Admin account']]) {
      if (has(`VirtualParameters.${user}`) || has(`VirtualParameters.${pass}`)) {
        out.push({ key: `v:${user}`, label, user: str(readParam(doc, `VirtualParameters.${user}`)), userPath: `VirtualParameters.${user}`, passwordPath: has(`VirtualParameters.${pass}`) ? `VirtualParameters.${pass}` : null, source: 'virtual' });
      }
    }
    if (!out.length) {
      const hw = 'InternetGatewayDevice.UserInterface.X_HW_WebUserInfo';
      for (const i of new Set(readParams(doc, `${hw}.*.*`).map((x) => x.path.split('.')[3]))) {
        const level = String(readParam(doc, `${hw}.${i}.UserLevel`) ?? '');
        out.push({ key: `hw:${i}`, label: level === '0' ? 'Admin account' : level === '1' ? 'User account' : `Account ${i}`, user: str(readParam(doc, `${hw}.${i}.UserName`)), userPath: `${hw}.${i}.UserName`, passwordPath: `${hw}.${i}.Password`, source: 'vendor' });
      }
      const zte = 'InternetGatewayDevice.UserInterface.X_ZTE-COM_WebUserInfo';
      if (has(`${zte}.AdminName`)) out.push({ key: 'zte:admin', label: 'Admin account', user: str(readParam(doc, `${zte}.AdminName`)), userPath: `${zte}.AdminName`, passwordPath: `${zte}.AdminPassword`, source: 'vendor' });
      if (has(`${zte}.UserName`)) out.push({ key: 'zte:user', label: 'User account', user: str(readParam(doc, `${zte}.UserName`)), userPath: `${zte}.UserName`, passwordPath: `${zte}.UserPassword`, source: 'vendor' });
    }
    return out;
  }

  async setWebLogin(actor: AuthUser, id: string, d: { key: string; user?: string; password?: string }, ip: string | null) {
    const acc = (await this.webLogins(id)).find((a) => a.key === d.key);
    if (!acc) throw new BadRequestException('That account is not on this ONT');
    if (d.user !== undefined && !/^[A-Za-z0-9._@-]{1,32}$/.test(d.user)) throw new BadRequestException('User name: 1 to 32 letters, numbers, dots, dashes, underscores or @');
    if (d.password !== undefined && !/^[\x21-\x7e]{6,32}$/.test(d.password)) throw new BadRequestException('Password: 6 to 32 characters, no spaces');
    const out = [];
    if (d.user !== undefined) {
      if (!acc.userPath) throw new BadRequestException('This account has no user name parameter');
      out.push(await this.devices.runTask(actor, id, { type: 'setParameter', path: acc.userPath, value: d.user, valueType: 'xsd:string' }, ip));
    }
    if (d.password !== undefined) {
      if (!acc.passwordPath) throw new BadRequestException('This account has no password parameter');
      out.push(await this.devices.runTask(actor, id, { type: 'setParameter', path: acc.passwordPath, value: d.password, valueType: 'xsd:string' }, ip));
    }
    if (!out.length) throw new BadRequestException('Enter a new user name or password');
    return out;
  }

  // ───────────────────────── Diagnostics ─────────────────────────

  private async deviceFor(id: string) {
    const d = await this.prisma.device.findUnique({ where: { id }, include: { profile: { select: { dataModel: true } } } });
    if (!d) throw new NotFoundException('Device not found');
    return { ...d, tr181: (d.dataModel ?? d.profile?.dataModel) === 'TR181' };
  }

  /** Asks the ONT to run IPPing / TraceRoute. Results are read with `diagnosticResult` once it finishes. */
  async runDiagnostic(actor: AuthUser, id: string, d: { kind: DiagnosticKind; host: string; count?: number }, ip: string | null) {
    if (!DIAG_HOST_RE.test(d.host)) throw new BadRequestException('Enter an IP address or host name');
    const dev = await this.deviceFor(id);
    const p = diagnosticPaths(dev.tr181, d.kind);
    const count = Math.min(Math.max(d.count ?? (d.kind === 'ping' ? 4 : 3), 1), d.kind === 'ping' ? 20 : 5);
    const values: [string, string, string][] = [
      [p.host, d.host, 'xsd:string'],
      [p.count, String(count), 'xsd:unsignedInt'],
      ...(d.kind === 'traceroute' ? ([[p.maxHops, '30', 'xsd:unsignedInt']] as [string, string, string][]) : []),
      [p.state, 'Requested', 'xsd:string'],
    ];
    let status: 'requested' | 'queued' = 'queued';
    try {
      const r = await this.acs.acs.createTask(dev.acsId, { name: 'setParameterValues', parameterValues: values }, { timeoutMs: 10_000 });
      status = r.done ? 'requested' : 'queued';
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    await this.audit.log({ actor, action: `acs.diagnostic.${d.kind}`, entityType: 'device', entityId: id, meta: { serial: dev.serialNumber, host: d.host, count }, ip });
    return { status, message: status === 'requested' ? 'The ONT is running it; read the result in a few seconds.' : "The ONT didn't answer right away; it runs at its next contact." };
  }

  async diagnosticResult(id: string, kind: DiagnosticKind, refresh: boolean): Promise<DiagnosticResult> {
    const dev = await this.deviceFor(id);
    const p = diagnosticPaths(dev.tr181, kind);
    if (refresh) await this.acs.acs.createTask(dev.acsId, { name: 'refreshObject', objectName: p.base }, { timeoutMs: 10_000 }).catch(() => undefined);
    const doc = await this.acs.acs.getDevice(dev.acsId, [p.base]);
    const v = (k: string) => (doc ? readParam(doc, `${p.base}.${k}`) : undefined);
    let node: unknown = doc;
    for (const k of p.state.split('.')) node = (node as Record<string, unknown> | undefined)?.[k];
    const hops = doc
      ? [...new Set(readParams(doc, `${p.hops}.*.*`).map((x) => x.path.split('.')[p.hops.split('.').length]))]
          .sort((a, b) => Number(a) - Number(b))
          .map((i) => ({ host: str(readParam(doc, `${p.hops}.${i}.${p.hopHost}`)), address: str(readParam(doc, `${p.hops}.${i}.${p.hopAddress}`)), rtt: str(readParam(doc, `${p.hops}.${i}.${p.hopRtt}`)) }))
      : [];
    return {
      kind,
      state: str(v('DiagnosticsState')),
      host: str(v('Host')),
      success: num(v('SuccessCount')),
      failure: num(v('FailureCount')),
      avgMs: num(v('AverageResponseTime')),
      minMs: num(v('MinimumResponseTime')),
      maxMs: num(v('MaximumResponseTime')),
      hops,
      at: (node as { _timestamp?: string } | undefined)?._timestamp ?? null,
    };
  }

  // ───────────────────────── Presets and provisions ─────────────────────────

  async presets(): Promise<AcsPresetDto[]> {
    return (await this.acs.acs.listPresets()).map((p) => ({
      name: String(p._id),
      weight: Number(p.weight ?? 0),
      channel: String(p.channel ?? ''),
      events: (p.events as Record<string, boolean>) ?? {},
      precondition: typeof p.precondition === 'string' ? p.precondition : JSON.stringify(p.precondition ?? ''),
      configurations: (p.configurations as unknown[]) ?? [],
      managed: MANAGED.test(String(p._id)),
    }));
  }

  async provisions(): Promise<AcsProvisionDto[]> {
    return (await this.acs.acs.listProvisions()).map((p) => ({ name: p._id, script: p.script, managed: MANAGED.test(p._id) }));
  }

  private checkName(name: string) {
    if (!NAME_RE.test(name)) throw new BadRequestException('Name: letters, numbers, dots, dashes or underscores');
    if (MANAGED.test(name)) throw new BadRequestException('This one is made by the portal; change it under Vendor profiles or Provisioning templates');
  }

  async savePreset(actor: AuthUser, name: string, d: { weight: number; channel?: string; events: Record<string, boolean>; precondition: string; configurations: unknown[] }, ip: string | null) {
    this.checkName(name);
    if (d.precondition) {
      try {
        JSON.parse(d.precondition);
      } catch {
        throw new BadRequestException('Precondition must be a JSON query, e.g. {"_tags":{"$ne":"Provisioned"}}');
      }
    }
    for (const c of d.configurations) {
      const t = (c as { type?: string })?.type;
      if (!t || !['provision', 'value', 'add_tag', 'delete_tag', 'age', 'add_object', 'delete_object'].includes(t)) throw new BadRequestException('Each configuration needs a type: provision, value, add_tag, delete_tag, age, add_object or delete_object');
    }
    await this.acs.acs.putPreset(name, { weight: d.weight, channel: d.channel ?? '', events: d.events, precondition: d.precondition, configurations: d.configurations });
    await this.audit.log({ actor, action: 'acs.preset.save', entityType: 'acs_preset', entityId: name, meta: { weight: d.weight, events: d.events }, ip });
    return { ok: true };
  }

  async saveProvision(actor: AuthUser, name: string, script: string, ip: string | null) {
    this.checkName(name);
    if (!script.trim()) throw new BadRequestException('The script is empty');
    await this.acs.acs.putProvision(name, script);
    await this.audit.log({ actor, action: 'acs.provision.save', entityType: 'acs_provision', entityId: name, meta: { length: script.length }, ip });
    return { ok: true };
  }

  async remove(actor: AuthUser, kind: 'preset' | 'provision', name: string, ip: string | null) {
    this.checkName(name);
    if (kind === 'preset') await this.acs.acs.deletePreset(name);
    else await this.acs.acs.deleteProvision(name);
    await this.audit.log({ actor, action: `acs.${kind}.delete`, entityType: `acs_${kind}`, entityId: name, ip });
  }

  // ───────────────────────── Settings ─────────────────────────

  async getSettings(): Promise<AcsSettingsDto> {
    const [s, last] = await Promise.all([this.devices.getSettings(), this.lastSync()]);
    const c = this.acs.connection();
    return { url: c.url, username: c.username, passwordSet: c.passwordSet, fromEnv: c.fromEnv, syncMinutes: s.syncMinutes, onlineMinutes: s.onlineMinutes, offlineAfterHours: s.offlineAfterHours, managementVlan: s.managementVlan, lastSyncAt: last.at, lastSyncError: last.error };
  }

  async saveSettings(actor: AuthUser, d: SaveSettingsDto, ip: string | null) {
    if (d.url !== undefined) {
      if (d.url && !/^https?:\/\/[^\s/]+(:\d+)?(\/.*)?$/.test(d.url)) throw new BadRequestException('NBI URL like http://10.0.0.5:7557');
      await this.acs.save({ url: d.url, username: d.username ?? '', password: d.password }, actor.id);
      await this.audit.log({ actor, action: 'acs.connection', meta: { url: d.url, username: d.username, passwordChanged: d.password !== undefined }, ip });
    }
    await this.devices.setSettings(actor, { offlineAfterHours: d.offlineAfterHours, onlineMinutes: d.onlineMinutes, syncMinutes: d.syncMinutes, managementVlan: d.managementVlan } as never, ip);
    return this.getSettings();
  }

  async testConnection(d: { url?: string; username?: string; password?: string }) {
    const c = this.acs.connection();
    const url = d.url ?? c.url;
    if (!url) return { ok: false, error: 'Enter the NBI URL', devices: null };
    try {
      const client = d.url !== undefined || d.username !== undefined || d.password !== undefined ? AcsService.clientFor(url, d.username ?? c.username, d.password ?? this.acs.savedPassword()) : this.acs.acs;
      const n = await client.ping();
      return { ok: true, error: null, devices: n };
    } catch (e) {
      return { ok: false, error: (e as Error).message, devices: null };
    }
  }
}

// ───────────────────────── Controller ─────────────────────────

class IdsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @IsString({ each: true }) ids: string[];
}
class BulkDto extends IdsDto {
  @IsIn(['summon', 'reboot', 'tag', 'untag', 'delete', 'firmware']) action: AcsBulkAction;
  @IsOptional() @IsString() @Matches(ACS_TAG_RE, { message: 'Tag: 1 to 64 letters, numbers, dots, dashes or underscores' }) tag?: string;
  @IsOptional() @IsString() @MaxLength(191) fileId?: string;
  @IsOptional() @IsBoolean() confirm?: boolean;
}
class TagDto {
  @IsString() @Matches(ACS_TAG_RE, { message: 'Tag: 1 to 64 letters, numbers, dots, dashes or underscores' }) tag: string;
}
class NewWanDto {
  @IsIn(['ppp', 'ip']) kind: 'ppp' | 'ip';
  @IsString() @MaxLength(20) connectionType: string;
  @IsOptional() @IsInt() @Min(1) @Max(4094) vlan?: number;
  @IsOptional() @IsString() @MaxLength(64) username?: string;
  @IsOptional() @IsString() @MaxLength(64) password?: string;
  @IsOptional() @IsBoolean() useCustomerLogin?: boolean;
  @IsOptional() @IsString() @MaxLength(40) services?: string;
  @IsOptional() @IsBoolean() nat?: boolean;
  @IsOptional() @IsString() @MaxLength(64) name?: string;
}
class WanPathDto {
  @IsString() @MaxLength(255) path: string;
}
class WebLoginDto {
  @IsString() @MaxLength(40) key: string;
  @IsOptional() @IsString() @MaxLength(32) user?: string;
  @IsOptional() @IsString() @MaxLength(32) password?: string;
}
class DiagDto {
  @IsIn(['ping', 'traceroute']) kind: DiagnosticKind;
  @IsString() @MaxLength(253) host: string;
  @IsOptional() @IsInt() @Min(1) @Max(20) count?: number;
}
class DiagQuery {
  @IsIn(['ping', 'traceroute']) kind: DiagnosticKind;
  @IsOptional() @IsIn(['0', '1']) refresh?: string;
}
class PresetDto {
  @Type(() => Number) @IsNumber() @Min(-1000) @Max(1000) weight: number;
  @IsOptional() @IsString() @MaxLength(64) channel?: string;
  @IsObject() events: Record<string, boolean>;
  @IsString() @MaxLength(4000) precondition: string;
  @IsArray() @ArrayMaxSize(50) configurations: unknown[];
}
class ProvisionDto {
  @IsString() @MaxLength(100_000) script: string;
}
class SaveSettingsDto {
  @IsOptional() @IsString() @MaxLength(255) url?: string;
  @IsOptional() @IsString() @MaxLength(64) username?: string;
  @IsOptional() @IsString() @MaxLength(128) password?: string;
  @IsOptional() @IsInt() @Min(1) @Max(1440) syncMinutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1440) onlineMinutes?: number;
  @IsOptional() @IsNumber() @Min(0.25) @Max(168) offlineAfterHours?: number;
  /** null clears it */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(4094) managementVlan?: number | null;
}
class TestDto {
  @IsOptional() @IsString() @MaxLength(255) url?: string;
  @IsOptional() @IsString() @MaxLength(64) username?: string;
  @IsOptional() @IsString() @MaxLength(128) password?: string;
}

const ip = (r: Request) => r.ip ?? null;

@Controller()
export class AcsSuiteController {
  constructor(private readonly s: AcsSuiteService) {}

  @Get('acs/overview') @RequirePermissions('devices.read') overview() { return this.s.overview(); }
  @Post('acs/sync') @HttpCode(200) @RequirePermissions('devices.write') sync() { return this.s.runSync(); }

  @Get('acs/faults') @RequirePermissions('devices.read') faults() { return this.s.faults(); }
  @Post('acs/faults/retry') @HttpCode(200) @RequirePermissions('devices.write') retry(@CurrentUser() u: AuthUser, @Body() d: IdsDto, @Req() r: Request) { return this.s.resolveFaults(u, d.ids, 'retry', ip(r)); }
  @Post('acs/faults/clear') @HttpCode(200) @RequirePermissions('devices.write') clear(@CurrentUser() u: AuthUser, @Body() d: IdsDto, @Req() r: Request) { return this.s.resolveFaults(u, d.ids, 'clear', ip(r)); }

  @Post('acs/bulk') @HttpCode(200) @RequirePermissions('devices.write') bulk(@CurrentUser() u: AuthUser, @Body() d: BulkDto, @Req() r: Request) { return this.s.bulk(u, d, ip(r)); }
  @Post('devices/:id/tags') @HttpCode(200) @RequirePermissions('devices.write') addTag(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: TagDto, @Req() r: Request) { return this.s.tag(u, id, d.tag, true, ip(r)); }
  @Delete('devices/:id/tags/:tag') @RequirePermissions('devices.write') removeTag(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('tag') tag: string, @Req() r: Request) { return this.s.tag(u, id, tag, false, ip(r)); }

  @Get('devices/:id/wifi') @RequirePermissions('devices.read') wifi(@Param('id') id: string) { return this.s.wifi(id); }
  @Get('devices/:id/wifi-clients') @RequirePermissions('devices.read') wifiClients(@Param('id') id: string, @Query('refresh') refresh?: string) { return this.s.wifiClients(id, refresh === '1'); }
  @Post('devices/:id/wan') @RequirePermissions('devices.write') addWan(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: NewWanDto, @Req() r: Request) { return this.s.addWan(u, id, d, ip(r)); }
  @Post('devices/:id/wan/delete') @HttpCode(200) @RequirePermissions('devices.write') delWan(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: WanPathDto, @Req() r: Request) { return this.s.deleteWan(u, id, d.path, ip(r)); }
  @Get('devices/:id/web-login') @RequirePermissions('devices.read') webLogins(@Param('id') id: string) { return this.s.webLogins(id); }
  @Post('devices/:id/web-login') @HttpCode(200) @RequirePermissions('devices.write') setWebLogin(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: WebLoginDto, @Req() r: Request) { return this.s.setWebLogin(u, id, d, ip(r)); }
  @Post('devices/:id/diagnostics') @HttpCode(200) @RequirePermissions('devices.write') diag(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: DiagDto, @Req() r: Request) { return this.s.runDiagnostic(u, id, d, ip(r)); }
  @Get('devices/:id/diagnostics') @RequirePermissions('devices.read') diagResult(@Param('id') id: string, @Query() q: DiagQuery) { return this.s.diagnosticResult(id, q.kind, q.refresh === '1'); }

  @Get('acs/presets') @RequirePermissions('devices.read') presets() { return this.s.presets(); }
  @Put('acs/presets/:name') @RequirePermissions('devices.write', 'settings.manage') savePreset(@CurrentUser() u: AuthUser, @Param('name') name: string, @Body() d: PresetDto, @Req() r: Request) { return this.s.savePreset(u, name, d, ip(r)); }
  @Delete('acs/presets/:name') @HttpCode(204) @RequirePermissions('devices.write', 'settings.manage') delPreset(@CurrentUser() u: AuthUser, @Param('name') name: string, @Req() r: Request) { return this.s.remove(u, 'preset', name, ip(r)); }
  @Get('acs/provisions') @RequirePermissions('devices.read') provisions() { return this.s.provisions(); }
  @Put('acs/provisions/:name') @RequirePermissions('devices.write', 'settings.manage') saveProvision(@CurrentUser() u: AuthUser, @Param('name') name: string, @Body() d: ProvisionDto, @Req() r: Request) { return this.s.saveProvision(u, name, d.script, ip(r)); }
  @Delete('acs/provisions/:name') @HttpCode(204) @RequirePermissions('devices.write', 'settings.manage') delProvision(@CurrentUser() u: AuthUser, @Param('name') name: string, @Req() r: Request) { return this.s.remove(u, 'provision', name, ip(r)); }

  @Get('acs/settings') @RequirePermissions('devices.read') settings() { return this.s.getSettings(); }
  @Put('acs/settings') @RequirePermissions('settings.manage') saveSettings(@CurrentUser() u: AuthUser, @Body() d: SaveSettingsDto, @Req() r: Request) { return this.s.saveSettings(u, d, ip(r)); }
  @Post('acs/settings/test') @HttpCode(200) @RequirePermissions('settings.manage') test(@Body() d: TestDto) { return this.s.testConnection(d); }
}
