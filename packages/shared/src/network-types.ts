import type { CustomerStatus } from './auth';

/** Response shapes for the phase 2 network API, shared by the API and the apps. */

export type ServiceType = 'PPPOE' | 'HOTSPOT';
export type PoolPurpose = 'DYNAMIC' | 'STATIC';
export type RouterOsVersion = '6' | '7';

export interface RouterDto {
  id: string;
  name: string;
  nasIp: string;
  coaPort: number;
  apiHost: string | null;
  apiPort: number;
  apiTls: boolean;
  apiUsername: string | null;
  hasApiPassword: boolean;
  routerosVersion: RouterOsVersion;
  location: string | null;
  isActive: boolean;
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckMessage: string | null;
  onlineSessions: number;
  /** Fixed address inside the WireGuard tunnel, when one is set up */
  wgTunnelIp: string | null;
  /** True once RADIUS and the API use the tunnel address */
  wgInUse: boolean;
}

/** The portal server's side of the WireGuard tunnels. */
export interface WireGuardHubDto {
  configured: boolean;
  /** Public address MikroTiks dial, e.g. vpn.example.com or 203.0.113.10 */
  endpoint: string;
  port: number;
  /** Tunnel network, e.g. 10.88.0.0/24; the server takes the first address */
  subnet: string;
  serverIp: string;
  interfaceName: string;
  publicKey: string | null;
  /** True when the API writes the server config file itself */
  autoApply: boolean;
  peers: number;
}

export interface WireGuardScript {
  /** 'full' = tunnel and RADIUS together; 'tunnel' = tunnel only; 'radius' = the switch-over commands */
  phase: 'full' | 'tunnel' | 'radius';
  script: string;
}

export interface RouterCheckResult {
  ok: boolean;
  message: string;
  boardName?: string;
  version?: string;
  uptime?: string;
  identity?: string;
}

export interface LiveRouterSession {
  id: string;
  service: 'pppoe' | 'hotspot';
  username: string;
  address: string | null;
  callerId: string | null;
  uptime: string | null;
}

export interface PlanDto {
  id: string;
  name: string;
  serviceType: ServiceType;
  downloadKbps: number;
  uploadKbps: number;
  burstDownloadKbps: number | null;
  burstUploadKbps: number | null;
  burstThresholdDownloadKbps: number | null;
  burstThresholdUploadKbps: number | null;
  burstTimeSec: number | null;
  validityDays: number;
  price: string;
  dataLimitMb: number | null;
  fupDownloadKbps: number | null;
  fupUploadKbps: number | null;
  ipPoolId: string | null;
  ipPoolName: string | null;
  sharedUsers: number;
  isActive: boolean;
  description: string | null;
  radiusGroup: string;
  rateLimit: string;
  customerCount: number;
  code: string | null;
  /** ALL = anyone may sell it; ISP_ONLY = ISP-level staff only; SELECTED = the listed branches and resellers (and ISP-level staff) */
  availability: 'ALL' | 'ISP_ONLY' | 'SELECTED';
  branches: { id: string; name: string }[];
  resellers: { id: string; name: string }[];
}

export interface IpPoolDto {
  id: string;
  name: string;
  purpose: PoolPurpose;
  rangeStart: string;
  rangeEnd: string;
  size: number;
  used: number;
  description: string | null;
}

export interface CustomerListItem {
  id: string;
  code: string;
  fullName: string;
  phone: string | null;
  pppoeUsername: string;
  status: CustomerStatus;
  planId: string | null;
  planName: string | null;
  expiresAt: string | null;
  staticIp: string | null;
  fupActive: boolean;
  online: boolean;
  branchId: string | null;
  branchName: string | null;
  resellerId: string | null;
  resellerName: string | null;
}

export interface SessionDto {
  id: string;
  username: string;
  customerId: string | null;
  customerName: string | null;
  routerId: string | null;
  routerName: string | null;
  nasIp: string;
  framedIp: string | null;
  callerId: string | null;
  startedAt: string | null;
  lastUpdateAt: string | null;
  uptimeSec: number | null;
  /** Customer upload (router input octets) */
  uploadBytes: number;
  /** Customer download (router output octets) */
  downloadBytes: number;
  stale: boolean;
}

export interface CustomerDetail extends CustomerListItem {
  email: string | null;
  address: string | null;
  macAddress: string | null;
  lat: number | null;
  lng: number | null;
  fiberNodeId: string | null;
  fiberPort: number | null;
  notes: string | null;
  portalEnabled: boolean;
  hasPortalPassword: boolean;
  cycleStartedAt: string | null;
  cycleUsageBytes: number;
  dataLimitBytes: number | null;
  plan: PlanDto | null;
  sessions: SessionDto[];
  hasAccess: boolean;
  resellerId: string | null;
  resellerName: string | null;
  branchId: string | null;
  branchName: string | null;
  creditBalance: string;
  createdAt: string;
}

export interface DailyUsage {
  date: string;
  uploadBytes: number;
  downloadBytes: number;
}

/** Result of a disconnect or speed change for one session. */
export interface SessionActionResult {
  sessionId: string;
  nasIp: string;
  method: 'coa' | 'api' | 'none';
  ok: boolean;
  message: string;
}

export interface DashboardStats {
  onlineSessions: number;
  activeCustomers: number;
  expiringSoon: number;
  expired: number;
  routersTotal: number;
  routersDown: number;
  fupActive: number;
}

export interface PortalSummary {
  status: CustomerStatus;
  hasAccess: boolean;
  plan: { name: string; downloadKbps: number; uploadKbps: number; dataLimitMb: number | null } | null;
  expiresAt: string | null;
  fupActive: boolean;
  cycleUsageBytes: number;
  online: { ip: string | null; uptimeSec: number | null } | null;
}
