import { Injectable, Logger } from '@nestjs/common';
import type { RadAcct } from '@prisma/client';
import type { SessionActionResult } from '@isp/shared';
import { changeRateLimit, disconnect } from '../lib/radius/coa-client';
import { withRouterOs } from '../lib/routeros/client';
import { PrismaService } from '../prisma/prisma.service';
import { coaTarget, hasApiAccess, routerOsOptions, type RouterWithNas } from './router-access';

/**
 * Acts on live sessions. Order of attempts:
 *   1. RADIUS CoA / Disconnect-Request to the router (fast, needs "/radius incoming accept=yes")
 *   2. RouterOS API: remove the active PPPoE/hotspot connection (fallback)
 * A speed change that the router refuses falls back to a disconnect; the customer
 * reconnects straight away and picks up the new speed from RADIUS.
 */
@Injectable()
export class SessionControlService {
  private readonly logger = new Logger(SessionControlService.name);

  constructor(private readonly prisma: PrismaService) {}

  openSessions(username: string) {
    return this.prisma.radAcct.findMany({ where: { username, acctstoptime: null }, orderBy: { acctstarttime: 'desc' } });
  }

  private async routersByNasIp(ips: string[]): Promise<Map<string, RouterWithNas>> {
    const routers = await this.prisma.router.findMany({ where: { nasIp: { in: ips } }, include: { nas: true } });
    return new Map(routers.map((r) => [r.nasIp, r]));
  }

  async disconnectUser(username: string): Promise<SessionActionResult[]> {
    const sessions = await this.openSessions(username);
    const routers = await this.routersByNasIp([...new Set(sessions.map((s) => s.nasipaddress))]);
    const results: SessionActionResult[] = [];
    for (const s of sessions) results.push(await this.disconnectSession(s, routers.get(s.nasipaddress)));
    return results;
  }

  async changeUserRate(username: string, rateLimit: string): Promise<SessionActionResult[]> {
    const sessions = await this.openSessions(username);
    const routers = await this.routersByNasIp([...new Set(sessions.map((s) => s.nasipaddress))]);
    const results: SessionActionResult[] = [];
    for (const s of sessions) {
      const router = routers.get(s.nasipaddress);
      const target = router && coaTarget(router);
      if (target) {
        const r = await changeRateLimit(target, this.selector(s), rateLimit);
        if (r.ok) {
          results.push({ sessionId: s.radacctid.toString(), nasIp: s.nasipaddress, method: 'coa', ok: true, message: `Speed set to ${rateLimit}` });
          continue;
        }
        this.logger.warn(`CoA rate change for ${username} failed (${r.message}); disconnecting instead`);
      }
      const d = await this.disconnectSession(s, router);
      results.push({ ...d, message: d.ok ? `Reconnecting to apply the new speed (${d.message})` : d.message });
    }
    return results;
  }

  private selector(s: RadAcct) {
    return { username: s.username, acctSessionId: s.acctsessionid || null, framedIp: s.framedipaddress || null };
  }

  private async disconnectSession(s: RadAcct, router: RouterWithNas | undefined): Promise<SessionActionResult> {
    const base = { sessionId: s.radacctid.toString(), nasIp: s.nasipaddress };
    if (!router) return { ...base, method: 'none', ok: false, message: `No router is registered for NAS ${s.nasipaddress}` };

    const messages: string[] = [];
    const target = coaTarget(router);
    if (target) {
      const r = await disconnect(target, this.selector(s));
      if (r.ok) return { ...base, method: 'coa', ok: true, message: 'Disconnected by RADIUS' };
      messages.push(`RADIUS: ${r.message}`);
    }

    if (hasApiAccess(router)) {
      try {
        const removed = await withRouterOs(routerOsOptions(router), async (c) => {
          let count = 0;
          for (const row of await c.run('/ppp/active/print', {}, { name: s.username })) {
            await c.run('/ppp/active/remove', { '.id': row['.id'] });
            count++;
          }
          const hotspot = await c.run('/ip/hotspot/active/print', {}, { user: s.username }).catch(() => []);
          for (const row of hotspot) {
            await c.run('/ip/hotspot/active/remove', { '.id': row['.id'] });
            count++;
          }
          return count;
        });
        if (removed > 0) return { ...base, method: 'api', ok: true, message: 'Disconnected through the router API' };
        messages.push('API: user is not connected to this router');
      } catch (e) {
        messages.push(`API: ${(e as Error).message}`);
      }
    }
    return { ...base, method: 'none', ok: false, message: messages.join('; ') || 'No way to reach this router' };
  }
}
