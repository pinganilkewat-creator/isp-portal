import type { IpPool, Plan, RadAcct, Router } from '@prisma/client';
import { mikrotikRateLimit, type PlanDto, type RouterDto, type RouterOsVersion, type SessionDto } from '@isp/shared';

/** Interim updates come every 5 minutes; three missed updates means the session is probably gone. */
export const STALE_AFTER_MS = 15 * 60_000;

export const planInclude = {
  ipPool: true,
  _count: { select: { customers: true } },
  branches: { select: { id: true, name: true } },
  resellers: { select: { id: true, name: true } },
} as const;

export function toPlanDto(
  p: Plan & { ipPool?: IpPool | null; _count?: { customers: number }; branches?: { id: string; name: string }[]; resellers?: { id: string; name: string }[] },
): PlanDto {
  return {
    id: p.id,
    name: p.name,
    serviceType: p.serviceType,
    downloadKbps: p.downloadKbps,
    uploadKbps: p.uploadKbps,
    burstDownloadKbps: p.burstDownloadKbps,
    burstUploadKbps: p.burstUploadKbps,
    burstThresholdDownloadKbps: p.burstThresholdDownloadKbps,
    burstThresholdUploadKbps: p.burstThresholdUploadKbps,
    burstTimeSec: p.burstTimeSec,
    validityDays: p.validityDays,
    price: p.price.toFixed(2),
    dataLimitMb: p.dataLimitMb,
    fupDownloadKbps: p.fupDownloadKbps,
    fupUploadKbps: p.fupUploadKbps,
    ipPoolId: p.ipPoolId,
    ipPoolName: p.ipPool?.name ?? null,
    sharedUsers: p.sharedUsers,
    isActive: p.isActive,
    description: p.description,
    radiusGroup: p.radiusGroup,
    rateLimit: mikrotikRateLimit(p),
    customerCount: p._count?.customers ?? 0,
    code: p.code,
    availability: p.availability,
    branches: p.branches ?? [],
    resellers: p.resellers ?? [],
  };
}

export function toRouterDto(r: Router, onlineSessions = 0): RouterDto {
  return {
    id: r.id,
    name: r.name,
    nasIp: r.nasIp,
    coaPort: r.coaPort,
    apiHost: r.apiHost,
    apiPort: r.apiPort,
    apiTls: r.apiTls,
    apiUsername: r.apiUsername,
    hasApiPassword: Boolean(r.apiPasswordEnc),
    routerosVersion: (r.routerosVersion === '6' ? '6' : '7') as RouterOsVersion,
    location: r.location,
    isActive: r.isActive,
    lastCheckAt: r.lastCheckAt?.toISOString() ?? null,
    lastCheckOk: r.lastCheckOk,
    lastCheckMessage: r.lastCheckMessage,
    onlineSessions,
    wgTunnelIp: r.wgTunnelIp,
    wgInUse: Boolean(r.wgTunnelIp && r.nasIp === r.wgTunnelIp),
  };
}

export function toSessionDto(
  s: RadAcct,
  customer: { id: string; fullName: string } | undefined,
  router: { id: string; name: string } | undefined,
  now = Date.now(),
): SessionDto {
  const last = s.acctupdatetime ?? s.acctstarttime;
  return {
    id: s.radacctid.toString(),
    username: s.username,
    customerId: customer?.id ?? null,
    customerName: customer?.fullName ?? null,
    routerId: router?.id ?? null,
    routerName: router?.name ?? null,
    nasIp: s.nasipaddress,
    framedIp: s.framedipaddress || null,
    callerId: s.callingstationid || null,
    startedAt: s.acctstarttime?.toISOString() ?? null,
    lastUpdateAt: s.acctupdatetime?.toISOString() ?? null,
    uptimeSec: s.acctstarttime ? Math.max(0, Math.floor((now - s.acctstarttime.getTime()) / 1000)) : null,
    uploadBytes: Number(s.acctinputoctets ?? 0n),
    downloadBytes: Number(s.acctoutputoctets ?? 0n),
    stale: last ? now - last.getTime() > STALE_AFTER_MS : true,
  };
}
