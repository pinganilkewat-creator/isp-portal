import type { OpticalStatus } from "./optical";
// ───────────────────────── Optical power units ─────────────────────────

/** How an ONT reports Rx/Tx power: dBm, 0.001 dBm (TR-181 OpticalSignalLevel), µW, or 0.1 µW. */
export type RxUnit = 'dbm' | 'mdbm' | 'uw' | 'dw';

export const RX_UNIT_LABELS: Record<RxUnit, string> = {
  dbm: 'dBm',
  mdbm: '0.001 dBm (TR-181)',
  uw: 'microwatts (µW)',
  dw: '0.1 microwatts',
};

/** Converts a raw reading to dBm. Returns null for missing, unparseable or impossible values. */
export function toDbm(raw: unknown, unit: RxUnit): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : parseFloat(String(raw).replace(/[^0-9eE.+-]/g, ''));
  if (!Number.isFinite(n)) return null;
  let dbm: number;
  switch (unit) {
    case 'dbm':
      dbm = n;
      break;
    case 'mdbm':
      dbm = n / 1000;
      break;
    case 'uw':
    case 'dw': {
      const microwatts = unit === 'uw' ? n : n / 10;
      if (microwatts <= 0) return null; // no light / laser off
      dbm = 10 * Math.log10(microwatts / 1000);
      break;
    }
  }
  // Anything outside this range is a sentinel (e.g. -99, 0x7fffffff) rather than a real reading.
  if (dbm < -50 || dbm > 10) return null;
  return Math.round(dbm * 100) / 100;
}

// ───────────────────────── GenieACS device documents ─────────────────────────

/** A GenieACS device document: nested objects whose leaves carry `_value`. */
export type AcsDoc = Record<string, unknown>;

/**
 * Reads parameter values from a GenieACS device document. `*` matches any instance,
 * so "InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*.Username"
 * returns every PPP username on the device.
 */
export function readParams(doc: AcsDoc, path: string): { path: string; value: unknown }[] {
  const out: { path: string; value: unknown }[] = [];
  const walk = (node: unknown, parts: string[], at: string[]) => {
    if (!node || typeof node !== 'object') return;
    if (parts.length === 0) {
      const v = (node as { _value?: unknown })._value;
      if (v !== undefined) out.push({ path: at.join('.'), value: v });
      return;
    }
    const [head, ...rest] = parts;
    const obj = node as Record<string, unknown>;
    const keys = head === '*' ? Object.keys(obj).filter((k) => !k.startsWith('_')).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b)) : [head];
    for (const k of keys) walk(obj[k], rest, [...at, k]);
  };
  walk(doc, path.split('.'), []);
  return out;
}

/** First non-empty value at `path` (wildcards allowed). */
export function readParam(doc: AcsDoc, path: string | null | undefined): unknown {
  if (!path) return undefined;
  return readParams(doc, path).find((p) => p.value !== '' && p.value !== null)?.value;
}

/** The part of a path GenieACS can project: everything before the first wildcard. */
export function projectionRoot(path: string): string {
  const i = path.split('.').indexOf('*');
  return i === -1 ? path : path.split('.').slice(0, i).join('.');
}

/** Lists every leaf under a node as path/value pairs (parameter browser). */
export function flattenParams(node: unknown, prefix: string, limit = 2000): { path: string; value: unknown; writable: boolean }[] {
  const out: { path: string; value: unknown; writable: boolean }[] = [];
  const walk = (n: unknown, at: string) => {
    if (out.length >= limit || !n || typeof n !== 'object') return;
    const o = n as Record<string, unknown>;
    if ('_value' in o) out.push({ path: at, value: o._value, writable: Boolean(o._writable) });
    for (const k of Object.keys(o)) if (!k.startsWith('_')) walk(o[k], at ? `${at}.${k}` : k);
  };
  walk(node, prefix);
  return out;
}

// ───────────────────────── Wi-Fi ─────────────────────────

export type WifiBand = '2.4' | '5';

