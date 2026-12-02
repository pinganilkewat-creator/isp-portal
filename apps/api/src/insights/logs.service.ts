import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { AUDIT_CATEGORIES, type AcctLogReport, type AuditStats, type AuthLogReport, type AuthLogRow } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

const HOUR = 3_600_000;
const normMac = (m: string) => m.replace(/[^0-9a-f]/gi, '').toUpperCase();

/** Plain reason for a login attempt. FreeRADIUS sends ours as Reply-Message; the rest are worked out here. */
export function rejectReason(
  row: { reply: string; replymessage: string; callingstationid: string },
  customer: { macAddress: string | null } | undefined,
): string {
  if (row.reply === 'Access-Accept') return 'Authentication successful';
  const msg = row.replymessage.trim();
  if (/already logged in|simultaneous/i.test(msg)) return 'Already online elsewhere';
  if (msg) return msg;
  if (!customer) return 'Unknown username';
  if (customer.macAddress && row.callingstationid && normMac(customer.macAddress) !== normMac(row.callingstationid)) return 'Router not allowed (MAC lock)';
  return 'Wrong password';
}

@Injectable()
export class LogsService {
  private readonly logger = new Logger(LogsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async nasNames(): Promise<Map<string, string>> {
    const routers = await this.prisma.router.findMany({ select: { nasIp: true, name: true } });
    return new Map(routers.map((r) => [r.nasIp, r.name]));
  }

  async auth(q: { hours: number; q?: string; result?: 'accept' | 'reject'; nas?: string; reason?: string; page: number; pageSize: number }): Promise<AuthLogReport> {
    const since = new Date(Date.now() - q.hours * HOUR);
    const term = q.q?.trim();
    const base: Prisma.RadPostAuthWhereInput = {
      authdate: { gte: since },
      ...(q.nas ? { nasipaddress: q.nas } : {}),
      ...(term ? { OR: [{ username: { contains: term } }, { callingstationid: { contains: term } }, { nasipaddress: { contains: term } }] } : {}),
    };
    // Reasons are worked out per row, so read the window (capped) and filter/page in memory.
    const rows = await this.prisma.radPostAuth.findMany({ where: base, orderBy: { id: 'desc' }, take: 20_000 });
    const users = [...new Set(rows.map((r) => r.username))];
    const customers = new Map(
      (await this.prisma.customer.findMany({ where: { pppoeUsername: { in: users } }, select: { id: true, pppoeUsername: true, macAddress: true } })).map((c) => [c.pppoeUsername, c]),
    );
    const nas = await this.nasNames();
    const all: AuthLogRow[] = rows.map((r) => ({
      id: r.id,
      at: r.authdate.toISOString(),
      username: r.username,
      nasIp: r.nasipaddress,
      nasName: nas.get(r.nasipaddress) ?? null,
      accepted: r.reply === 'Access-Accept',
      reason: rejectReason(r, customers.get(r.username)),
      mac: r.callingstationid,
      customerId: customers.get(r.username)?.id ?? null,
    }));
    const reasons = new Map<string, number>();
    for (const r of all) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
    const shown = all.filter((r) => (!q.result || (q.result === 'accept') === r.accepted) && (!q.reason || r.reason === q.reason));
    return {
      hours: q.hours,
      attempts: all.length,
      accepted: all.filter((r) => r.accepted).length,
      rejected: all.filter((r) => !r.accepted).length,
      distinctUsers: users.length,
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      items: shown.slice((q.page - 1) * q.pageSize, q.page * q.pageSize),
      total: shown.length,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async sessions(q: { days: number; q?: string; status?: 'active' | 'stopped'; nas?: string; page: number; pageSize: number }): Promise<AcctLogReport> {
    const since = new Date(Date.now() - q.days * 24 * HOUR);
    const term = q.q?.trim();
    // Open sessions of any age, plus closed ones that started in the period.
    const where: Prisma.RadAcctWhereInput = {
      AND: [
        q.status === 'active' ? { acctstoptime: null } : q.status === 'stopped' ? { acctstoptime: { not: null }, acctstarttime: { gte: since } } : { OR: [{ acctstoptime: null }, { acctstarttime: { gte: since } }] },
        q.nas ? { nasipaddress: q.nas } : {},
        term
          ? { OR: [{ username: { contains: term } }, { framedipaddress: { contains: term } }, { callingstationid: { contains: term } }, { acctsessionid: { contains: term } }] }
          : {},
      ],
    };
    const [rows, total, agg, active] = await Promise.all([
      this.prisma.radAcct.findMany({ where, orderBy: { radacctid: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.radAcct.count({ where }),
      this.prisma.radAcct.aggregate({ where, _sum: { acctinputoctets: true, acctoutputoctets: true } }),
      this.prisma.radAcct.count({ where: { AND: [where, { acctstoptime: null }] } }),
    ]);
    const nas = await this.nasNames();
    const customers = new Map(
      (await this.prisma.customer.findMany({ where: { pppoeUsername: { in: [...new Set(rows.map((r) => r.username))] } }, select: { id: true, pppoeUsername: true } })).map((c) => [c.pppoeUsername, c.id]),
    );
    const now = Date.now();
    return {
      days: q.days,
      sessions: total,
      active,
      stopped: total - active,
      // From the NAS's view: input = the customer's upload.
      uploadBytes: Number(agg._sum.acctinputoctets ?? 0),
      downloadBytes: Number(agg._sum.acctoutputoctets ?? 0),
      items: rows.map((r) => ({
        id: r.radacctid.toString(),
        sessionId: r.acctsessionid,
        username: r.username,
        customerId: customers.get(r.username) ?? null,
        ip: r.framedipaddress,
        mac: r.callingstationid,
        nasIp: r.nasipaddress,
        nasName: nas.get(r.nasipaddress) ?? null,
        active: !r.acctstoptime,
        startedAt: r.acctstarttime?.toISOString() ?? null,
        stoppedAt: r.acctstoptime?.toISOString() ?? null,
        durationSec: r.acctstoptime ? (r.acctsessiontime ?? 0) : r.acctstarttime ? Math.round((now - r.acctstarttime.getTime()) / 1000) : 0,
        uploadBytes: Number(r.acctinputoctets ?? 0),
        downloadBytes: Number(r.acctoutputoctets ?? 0),
        terminateCause: r.acctterminatecause,
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async auditStats(days: number): Promise<AuditStats> {
    const since = new Date(Date.now() - days * 24 * HOUR);
    const grouped = await this.prisma.auditLog.groupBy({ by: ['action'], where: { createdAt: { gte: since } }, _count: { _all: true } });
    const total = grouped.reduce((s, g) => s + g._count._all, 0);
    return {
      total,
      categories: AUDIT_CATEGORIES.map((c) => ({
        key: c.key,
        label: c.label,
        count: grouped.filter((g) => c.prefixes.some((p) => g.action.startsWith(p))).reduce((s, g) => s + g._count._all, 0),
      })),
    };
  }

  /**
   * A router that keeps dialling with a wrong username or a blocked account floods RADIUS. Every 15 minutes,
   * note any username + router MAC rejected 20+ times in the last hour (once per 6 hours each) in the audit log.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async repeatedRejectsJob() {
    if (!env().jobsEnabled) return;
    try {
      await this.flagRepeatedRejects();
    } catch (e) {
      this.logger.error('Repeated-reject check failed', e as Error);
    }
  }

  async flagRepeatedRejects(now = Date.now()): Promise<number> {
    const rows = await this.prisma.radPostAuth.groupBy({
      by: ['username', 'callingstationid', 'nasipaddress'],
      where: { reply: 'Access-Reject', authdate: { gte: new Date(now - HOUR) } },
      _count: { _all: true },
      having: { username: { _count: { gte: 20 } } },
    });
    let flagged = 0;
    for (const r of rows) {
      const key = `${r.username}|${r.callingstationid}`;
      const recent = await this.prisma.auditLog.findFirst({ where: { action: 'radius.repeated_reject', entityId: key.slice(0, 64), createdAt: { gte: new Date(now - 6 * HOUR) } } });
      if (recent) continue;
      const last = await this.prisma.radPostAuth.findFirst({ where: { username: r.username, callingstationid: r.callingstationid, reply: 'Access-Reject' }, orderBy: { id: 'desc' } });
      const customer = await this.prisma.customer.findUnique({ where: { pppoeUsername: r.username }, select: { macAddress: true } });
      const reason = last ? rejectReason(last, customer ?? undefined) : 'Rejected';
      await this.audit.log({
        actor: { kind: 'system', label: 'RADIUS watch' },
        action: 'radius.repeated_reject',
        entityType: 'radius',
        entityId: key.slice(0, 64),
        meta: {
          username: r.username,
          mac: r.callingstationid,
          nas: r.nasipaddress,
          attempts: r._count._all,
          reason,
          summary: `Router ${r.callingstationid || '(no MAC)'} dialled "${r.username}" and was rejected ${r._count._all} times in the last hour (${reason}). Fix the ONT's PPPoE settings or disable it.`,
        },
        ip: null,
      });
      flagged++;
    }
    return flagged;
  }
}
