/** Huawei OLT (GPON) management: devices, cached ONT state, provisioning and VLAN tagging. */

export const OLT_MODELS = {
  MA5608T: 'MA5608T (mini, 2 service slots)',
  MA5683T: 'MA5683T (medium, 6 service slots)',
  MA5680T: 'MA5680T (large, 16 service slots)',
  'MA5800-X2': 'MA5800-X2',
  'MA5800-X7': 'MA5800-X7',
  'MA5800-X15': 'MA5800-X15',
  'MA5800-X17': 'MA5800-X17',
  'EA5800-X2': 'EA5800-X2',
  'EA5800-X7': 'EA5800-X7',
  OTHER: 'Other Huawei GPON OLT',
} as const;
export type OltModel = keyof typeof OLT_MODELS;

export type OltStatus = 'UNKNOWN' | 'ONLINE' | 'OFFLINE' | 'AUTH_FAILED' | 'HOSTKEY_MISMATCH' | 'NO_CREDENTIALS';
export const OLT_STATUS_LABELS: Record<OltStatus, string> = {
  UNKNOWN: 'Not reporting yet',
  ONLINE: 'Online',
  OFFLINE: 'Unreachable',
  AUTH_FAILED: 'Login refused',
  HOSTKEY_MISMATCH: 'Host key changed!',
  NO_CREDENTIALS: 'No SSH login saved',
};

export interface OltDto {
  id: string;
  name: string;
  host: string;
  sshPort: number;
  model: OltModel;
  gponPorts: number;
  /** null = the portal server connects directly; else through this router (SSH jump) */
  viaRouterId: string | null;
  viaRouterName: string | null;
  /** Uplink port used when adding a VLAN, e.g. "0/9 0" (empty = don't touch uplinks) */
  uplinkPort: string;
  hasCredentials: boolean;
  username: string | null;
  hostKeySha256: string | null;
  status: OltStatus;
  lastPollAt: string | null;
  lastError: string | null;
  version: string | null;
  onts: number;
  ontsOnline: number;
  portsActive: number;
  unregistered: number;
  createdAt: string;
}

export interface OltOntDto {
  id: string;
  oltId: string;
  oltName: string;
  fsp: string;
  frame: number;
  slot: number;
  port: number;
  ontId: number;
  sn: string;
  description: string | null;
  runState: string;
  configState: string;
  matchState: string;
  lastSeenAt: string;
  customerId: string | null;
  customerName: string | null;
}

export interface OltAutofindDto {
  oltId: string;
  oltName: string;
  fsp: string;
  frame: number;
  slot: number;
  port: number;
  sn: string;
  vendorId: string | null;
  equipmentId: string | null;
  version: string | null;
  foundAt: string | null;
}

export interface ServicePortDto {
  index: number;
  vlan: number;
  fsp: string;
  ontId: number;
  gemport: number;
  flowType: string;
  /** User VLAN (flow parameter), "untagged" or "-" */
  userVlan: string;
  state: string;
}

export type TagMode = 'translate' | 'transparent' | 'untagged';
export const TAG_MODE_LABELS: Record<TagMode, string> = {
  translate: 'Tagged (tag-transform translate)',
  transparent: 'Tagged, passed through (transparent)',
  untagged: 'Untagged at the ONT (user-vlan untagged)',
};

export type ProvisionAction = 'register' | 'update' | 'remove-vlans' | 'deregister';

export interface ProvisionInput {
  action: ProvisionAction;
  frame: number;
  slot: number;
  port: number;
  /** Register: empty = let the OLT choose. Other actions: required. */
  ontId?: number | null;
  /** Register: one or more serials. Other actions: may be used instead of the ONT ID. */
  serials?: string[];
  lineProfileId?: number;
  srvProfileId?: number;
  /** 0 = leave out "gemport" (the service profile's mapping decides) */
  gemport?: number;
  vlans?: number[];
  tagMode?: TagMode;
  /** Untagged VLAN on the ONT's first LAN port (PVID) */
  nativeVlan?: number | null;
  /** Description written on the ONT (usually the PPPoE username) */
  description?: string;
  customerId?: string | null;
}

export interface ScriptLine {
  /** What the line does, in plain words */
  note: string;
  cmd: string;
}

export interface ProvisionPreview {
  oltName: string;
  lines: ScriptLine[];
  warnings: string[];
}

export interface CommandResult {
  cmd: string;
  output: string;
  ok: boolean;
}

export interface ProvisionResult {
  ok: boolean;
  /** ONT IDs given by the OLT, by serial */
  ontIds: Record<string, number>;
  steps: CommandResult[];
  error: string | null;
  actionId: string;
}

export type OltActionKind = 'REGISTER' | 'UPDATE_VLANS' | 'REMOVE_VLANS' | 'DEREGISTER' | 'CREATE_VLAN' | 'CREATE_PROFILE';
export const OLT_PERMISSION_NOTE = 'Changing an OLT needs the “Provision ONTs” permission.';

export const OLT_ACTION_LABELS: Record<OltActionKind, string> = {
  REGISTER: 'Registered',
  UPDATE_VLANS: 'VLANs added',
  REMOVE_VLANS: 'VLANs removed',
  DEREGISTER: 'Removed from OLT',
  CREATE_VLAN: 'VLAN created',
  CREATE_PROFILE: 'Profiles created',
};

export interface OltActionDto {
  id: string;
  oltId: string;
  oltName: string;
  kind: OltActionKind;
  sn: string | null;
  fsp: string | null;
  ontId: number | null;
  vlans: number[];
  customerId: string | null;
  customerName: string | null;
  pppoeUsername: string | null;
  mac: string | null;
  ok: boolean;
  error: string | null;
  byName: string | null;
  createdAt: string;
}

export interface OltDashboard {
  olts: number;
  online: number;
  notReporting: number;
  onts: number;
  ontsOnline: number;
  portsActive: number;
  portsTotal: number;
  unregistered: number;
}

/** "485754432D33EFA4" or "HWTC2D33EFA4" → 16 hex characters, or null. */
export function normalizeOntSerial(input: string): string | null {
  const s = input.trim().toUpperCase().replace(/[\s-]/g, '');
  if (/^[0-9A-F]{16}$/.test(s)) return s;
  // Vendor letters + 8 hex: HWTC2D33EFA4 → 48575443 2D33EFA4
  const m = /^([A-Z]{4})([0-9A-F]{8})$/.exec(s);
  if (m) return [...m[1]].map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('') + m[2];
  return null;
}

/** 485754432D33EFA4 → HWTC-2D33EFA4 (how Huawei shows it in brackets) */
export function serialLabel(hex: string): string {
  const vendor = (hex.slice(0, 8).match(/../g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  return /^[A-Z0-9]{4}$/.test(vendor) ? `${vendor}-${hex.slice(8)}` : hex;
}
