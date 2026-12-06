import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type Customer, type Device, type DeviceProfile, type DeviceTask } from '@prisma/client';
import {
  flattenParams,
  getOpticalStatus,
  matchProfile,
  projectionRoot,
  readParam,
  readParams,
  resolveIndexedPath,
  toDbm,
  validatePppPassword,
  validatePppUsername,
  validateSsid,
  validateVlan,
  validateWifiPassword,
  type AcsDoc,
  type ConnectedClient,
  type DeviceAlerts,
  type DeviceDetail,
  type DeviceListItem,
  type DeviceTaskDto,
  type OpticalPoint,
  type Paginated,
  type PortalDevice,
  type RxUnit,
  type WanConnection,
  type WifiBand,
  informRange,
  isSecretParam,
  validateDnsList,
  WAN_CONNECTION_TYPES,
  normalizeOntSerial,
  validateWifiChannel,
  wifiPaths,
  wifiSecurityValues,
  type InformBucket,
  type WifiSecurity, MANAGEMENT_SERVER_PARAM, managementWanReason } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { AcsError, type AcsTask } from '../lib/genieacs/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AcsService } from './acs.service';
import { ProfilesService } from './profiles.service';
import { profilePaths } from './provision-scripts';

export type Actor = AuthUser | { kind: 'customer' | 'system'; id: string | null; label: string };
type DeviceRow = Device & { customer: Pick<Customer, 'id' | 'fullName' | 'code'> | null; profile: Pick<DeviceProfile, 'name'> | null };

export interface DeviceSettings {
  /** Customer "router offline" notices and the offline alert list */
  offlineAfterHours: number;
  /** An ONT counts as online if it informed within this many minutes */
  onlineMinutes: number;
  /** How often the background sync copies GenieACS into the portal */
  syncMinutes: number;
  /** VLAN of the TR-069 management WAN; null = recognise it by its service list or name only */
  managementVlan: number | null;
}
export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = { offlineAfterHours: 2, onlineMinutes: 5, syncMinutes: 5, managementVlan: null };
const SETTINGS_KEY = 'devices.settings';
const READING_EVERY_MS = 30 * 60_000;
const PATH_RE = /^[A-Za-z0-9_\-]+(\.[A-Za-z0-9_\-]+)*\.?$/;
const IDENTITY = [
  '_deviceId',
  '_lastInform',
  '_registered',
  '_tags',
  'VirtualParameters',
  'InternetGatewayDevice.ManagementServer.ConnectionRequestURL',
  'Device.ManagementServer.ConnectionRequestURL',
  'InternetGatewayDevice.DeviceInfo.SoftwareVersion',
  'InternetGatewayDevice.DeviceInfo.HardwareVersion',
  'Device.DeviceInfo.SoftwareVersion',
  'Device.DeviceInfo.HardwareVersion',
];

export type TaskInput =
  | { type: 'reboot' }
  | { type: 'factoryReset' }
  | { type: 'refresh' }
  | { type: 'refreshHosts' }
  | { type: 'setParameter'; path: string; value: string; valueType: string }
  | { type: 'wifi'; band: WifiBand; ssid?: string; password?: string; enabled?: boolean; channel?: number; security?: WifiSecurity; broadcast?: boolean }
  /** Reads a parameter (or a whole object when the path ends with a dot) from the ONT now */
  | { type: 'getParameter'; path: string }
  | { type: 'download'; fileId: string }
  /** WAN connection settings. useCustomerLogin copies the linked customer's PPPoE username and password. */
  | { type: 'wan'; connection: string; vlan?: number; username?: string; password?: string; useCustomerLogin?: boolean; nat?: boolean; enabled?: boolean; connectionType?: string; services?: string; dns?: string; name?: string };

/** Timestamp GenieACS stored with a value (when it was last read from the device). */
function paramTime(doc: AcsDoc, path: string | null): Date | null {
  if (!path) return null;
  const hit = readParams(doc, path)[0];
  if (!hit) return null;
  let node: unknown = doc;
  for (const k of hit.path.split('.')) node = (node as Record<string, unknown>)?.[k];
  const ts = (node as { _timestamp?: string })?._timestamp;
  return ts ? new Date(ts) : null;
}

const boolOf = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v) === 'true' || String(v) === '1');
const rx0 = (v: unknown) => (v === undefined || v === null || v === '' ? null : v);
const str = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v));