export function validateSsid(ssid: string): string | null {
  if (ssid.length < 1 || ssid.length > 32) return 'The Wi-Fi name must be 1 to 32 characters';
  if (!/^[\x20-\x7e]+$/.test(ssid)) return 'Use letters, numbers, spaces and common symbols only';
  if (ssid !== ssid.trim()) return "The Wi-Fi name can't start or end with a space";
  return null;
}

export function validateWifiPassword(pw: string): string | null {
  if (pw.length < 8 || pw.length > 63) return 'The Wi-Fi password must be 8 to 63 characters';
  if (!/^[\x20-\x7e]+$/.test(pw)) return 'Use letters, numbers and common symbols only';
  return null;
}

// ───────────────────────── Built-in vendor profiles ─────────────────────────

export interface DeviceProfileFields {
  name: string;
  manufacturerPattern: string;
  productClassPattern: string | null;
  dataModel: 'TR098' | 'TR181';
  rxPowerPath: string | null;
  txPowerPath: string | null;
  rxUnit: RxUnit;
  wifi24SsidPath: string | null;
  wifi24PasswordPath: string | null;
  wifi5SsidPath: string | null;
  wifi5PasswordPath: string | null;
  hostsPath: string | null;
  pppUsernamePath: string | null;
  wanIpPath: string | null;
  /** PPPoE password on the WAN connection. Usually write-only: ONTs report it empty. */
  pppPasswordPath: string | null;
  /** WAN VLAN ID. Each `*` is filled from the edited connection's index after the same object name. */
  wanVlanPath: string | null;
  uptimePath: string | null;
  /** Optical module temperature in °C */
  temperaturePath?: string | null;
  priority: number;
}

const IGD = 'InternetGatewayDevice';
const IGD_PPP = `${IGD}.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*`;
const IGD_COMMON = {
  dataModel: 'TR098' as const,
  hostsPath: `${IGD}.LANDevice.1.Hosts.Host`,
  pppUsernamePath: `${IGD_PPP}.Username`,
  wanIpPath: `${IGD_PPP}.ExternalIPAddress`,
  pppPasswordPath: `${IGD_PPP}.Password`,
  uptimePath: `${IGD}.DeviceInfo.UpTime`,
  wifi24SsidPath: `${IGD}.LANDevice.1.WLANConfiguration.1.SSID`,
  wifi5SsidPath: `${IGD}.LANDevice.1.WLANConfiguration.5.SSID`,
};

/**
 * Starting points for common ONTs. Vendors move these between models and firmware versions,
 * so check one real device on its parameter page and adjust the profile if a value is missing.
 */
