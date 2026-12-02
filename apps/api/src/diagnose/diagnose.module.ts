/**
 * "Why is this customer offline?" — one pass over everything that can stop a PPPoE customer:
 * account and dues, RADIUS answers, the session, the ONT (GenieACS) and its optical signal,
 * the OLT's view of the ONT, the router (NAS), open incidents and the fibre map upstream.
 */
import { Controller, Get, Injectable, Module, NotFoundException, Param } from '@nestjs/common';
import { DEFAULT_OPTICAL_THRESHOLDS, getOpticalStatus, normalizeOntSerial, type Diagnosis, type DiagnosisCheck, type OpticalThresholds } from '@isp/shared';
import { RequirePermissions } from '../auth/decorators';
import { rejectReason } from '../insights/logs.service';
import { PrismaService } from '../prisma/prisma.service';

const MIN = 60_000;
const ago = (d: Date) => {
  const m = Math.round((Date.now() - d.getTime()) / MIN);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const npr = (n: number) => `NPR ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const TERMINATE: Record<string, string> = {
  'Lost-Carrier': 'the line dropped (fibre, power or ONT problem at the customer)',
  'Lost-Service': 'the connection to the router was lost',
  'User-Request': 'the router or ONT ended it (restart or reconnect)',
  'Admin-Reset': 'staff or the portal disconnected it',
  'Admin-Reboot': 'the router (NAS) was rebooted',
  'NAS-Reboot': 'the router (NAS) was rebooted',
  'NAS-Request': 'the router ended it',
  'Session-Timeout': 'the session time limit was reached',
  'Idle-Timeout': 'it was idle too long',
  'Port-Error': 'a port error on the router',
};

@Injectable()
export class DiagnoseService {
  constructor(private readonly prisma: PrismaService) {}

  async customer(id: string): Promise<Diagnosis> {
    const c = await this.prisma.customer.findUnique({ where: { id }, include: { plan: { select: { name: true } }, device: true } });
    if (!c) throw new NotFoundException('Customer not found');
    const checks: DiagnosisCheck[] = [];
    const now = Date.now();

    // Account
    if (c.status === 'TERMINATED') checks.push({ key: 'account', label: 'Account', state: 'fail', detail: 'The account is terminated.', fix: 'Reactivate it from the customer page if they are coming back.' });
    else if (c.status === 'SUSPENDED') checks.push({ key: 'account', label: 'Account', state: 'fail', detail: 'The account is suspended, so RADIUS refuses the login.', fix: 'Clear the reason (usually dues) and set the status back to Active.' });
    else if (!c.planId) checks.push({ key: 'account', label: 'Account', state: 'fail', detail: 'No plan is set, so RADIUS refuses the login.', fix: 'Choose a plan (Edit profile → Plan).' });
    else if (c.expiresAt && c.expiresAt.getTime() < now) checks.push({ key: 'account', label: 'Account', state: 'fail', detail: `The plan expired ${ago(c.expiresAt)} (${c.expiresAt.toISOString().slice(0, 10)}).`, fix: 'Renew the plan (take payment, or give credit / a promise-to-pay).' });
    else checks.push({ key: 'account', label: 'Account', state: 'ok', detail: `Active on ${c.plan?.name ?? 'a plan'}${c.expiresAt ? `, valid until ${c.expiresAt.toISOString().slice(0, 10)}` : ''}.` });

    // Dues
    const inv = await this.prisma.invoice.findMany({ where: { customerId: id, status: { in: ['UNPAID', 'PARTIAL'] } }, select: { total: true, amountPaid: true } });
    const due = inv.reduce((s, i) => s + Number(i.total) - Number(i.amountPaid), 0);
    checks.push(due > 0 ? { key: 'dues', label: 'Dues', state: 'warn', detail: `${npr(due)} unpaid on ${inv.length} bill(s).`, fix: 'Not a cause on its own unless it led to a suspension or expiry.' } : { key: 'dues', label: 'Dues', state: 'ok', detail: 'Nothing unpaid.' });

    if (c.fupActive) checks.push({ key: 'fup', label: 'Data cap (FUP)', state: 'warn', detail: 'Over the plan data cap: running at the reduced FUP speed.', fix: 'Explains "slow", not "no internet". It resets at the next cycle, or top up / upgrade.' });

    // Session
    const open = await this.prisma.radAcct.findFirst({ where: { username: c.pppoeUsername, acctstoptime: null }, orderBy: { acctstarttime: 'desc' } });
    const last = open ?? (await this.prisma.radAcct.findFirst({ where: { username: c.pppoeUsername }, orderBy: { acctstarttime: 'desc' } }));
    const routers = await this.prisma.router.findMany({ select: { id: true, name: true, nasIp: true } });
    const nasName = (ip: string) => routers.find((r) => r.nasIp === ip)?.name ?? ip;
    let online = false;
    if (open) {
      const seen = open.acctupdatetime ?? open.acctstarttime;
      const stale = seen && now - seen.getTime() > 30 * MIN;
      online = !stale;
      checks.push(
        stale
          ? { key: 'session', label: 'Internet session', state: 'warn', detail: `A session on ${nasName(open.nasipaddress)} is still open but the router hasn't reported it for ${ago(seen!)}. It may be a stale record.`, fix: 'Use "Close stale sessions" on Active sessions, then check if the customer reconnects.' }
          : { key: 'session', label: 'Internet session', state: 'ok', detail: `Online on ${nasName(open.nasipaddress)} since ${open.acctstarttime ? ago(open.acctstarttime) : '?'}, IP ${open.framedipaddress || '—'}.` },
      );
    } else if (last?.acctstoptime) {
      const why = TERMINATE[last.acctterminatecause] ?? (last.acctterminatecause || 'unknown reason');
      checks.push({ key: 'session', label: 'Internet session', state: 'fail', detail: `Offline. The last session on ${nasName(last.nasipaddress)} ended ${ago(last.acctstoptime)}: ${why}.` });
    } else checks.push({ key: 'session', label: 'Internet session', state: 'fail', detail: 'This username has never connected.', fix: 'Check the ONT/router has this PPPoE username and password, and the VLAN.' });

    // RADIUS answers in the last 24 h
    const auths = await this.prisma.radPostAuth.findMany({ where: { username: c.pppoeUsername, authdate: { gte: new Date(now - 24 * 60 * MIN) } }, orderBy: { id: 'desc' }, take: 50 });
    const lastAuth = auths[0];
    if (!lastAuth) checks.push({ key: 'radius', label: 'RADIUS login', state: online ? 'ok' : 'warn', detail: online ? 'No new login attempts in 24 h (the session is holding).' : 'No login attempts reached RADIUS in the last 24 hours.', fix: online ? undefined : "The customer's router isn't even trying: ONT/router off, fibre down, wrong VLAN or PPPoE not configured." });
    else if (lastAuth.reply === 'Access-Accept') checks.push({ key: 'radius', label: 'RADIUS login', state: 'ok', detail: `Last login accepted ${ago(lastAuth.authdate)}.` });
    else {
      const reason = rejectReason(lastAuth, { macAddress: c.macAddress });
      const rejects = auths.filter((a) => a.reply !== 'Access-Accept').length;
      const fix = /password/i.test(reason)
        ? "The router's PPPoE password doesn't match. Push the customer's login to the ONT (ONT devices → WAN → use customer login) or reset the password."
        : /MAC/i.test(reason)
          ? `The account is locked to ${c.macAddress}; the router now reports ${lastAuth.callingstationid}. Clear or update the MAC lock if they changed router.`
          : /elsewhere|simultaneous/i.test(reason)
            ? 'An old session is still open: disconnect it or close stale sessions.'
            : /expired|suspend/i.test(reason)
              ? 'Renew or reactivate the account.'
              : undefined;
      checks.push({ key: 'radius', label: 'RADIUS login', state: 'fail', detail: `Rejected ${ago(lastAuth.authdate)}: ${reason} (${rejects} rejections in 24 h).`, fix });
    }

    // ONT in GenieACS
    const t = await this.thresholds();
    const d = c.device && !c.device.missingSince ? c.device : null;
    if (!d) checks.push({ key: 'ont', label: 'ONT (TR-069)', state: 'info', detail: 'No ONT is linked to this customer in ONT devices.', fix: 'Link it (ONT devices → the ONT → Customer) to see its signal here.' });
    else {
      const informAge = d.lastInformAt ? now - d.lastInformAt.getTime() : Infinity;
      checks.push(
        informAge < 30 * MIN
          ? { key: 'ont', label: 'ONT (TR-069)', state: 'ok', detail: `${d.productClass} ${d.serialNumber} reported ${ago(d.lastInformAt!)}.` }
          : { key: 'ont', label: 'ONT (TR-069)', state: 'fail', detail: `${d.productClass} ${d.serialNumber} last reported ${d.lastInformAt ? ago(d.lastInformAt) : 'never'}.`, fix: 'The ONT is off, unplugged or has no fibre signal. Ask the customer to check power and the LOS light.' },
      );
      const st = getOpticalStatus(d.rxPowerDbm, t);
      if (st === 'weak') checks.push({ key: 'optical', label: 'Fibre signal', state: 'fail', detail: `RX ${d.rxPowerDbm!.toFixed(2)} dBm: too weak (≤ ${t.weakBelow}).`, fix: 'Send a technician: clean/replace the connector or patch cord, check bends and the drop cable.' });
      else if (st === 'maintenance') checks.push({ key: 'optical', label: 'Fibre signal', state: 'warn', detail: `RX ${d.rxPowerDbm!.toFixed(2)} dBm: needs maintenance.`, fix: 'Works for now; plan a visit before it drops further.' });
      else if (st === 'overload') checks.push({ key: 'optical', label: 'Fibre signal', state: 'warn', detail: `RX ${d.rxPowerDbm!.toFixed(2)} dBm: too strong.`, fix: 'Add an attenuator.' });
      else if (st === 'good') checks.push({ key: 'optical', label: 'Fibre signal', state: 'ok', detail: `RX ${d.rxPowerDbm!.toFixed(2)} dBm: good.` });
    }

    // OLT's view
    const sn = d ? normalizeOntSerial(d.serialNumber) : null;
    const ont = await this.prisma.oltOnt.findFirst({ where: { OR: [{ customerId: id }, ...(sn ? [{ sn }] : [])] }, include: { olt: { select: { name: true, status: true } } } });
    if (ont) {
      const where = `${ont.olt.name} ${ont.frame}/${ont.slot}/${ont.port} ONT ${ont.ontId}`;
      if (ont.olt.status !== 'ONLINE') checks.push({ key: 'olt', label: 'OLT', state: 'warn', detail: `${ont.olt.name} can't be reached by the portal (${ont.olt.status.toLowerCase()}), so its view may be old.` });
      else if (/online/i.test(ont.runState)) checks.push({ key: 'olt', label: 'OLT', state: 'ok', detail: `${where}: online (as of ${ago(ont.lastSeenAt)}).` });
      else checks.push({ key: 'olt', label: 'OLT', state: 'fail', detail: `${where}: ${ont.runState} (as of ${ago(ont.lastSeenAt)}).`, fix: /los|offline/i.test(ont.runState) ? 'No light at the ONT: fibre break, bad connector or the splitter/box port. Check the fibre map for its box.' : undefined });
    }

    // Router (NAS) health
    const nasIp = (open ?? last)?.nasipaddress;
    const router = nasIp ? routers.find((r) => r.nasIp === nasIp) : null;
    if (router) {
      const mon = await this.prisma.monitorTarget.findFirst({ where: { kind: 'ROUTER', refId: router.id } });
      if (mon?.state === 'DOWN') checks.push({ key: 'router', label: 'Router (NAS)', state: 'fail', detail: `${router.name} is down since ${ago(mon.since)}.`, fix: 'This is a wider outage, not just this customer. See Network status.' });
      else if (mon) checks.push({ key: 'router', label: 'Router (NAS)', state: mon.state === 'UP' ? 'ok' : 'info', detail: `${router.name} is ${mon.state.toLowerCase()}${mon.lastRttMs ? ` (${Math.round(mon.lastRttMs)} ms)` : ''}.` });
    }

    // Open incidents and the fibre path
    const incidents = await this.prisma.incident.findMany({ where: { state: 'OPEN', ...(router ? { OR: [{ routerId: router.id }, { routerId: null }] } : {}) }, orderBy: { startedAt: 'desc' }, take: 3 });
    if (incidents.length) checks.push({ key: 'incident', label: 'Open incidents', state: 'warn', detail: incidents.map((i) => `${i.title} (since ${ago(i.startedAt)})`).join('; '), fix: 'If this matches the area, the customer is part of a known outage.' });
    if (c.fiberNodeId) {
      const path: string[] = [];
      for (let at: string | null = c.fiberNodeId, hops = 0; at && hops < 20; hops++) {
        const n: { id: string; name: string; parentId: string | null } | null = await this.prisma.fiberNode.findUnique({ where: { id: at }, select: { id: true, name: true, parentId: true } });
        if (!n) break;
        path.push(n.name);
        at = n.parentId;
      }
      // Neighbours on the same box that are also offline point at the box, not the house
      const neighbours = await this.prisma.customer.findMany({ where: { fiberNodeId: c.fiberNodeId, id: { not: id }, status: 'ACTIVE' }, select: { pppoeUsername: true } });
      const onlineNow = neighbours.length ? await this.prisma.radAcct.findMany({ where: { username: { in: neighbours.map((n) => n.pppoeUsername) }, acctstoptime: null }, select: { username: true }, distinct: ['username'] }) : [];
      const downNeighbours = neighbours.length - onlineNow.length;
      if (neighbours.length >= 2 && !online && downNeighbours / neighbours.length >= 0.6)
        checks.push({ key: 'map', label: 'Fibre path', state: 'fail', detail: `${downNeighbours} of ${neighbours.length} other customers on ${path[0]}${c.fiberPort ? '' : ''} are offline too. Path: ${path.join(' ← ')}.`, fix: 'Likely a problem at the box/splitter or the cable feeding it, not this house. Send a technician to the box.' });
      else checks.push({ key: 'map', label: 'Fibre path', state: 'info', detail: `${path.join(' ← ')}${c.fiberPort ? ` (port ${c.fiberPort})` : ''}${neighbours.length ? `; ${onlineNow.length} of ${neighbours.length} neighbours online` : ''}.` });
    }

    // Verdict: the first failure in order of what usually causes it
    const order: DiagnosisCheck['key'][] = ['account', 'router', 'map', 'olt', 'ont', 'optical', 'radius', 'session', 'incident', 'fup', 'dues'];
    const ranked = [...checks].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    const fail = ranked.find((x) => x.state === 'fail' && x.key !== 'session') ?? ranked.find((x) => x.state === 'fail');
    const warn = ranked.find((x) => x.state === 'warn' && x.key !== 'dues');
    const verdict = fail ? `${fail.label}: ${fail.detail}${fail.fix ? ` ${fail.fix}` : ''}` : online ? (warn ? `Online, but check: ${warn.label.toLowerCase()} — ${warn.detail}` : 'Online and everything checks out. If the customer still has trouble, check their Wi-Fi and devices.') : warn ? `${warn.label}: ${warn.detail}${warn.fix ? ` ${warn.fix}` : ''}` : 'Offline, with no clear cause in the portal. Ask the customer about power, cables and the ONT lights.';
    return { customerId: id, username: c.pppoeUsername, verdict, verdictState: fail ? 'fail' : warn ? 'warn' : online ? 'ok' : 'warn', checks: ranked, at: new Date().toISOString() };
  }

  private async thresholds(): Promise<OpticalThresholds> {
    const v = (await this.prisma.setting.findUnique({ where: { key: 'optical.thresholds' } }))?.value as Partial<OpticalThresholds> | undefined;
    return { ...DEFAULT_OPTICAL_THRESHOLDS, ...(v ?? {}) };
  }
}

@Controller('diagnose')
export class DiagnoseController {
  constructor(private readonly s: DiagnoseService) {}

  @Get('customer/:id') @RequirePermissions('customers.read') customer(@Param('id') id: string) { return this.s.customer(id); }
}

@Module({ controllers: [DiagnoseController], providers: [DiagnoseService], exports: [DiagnoseService] })
export class DiagnoseModule {}