@Injectable()
export class DevicesService {
  private readonly logger = new Logger(DevicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly acs: AcsService,
    private readonly profiles: ProfilesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────── Settings ─────────────────────────

  async getSettings(): Promise<DeviceSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: SETTINGS_KEY } });
    return { ...DEFAULT_DEVICE_SETTINGS, ...((row?.value as Partial<DeviceSettings>) ?? {}) };
  }

  async setSettings(actor: AuthUser, input: Partial<DeviceSettings>, ip: string | null) {
    let s: DeviceSettings = { ...(await this.getSettings()), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
    if (!(s.offlineAfterHours >= 0.25 && s.offlineAfterHours <= 168)) throw new BadRequestException('Use 15 minutes to 7 days');
    if (!(Number.isInteger(s.onlineMinutes) && s.onlineMinutes >= 1 && s.onlineMinutes <= 1440)) throw new BadRequestException('Online window: 1 to 1440 minutes');
    if (!(Number.isInteger(s.syncMinutes) && s.syncMinutes >= 1 && s.syncMinutes <= 1440)) throw new BadRequestException('Sync interval: 1 to 1440 minutes');
    if (s.managementVlan !== null && validateVlan(s.managementVlan)) throw new BadRequestException(`Management VLAN: ${validateVlan(s.managementVlan)}`);
    s = { offlineAfterHours: s.offlineAfterHours, onlineMinutes: s.onlineMinutes, syncMinutes: s.syncMinutes, managementVlan: s.managementVlan ?? null };
    await this.prisma.setting.upsert({ where: { key: SETTINGS_KEY }, update: { value: { ...s }, updatedById: actor.id }, create: { key: SETTINGS_KEY, value: { ...s }, updatedById: actor.id } });
    await this.audit.log({ actor, action: 'settings.devices', meta: { ...s }, ip });
    return s;
  }

  // ───────────────────────── Sync from GenieACS ─────────────────────────

  private async projection(): Promise<string[]> {
    const roots = new Set(IDENTITY);
    for (const p of await this.profiles.all()) for (const path of profilePaths(p)) roots.add(projectionRoot(path));
    return [...roots];
  }

  /** Writes one GenieACS document into the devices table. */
  private async upsertFromDoc(doc: AcsDoc, profiles: DeviceProfile[]): Promise<{ device: Device; linked: boolean; reading: boolean; rxBefore: number | null; isNew: boolean }> {
    const id = doc._deviceId as { _Manufacturer?: string; _OUI?: string; _ProductClass?: string; _SerialNumber?: string } | undefined;
    const dataModel = readParam(doc, 'Device.ManagementServer.ConnectionRequestURL') !== undefined && readParam(doc, 'InternetGatewayDevice.ManagementServer.ConnectionRequestURL') === undefined ? 'TR181' : 'TR098';
    const manufacturer = id?._Manufacturer ?? '';
    const productClass = id?._ProductClass ?? '';
    const profile = matchProfile(profiles, { manufacturer, productClass, dataModel });
    const root = dataModel === 'TR181' ? 'Device' : 'InternetGatewayDevice';
    const unit = (profile?.rxUnit ?? 'dbm') as RxUnit;
    const rxRaw = profile ? readParam(doc, profile.rxPowerPath) : undefined;
    // GenieACS virtual parameters (if the ISP defined them) fill in what the vendor profile can't read.
    const vRx = rx0(rxRaw) === null ? readParam(doc, 'VirtualParameters.RXPower') ?? readParam(doc, 'VirtualParameters.RxPower') : undefined;
    const rx = vRx !== undefined ? toDbm(vRx, 'dbm') : toDbm(rxRaw, unit);
    const tx = profile ? toDbm(readParam(doc, profile.txPowerPath), unit) : null;
    const opticalAt = profile ? paramTime(doc, profile.rxPowerPath) : null;
    const uptime = profile ? Number(readParam(doc, profile.uptimePath)) : NaN;
    const tempRaw = profile?.temperaturePath ? readParam(doc, profile.temperaturePath) : undefined;
    const temp = tempRaw === undefined || tempRaw === null || tempRaw === '' ? NaN : Number(tempRaw);

    const data = {
      serialNumber: id?._SerialNumber ?? '',
      manufacturer,
      oui: id?._OUI ?? '',
      productClass,
      softwareVersion: str(readParam(doc, `${root}.DeviceInfo.SoftwareVersion`)),
      hardwareVersion: str(readParam(doc, `${root}.DeviceInfo.HardwareVersion`)),
      lastInformAt: doc._lastInform ? new Date(String(doc._lastInform)) : null,
      registeredAt: doc._registered ? new Date(String(doc._registered)) : null,
      pppoeUsername: (profile ? str(readParam(doc, profile.pppUsernamePath)) : null) ?? str(readParam(doc, 'VirtualParameters.pppoeUsername') ?? readParam(doc, 'VirtualParameters.PPPoEUsername')),
      wanIp: profile ? str(readParam(doc, profile.wanIpPath)) : null,
      rxRaw: rxRaw === undefined ? null : String(rxRaw).slice(0, 40),
      rxPowerDbm: rx,
      txPowerDbm: tx,
      opticalAt,
      ssid24: profile ? str(readParam(doc, profile.wifi24SsidPath)) : null,
      ssid5: profile ? str(readParam(doc, profile.wifi5SsidPath)) : null,
      uptimeSec: Number.isFinite(uptime) ? uptime : null,
      // Some ONTs report 1/256 °C steps
      temperatureC: Number.isFinite(temp) ? (Math.abs(temp) > 1000 ? Math.round((temp / 256) * 10) / 10 : temp) : null,
      dataModel,
      tags: (doc._tags as string[] | undefined) ?? [],
      profileId: profile?.id ?? null,
      missingSince: null,
      syncedAt: new Date(),
    };
    const acsId = String(doc._id);
    const before = await this.prisma.device.findUnique({ where: { acsId } });
    const device = await this.prisma.device.upsert({ where: { acsId }, update: data, create: { acsId, ...data } });

    // Keep a reading when the value changes, or every 30 minutes while it stays the same.
    let reading = false;
    if (rx !== null && opticalAt) {
      const last = await this.prisma.opticalReading.findFirst({ where: { deviceId: device.id }, orderBy: { at: 'desc' } });
      if (!last || (last.rxDbm !== rx && opticalAt > last.at) || opticalAt.getTime() - last.at.getTime() >= READING_EVERY_MS) {
        await this.prisma.opticalReading.create({ data: { deviceId: device.id, rxDbm: rx, txDbm: tx, at: opticalAt } });
        reading = true;
      }
    }

    // Link to the customer whose PPPoE login this RADIUS is serving to this very ONT; failing that, the customer
    // the OLT has this serial registered to. A matching username alone is not enough: ONTs of customers who still
    // log in through another ISP portal can report the same username as a different customer here.
    let linked = false;
    if (!device.customerId) {
      let c = data.pppoeUsername && (await this.servedByThisRadius(data.pppoeUsername, data.wanIp))
        ? await this.prisma.customer.findUnique({ where: { pppoeUsername: data.pppoeUsername }, include: { device: true } })
        : null;
      let how = 'pppoe';
      if (!c) {
        const sn = normalizeOntSerial(data.serialNumber);
        const ont = sn ? await this.prisma.oltOnt.findFirst({ where: { sn, customerId: { not: null } }, select: { customerId: true } }) : null;
        c = ont?.customerId ? await this.prisma.customer.findUnique({ where: { id: ont.customerId }, include: { device: true } }) : null;
        how = 'serial';
      }
      if (c && !c.device) {
        await this.prisma.device.update({ where: { id: device.id }, data: { customerId: c.id } });
        await this.audit.log({ actor: { kind: 'system', label: 'device sync' }, action: 'device.auto_link', entityType: 'device', entityId: device.id, meta: { serial: device.serialNumber, customer: c.code, by: how } });
        linked = true;
      }
    }
    if (before && before.customerId && data.pppoeUsername && before.pppoeUsername && before.pppoeUsername !== data.pppoeUsername) {
      this.logger.warn(`ONT ${device.serialNumber} now reports PPPoE user ${data.pppoeUsername} (was ${before.pppoeUsername}); check its customer link`);
    }
    return { device, linked, reading, rxBefore: before?.rxPowerDbm ?? null, isNew: !before };
  }

  /** Customers here whose username matches an unlinked ONT's reported PPPoE username. */
  private async clashMap(rows: { customerId: string | null; pppoeUsername: string | null }[]) {
    const names = [...new Set(rows.filter((r) => !r.customerId && r.pppoeUsername).map((r) => r.pppoeUsername!))];
    if (!names.length) return new Map<string, { id: string; fullName: string; code: string }>();
    const cs = await this.prisma.customer.findMany({ where: { pppoeUsername: { in: names } }, select: { id: true, fullName: true, code: true, pppoeUsername: true } });
    return new Map(cs.map((c) => [c.pppoeUsername.toLowerCase(), c]));
  }

  /** True when this RADIUS has an open session for the username at the ONT's WAN address (proof the ONT logs in here). */
  async servedByThisRadius(username: string, wanIp: string | null): Promise<boolean> {
    if (!wanIp) return false;
    const s = await this.prisma.radAcct.findFirst({ where: { username, acctstoptime: null, framedipaddress: wanIp }, select: { radacctid: true } });
    return Boolean(s);
  }

  /** Pulls every device from GenieACS. Devices GenieACS no longer has are marked missing. */
  async sync(opts: { weakAt?: number } = {}): Promise<{ devices: number; linked: number; readings: number; missing: number; droppedIds: string[] }> {
    const acs = this.acs.acs;
    const profiles = await this.profiles.all();
    const projection = await this.projection();
    const seen = new Set<string>();
    const out = { devices: 0, linked: 0, readings: 0, missing: 0, droppedIds: [] as string[] };
    for (let skip = 0; ; skip += 200) {
      const page = await acs.listDevices({}, projection, skip, 200);
      for (const doc of page) {
        const r = await this.upsertFromDoc(doc, profiles);
        seen.add(String(doc._id));
        out.devices++;
        if (r.linked) out.linked++;
        if (r.reading) out.readings++;
        // Newly at or below the alert threshold (it was better, or this is the first reading of a known ONT)
        const rx = r.device.rxPowerDbm;
        if (opts.weakAt !== undefined && rx !== null && rx <= opts.weakAt && !r.isNew && (r.rxBefore === null || r.rxBefore > opts.weakAt)) out.droppedIds.push(r.device.id);
      }
      if (page.length < 200) break;
    }
    const gone = await this.prisma.device.updateMany({ where: { acsId: { notIn: [...seen] }, missingSince: null }, data: { missingSince: new Date() } });
    out.missing = gone.count;
    await this.prisma.opticalReading.deleteMany({ where: { at: { lt: new Date(Date.now() - 90 * 86_400_000) } } });
    return out;
  }

  async syncOne(acsId: string): Promise<Device | null> {
    const doc = await this.acs.acs.getDevice(acsId, await this.projection());
    if (!doc) return null;
    return (await this.upsertFromDoc(doc, await this.profiles.all())).device;
  }

  // ───────────────────────── Reads ─────────────────────────

  async onlineCutoff() {
    return new Date(Date.now() - (await this.getSettings()).onlineMinutes * 60_000);
  }

  private async offlineAlertCutoff() {
    return new Date(Date.now() - (await this.getSettings()).offlineAfterHours * 3_600_000);
  }

  private toListItem(d: DeviceRow, cutoff: Date, clashes: Map<string, { id: string; fullName: string; code: string }> = new Map()): DeviceListItem {
    const clash = !d.customerId && d.pppoeUsername ? clashes.get(d.pppoeUsername.toLowerCase()) : undefined;
    return {
      portal: d.customerId ? 'linked' : clash ? 'clash' : 'other',
      clashCustomer: clash ? { id: clash.id, name: clash.fullName, code: clash.code } : null,
      id: d.id,
      serialNumber: d.serialNumber,
      manufacturer: d.manufacturer,
      productClass: d.productClass,
      softwareVersion: d.softwareVersion,
      lastInformAt: d.lastInformAt?.toISOString() ?? null,
      online: Boolean(d.lastInformAt && d.lastInformAt >= cutoff && !d.missingSince),
      pppoeUsername: d.pppoeUsername,
      rxPowerDbm: d.rxPowerDbm,
      opticalAt: d.opticalAt?.toISOString() ?? null,
      customerId: d.customer?.id ?? null,
      customerName: d.customer?.fullName ?? null,
      customerCode: d.customer?.code ?? null,
      profileName: d.profile?.name ?? null,
      missing: Boolean(d.missingSince),
      tags: Array.isArray(d.tags) ? (d.tags as string[]) : [],
    };
  }

  private readonly include = { customer: { select: { id: true, fullName: true, code: true } }, profile: { select: { name: true } } } as const;

  async list(q: { q?: string; status?: string; seen?: InformBucket; signal?: string; model?: string; tag?: string; page: number; pageSize: number }): Promise<Paginated<DeviceListItem>> {
    const settings = await this.getSettings();
    const cutoff = await this.onlineCutoff();
    const t = await this.settings.getOpticalThresholds();
    const term = q.q?.trim();
    const filters: Record<string, Prisma.DeviceWhereInput> = {
      online: { lastInformAt: { gte: cutoff }, missingSince: null },
      offline: { OR: [{ lastInformAt: { lt: cutoff } }, { lastInformAt: null }], missingSince: null },
      weak: { rxPowerDbm: { lte: t.weakBelow } },
      maintenance: { rxPowerDbm: { gt: t.weakBelow, lte: t.goodMin } },
      unlinked: { customerId: null, missingSince: null },
      missing: { missingSince: { not: null } },
    };
    const and: Prisma.DeviceWhereInput[] = [];
    if (q.seen) {
      const r = informRange(q.seen, settings.onlineMinutes);
      const now = Date.now();
      and.push(r ? { lastInformAt: { lte: new Date(now - r[0]), ...(r[1] !== null ? { gt: new Date(now - r[1]) } : {}) }, missingSince: null } : { lastInformAt: null, missingSince: null });
    }
    const signals: Record<string, Prisma.DeviceWhereInput> = {
      good: { rxPowerDbm: { gt: t.goodMin, lte: t.overloadAbove } },
      maintenance: filters.maintenance,
      weak: filters.weak,
      overload: { rxPowerDbm: { gt: t.overloadAbove } },
      unknown: { rxPowerDbm: null },
    };
    if (q.signal && signals[q.signal]) and.push(signals[q.signal], { missingSince: null });
    if (q.model) and.push({ productClass: q.model, missingSince: null });
    if (q.tag) and.push({ tags: { array_contains: [q.tag] }, missingSince: null });
    const where: Prisma.DeviceWhereInput = {
      ...(q.status && filters[q.status] ? filters[q.status] : {}),
      ...(and.length ? { AND: and } : {}),
      ...(term
        ? {
            AND: [
              ...and,
              {
                OR: [
                  { serialNumber: { contains: term } },
                  { pppoeUsername: { contains: term } },
                  { productClass: { contains: term } },
                  { customer: { fullName: { contains: term } } },
                  { customer: { code: { contains: term } } },
                ],
              },
            ],
          }
        : {}),
    };
    const orderBy: Prisma.DeviceOrderByWithRelationInput = q.status === 'weak' || q.status === 'maintenance' || q.signal ? { rxPowerDbm: 'asc' } : { lastInformAt: 'desc' };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.device.findMany({ where, include: this.include, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.device.count({ where }),
    ]);
    const clashes = await this.clashMap(rows);
    return { items: rows.map((d) => this.toListItem(d, cutoff, clashes)), total, page: q.page, pageSize: q.pageSize };
  }

  private async find(id: string) {
    const d = await this.prisma.device.findUnique({ where: { id }, include: { ...this.include, profile: true } });
    if (!d) throw new NotFoundException('Device not found');
    return d;
  }

  private toTaskDto(t: DeviceTask): DeviceTaskDto {
    return { id: t.id, type: t.type, status: t.status, message: t.message, actorLabel: t.actorLabel, createdAt: t.createdAt.toISOString(), finishedAt: t.finishedAt?.toISOString() ?? null };
  }

  async detail(id: string): Promise<DeviceDetail> {
    const d = await this.find(id);
    const cutoff = await this.onlineCutoff();
    const tasks = await this.prisma.deviceTask.findMany({ where: { deviceId: id }, orderBy: { createdAt: 'desc' }, take: 20 });
    let faults: DeviceDetail['faults'] = [];
    let wanConnections: DeviceDetail['wanConnections'] = [];
    if (this.acs.enabled) {
      try {
        faults = (await this.acs.acs.faults(d.acsId)).map((f) => ({ code: String(f.code), message: f.message, timestamp: f.timestamp }));
        wanConnections = await this.wanConnections(d);
      } catch (e) {
        this.logger.warn(`Live device data unavailable: ${(e as Error).message}`);
      }
    }
    const clashes = await this.clashMap([d]);
    return {
      ...this.toListItem(d, cutoff, clashes),
      acsId: d.acsId,
      oui: d.oui,
      hardwareVersion: d.hardwareVersion,
      wanIp: d.wanIp,
      txPowerDbm: d.txPowerDbm,
      rxRaw: d.rxRaw,
      rxUnit: (d.profile?.rxUnit as RxUnit | undefined) ?? null,
      uptimeSec: d.uptimeSec,
      ssid24: d.ssid24,
      ssid5: d.ssid5,
      tags: Array.isArray(d.tags) ? (d.tags as string[]) : [],
      registeredAt: d.registeredAt?.toISOString() ?? null,
      dataModel: (d.dataModel as 'TR098' | 'TR181' | null) ?? (d.profile?.dataModel as 'TR098' | 'TR181' | undefined) ?? null,
      temperatureC: d.temperatureC,
      wanConnections,
      tasks: tasks.map((t) => this.toTaskDto(t)),
      faults,
    };
  }

  /** Every PPP/IP WAN connection GenieACS knows for this ONT (from its cached copy, no device contact). */
  async wanConnections(d: Device & { profile: DeviceProfile | null }): Promise<WanConnection[]> {
    const tr181 = d.profile?.dataModel === 'TR181';
    const patterns = tr181
      ? [{ base: 'Device.PPP.Interface.*', user: 'Username', ip: 'IPCP.LocalIPAddress', kind: 'ppp' as const }]
      : [
          { base: 'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*', user: 'Username', ip: 'ExternalIPAddress', kind: 'ppp' as const },
          { base: 'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*', user: null, ip: 'ExternalIPAddress', kind: 'ip' as const },
        ];
    const roots = tr181 ? ['Device.PPP', 'Device.Ethernet', 'Device.IP'] : ['InternetGatewayDevice.WANDevice'];
    const { managementVlan } = await this.getSettings();
    const doc = await this.acs.acs.getDevice(d.acsId, roots);
    if (!doc) return [];
    const out: WanConnection[] = [];
    for (const p of patterns) {
      const ips = readParams(doc, `${p.base}.${p.ip}`);
      const users = p.user ? readParams(doc, `${p.base}.${p.user}`) : [];
      const enables = readParams(doc, `${p.base}.Enable`);
      const bases = new Set([...ips, ...users, ...enables].map((x) => x.path.split('.').slice(0, p.base.split('.').length).join('.')));
      for (const base of bases) {
        // TR-181 stacks PPP on a VLAN termination; LowerLayers says which one.
        const refs = tr181 ? String(readParam(doc, `${base}.LowerLayers`) ?? '').split(',').map((x) => x.trim()).filter(Boolean) : [];
        const vlanPath = d.profile?.wanVlanPath ? resolveIndexedPath(d.profile.wanVlanPath, base, refs) : null;
        const vlanRaw = vlanPath ? readParam(doc, vlanPath) : undefined;
        const conn = {
          path: base,
          kind: p.kind,
          username: str(users.find((u) => u.path.startsWith(`${base}.`))?.value),
          ip: str(ips.find((i) => i.path.startsWith(`${base}.`))?.value),
          vlan: vlanRaw === undefined || vlanRaw === null || vlanRaw === '' ? null : Number(vlanRaw),
          vlanPath,
          canSetLogin: p.kind === 'ppp' && Boolean(d.profile?.pppPasswordPath) && Boolean(resolveIndexedPath(d.profile!.pppPasswordPath!, base, refs)),
          nat: tr181 ? null : boolOf(readParam(doc, `${base}.NATEnabled`)),
          enabled: boolOf(readParam(doc, `${base}.Enable`)),
          connectionType: str(readParam(doc, `${base}.ConnectionType`)),
          services: str(readParam(doc, `${base}.X_HW_SERVICELIST`) ?? readParam(doc, `${base}.X_ZTE-COM_ServiceList`)),
          servicesPath: tr181 ? null : readParam(doc, `${base}.X_ZTE-COM_ServiceList`) !== undefined ? `${base}.X_ZTE-COM_ServiceList` : `${base}.X_HW_SERVICELIST`,
          name: str(readParam(doc, `${base}.Name`) ?? readParam(doc, `${base}.Alias`)),
          dns: str(readParam(doc, `${base}.DNSServers`)),
          status: str(readParam(doc, `${base}.ConnectionStatus`) ?? readParam(doc, `${base}.Status`)),
        } as Omit<WanConnection, 'management' | 'managementSharesInternet'>;
        const management = managementWanReason(conn, managementVlan);
        out.push({ ...conn, management, managementSharesInternet: Boolean(management && conn.services && /INTERNET/i.test(conn.services)) });
      }
    }
    return out;
  }

  /** Parameter browser: GenieACS's stored values under a path (no device contact). */
  async parameters(id: string, path: string) {
    const d = await this.find(id);
    const root = path.trim().replace(/\.$/, '') || (d.profile?.dataModel === 'TR181' ? 'Device' : 'InternetGatewayDevice');
    if (!PATH_RE.test(root)) throw new BadRequestException('Enter a parameter path like InternetGatewayDevice.LANDevice');
    const doc = await this.acs.acs.getDevice(d.acsId, [root]);
    let node: unknown = doc;
    for (const k of root.split('.')) node = (node as Record<string, unknown> | undefined)?.[k];
    return { path: root, params: flattenParams(node, root, 2000) };
  }

  async history(id: string, days: number): Promise<OpticalPoint[]> {
    const rows = await this.prisma.opticalReading.findMany({
      where: { deviceId: id, at: { gte: new Date(Date.now() - days * 86_400_000) } },
      orderBy: { at: 'asc' },
      take: 5000,
    });
    return rows.map((r) => ({ at: r.at.toISOString(), rxDbm: r.rxDbm }));
  }

  async alerts(): Promise<DeviceAlerts> {
    const cutoff = await this.offlineAlertCutoff();
    const t = await this.settings.getOpticalThresholds();
    const [offline, weak, maintenance] = await Promise.all([
      this.prisma.device.findMany({ where: { lastInformAt: { lt: cutoff }, missingSince: null }, include: this.include, orderBy: { lastInformAt: 'asc' }, take: 200 }),
      this.prisma.device.findMany({ where: { rxPowerDbm: { lte: t.weakBelow }, missingSince: null }, include: this.include, orderBy: { rxPowerDbm: 'asc' }, take: 200 }),
      this.prisma.device.findMany({ where: { rxPowerDbm: { gt: t.weakBelow, lte: t.goodMin }, missingSince: null }, include: this.include, orderBy: { rxPowerDbm: 'asc' }, take: 200 }),
    ]);
    return {
      offline: offline.map((d) => this.toListItem(d, cutoff)),
      weak: weak.map((d) => this.toListItem(d, cutoff)),
      maintenance: maintenance.map((d) => this.toListItem(d, cutoff)),
      offlineAfterHours: (await this.getSettings()).offlineAfterHours,
    };
  }

  async weakCount(): Promise<number> {
    const t = await this.settings.getOpticalThresholds();
    return this.prisma.device.count({ where: { rxPowerDbm: { lte: t.goodMin }, missingSince: null } });
  }

  // ───────────────────────── Linking ─────────────────────────

  async link(actor: AuthUser, id: string, customerId: string | null, ip: string | null) {
    const d = await this.find(id);
    if (customerId) {
      const c = await this.prisma.customer.findUnique({ where: { id: customerId }, include: { device: true } });
      if (!c) throw new NotFoundException('Customer not found');
      if (c.device && c.device.id !== id) throw new ConflictException(`${c.fullName} already has ONT ${c.device.serialNumber}; unlink it first`);
    }
    await this.prisma.device.update({ where: { id }, data: { customerId } });
    await this.audit.log({ actor, action: customerId ? 'device.link' : 'device.unlink', entityType: 'device', entityId: id, meta: { serial: d.serialNumber, customerId, previous: d.customerId }, ip });
    return this.detail(id);
  }

  /**
   * Brings an ONT whose customer used another portal onto this one: links it to the customer here and writes
   * that customer's PPPoE username and password into the chosen WAN connection, so it logs in through this RADIUS.
   * The link stays even if the ONT refuses the change, so staff can retry from the WAN card.
   */
  async moveToPortal(actor: AuthUser, id: string, customerId: string, connection: string, ip: string | null): Promise<{ task: DeviceTaskDto; device: DeviceDetail }> {
    const d = await this.find(id);
    if (d.customerId && d.customerId !== customerId) throw new ConflictException('This ONT is already linked to another customer here; unlink it first');
    const conn = (await this.wanConnections(d)).find((c) => c.path === connection);
    if (!conn) throw new BadRequestException('That WAN connection is not on this ONT (sync it and try again)');
    if (conn.kind !== 'ppp') throw new BadRequestException('Choose the PPPoE (internet) connection');
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { pppoeUsername: true, code: true } });
    if (!c) throw new NotFoundException('Customer not found');
    if (!(await this.prisma.radCheck.findFirst({ where: { username: c.pppoeUsername, attribute: 'Cleartext-Password' } }))) throw new BadRequestException("The customer's PPPoE account has no password set");
    if (d.customerId !== customerId) await this.link(actor, id, customerId, ip);
    const task = await this.runTask(actor, id, { type: 'wan', connection, useCustomerLogin: true }, ip);
    await this.audit.log({ actor, action: 'device.move_to_portal', entityType: 'device', entityId: id, meta: { serial: d.serialNumber, customer: c.code, oldUsername: conn.username, newUsername: c.pppoeUsername, status: task.status }, ip });
    return { task, device: await this.detail(id) };
  }

  /** "serial,customer" per line; customer is an account code (C000123) or a PPPoE username. */
  async bulkLink(actor: AuthUser, text: string, ip: string | null) {
    const results: { line: number; input: string; ok: boolean; message: string }[] = [];
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (lines.length > 2000) throw new BadRequestException('Link at most 2,000 ONTs at a time');
    for (const [i, line] of lines.entries()) {
      const [serial, who] = line.split(/[,\t;]/).map((x) => x?.trim());
      const res = { line: i + 1, input: line, ok: false, message: '' };
      results.push(res);
      if (!serial || !who) {
        res.message = 'Expected: serial,customer';
        continue;
      }
      if (/^serial/i.test(serial)) {
        res.ok = true;
        res.message = 'Header skipped';
        continue;
      }
      const devices = await this.prisma.device.findMany({ where: { serialNumber: serial } });
      if (devices.length !== 1) {
        res.message = devices.length ? `${devices.length} ONTs share this serial; link it on its device page` : 'No ONT with this serial (has it contacted GenieACS yet?)';
        continue;
      }
      const c = await this.prisma.customer.findFirst({ where: { OR: [{ code: who.toUpperCase() }, { pppoeUsername: who }] }, include: { device: true } });
      if (!c) {
        res.message = 'No customer with this account code or PPPoE username';
        continue;
      }
      if (c.device && c.device.id !== devices[0].id) {
        res.message = `${c.code} already has ONT ${c.device.serialNumber}`;
        continue;
      }
      await this.prisma.device.update({ where: { id: devices[0].id }, data: { customerId: c.id } });
      res.ok = true;
      res.message = `Linked to ${c.fullName} (${c.code})`;
    }
    await this.audit.log({ actor, action: 'device.bulk_link', meta: { lines: lines.length, linked: results.filter((r) => r.ok && r.message.startsWith('Linked')).length }, ip });
    return results;
  }

  // ───────────────────────── Tasks ─────────────────────────

  private actorFields(actor: Actor) {
    return { actorKind: actor.kind, actorId: actor.id ?? null, actorLabel: actor.label ?? null };
  }

  /** Turns a request into a TR-069 task using the device's vendor profile. */
  private async buildTask(d: Device & { profile: DeviceProfile | null }, input: TaskInput): Promise<AcsTask> {
    const p = d.profile;
    switch (input.type) {
      case 'reboot':
        return { name: 'reboot' };
      case 'factoryReset':
        return { name: 'factoryReset' };
      case 'refresh': {
        const paths = p ? profilePaths(p) : [];
        // Without a profile, a light read still makes the ONT check in ("summon").
        if (!paths.length) return { name: 'getParameterValues', parameterNames: [`${d.dataModel === 'TR181' ? 'Device' : 'InternetGatewayDevice'}.DeviceInfo.UpTime`] };
        // Plain paths can be read directly; wildcard ones need their object refreshed.
        const plain = paths.filter((x) => !x.includes('*'));
        return { name: 'getParameterValues', parameterNames: plain };
      }
      case 'refreshHosts':
        if (!p?.hostsPath) throw new BadRequestException("This ONT's profile has no connected-devices path");
        return { name: 'refreshObject', objectName: p.hostsPath };
      case 'getParameter':
        if (!PATH_RE.test(input.path)) throw new BadRequestException('Enter a parameter path');
        return input.path.endsWith('.') ? { name: 'refreshObject', objectName: input.path.slice(0, -1) } : { name: 'getParameterValues', parameterNames: [input.path] };
      case 'download':
        if (!input.fileId || input.fileId.length > 191) throw new BadRequestException('Choose a firmware file');
        return { name: 'download', file: input.fileId, fileType: '1 Firmware Upgrade Image' };
      case 'setParameter':
        if (!PATH_RE.test(input.path) || input.path.endsWith('.')) throw new BadRequestException('Enter a full parameter path');
        await this.assertNotManagementParam(d, input.path, input.value);
        return { name: 'setParameterValues', parameterValues: [[input.path, input.value, input.valueType]] };
      case 'wifi': {
        const ssidPath = input.band === '5' ? p?.wifi5SsidPath : p?.wifi24SsidPath;
        const pwPath = input.band === '5' ? p?.wifi5PasswordPath : p?.wifi24PasswordPath;
        const values: [string, string, string][] = [];
        if (input.ssid !== undefined) {
          const err = validateSsid(input.ssid);
          if (err) throw new BadRequestException(err);
          if (!ssidPath) throw new BadRequestException(`This ONT has no ${input.band} GHz Wi-Fi in its profile`);
          values.push([ssidPath, input.ssid, 'xsd:string']);
        }
        if (input.password !== undefined) {
          const err = validateWifiPassword(input.password);
          if (err) throw new BadRequestException(err);
          if (!pwPath) throw new BadRequestException(`This ONT has no ${input.band} GHz Wi-Fi password in its profile`);
          values.push([pwPath, input.password, 'xsd:string']);
        }
        if (input.enabled !== undefined || input.channel !== undefined || input.security !== undefined || input.broadcast !== undefined) {
          if (!ssidPath) throw new BadRequestException(`This ONT has no ${input.band} GHz Wi-Fi in its profile`);
          let radioRef: string | null = null;
          if (ssidPath.startsWith('Device.') && input.channel !== undefined) {
            const base = ssidPath.replace(/\.SSID$/, '');
            const doc = await this.acs.acs.getDevice(d.acsId, [`${base}.LowerLayers`]);
            radioRef = doc ? str(readParam(doc, `${base}.LowerLayers`))?.split(',')[0]?.trim() ?? null : null;
          }
          const wp = wifiPaths(ssidPath, radioRef);
          if (input.enabled !== undefined) values.push([wp.enable, String(input.enabled), 'xsd:boolean']);
          if (input.broadcast !== undefined) values.push([wp.broadcast, String(input.broadcast), 'xsd:boolean']);
          if (input.channel !== undefined) {
            const err = validateWifiChannel(input.band, input.channel);
            if (err) throw new BadRequestException(err);
            if (input.channel === 0) values.push([wp.autoChannel, 'true', 'xsd:boolean']);
            else values.push([wp.autoChannel, 'false', 'xsd:boolean'], [wp.channel, String(input.channel), 'xsd:unsignedInt']);
          }
          if (input.security !== undefined) {
            const sec = wifiSecurityValues(ssidPath, input.security);
            if (!sec.length) throw new BadRequestException('This ONT (TR-098) supports Open, WPA2 or WPA/WPA2 only');
            if (input.security !== 'open' && input.password === undefined && !pwPath) throw new BadRequestException('Set a Wi-Fi password with this security mode');
            values.push(...sec);
          }
        }
        if (!values.length) throw new BadRequestException('Change at least one Wi-Fi setting');
        return { name: 'setParameterValues', parameterValues: values };
      }
      case 'wan':
        return this.buildWanTask(d, input);
    }
  }

  /** VLAN and PPPoE login for one WAN connection, checked against what GenieACS knows about this ONT. */
  /**
   * Refuses a raw parameter write that could cut the ONT off from GenieACS: the ACS address or logins, anything
   * under the TR-069 management WAN, or moving another connection onto the management VLAN.
   */
  private async assertNotManagementParam(d: Device & { profile: DeviceProfile | null }, path: string, value: string) {
    if (MANAGEMENT_SERVER_PARAM.test(path)) throw new BadRequestException('The ACS address and TR-069 logins are set by the OLT profile; changing them here would lose this ONT');
    if (!/WAN|PPP|VLAN|Ethernet|\.IP\./i.test(path)) return;
    const conns = await this.wanConnections(d);
    const { managementVlan } = await this.getSettings();
    for (const c of conns.filter((x) => x.management)) {
      const wcd = c.path.startsWith('InternetGatewayDevice.') ? c.path.split('.').slice(0, 5).join('.') : c.path;
      if (path.startsWith(`${wcd}.`) || path === c.vlanPath) throw new BadRequestException(`That parameter belongs to the TR-069 management connection (${c.management}); changing it could cut the ONT off from GenieACS`);
    }
    if (managementVlan && /vlan/i.test(path) && Number(value) === managementVlan) throw new BadRequestException(`VLAN ${managementVlan} is the TR-069 management VLAN; don't put other connections on it`);
  }

  private async buildWanTask(d: Device & { profile: DeviceProfile | null }, input: Extract<TaskInput, { type: 'wan' }>): Promise<AcsTask> {
    const conn = (await this.wanConnections(d)).find((c) => c.path === input.connection);
    if (!conn) throw new BadRequestException('That WAN connection is not on this ONT (sync it and try again)');
    const { managementVlan } = await this.getSettings();
    if (conn.management) {
      const touched = (['vlan', 'enabled', 'connectionType', 'services', 'nat', 'dns', 'name'] as const).filter((k) => input[k] !== undefined);
      const login = input.username !== undefined || input.password !== undefined || Boolean(input.useCustomerLogin);
      if (touched.length || (login && !conn.managementSharesInternet)) {
        throw new BadRequestException(`This is the TR-069 management connection (${conn.management}). Changing it could cut the ONT off from GenieACS, so the portal doesn't; change it in the OLT's ONT profile.`);
      }
    } else if (managementVlan && input.vlan === managementVlan) {
      throw new BadRequestException(`VLAN ${managementVlan} is the TR-069 management VLAN; don't put other connections on it`);
    }
    if (input.services !== undefined && /TR069/i.test(input.services) && !conn.management) throw new BadRequestException("Don't add TR069 to another connection's service list; the ONT has its management connection already");
    let { username, password } = input;
    if (input.useCustomerLogin) {
      if (!d.customerId) throw new BadRequestException('Link this ONT to a customer first');
      const c = await this.prisma.customer.findUnique({ where: { id: d.customerId }, select: { pppoeUsername: true } });
      const secret = c && (await this.prisma.radCheck.findFirst({ where: { username: c.pppoeUsername, attribute: 'Cleartext-Password' } }));
      if (!c || !secret) throw new BadRequestException("The customer's PPPoE account has no password set");
      username = c.pppoeUsername;
      password = secret.value;
    }
    const values: [string, string | number, string][] = [];
    if (input.vlan !== undefined) {
      const err = validateVlan(input.vlan);
      if (err) throw new BadRequestException(err);
      if (!conn.vlanPath) throw new BadRequestException("This ONT's vendor profile has no VLAN path for this connection; add one under Vendor profiles");
      values.push([conn.vlanPath, input.vlan, 'xsd:unsignedInt']);
    }
    if (username !== undefined || password !== undefined) {
      if (conn.kind !== 'ppp') throw new BadRequestException('This is not a PPPoE connection');
      if (username !== undefined) {
        const err = validatePppUsername(username);
        if (err) throw new BadRequestException(err);
        values.push([`${conn.path}.Username`, username, 'xsd:string']);
      }
      if (password !== undefined) {
        const err = validatePppPassword(password);
        if (err) throw new BadRequestException(err);
        const pwPath = d.profile?.pppPasswordPath ? resolveIndexedPath(d.profile.pppPasswordPath, conn.path) : null;
        if (!pwPath) throw new BadRequestException("This ONT's vendor profile has no PPPoE password path");
        values.push([pwPath, password, 'xsd:string']);
      }
    }
    if (input.enabled !== undefined) values.push([`${conn.path}.Enable`, String(input.enabled), 'xsd:boolean']);
    if (input.connectionType !== undefined) {
      const ok = (WAN_CONNECTION_TYPES[conn.kind] as readonly string[]).includes(input.connectionType);
      if (!ok) throw new BadRequestException(`Connection type for this ${conn.kind === 'ppp' ? 'PPPoE' : 'IP'} connection: ${WAN_CONNECTION_TYPES[conn.kind].join(' or ')}`);
      values.push([`${conn.path}.ConnectionType`, input.connectionType, 'xsd:string']);
    }
    if (input.services !== undefined) {
      if (!conn.servicesPath || !/^[A-Z0-9_]{1,40}$/.test(input.services)) throw new BadRequestException(conn.servicesPath ? 'Service list like INTERNET or TR069_INTERNET' : 'This ONT has no service list on its WAN');
      values.push([conn.servicesPath, input.services, 'xsd:string']);
    }
    if (input.dns !== undefined) {
      const err = input.dns ? validateDnsList(input.dns) : null;
      if (err) throw new BadRequestException(err);
      const list = input.dns.split(',').map((x) => x.trim()).filter(Boolean).join(',');
      // Empty = use the DNS servers the network gives
      if (!conn.path.startsWith('Device.')) values.push([`${conn.path}.DNSOverrideAllowed`, String(Boolean(list)), 'xsd:boolean']);
      values.push([`${conn.path}.DNSServers`, list, 'xsd:string']);
    }
    if (input.name !== undefined) {
      if (!/^[\w.-]{1,64}$/.test(input.name)) throw new BadRequestException('Name: letters, numbers, dots, dashes, underscores');
      values.push([`${conn.path}.Name`, input.name, 'xsd:string']);
    }
    if (input.nat !== undefined) {
      if (conn.path.startsWith('Device.')) throw new BadRequestException('On TR-181 ONTs, change NAT in the parameter tree (Device.NAT.InterfaceSetting)');
      values.push([`${conn.path}.NATEnabled`, String(input.nat), 'xsd:boolean']);
    }
    if (!values.length) throw new BadRequestException('Change at least one WAN setting');
    return { name: 'setParameterValues', parameterValues: values };
  }

  /**
   * Sends a task to the ONT through GenieACS with a connection request. DONE means the ONT applied it;
   * QUEUED means it will run when the ONT next contacts GenieACS; FAULT means the ONT refused it.
   */
  async runTask(actor: Actor, id: string, input: TaskInput, ip: string | null = null, opts: { timeoutMs?: number } = {}): Promise<DeviceTaskDto> {
    const d = await this.find(id);
    const task = await this.buildTask(d, input);
    // Never store Wi-Fi or PPPoE passwords in task logs or the audit trail.
    const loggedParams =
      input.type === 'wifi'
        ? { band: input.band, ssid: input.ssid, passwordChanged: input.password !== undefined, enabled: input.enabled, channel: input.channel, security: input.security, broadcast: input.broadcast }
        : input.type === 'wan'
          ? { connection: input.connection, vlan: input.vlan, nat: input.nat, enabled: input.enabled, connectionType: input.connectionType, services: input.services, dns: input.dns, name: input.name, username: input.useCustomerLogin ? '(customer login)' : input.username, passwordChanged: input.password !== undefined || Boolean(input.useCustomerLogin) }
          : input.type === 'setParameter' && isSecretParam(input.path)
            ? { ...input, value: '(hidden)' }
            : input;
    const row = await this.prisma.deviceTask.create({ data: { deviceId: id, type: input.type, params: loggedParams as Prisma.InputJsonValue, status: 'QUEUED', ...this.actorFields(actor) } });
    let status: DeviceTask['status'] = 'QUEUED';
    let message: string | null = null;
    let acsTaskId: string | null = null;
    const started = Date.now();
    try {
      const r = await this.acs.acs.createTask(d.acsId, task, { timeoutMs: opts.timeoutMs ?? (input.type === 'factoryReset' || input.type === 'reboot' ? 8000 : 15_000) });
      acsTaskId = r.taskId;
      if (r.done) status = 'DONE';
      else {
        const fault = (await this.acs.acs.faults(d.acsId)).find((f) => new Date(f.timestamp).getTime() >= started - 2000);
        if (fault) {
          status = 'FAULT';
          message = `${fault.code}: ${fault.message}`.slice(0, 255);
        } else message = "The ONT didn't answer right away; it will apply this at its next contact";
      }
    } catch (e) {
      status = 'FAILED';
      message = e instanceof AcsError ? e.message.slice(0, 255) : 'Unexpected error';
    }
    const done = await this.prisma.deviceTask.update({ where: { id: row.id }, data: { status, message, acsTaskId, finishedAt: status === 'QUEUED' ? null : new Date() } });
    await this.audit.log({ actor, action: `device.task.${input.type}`, entityType: 'device', entityId: id, meta: { serial: d.serialNumber, status, ...(loggedParams as object) }, ip });
    if (status === 'DONE') await this.syncOne(d.acsId).catch(() => undefined);
    return this.toTaskDto(done);
  }

  /** Connected Wi-Fi/LAN devices. With `refresh`, asks the ONT for its current host table first. */
  async clients(id: string, refresh: boolean, actor: Actor): Promise<{ clients: ConnectedClient[]; refreshed: boolean; at: string | null }> {
    const d = await this.find(id);
    const hostsPath = d.profile?.hostsPath;
    if (!hostsPath) throw new BadRequestException("This ONT's profile has no connected-devices path");
    let refreshed = false;
    if (refresh) refreshed = (await this.runTask(actor, id, { type: 'refreshHosts' })).status === 'DONE';
    const doc = await this.acs.acs.getDevice(d.acsId, [hostsPath]);
    if (!doc) return { clients: [], refreshed, at: null };
    const indexes = new Set(readParams(doc, `${hostsPath}.*.*`).map((x) => x.path.split('.')[hostsPath.split('.').length]));
    const at = paramTime(doc, `${hostsPath}.*.IPAddress`);
    const clients: ConnectedClient[] = [...indexes].map((i) => {
      const v = (k: string) => readParam(doc, `${hostsPath}.${i}.${k}`);
      const iface = String(v('InterfaceType') ?? v('Layer1Interface') ?? v('Layer2Interface') ?? '');
      return {
        hostName: str(v('HostName')),
        ip: str(v('IPAddress')),
        mac: str(v('MACAddress') ?? v('PhysAddress')),
        active: String(v('Active') ?? 'true') !== 'false',
        interface: /802\.11|wifi|wlan|radio/i.test(iface) ? 'wifi' : iface ? 'lan' : null,
      };
    });
    return { clients: clients.filter((c) => c.active), refreshed, at: at?.toISOString() ?? null };
  }

  // ───────────────────────── Customer-facing ─────────────────────────

  async deviceIdForCustomer(customerId: string): Promise<string | null> {
    return (await this.prisma.device.findUnique({ where: { customerId }, select: { id: true } }))?.id ?? null;
  }

  async portalDevice(customerId: string): Promise<PortalDevice> {
    const d = await this.prisma.device.findUnique({ where: { customerId }, include: { profile: true } });
    if (!d || d.missingSince) {
      return { linked: false, model: null, serialNumber: null, online: false, lastInformAt: null, rxPowerDbm: null, opticalAt: null, wifi: [], canReboot: false, canListClients: false };
    }
    const cutoff = await this.onlineCutoff();
    const p = d.profile;
    const wifi: PortalDevice['wifi'] = [];
    if (p?.wifi24SsidPath) wifi.push({ band: '2.4', ssid: d.ssid24, canChange: Boolean(p.wifi24PasswordPath) });
    if (p?.wifi5SsidPath && d.ssid5) wifi.push({ band: '5', ssid: d.ssid5, canChange: Boolean(p.wifi5PasswordPath) });
    return {
      linked: true,
      model: `${d.manufacturer.replace(/ Technologies Co\., Ltd\.$/, '')} ${d.productClass}`.trim(),
      serialNumber: d.serialNumber,
      online: Boolean(d.lastInformAt && d.lastInformAt >= cutoff),
      lastInformAt: d.lastInformAt?.toISOString() ?? null,
      rxPowerDbm: d.rxPowerDbm,
      opticalAt: d.opticalAt?.toISOString() ?? null,
      wifi,
      canReboot: true,
      canListClients: Boolean(p?.hostsPath),
    };
  }

  /** Optical status label for a device, using the admin's thresholds (for alerts and reports). */
  async status(rx: number | null) {
    return getOpticalStatus(rx, await this.settings.getOpticalThresholds());
  }
}
