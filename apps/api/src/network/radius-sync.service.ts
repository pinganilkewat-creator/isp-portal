import { Injectable } from '@nestjs/common';
import type { Customer, IpPool, Plan, Prisma } from '@prisma/client';
import { mikrotikRateLimit } from '@isp/shared';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;
type PlanWithPool = Plan & { ipPool: IpPool | null };

export const fupGroup = (group: string) => `${group}_fup`;

/** Whether the customer should be allowed to log in right now. */
export function hasAccess(c: Pick<Customer, 'status' | 'planId' | 'expiresAt'>, now = new Date()): boolean {
  return c.status === 'ACTIVE' && Boolean(c.planId) && (!c.expiresAt || c.expiresAt > now);
}

/** Why a customer can't log in (sent as Reply-Message on Access-Reject and shown in the login log). */
export function blockReason(c: Pick<Customer, 'status' | 'planId' | 'expiresAt'>, hasPassword: boolean, now = new Date()): string | null {
  if (!hasPassword) return 'No password set';
  if (c.status === 'SUSPENDED') return 'Account suspended';
  if (c.status === 'TERMINATED') return 'Account terminated';
  if (!c.planId) return 'No plan';
  if (c.status === 'EXPIRED' || (c.expiresAt && c.expiresAt <= now)) return 'Account expired';
  return null;
}

export function planHasFup(p: Plan): boolean {
  return Boolean(p.dataLimitMb && p.fupDownloadKbps && p.fupUploadKbps);
}

/** The Mikrotik-Rate-Limit a customer on this plan should have right now. */
export function currentRateLimit(plan: Plan, fupActive: boolean): string {
  if (fupActive && planHasFup(plan)) {
    return mikrotikRateLimit({ downloadKbps: plan.fupDownloadKbps!, uploadKbps: plan.fupUploadKbps! });
  }
  return mikrotikRateLimit(plan);
}

/**
 * Writes the FreeRADIUS tables from the app's data. The app is the source of truth:
 * every sync deletes and rewrites the rows it owns, so it is safe to run repeatedly.
 */
@Injectable()
export class RadiusSyncService {
  constructor(private readonly prisma: PrismaService) {}

  /** Rewrites radgroupreply/radgroupcheck for a plan and its FUP group. */
  async syncPlan(planId: string, tx: Tx = this.prisma): Promise<void> {
    const plan = (await tx.plan.findUniqueOrThrow({ where: { id: planId }, include: { ipPool: true } })) as PlanWithPool;
    const groups = [plan.radiusGroup, fupGroup(plan.radiusGroup)];
    await tx.radGroupReply.deleteMany({ where: { groupname: { in: groups } } });
    await tx.radGroupCheck.deleteMany({ where: { groupname: { in: groups } } });

    const pool = plan.ipPool?.purpose === 'DYNAMIC' ? plan.ipPool.name : null;
    const replies = (group: string, rate: string) => [
      { groupname: group, attribute: 'Mikrotik-Rate-Limit', op: ':=', value: rate },
      ...(pool ? [{ groupname: group, attribute: 'Framed-Pool', op: ':=', value: pool }] : []),
    ];
    const checks = (group: string) => [
      { groupname: group, attribute: 'Simultaneous-Use', op: ':=', value: String(plan.sharedUsers) },
    ];

    const replyRows = replies(plan.radiusGroup, currentRateLimit(plan, false));
    const checkRows = checks(plan.radiusGroup);
    if (planHasFup(plan)) {
      replyRows.push(...replies(fupGroup(plan.radiusGroup), currentRateLimit(plan, true)));
      checkRows.push(...checks(fupGroup(plan.radiusGroup)));
    }
    await tx.radGroupReply.createMany({ data: replyRows });
    await tx.radGroupCheck.createMany({ data: checkRows });
  }

  async deletePlanGroups(radiusGroup: string, tx: Tx = this.prisma) {
    const groups = [radiusGroup, fupGroup(radiusGroup)];
    await tx.radGroupReply.deleteMany({ where: { groupname: { in: groups } } });
    await tx.radGroupCheck.deleteMany({ where: { groupname: { in: groups } } });
  }

  async readPassword(username: string, tx: Tx = this.prisma): Promise<string | null> {
    const row = await tx.radCheck.findFirst({ where: { username, attribute: 'Cleartext-Password' } });
    return row?.value ?? null;
  }

  /**
   * Rewrites radcheck/radreply/radusergroup for one customer.
   * The PPPoE password lives only in radcheck (FreeRADIUS needs it in clear text for CHAP/MS-CHAP).
   */
  async syncCustomer(
    customerId: string,
    opts: { password?: string; previousUsername?: string } = {},
    tx: Tx = this.prisma,
  ): Promise<{ hasAccess: boolean }> {
    const c = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, include: { plan: true } });
    const usernames = [...new Set([c.pppoeUsername, opts.previousUsername].filter((u): u is string => Boolean(u)))];

    let password = opts.password;
    if (password === undefined) {
      for (const u of usernames) {
        password = (await this.readPassword(u, tx)) ?? undefined;
        if (password !== undefined) break;
      }
    }

    await tx.radCheck.deleteMany({ where: { username: { in: usernames } } });
    await tx.radReply.deleteMany({ where: { username: { in: usernames } } });
    await tx.radUserGroup.deleteMany({ where: { username: { in: usernames } } });

    const access = hasAccess(c) && password !== undefined;
    const u = c.pppoeUsername;
    const checks: Prisma.RadCheckCreateManyInput[] = [];
    if (password !== undefined) checks.push({ username: u, attribute: 'Cleartext-Password', op: ':=', value: password });
    if (!access) checks.push({ username: u, attribute: 'Auth-Type', op: ':=', value: 'Reject' });
    if (c.macAddress) checks.push({ username: u, attribute: 'Calling-Station-Id', op: '==', value: c.macAddress.toUpperCase() });
    await tx.radCheck.createMany({ data: checks });

    const reason = access ? null : blockReason(c, password !== undefined);
    if (reason) await tx.radReply.create({ data: { username: u, attribute: 'Reply-Message', op: ':=', value: reason } });
    if (c.staticIp) {
      await tx.radReply.create({ data: { username: u, attribute: 'Framed-IP-Address', op: ':=', value: c.staticIp } });
    }
    if (c.plan) {
      const group = c.fupActive && planHasFup(c.plan) ? fupGroup(c.plan.radiusGroup) : c.plan.radiusGroup;
      await tx.radUserGroup.create({ data: { username: u, groupname: group, priority: 1 } });
    }
    return { hasAccess: access };
  }
}
