/** Live bandwidth and usage. Directions are from the customer's side. */
export interface LiveRate {
  at: string;
  /** Bits per second to the customer */
  downloadBps: number;
  /** Bits per second from the customer */
  uploadBps: number;
  interface: string;
  router: string;
}
export interface InterfaceRate {
  name: string;
  type: string;
  running: boolean;
  /** Into the router on this interface (bits/s) */
  rxBps: number;
  /** Out of the router on this interface (bits/s) */
  txBps: number;
}
export interface RouterTraffic {
  at: string;
  router: string;
  interfaces: InterfaceRate[];
  /** PPPoE sessions online on this router right now */
  pppoeActive: number;
}
export interface TopUser {
  customerId: string | null;
  username: string;
  name: string | null;
  planName: string | null;
  downloadBytes: number;
  uploadBytes: number;
}
/** 12.3 Mbps style */
export function formatBps(bps: number): string {
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gbps`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} Mbps`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} kbps`;
  return `${Math.round(bps)} bps`;
}

/** An automatically detected mass disconnect (open incident). */
export interface OutageDto {
  id: string;
  title: string;
  severity: string;
  place: string | null;
  kind: 'router' | 'pon' | 'node';
  /** For a fibre box outage: the node to mark on the map */
  nodeId: string | null;
  routerId: string | null;
  customers: number;
  startedAt: string;
}

/** System health page. */
export interface HealthCheck {
  key: string;
  group: 'core' | 'network' | 'jobs' | 'storage';
  label: string;
  state: 'ok' | 'warn' | 'fail' | 'off';
  detail: string;
  /** Measured value for the record (ms, %, minutes…) */
  value?: number | null;
}
export interface SystemHealth {
  at: string;
  overall: 'ok' | 'warn' | 'fail';
  checks: HealthCheck[];
  server: { node: string; uptimeSec: number; memoryMb: number; host: string; jobsEnabled: boolean };
}

export interface ScheduledPlanChangeDto {
  id: string;
  customerId: string;
  fromPlan: string | null;
  toPlanId: string;
  toPlan: string;
  applyAt: string;
  atExpiry: boolean;
  status: 'PENDING' | 'APPLIED' | 'CANCELLED' | 'FAILED';
  note: string | null;
  error: string | null;
  createdBy: string | null;
  createdAt: string;
  appliedAt: string | null;
}