export const BUILT_IN_PROFILES: DeviceProfileFields[] = [
  {
    name: 'Huawei (TR-098)',
    manufacturerPattern: 'huawei',
    productClassPattern: null,
    ...IGD_COMMON,
    rxPowerPath: `${IGD}.WANDevice.1.X_GponInterafceConfig.RXPower`, // sic: Huawei's spelling
    txPowerPath: `${IGD}.WANDevice.1.X_GponInterafceConfig.TXPower`,
    temperaturePath: `${IGD}.WANDevice.1.X_GponInterafceConfig.TransceiverTemperature`,
    rxUnit: 'dbm',
    wifi24PasswordPath: `${IGD}.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.PreSharedKey`,
    wifi5PasswordPath: `${IGD}.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.PreSharedKey`,
    wanVlanPath: `${IGD_PPP}.X_HW_VLAN`,
    priority: 10,
  },
  {
    name: 'ZTE (TR-098)',
    manufacturerPattern: 'zte',
    productClassPattern: null,
    ...IGD_COMMON,
    rxPowerPath: `${IGD}.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.RXPower`,
    txPowerPath: `${IGD}.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.TXPower`,
    temperaturePath: `${IGD}.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.Temperature`,
    rxUnit: 'dbm',
    wifi24PasswordPath: `${IGD}.LANDevice.1.WLANConfiguration.1.KeyPassphrase`,
    wifi5PasswordPath: `${IGD}.LANDevice.1.WLANConfiguration.5.KeyPassphrase`,
    wanVlanPath: `${IGD}.WANDevice.1.WANConnectionDevice.*.X_ZTE-COM_WANPONLinkConfig.VLANID`,
    priority: 10,
  },
  {
    name: 'Nokia / Alcatel-Lucent (TR-098)',
    manufacturerPattern: 'nokia|alcatel|^alcl|alu',
    productClassPattern: null,
    ...IGD_COMMON,
    rxPowerPath: `${IGD}.X_ALU_OntOpticalParam.RxPower`,
    txPowerPath: `${IGD}.X_ALU_OntOpticalParam.TxPower`,
    rxUnit: 'dbm',
    wifi24PasswordPath: `${IGD}.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase`,
    wifi5PasswordPath: `${IGD}.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.KeyPassphrase`,
    wanVlanPath: `${IGD}.WANDevice.1.WANConnectionDevice.*.X_CT-COM_WANGponLinkConfig.VLANIDMark`,
    priority: 10,
  },
  {
    name: 'Generic TR-181 (TP-Link, Tenda and others)',
    manufacturerPattern: '.*',
    productClassPattern: null,
    dataModel: 'TR181',
    rxPowerPath: 'Device.Optical.Interface.1.OpticalSignalLevel',
    txPowerPath: 'Device.Optical.Interface.1.TransmitOpticalLevel',
    rxUnit: 'mdbm',
    wifi24SsidPath: 'Device.WiFi.SSID.1.SSID',
    wifi24PasswordPath: 'Device.WiFi.AccessPoint.1.Security.KeyPassphrase',
    wifi5SsidPath: 'Device.WiFi.SSID.2.SSID',
    wifi5PasswordPath: 'Device.WiFi.AccessPoint.2.Security.KeyPassphrase',
    hostsPath: 'Device.Hosts.Host',
    pppUsernamePath: 'Device.PPP.Interface.*.Username',
    wanIpPath: 'Device.PPP.Interface.*.IPCP.LocalIPAddress',
    pppPasswordPath: 'Device.PPP.Interface.*.Password',
    wanVlanPath: 'Device.Ethernet.VLANTermination.*.VLANID',
    uptimePath: 'Device.DeviceInfo.UpTime',
    priority: 0,
  },
];

/** Picks the matching profile with the highest priority (TR-181 devices only match TR-181 profiles). */
export function matchProfile<P extends Pick<DeviceProfileFields, 'manufacturerPattern' | 'productClassPattern' | 'dataModel' | 'priority'>>(
  profiles: P[],
  device: { manufacturer: string; productClass: string; dataModel: 'TR098' | 'TR181' },
): P | null {
  const safe = (pattern: string, value: string) => {
    try {
      return new RegExp(pattern, 'i').test(value);
    } catch {
      return false;
    }
  };
  return (
    profiles
      .filter((p) => p.dataModel === device.dataModel)
      .filter((p) => safe(p.manufacturerPattern, device.manufacturer) && (!p.productClassPattern || safe(p.productClassPattern, device.productClass)))
      .sort((a, b) => b.priority - a.priority)[0] ?? null
  );
}

// ───────────────────────── API shapes ─────────────────────────

export interface DeviceListItem {
  id: string;
  serialNumber: string;
  manufacturer: string;
  productClass: string;
  softwareVersion: string | null;
  lastInformAt: string | null;
  online: boolean;
  pppoeUsername: string | null;
  rxPowerDbm: number | null;
  opticalAt: string | null;
  customerId: string | null;
  customerName: string | null;
  customerCode: string | null;
  profileName: string | null;
  missing: boolean;
  tags: string[];
  /**
   * linked = belongs to a customer in this portal; other = not linked (its customer logs in through another
   * portal's RADIUS); clash = not linked, but a customer here has the same PPPoE username (likely a different person).
   */
  portal: 'linked' | 'other' | 'clash';
  /** For clash: the customer here who has the same username */
  clashCustomer: { id: string; name: string; code: string } | null;
}

