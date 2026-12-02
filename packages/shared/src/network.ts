// ───────────────────────── Speeds and MikroTik rate limits ─────────────────────────

export interface RateSpec {
  downloadKbps: number;
  uploadKbps: number;
  burstDownloadKbps?: number | null;
  burstUploadKbps?: number | null;
  burstThresholdDownloadKbps?: number | null;
  burstThresholdUploadKbps?: number | null;
  burstTimeSec?: number | null;
}

/** 50000 -> "50M", 512 -> "512k" (MikroTik units are 1000-based). */
export function formatRouterRate(kbps: number): string {
  return kbps >= 1000 && kbps % 1000 === 0 ? `${kbps / 1000}M` : `${kbps}k`;
}

export function hasBurst(r: RateSpec): boolean {
  return Boolean(
    r.burstDownloadKbps && r.burstUploadKbps && r.burstThresholdDownloadKbps && r.burstThresholdUploadKbps && r.burstTimeSec,
  );
}

/**
 * Value for the Mikrotik-Rate-Limit RADIUS attribute.
 * The router reads rates from its own side, so "rx" is the customer's upload and "tx" their download:
 *   "rx/tx [rx-burst/tx-burst rx-threshold/tx-threshold rx-time/tx-time]"
 */
export function mikrotikRateLimit(r: RateSpec): string {
  const base = `${formatRouterRate(r.uploadKbps)}/${formatRouterRate(r.downloadKbps)}`;
  if (!hasBurst(r)) return base;
  return [
    base,
    `${formatRouterRate(r.burstUploadKbps!)}/${formatRouterRate(r.burstDownloadKbps!)}`,
    `${formatRouterRate(r.burstThresholdUploadKbps!)}/${formatRouterRate(r.burstThresholdDownloadKbps!)}`,
    `${r.burstTimeSec}/${r.burstTimeSec}`,
  ].join(' ');
}

/** Returns a list of problems; empty means valid. */
export function validateRateSpec(r: RateSpec): string[] {
  const errors: string[] = [];
  const positive = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;
  if (!positive(r.downloadKbps)) errors.push('Download speed must be a whole number above 0');
  if (!positive(r.uploadKbps)) errors.push('Upload speed must be a whole number above 0');

  const burstFields = [r.burstDownloadKbps, r.burstUploadKbps, r.burstThresholdDownloadKbps, r.burstThresholdUploadKbps, r.burstTimeSec];
  const set = burstFields.filter((v) => v !== null && v !== undefined);
  if (set.length > 0 && set.length < burstFields.length) {
    errors.push('Fill in all burst fields, or leave them all empty');
  } else if (set.length === burstFields.length) {
    if (!burstFields.every(positive)) errors.push('Burst values must be whole numbers above 0');
    else {
      if (r.burstDownloadKbps! <= r.downloadKbps) errors.push('Burst download must be faster than the normal download speed');
      if (r.burstUploadKbps! <= r.uploadKbps) errors.push('Burst upload must be faster than the normal upload speed');
      if (r.burstThresholdDownloadKbps! >= r.burstDownloadKbps!) errors.push('Download burst threshold must be below the burst speed');
      if (r.burstThresholdUploadKbps! >= r.burstUploadKbps!) errors.push('Upload burst threshold must be below the burst speed');
    }
  }
  return errors;
}

/** 50000 -> "50 Mbps", 1500 -> "1.5 Mbps", 512 -> "512 kbps" */
export function humanSpeed(kbps: number): string {
  if (kbps >= 1000) {
    const m = kbps / 1000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)} Mbps`;
  }
  return `${kbps} kbps`;
}

export function formatBytes(bytes: number | bigint | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  let n = Number(bytes);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)} ${units[i]}`;
}

/** 93784 -> "1d 2h 3m" */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

// ───────────────────────── IPv4 helpers ─────────────────────────

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function isValidIPv4(ip: string): boolean {
  return IPV4.test(ip);
}

export function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, oct) => acc * 256 + Number(oct), 0);
}

export function intToIp(n: number): string {
  return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
}

export function ipInRange(ip: string, start: string, end: string): boolean {
  if (!isValidIPv4(ip) || !isValidIPv4(start) || !isValidIPv4(end)) return false;
  const v = ipToInt(ip);
  return v >= ipToInt(start) && v <= ipToInt(end);
}

export function rangeSize(start: string, end: string): number {
  return ipToInt(end) - ipToInt(start) + 1;
}

export function isValidMac(mac: string): boolean {
  return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(mac);
}

// ───────────────────────── DHCP option 43 (TR-069 ACS discovery) ─────────────────────────

export interface Option43Input {
  /** e.g. http://acs.example.com:7547 */
  acsUrl: string;
  /** Optional TR-069 provisioning code (sub-option 2) */
  provisioningCode?: string;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function subOption(code: number, value: string): string {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length === 0 || bytes.length > 255) throw new Error(`Sub-option ${code} must be 1 to 255 bytes`);
  return toHex(new Uint8Array([code, bytes.length])) + toHex(bytes);
}

export function validateOption43(input: Option43Input): string[] {
  const errors: string[] = [];
  let url: URL | null = null;
  try {
    url = new URL(input.acsUrl);
  } catch {
    errors.push('Enter a full ACS URL, such as http://acs.example.com:7547');
  }
  if (url && url.protocol !== 'http:' && url.protocol !== 'https:') errors.push('The ACS URL must start with http:// or https://');
  if (new TextEncoder().encode(input.acsUrl).length > 255) errors.push('The ACS URL must be 255 characters or fewer');
  if (input.provisioningCode && new TextEncoder().encode(input.provisioningCode).length > 64) {
    errors.push('The provisioning code must be 64 characters or fewer');
  }
  return errors;
}

/**
 * Encodes vendor-specific DHCP option 43 for TR-069 (Broadband Forum TR-069 Annex / TR-111):
 * sub-option 1 = ACS URL, sub-option 2 = provisioning code. Returns "0x…" as RouterOS expects.
 */
export function buildTr069Option43(input: Option43Input): string {
  const errors = validateOption43(input);
  if (errors.length) throw new Error(errors.join('. '));
  let hex = subOption(1, input.acsUrl);
  if (input.provisioningCode) hex += subOption(2, input.provisioningCode);
  return `0x${hex}`;
}

export interface Option43ScriptInput extends Option43Input {
  optionName?: string;
  optionSetName?: string;
  /** DHCP network to attach the option to, e.g. 10.10.0.0/16. Optional. */
  network?: string;
}

/** RouterOS commands (same syntax on v6.x and v7.x) that hand the ACS URL to ONTs over DHCP. */
export function mikrotikOption43Script(input: Option43ScriptInput): string {
  const name = input.optionName || 'tr069-acs';
  const set = input.optionSetName || 'tr069';
  const value = buildTr069Option43(input);
  const lines = [
    `# DHCP option 43: ACS URL ${input.acsUrl}${input.provisioningCode ? `, provisioning code ${input.provisioningCode}` : ''}`,
    `/ip dhcp-server option add name=${name} code=43 value=${value}`,
    `/ip dhcp-server option sets add name=${set} options=${name}`,
  ];
  lines.push(
    input.network
      ? `/ip dhcp-server network set [find address="${input.network}"] dhcp-option-set=${set}`
      : `# Then attach it to your ONT management network:\n# /ip dhcp-server network set [find address="10.10.0.0/16"] dhcp-option-set=${set}`,
  );
  return lines.join('\n');
}