export interface DeviceTaskDto {
  id: string;
  type: string;
  status: 'QUEUED' | 'DONE' | 'FAULT' | 'FAILED';
  message: string | null;
  actorLabel: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface DeviceDetail extends DeviceListItem {
  acsId: string;
  oui: string;
  hardwareVersion: string | null;
  wanIp: string | null;
  txPowerDbm: number | null;
  rxRaw: string | null;
  rxUnit: RxUnit | null;
  uptimeSec: number | null;
  ssid24: string | null;
  ssid5: string | null;
  tags: string[];
  registeredAt: string | null;
  dataModel: 'TR098' | 'TR181' | null;
  temperatureC: number | null;
  /** Every PPP/WAN connection GenieACS knows for this ONT */
  wanConnections: WanConnection[];
  tasks: DeviceTaskDto[];
  faults: { code: string; message: string; timestamp: string }[];
}

export interface WanConnection {
  /** The connection object, e.g. InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1 */
  path: string;
  kind: 'ppp' | 'ip';
  username: string | null;
  ip: string | null;
  /** VLAN ID as GenieACS last saw it */
  vlan: number | null;
  /** Concrete VLAN parameter for this connection, when the profile has one */
  vlanPath: string | null;
  /** Whether PPPoE username and password can be set (PPP connection and a password path in the profile) */
  canSetLogin: boolean;
  /** NAT on this connection (TR-098 NATEnabled), when known */
  nat: boolean | null;
  enabled: boolean | null;
  /** IP_Routed | PPPoE_Bridged | IP_Bridged … */
  connectionType: string | null;
  /** Huawei/ZTE service list, e.g. INTERNET, TR069_INTERNET */
  services: string | null;
  servicesPath: string | null;
  name: string | null;
  dns: string | null;
  status: string | null;
  /**
   * Set when this is the ONT's TR-069 management connection (the one GenieACS reaches it through), with the reason.
   * The portal refuses changes that could cut the ONT off from GenieACS.
   */
  management: string | null;
  /** Management connection that also carries internet (e.g. TR069_INTERNET): its PPPoE login may still change */
  managementSharesInternet: boolean;
}

/** ACS address and login on the ONT: changing these from the portal would lose the ONT. */
export const MANAGEMENT_SERVER_PARAM = /\.ManagementServer\.(URL|Username|Password|ConnectionRequestUsername|ConnectionRequestPassword)$/;

/** Why a WAN connection is the TR-069 management one, or null. */
export function managementWanReason(c: { services: string | null; name: string | null; vlan: number | null }, managementVlan: number | null): string | null {
  if (c.services && /TR069/i.test(c.services)) return `its service list is ${c.services}`;
  if (c.name && /tr[-_ ]?069|cwmp/i.test(c.name)) return `its name is ${c.name}`;
  if (managementVlan && c.vlan === managementVlan) return `it is on the TR-069 management VLAN ${managementVlan}`;
  return null;
}

export const validateVlan = (v: number): string | null => (Number.isInteger(v) && v >= 1 && v <= 4094 ? null : 'VLAN ID must be a whole number from 1 to 4094');
export const validatePppUsername = (u: string): string | null => (/^[A-Za-z0-9._@-]{1,64}$/.test(u) ? null : 'PPPoE username: 1 to 64 letters, numbers, dots, dashes, underscores or @');
export const validatePppPassword = (p: string): string | null => (/^[\x21-\x7e]{1,64}$/.test(p) ? null : 'PPPoE password: 1 to 64 characters, no spaces');

/**
 * Fills the `*` segments of a profile path from a concrete connection path: each `*` takes the index that follows
 * the same object name in `base` (e.g. `WANConnectionDevice.*` takes base's WANConnectionDevice index). `refs` are
 * extra concrete paths to search, such as a TR-181 PPP interface's LowerLayers. Returns null if a `*` can't be filled.
 */
export function resolveIndexedPath(pattern: string, base: string, refs: string[] = []): string | null {
  const segs = pattern.split('.');
  const sources = [base, ...refs].map((s) => s.split('.'));
  for (let i = 0; i < segs.length; i++) {
    if (segs[i] !== '*') continue;
    const prefix = segs.slice(0, i).join('.');
    let found: string | null = null;
    for (const src of sources) {
      // Prefer an exact prefix match, then fall back to the same object name anywhere.
      if (src.slice(0, i).join('.') === prefix && /^\d+$/.test(src[i] ?? '')) found = src[i];
      else {
        const j = src.lastIndexOf(segs[i - 1]);
        if (j >= 0 && /^\d+$/.test(src[j + 1] ?? '')) found = src[j + 1];
      }
      if (found) break;
    }
    if (!found) return null;
    segs[i] = found;
  }
  return segs.join('.');
}

export interface ConnectedClient {
  hostName: string | null;
  ip: string | null;
  mac: string | null;
  active: boolean;
  interface: 'wifi' | 'lan' | null;
}

export interface OpticalPoint {
  at: string;
  rxDbm: number;
}

export interface PortalDevice {
  linked: boolean;
  model: string | null;
  serialNumber: string | null;
  online: boolean;
  lastInformAt: string | null;
  rxPowerDbm: number | null;
  opticalAt: string | null;
  wifi: { band: WifiBand; ssid: string | null; canChange: boolean }[];
  canReboot: boolean;
  canListClients: boolean;
}

export interface DeviceAlerts {
  offline: DeviceListItem[];
  weak: DeviceListItem[];
  maintenance: DeviceListItem[];
  offlineAfterHours: number;
}

export interface FirmwareFile {
  id: string;
  fileType: string | null;
  oui: string | null;
  productClass: string | null;
  version: string | null;
  length: number;
  uploadDate: string | null;
}

export interface CampaignDto {
  id: string;
  name: string;
  fileId: string;
  targetVersion: string;
  manufacturerPattern: string;
  productClassPattern: string | null;
  status: 'DRAFT' | 'RUNNING' | 'PAUSED' | 'DONE' | 'CANCELLED';
  batchSize: number;
  createdAt: string;
  counts: Record<'PENDING' | 'QUEUED' | 'SUCCESS' | 'FAILED' | 'SKIPPED', number>;
}

export interface TemplateParam {
  path: string;
  value: string;
  type: 'xsd:string' | 'xsd:unsignedInt' | 'xsd:int' | 'xsd:boolean' | 'xsd:dateTime';
}

export interface ProvisionTemplateDto {
  id: string;
  name: string;
  description: string | null;
  manufacturerPattern: string | null;
  productClassPattern: string | null;
  trigger: 'BOOTSTRAP' | 'ALWAYS';
  parameters: TemplateParam[];
  enabled: boolean;
  pushedAt: string | null;
  pushError: string | null;
}

// ───────────────────────── ACS suite (overview, faults, Wi-Fi, diagnostics) ─────────────────────────

/** How long ago an ONT last talked to GenieACS. "online" uses the online window from settings (default 5 minutes). */
export const INFORM_BUCKETS = [
  { key: 'online', label: 'Online now' },
  { key: 'lt6h', label: 'Offline < 6 h' },
  { key: 'lt24h', label: '6 – 24 h' },
  { key: 'd1to7', label: '1 – 7 days' },
  { key: 'd7to15', label: '7 – 15 days' },
  { key: 'd15to30', label: '15 – 30 days' },
  { key: 'd30to90', label: '1 – 3 months' },
  { key: 'gt90', label: '> 3 months' },
  { key: 'never', label: 'Never informed' },
] as const;
export type InformBucket = (typeof INFORM_BUCKETS)[number]['key'];
const H = 3_600_000;
const D = 24 * H;

/** Age range [min, max) in milliseconds for a bucket; max null = no upper end. "never" has no range. */
export function informRange(bucket: InformBucket, onlineMinutes: number): [number, number | null] | null {
  const on = onlineMinutes * 60_000;
  switch (bucket) {
    case 'online': return [0, on];
    case 'lt6h': return [on, 6 * H];
    case 'lt24h': return [6 * H, 24 * H];
    case 'd1to7': return [D, 7 * D];
    case 'd7to15': return [7 * D, 15 * D];
    case 'd15to30': return [15 * D, 30 * D];
    case 'd30to90': return [30 * D, 90 * D];
    case 'gt90': return [90 * D, null];
    case 'never': return null;
  }
}

export function informBucket(lastInform: string | Date | null, onlineMinutes: number, now = Date.now()): InformBucket {
  if (!lastInform) return 'never';
  const age = Math.max(0, now - new Date(lastInform).getTime());
  for (const b of INFORM_BUCKETS) {
    const r = informRange(b.key, onlineMinutes);
    if (r && age >= r[0] && (r[1] === null || age < r[1])) return b.key;
  }
  return 'gt90';
}

export interface AcsOverview {
  acsEnabled: boolean;
  total: number;
  missing: number;
  unlinked: number;
  onlineMinutes: number;
  buckets: Record<InformBucket, number>;
  signal: Record<OpticalStatus, number>;
  faults: number;
  models: { model: string; count: number }[];
  tags: { tag: string; count: number }[];
  lastSyncAt: string | null;
  lastSyncError: string | null;
}

export interface AcsFaultDto {
  /** GenieACS fault _id ("<device id>:<channel>") */
  id: string;
  acsDeviceId: string;
  deviceId: string | null;
  serial: string | null;
  model: string | null;
  customerId: string | null;
  customerName: string | null;
  channel: string;
  code: string;
  message: string;
  detail: string | null;
  timestamp: string;
  retries: number;
}

export type AcsBulkAction = 'summon' | 'reboot' | 'tag' | 'untag' | 'delete' | 'firmware';
export interface AcsBulkResult {
  ok: number;
  failed: number;
  results: { id: string; serial: string; ok: boolean; message: string | null }[];
}

export interface AcsSettingsDto {
  url: string;
  username: string;
  passwordSet: boolean;
  /** True when the connection comes from .env (GENIEACS_NBI_URL) and nothing is saved here */
  fromEnv: boolean;
  syncMinutes: number;
  onlineMinutes: number;
  offlineAfterHours: number;
  /** VLAN of the TR-069 management WAN (e.g. 881); the portal won't change WANs on it or move others onto it */
  managementVlan: number | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
}

export interface AcsPresetDto {
  name: string;
  weight: number;
  channel: string;
  events: Record<string, boolean>;
  precondition: string;
  configurations: unknown[];
  /** Made by the portal (vendor-profile refresh or a provisioning template); edit it there instead */
  managed: boolean;
}
export interface AcsProvisionDto {
  name: string;
  script: string;
  managed: boolean;
}

export const ACS_TAG_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const validateAcsTag = (t: string) => (ACS_TAG_RE.test(t) ? null : 'Tag: 1 to 64 letters, numbers, dots, dashes or underscores');

// Wi-Fi

export type WifiSecurity = 'open' | 'wpa2' | 'wpa-wpa2' | 'wpa3' | 'wpa2-wpa3';
export const WIFI_SECURITY_LABELS: Record<WifiSecurity, string> = {
  open: 'Open (no password)',
  wpa2: 'WPA2-PSK (AES)',
  'wpa-wpa2': 'WPA/WPA2 mixed',
  wpa3: 'WPA3-SAE (TR-181 only)',
  'wpa2-wpa3': 'WPA2/WPA3 mixed (TR-181 only)',
};

export interface WifiBandState {
  band: WifiBand;
  available: boolean;
  ssid: string | null;
  enabled: boolean | null;
  channel: number | null;
  autoChannel: boolean | null;
  security: WifiSecurity | null;
  /** Value as the ONT reports it (BeaconType / ModeEnabled) */
  securityRaw: string | null;
  /** When GenieACS last read the SSID */
  at: string | null;
  /** SSID broadcast (false = hidden network) */
  broadcast: boolean | null;
  /** Devices connected to this band right now */
  associated: number | null;
}

/** A device on the ONT's Wi-Fi (AssociatedDevice table). */
export interface WifiClient {
  band: WifiBand;
  mac: string | null;
  ip: string | null;
  hostName: string | null;
  rssi: number | null;
  snr: number | null;
  noise: number | null;
  rxRate: number | null;
  txRate: number | null;
  mode: string | null;
  uptimeSec: number | null;
}

export const WAN_CONNECTION_TYPES = {
  ppp: ['IP_Routed', 'PPPoE_Bridged'],
  ip: ['IP_Routed', 'IP_Bridged'],
} as const;
export const WAN_SERVICES = ['INTERNET', 'TR069', 'VOIP', 'TR069_INTERNET', 'TR069_VOIP', 'VOIP_INTERNET', 'TR069_VOIP_INTERNET', 'IPTV', 'OTHER'] as const;
export const validateDnsList = (v: string): string | null =>
  v.split(',').map((x) => x.trim()).filter(Boolean).every((ip) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(ip)) && v.split(',').filter((x) => x.trim()).length <= 3
    ? null
    : 'DNS: up to 3 IPv4 addresses, comma separated';

export interface NewWanInput {
  kind: 'ppp' | 'ip';
  connectionType: string;
  vlan?: number;
  username?: string;
  password?: string;
  useCustomerLogin?: boolean;
  services?: string;
  nat?: boolean;
  name?: string;
}

/** The ONT's own web login accounts (from GenieACS virtual parameters, or Huawei X_HW_WebUserInfo). */
export interface WebLoginAccount {
  key: string;
  label: string;
  user: string | null;
  userPath: string | null;
  passwordPath: string | null;
  source: 'virtual' | 'vendor';
}

/** Parameter paths whose values are secrets: masked in task logs and the audit trail. */
export const isSecretParam = (path: string) => /pass(word|phrase)?|presharedkey|keypassphrase|secret|wepkey/i.test(path);

/** Parameter paths around an SSID path. TR-181 radio comes from SSID.{i}.LowerLayers (pass it when known). */
export function wifiPaths(ssidPath: string, radioRef?: string | null) {
  const tr181 = ssidPath.startsWith('Device.');
  const base = ssidPath.replace(/\.SSID$/, '');
  if (!tr181) {
    return { tr181, base, enable: `${base}.Enable`, channel: `${base}.Channel`, autoChannel: `${base}.AutoChannelEnable`, security: `${base}.BeaconType`, ap: base, broadcast: `${base}.SSIDAdvertisementEnabled`, associated: `${base}.TotalAssociations`, clients: `${base}.AssociatedDevice` };
  }
  const idx = /\.SSID\.(\d+)$/.exec(base)?.[1] ?? '1';
  const radio = (radioRef ?? '').replace(/\.$/, '') || `Device.WiFi.Radio.${idx}`;
  const ap = `Device.WiFi.AccessPoint.${idx}`;
  return { tr181, base, enable: `${base}.Enable`, channel: `${radio}.Channel`, autoChannel: `${radio}.AutoChannelEnable`, security: `${ap}.Security.ModeEnabled`, ap, broadcast: `${ap}.SSIDAdvertisementEnabled`, associated: `${ap}.AssociatedDeviceNumberOfEntries`, clients: `${ap}.AssociatedDevice` };
}

export function parseWifiSecurity(raw: unknown): WifiSecurity | null {
  const v = String(raw ?? '').toLowerCase();
  if (!v) return null;
  if (v === 'none' || v === 'basic') return 'open';
  if (v === '11i' || v === 'wpa2-personal' || v === 'wpa2') return 'wpa2';
  if (v === 'wpaand11i' || v === 'wpa-wpa2-personal' || v === 'wpa' || v === 'wpa-personal') return 'wpa-wpa2';
  if (v === 'wpa3-personal' || v === 'wpa3-sae') return 'wpa3';
  if (v === 'wpa2-wpa3-personal' || v === 'wpa3-personal-transition') return 'wpa2-wpa3';
  return null;
}

/** setParameterValues entries for a security mode. */
export function wifiSecurityValues(ssidPath: string, sec: WifiSecurity): [string, string, string][] {
  const p = wifiPaths(ssidPath);
  if (p.tr181) {
    const mode = { open: 'None', wpa2: 'WPA2-Personal', 'wpa-wpa2': 'WPA-WPA2-Personal', wpa3: 'WPA3-Personal', 'wpa2-wpa3': 'WPA2-WPA3-Personal' }[sec];
    return [[p.security, mode, 'xsd:string']];
  }
  switch (sec) {
    case 'open':
      return [[p.security, 'Basic', 'xsd:string'], [`${p.base}.BasicEncryptionModes`, 'None', 'xsd:string'], [`${p.base}.BasicAuthenticationMode`, 'None', 'xsd:string']];
    case 'wpa2':
      return [[p.security, '11i', 'xsd:string'], [`${p.base}.IEEE11iAuthenticationMode`, 'PSKAuthentication', 'xsd:string'], [`${p.base}.IEEE11iEncryptionModes`, 'AESEncryption', 'xsd:string']];
    case 'wpa-wpa2':
      return [
        [p.security, 'WPAand11i', 'xsd:string'],
        [`${p.base}.WPAAuthenticationMode`, 'PSKAuthentication', 'xsd:string'],
        [`${p.base}.WPAEncryptionModes`, 'TKIPandAESEncryption', 'xsd:string'],
        [`${p.base}.IEEE11iAuthenticationMode`, 'PSKAuthentication', 'xsd:string'],
        [`${p.base}.IEEE11iEncryptionModes`, 'AESEncryption', 'xsd:string'],
      ];
    default:
      return [];
  }
}

export function validateWifiChannel(band: WifiBand, ch: number): string | null {
  if (ch === 0) return null; // auto
  if (band === '2.4') return Number.isInteger(ch) && ch >= 1 && ch <= 13 ? null : '2.4 GHz channel: 1 to 13, or Auto';
  return Number.isInteger(ch) && ch >= 36 && ch <= 177 ? null : '5 GHz channel: 36 to 177, or Auto';
}

// Diagnostics

export type DiagnosticKind = 'ping' | 'traceroute';
export interface DiagnosticResult {
  kind: DiagnosticKind;
  /** None | Requested | Complete | Error_… */
  state: string | null;
  host: string | null;
  success: number | null;
  failure: number | null;
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  hops: { host: string | null; address: string | null; rtt: string | null }[];
  at: string | null;
}

export function diagnosticPaths(tr181: boolean, kind: DiagnosticKind) {
  const base = tr181 ? (kind === 'ping' ? 'Device.IP.Diagnostics.IPPing' : 'Device.IP.Diagnostics.TraceRoute') : kind === 'ping' ? 'InternetGatewayDevice.IPPingDiagnostics' : 'InternetGatewayDevice.TraceRouteDiagnostics';
  return {
    base,
    state: `${base}.DiagnosticsState`,
    host: `${base}.Host`,
    count: kind === 'ping' ? `${base}.NumberOfRepetitions` : `${base}.NumberOfTries`,
    timeout: `${base}.Timeout`,
    maxHops: `${base}.MaxHopCount`,
    hops: `${base}.RouteHops`,
    hopHost: tr181 ? 'Host' : 'HopHost',
    hopAddress: tr181 ? 'HostAddress' : 'HopHostAddress',
    hopRtt: tr181 ? 'RTTimes' : 'HopRTTimes',
  };
}

export const DIAG_HOST_RE = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^(\d{1,3}\.){3}\d{1,3}$/;

/** An alert for staff, shown under the bell in the admin. */
export interface StaffAlertDto {
  id: string;
  kind: string;
  title: string;
  body: string;
  meta: Record<string, unknown> | null;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}
