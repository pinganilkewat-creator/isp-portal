import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Olt, Prisma } from '@prisma/client';
import {
  OLT_MODELS,
  type CommandResult,
  type OltActionDto,
  type OltActionKind,
  type OltAutofindDto,
  type OltDashboard,
  type OltDto,
  type OltModel,
  type OltOntDto,
  type OltStatus,
  type ProvisionInput,
  type ProvisionPreview,
  type ProvisionResult,
  type ScriptLine,
  type ServicePortDto,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { decrypt, encrypt } from '../common/crypto';
import { env } from '../config/env';
import { CommandError, createProfilesScript, createVlanScript, deregisterScript, fsp, location, ONT_ID, registerScript, removeServicePortsScript, serials, updateScript, vlanList, type ProfileInput } from '../lib/huawei/commands';
import { parseAutofind, parseOntAdd, parseOntBySn, parseOntList, parseServicePorts, parseVersion, parseVlans } from '../lib/huawei/parse';
import { fetchHostKey, OltError, OltSession, type OltConnection } from '../lib/huawei/session';
import { PrismaService } from '../prisma/prisma.service';

const ONE_SESSION_PER_OLT = new Map<string, Promise<unknown>>();

export interface OltInput {
  name: string;
  host: string;
  sshPort?: number;
  model: OltModel;
  gponPorts?: number;
  uplinkPort?: string;
  viaRouterId?: string | null;
}

export interface CredentialsInput {
  username?: string;
  password?: string;
  hostKeySha256?: string;
  jumpHost?: string | null;
  jumpPort?: number;
  jumpUsername?: string;
  jumpPassword?: string;
  jumpHostKeySha256?: string | null;
}

const HOSTNAME = /^[A-Za-z0-9.-]{1,191}$/;
const FP = /^SHA256:[A-Za-z0-9+/]{43}=?$/;

@Injectable()
export class OltService {
  private readonly logger = new Logger(OltService.name);
  private polling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────── OLT records ─────────────────────────

  private async toDto(o: Olt, routers?: Map<string, string>): Promise<OltDto> {
    const [onts, online, ports, unregistered] = await Promise.all([
      this.prisma.oltOnt.count({ where: { oltId: o.id } }),
      this.prisma.oltOnt.count({ where: { oltId: o.id, runState: 'online' } }),
      this.prisma.oltOnt.groupBy({ by: ['frame', 'slot', 'port'], where: { oltId: o.id, runState: 'online' } }),
      this.prisma.oltAutofind.count({ where: { oltId: o.id } }),
    ]);
    const routerName = o.viaRouterId ? (routers?.get(o.viaRouterId) ?? (await this.prisma.router.findUnique({ where: { id: o.viaRouterId }, select: { name: true } }))?.name ?? null) : null;
    return {
      id: o.id,
      name: o.name,
      host: o.host,
      sshPort: o.sshPort,
      model: o.model as OltModel,
      gponPorts: o.gponPorts,
      viaRouterId: o.viaRouterId,
      viaRouterName: routerName,
      uplinkPort: o.uplinkPort,
      hasCredentials: Boolean(o.username && o.passwordEnc && o.hostKeySha256),
      username: o.username,
      hostKeySha256: o.hostKeySha256,
      status: o.status as OltStatus,
      lastPollAt: o.lastPollAt?.toISOString() ?? null,
      lastError: o.lastError,
      version: o.version,
      onts,
      ontsOnline: online,
      portsActive: ports.length,
      unregistered,
      createdAt: o.createdAt.toISOString(),
    };
  }

  async list(): Promise<OltDto[]> {
    const rows = await this.prisma.olt.findMany({ orderBy: { name: 'asc' } });
    const routers = new Map((await this.prisma.router.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
    return Promise.all(rows.map((r) => this.toDto(r, routers)));
  }

  private async find(id: string): Promise<Olt> {
    const o = await this.prisma.olt.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('OLT not found');
    return o;
  }

  private check(input: Partial<OltInput>) {
    if (input.name !== undefined && !/^[\w .-]{2,64}$/.test(input.name.trim())) throw new BadRequestException('Name: 2–64 letters, numbers, spaces, . _ -');
    if (input.host !== undefined && !HOSTNAME.test(input.host.trim())) throw new BadRequestException('Management IP / host name looks wrong');
    if (input.model !== undefined && !(input.model in OLT_MODELS)) throw new BadRequestException('Choose the OLT model');
    if (input.sshPort !== undefined && !(Number.isInteger(input.sshPort) && input.sshPort > 0 && input.sshPort < 65536)) throw new BadRequestException('SSH port is 1–65535');
    if (input.gponPorts !== undefined && !(Number.isInteger(input.gponPorts) && input.gponPorts > 0 && input.gponPorts <= 1024)) throw new BadRequestException('GPON ports is 1–1024');
    if (input.uplinkPort && !/^\d{1,2}\/\d{1,2} \d{1,2}$/.test(input.uplinkPort.trim())) throw new BadRequestException('Uplink port looks like “0/9 0”');
  }

  async create(actor: AuthUser, input: OltInput, ip: string | null): Promise<OltDto> {
    this.check(input);
    if (input.viaRouterId && !(await this.prisma.router.findUnique({ where: { id: input.viaRouterId } }))) throw new BadRequestException('Router not found');
    try {
      const o = await this.prisma.olt.create({
        data: { name: input.name.trim(), host: input.host.trim(), sshPort: input.sshPort ?? 22, model: input.model, gponPorts: input.gponPorts ?? 16, uplinkPort: input.uplinkPort?.trim() ?? '', viaRouterId: input.viaRouterId || null, status: 'NO_CREDENTIALS' },
      });
      await this.audit.log({ actor, action: 'olt.create', entityType: 'olt', entityId: o.id, meta: { name: o.name, host: o.host }, ip });
      return this.toDto(o);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new BadRequestException('An OLT with that name already exists');
      throw e;
    }
  }

  async update(actor: AuthUser, id: string, input: Partial<OltInput> & { isActive?: boolean }, ip: string | null): Promise<OltDto> {
    await this.find(id);
    this.check(input);
    const o = await this.prisma.olt.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.host !== undefined ? { host: input.host.trim(), hostKeySha256: null, status: 'NO_CREDENTIALS' } : {}),
        ...(input.sshPort !== undefined ? { sshPort: input.sshPort } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.gponPorts !== undefined ? { gponPorts: input.gponPorts } : {}),
        ...(input.uplinkPort !== undefined ? { uplinkPort: input.uplinkPort.trim() } : {}),
        ...(input.viaRouterId !== undefined ? { viaRouterId: input.viaRouterId || null } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });
    await this.audit.log({ actor, action: 'olt.update', entityType: 'olt', entityId: id, meta: { fields: Object.keys(input) }, ip });
    return this.toDto(o);
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const o = await this.find(id);
    await this.prisma.olt.delete({ where: { id } });
    await this.audit.log({ actor, action: 'olt.delete', entityType: 'olt', entityId: id, meta: { name: o.name }, ip });
    return { ok: true };
  }

  async setCredentials(actor: AuthUser, id: string, c: CredentialsInput, ip: string | null): Promise<OltDto> {
    const o = await this.find(id);
    const data: Prisma.OltUpdateInput = {};
    if (c.username !== undefined) {
      if (!/^[\w.@-]{1,64}$/.test(c.username.trim())) throw new BadRequestException('SSH username looks wrong');
      data.username = c.username.trim();
    }
    if (c.password) data.passwordEnc = encrypt(c.password);
    if (c.hostKeySha256 !== undefined) {
      if (!FP.test(c.hostKeySha256.trim())) throw new BadRequestException('Host key fingerprint looks like SHA256:… (43 characters). Use “Read host key” to get it.');
      data.hostKeySha256 = c.hostKeySha256.trim();
    }
    if (c.jumpHost !== undefined) {
      if (c.jumpHost && !HOSTNAME.test(c.jumpHost.trim())) throw new BadRequestException('Router address looks wrong');
      data.jumpHost = c.jumpHost?.trim() || null;
    }
    if (c.jumpPort !== undefined) data.jumpPort = c.jumpPort;
    if (c.jumpUsername !== undefined) data.jumpUsername = c.jumpUsername.trim() || null;
    if (c.jumpPassword) data.jumpPasswordEnc = encrypt(c.jumpPassword);
    if (c.jumpHostKeySha256 !== undefined) {
      if (c.jumpHostKeySha256 && !FP.test(c.jumpHostKeySha256.trim())) throw new BadRequestException('Router host key fingerprint looks like SHA256:…');
      data.jumpHostKeySha256 = c.jumpHostKeySha256?.trim() || null;
    }
    const next = await this.prisma.olt.update({ where: { id }, data });
    await this.prisma.olt.update({ where: { id }, data: { status: next.username && next.passwordEnc && next.hostKeySha256 ? 'UNKNOWN' : 'NO_CREDENTIALS' } });
    // Never log secrets: only which parts changed.
    await this.audit.log({ actor, action: 'olt.credentials', entityType: 'olt', entityId: id, meta: { name: o.name, fields: Object.keys(c).filter((k) => !/password/i.test(k) || (c as Record<string, unknown>)[k]) }, ip });
    return this.toDto(await this.find(id));
  }

  private async jumpTarget(o: Olt) {
    if (!o.viaRouterId) return null;
    const r = await this.prisma.router.findUnique({ where: { id: o.viaRouterId } });
    if (!r) throw new BadRequestException('The router this OLT is reached through no longer exists');
    if (!o.jumpUsername || !o.jumpPasswordEnc) throw new BadRequestException('Save the SSH login for the router this OLT is reached through');
    return { host: o.jumpHost || r.apiHost || r.nasIp, port: o.jumpPort, username: o.jumpUsername, password: decrypt(o.jumpPasswordEnc), hostKeySha256: o.jumpHostKeySha256 };
  }

  /** Reads the SSH host key fingerprint of the OLT (or of the router it is reached through). */
  async readHostKey(id: string, which: 'olt' | 'router'): Promise<{ fingerprint: string }> {
    const o = await this.find(id);
    const jump = await this.jumpTarget(o).catch(() => null);
    if (which === 'router') {
      if (!o.viaRouterId) throw new BadRequestException('This OLT is reached directly');
      const r = await this.prisma.router.findUnique({ where: { id: o.viaRouterId } });
      return { fingerprint: await this.wrap(() => fetchHostKey({ host: o.jumpHost || r!.apiHost || r!.nasIp, port: o.jumpPort })) };
    }
    if (o.viaRouterId && (!jump || !jump.hostKeySha256)) throw new BadRequestException('First save the router’s SSH login and host key (the OLT is reached through it)');
    return { fingerprint: await this.wrap(() => fetchHostKey({ host: o.host, port: o.sshPort }, jump)) };
  }

  private async connection(o: Olt): Promise<OltConnection> {
    if (!o.username || !o.passwordEnc) throw new BadRequestException('Save the OLT’s SSH login first (OLT Devices & Credentials)');
    if (!o.hostKeySha256) throw new BadRequestException('Save the OLT’s host key fingerprint first (use “Read host key”)');
    return { olt: { host: o.host, port: o.sshPort, username: o.username, password: decrypt(o.passwordEnc), hostKeySha256: o.hostKeySha256 }, via: await this.jumpTarget(o), timeoutMs: 25_000 };
  }

  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof OltError || e instanceof CommandError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** One SSH session per OLT at a time (Huawei allows few, and two scripts must not interleave). */
  private async withSession<T>(o: Olt, fn: (s: OltSession) => Promise<T>): Promise<T> {
    const prev = ONE_SESSION_PER_OLT.get(o.id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(async () => {
      const s = await OltSession.open(await this.connection(o)).catch(async (e: unknown) => {
        if (e instanceof OltError) {
          const status: OltStatus = e.code === 'AUTH' ? 'AUTH_FAILED' : e.code === 'HOSTKEY' ? 'HOSTKEY_MISMATCH' : e.code === 'NO_KEY' ? 'NO_CREDENTIALS' : 'OFFLINE';
          await this.prisma.olt.update({ where: { id: o.id }, data: { status, lastError: e.message.slice(0, 300) } });
        }
        throw e;
      });
      try {
        return await fn(s);
      } finally {
        s.close();
      }
    });
    ONE_SESSION_PER_OLT.set(o.id, run);
    try {
      return await this.wrap(() => run);
    } finally {
      if (ONE_SESSION_PER_OLT.get(o.id) === run) ONE_SESSION_PER_OLT.delete(o.id);
    }
  }

  // ───────────────────────── Reading the OLT ─────────────────────────

  /** Reads version, ONTs, autofind and service ports, and saves them. */
  async poll(id: string): Promise<OltDto> {
    const o = await this.find(id);
    const data = await this.withSession(o, async (s) => {
      const version = o.version ? null : parseVersion((await s.run('display version')).output);
      const onts = parseOntList((await s.run('display ont info 0 all')).output);
      const autofind = parseAutofind((await s.run('display ont autofind all')).output);
      const sps = parseServicePorts((await s.run('display service-port all')).output);
      return { version, onts, autofind, sps };
    });
    const now = new Date();
    const customers = await this.prisma.customer.findMany({ where: { pppoeUsername: { in: data.onts.map((x) => x.description).filter((x): x is string => Boolean(x)) } }, select: { id: true, pppoeUsername: true } });
    const byUser = new Map(customers.map((c) => [c.pppoeUsername.toLowerCase(), c.id]));
    await this.prisma.$transaction([
      this.prisma.oltOnt.deleteMany({ where: { oltId: id } }),
      this.prisma.oltOnt.createMany({ data: data.onts.map((x) => ({ oltId: id, frame: x.frame, slot: x.slot, port: x.port, ontId: x.ontId, sn: x.sn, description: x.description, runState: x.runState, configState: x.configState, matchState: x.matchState, customerId: x.description ? (byUser.get(x.description.toLowerCase()) ?? null) : null, lastSeenAt: now })) }),
      this.prisma.oltAutofind.deleteMany({ where: { oltId: id } }),
      this.prisma.oltAutofind.createMany({ data: data.autofind.map((a) => ({ oltId: id, frame: a.frame, slot: a.slot, port: a.port, sn: a.sn, vendorId: a.vendorId, equipmentId: a.equipmentId, version: a.softwareVersion ?? a.version, foundAt: a.foundAt, seenAt: now })), skipDuplicates: true }),
      this.prisma.oltServicePort.deleteMany({ where: { oltId: id } }),
      this.prisma.oltServicePort.createMany({ data: data.sps.map((p) => ({ oltId: id, index: p.index, vlan: p.vlan, frame: p.frame, slot: p.slot, port: p.port, ontId: p.ontId, gemport: p.gemport, flowType: p.flowType, userVlan: p.flowPara, state: p.state, seenAt: now })), skipDuplicates: true }),
      this.prisma.olt.update({ where: { id }, data: { status: 'ONLINE', lastPollAt: now, lastError: null, ...(data.version ? { version: data.version } : {}) } }),
    ]);
    return this.toDto(await this.find(id));
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async pollAll() {
    if (!env().jobsEnabled || this.polling) return;
    this.polling = true;
    try {
      const olts = await this.prisma.olt.findMany({ where: { isActive: true, username: { not: null }, passwordEnc: { not: null }, hostKeySha256: { not: null } } });
      for (const o of olts) await this.poll(o.id).catch((e) => this.logger.warn(`OLT ${o.name}: ${(e as Error).message}`));
    } finally {
      this.polling = false;
    }
  }

  async dashboard(): Promise<OltDashboard> {
    const olts = await this.list();
    return {
      olts: olts.length,
      online: olts.filter((o) => o.status === 'ONLINE').length,
      notReporting: olts.filter((o) => o.status !== 'ONLINE').length,
      onts: olts.reduce((s, o) => s + o.onts, 0),
      ontsOnline: olts.reduce((s, o) => s + o.ontsOnline, 0),
      portsActive: olts.reduce((s, o) => s + o.portsActive, 0),
      portsTotal: olts.reduce((s, o) => s + o.gponPorts, 0),
      unregistered: olts.reduce((s, o) => s + o.unregistered, 0),
    };
  }

  async onts(q: { oltId?: string; q?: string; state?: string }): Promise<OltOntDto[]> {
    const term = q.q?.trim();
    const rows = await this.prisma.oltOnt.findMany({
      where: { ...(q.oltId ? { oltId: q.oltId } : {}), ...(q.state ? { runState: q.state } : {}), ...(term ? { OR: [{ sn: { contains: term.toUpperCase() } }, { description: { contains: term } }] } : {}) },
      include: { olt: { select: { name: true } } },
      orderBy: [{ oltId: 'asc' }, { slot: 'asc' }, { port: 'asc' }, { ontId: 'asc' }],
      take: 2000,
    });
    const customers = await this.prisma.customer.findMany({ where: { id: { in: rows.map((r) => r.customerId).filter((x): x is string => Boolean(x)) } }, select: { id: true, fullName: true } });
    const names = new Map(customers.map((c) => [c.id, c.fullName]));
    return rows.map((r) => ({ id: r.id, oltId: r.oltId, oltName: r.olt.name, fsp: `${r.frame}/${r.slot}/${r.port}`, frame: r.frame, slot: r.slot, port: r.port, ontId: r.ontId, sn: r.sn, description: r.description, runState: r.runState, configState: r.configState, matchState: r.matchState, lastSeenAt: r.lastSeenAt.toISOString(), customerId: r.customerId, customerName: r.customerId ? (names.get(r.customerId) ?? null) : null }));
  }

  async autofind(oltId?: string): Promise<OltAutofindDto[]> {
    const rows = await this.prisma.oltAutofind.findMany({ where: oltId ? { oltId } : {}, include: { olt: { select: { name: true } } }, orderBy: [{ slot: 'asc' }, { port: 'asc' }] });
    return rows.map((a) => ({ oltId: a.oltId, oltName: a.olt.name, fsp: `${a.frame}/${a.slot}/${a.port}`, frame: a.frame, slot: a.slot, port: a.port, sn: a.sn, vendorId: a.vendorId, equipmentId: a.equipmentId, version: a.version, foundAt: a.foundAt }));
  }

  /** Reads autofind live from the OLT (and saves it). */
  async liveAutofind(oltId: string): Promise<OltAutofindDto[]> {
    const o = await this.find(oltId);
    const list = await this.withSession(o, async (s) => parseAutofind((await s.run('display ont autofind all')).output));
    await this.prisma.$transaction([
      this.prisma.oltAutofind.deleteMany({ where: { oltId } }),
      this.prisma.oltAutofind.createMany({ data: list.map((a) => ({ oltId, frame: a.frame, slot: a.slot, port: a.port, sn: a.sn, vendorId: a.vendorId, equipmentId: a.equipmentId, version: a.softwareVersion ?? a.version, foundAt: a.foundAt })), skipDuplicates: true }),
    ]);
    return this.autofind(oltId);
  }

  /** Finds an ONT by serial in the saved data (all OLTs), or live on one OLT. */
  async searchSerial(snRaw: string, liveOltId?: string) {
    const sn = serials([snRaw])[0];
    if (liveOltId) {
      const o = await this.find(liveOltId);
      const r = await this.withSession(o, async (s) => parseOntBySn((await s.run(`display ont info by-sn ${sn}`)).output));
      return { sn, live: true, registered: r ? [{ oltId: o.id, oltName: o.name, fsp: `${r.frame}/${r.slot}/${r.port}`, ontId: r.ontId, runState: r.runState, description: r.description, lastUpTime: r.lastUpTime, lastDownCause: r.lastDownCause }] : [], unregistered: [] };
    }
    const [onts, af] = await Promise.all([this.onts({ q: sn }), this.autofind()]);
    return { sn, live: false, registered: onts.filter((x) => x.sn === sn).map((x) => ({ oltId: x.oltId, oltName: x.oltName, fsp: x.fsp, ontId: x.ontId, runState: x.runState, description: x.description, lastUpTime: null, lastDownCause: null, customerName: x.customerName, lastSeenAt: x.lastSeenAt })), unregistered: af.filter((a) => a.sn === sn) };
  }

  /** Service ports (VLAN bindings): saved, or read live from the OLT. */
  async servicePorts(oltId: string, live: boolean, filter: { vlan?: number; fsp?: string } = {}): Promise<ServicePortDto[]> {
    const o = await this.find(oltId);
    if (live) {
      const list = await this.withSession(o, async (s) => parseServicePorts((await s.run('display service-port all')).output));
      await this.prisma.$transaction([
        this.prisma.oltServicePort.deleteMany({ where: { oltId } }),
        this.prisma.oltServicePort.createMany({ data: list.map((p) => ({ oltId, index: p.index, vlan: p.vlan, frame: p.frame, slot: p.slot, port: p.port, ontId: p.ontId, gemport: p.gemport, flowType: p.flowType, userVlan: p.flowPara, state: p.state })), skipDuplicates: true }),
      ]);
    }
    const rows = await this.prisma.oltServicePort.findMany({ where: { oltId, ...(filter.vlan ? { vlan: filter.vlan } : {}) }, orderBy: { index: 'asc' } });
    return rows
      .map((p) => ({ index: p.index, vlan: p.vlan, fsp: `${p.frame}/${p.slot}/${p.port}`, ontId: p.ontId, gemport: p.gemport, flowType: p.flowType, userVlan: p.userVlan, state: p.state }))
      .filter((p) => !filter.fsp || p.fsp === filter.fsp);
  }

  async vlans(oltId: string) {
    const o = await this.find(oltId);
    return this.withSession(o, async (s) => parseVlans((await s.run('display vlan all')).output));
  }

  // ───────────────────────── Provisioning ─────────────────────────

  /** Where an existing ONT is: from the form, or found by its serial. */
  private async locate(s: OltSession, i: ProvisionInput): Promise<{ input: ProvisionInput; ontId: number; sn: string | null }> {
    const sns = serials(i.serials);
    if (i.ontId !== null && i.ontId !== undefined && Number.isInteger(i.ontId)) return { input: i, ontId: i.ontId, sn: sns[0] ?? null };
    if (!sns.length) throw new CommandError('Give the ONT ID or its serial');
    const r = parseOntBySn((await s.run(`display ont info by-sn ${sns[0]}`)).output);
    if (!r) throw new CommandError(`The OLT has no ONT with serial ${sns[0]}`);
    return { input: { ...i, frame: r.frame, slot: r.slot, port: r.port }, ontId: r.ontId, sn: sns[0] };
  }

  private async portsOf(s: OltSession, i: ProvisionInput, ontId: number) {
    const l = location(i);
    const r = await s.run(`display service-port port ${fsp(l)} ont ${ontId}`);
    return parseServicePorts(r.output);
  }

  /** The commands that would run, without changing anything (reads the OLT for remove/update). */
  async preview(oltId: string, i: ProvisionInput): Promise<ProvisionPreview> {
    const o = await this.find(oltId);
    const warnings: string[] = [];
    let lines: ScriptLine[] = [];
    if (i.action === 'register') {
      const sns = await this.wrap(async () => serials(i.serials));
      if (!sns.length) throw new BadRequestException('Give at least one ONT serial (or pick one from autofind)');
      if (sns.length > 1 && i.ontId !== null && i.ontId !== undefined) throw new BadRequestException('With several ONTs, leave ONT ID empty so the OLT picks one for each');
      if (!vlanList(i.vlans).length && !i.nativeVlan) warnings.push('No VLAN given: the ONT is registered but carries no traffic yet');
      const known = await this.prisma.oltOnt.findMany({ where: { sn: { in: sns } }, include: { olt: { select: { name: true } } } });
      for (const k of known) warnings.push(`${k.sn} is already registered on ${k.olt.name} ${k.frame}/${k.slot}/${k.port} ONT ${k.ontId}`);
      const af = await this.prisma.oltAutofind.findMany({ where: { oltId, sn: { in: sns } } });
      for (const sn of sns) {
        const a = af.find((x) => x.sn === sn);
        if (!a) warnings.push(`${sn} is not in this OLT’s autofind list (yet): check the serial and the port`);
        else if (a.frame !== i.frame || a.slot !== i.slot || a.port !== i.port) warnings.push(`${sn} was found on ${a.frame}/${a.slot}/${a.port}, not ${i.frame}/${i.slot}/${i.port}`);
      }
      for (const sn of sns) lines.push(...(await this.wrap(async () => registerScript(i, sn))));
    } else {
      lines = await this.withSession(o, async (s) => {
        const { input, ontId } = await this.locate(s, i);
        const ports = await this.portsOf(s, input, ontId);
        if (i.action === 'update') return updateScript(input, ontId, ports.map((p) => p.vlan));
        if (i.action === 'remove-vlans') {
          const want = vlanList(i.vlans);
          const hit = ports.filter((p) => want.includes(p.vlan));
          for (const v of want) if (!hit.some((p) => p.vlan === v)) warnings.push(`VLAN ${v} is not on this ONT`);
          return removeServicePortsScript(hit);
        }
        return deregisterScript(input, ontId, ports);
      });
      if (!lines.length) warnings.push('Nothing to change');
    }
    return { oltName: o.name, lines, warnings };
  }

  /** Runs a provisioning action and records it (commands and the OLT's answers). */
  async run(actor: AuthUser, oltId: string, i: ProvisionInput, ip: string | null): Promise<ProvisionResult> {
    const o = await this.find(oltId);
    const steps: CommandResult[] = [];
    const ontIds: Record<string, number> = {};
    let error: string | null = null;
    let where: { input: ProvisionInput; ontId: number | null; sn: string | null } = { input: i, ontId: i.ontId ?? null, sn: null };
    const kind: OltActionKind = { register: 'REGISTER', update: 'UPDATE_VLANS', 'remove-vlans': 'REMOVE_VLANS', deregister: 'DEREGISTER' }[i.action] as OltActionKind;
    if (i.customerId) {
      const c = await this.prisma.customer.findUnique({ where: { id: i.customerId }, select: { pppoeUsername: true } });
      if (!c) throw new BadRequestException('Customer not found');
      i = { ...i, description: i.description || c.pppoeUsername };
    }
    const exec = async (s: OltSession, line: ScriptLine, opts: { allowConfirm?: boolean } = {}) => {
      const r = await s.run(line.cmd, { allowConfirm: opts.allowConfirm, timeoutMs: 60_000 });
      steps.push({ cmd: line.cmd, output: r.output, ok: r.ok });
      if (!r.ok) throw new CommandError(r.failure ?? 'The OLT refused the command');
      return r;
    };
    await this.withSession(o, async (s) => {
      if (i.action === 'register') {
        for (const sn of serials(i.serials)) {
          const lines = registerScript(i, sn);
          let id: number | null = i.ontId ?? null;
          try {
            for (const line of lines) {
              const cmd = line.cmd.replace(ONT_ID, String(id));
              const r = await exec(s, { ...line, cmd });
              if (/^ont add /.test(cmd)) {
                const added = parseOntAdd(r.output);
                if (added.ontId === null) throw new CommandError('The OLT did not say which ONT ID it used');
                id = added.ontId;
                ontIds[sn] = id;
              }
            }
          } catch (e) {
            error = `${sn}: ${(e as Error).message}`;
            await s.run('quit').catch(() => undefined); // back to config mode if still in the board
            await s.run('config').catch(() => undefined);
            break;
          }
        }
        where = { input: i, ontId: Object.values(ontIds)[0] ?? null, sn: Object.keys(ontIds)[0] ?? serials(i.serials)[0] ?? null };
        return;
      }
      try {
        const loc = await this.locate(s, i);
        where = loc;
        const ports = await this.portsOf(s, loc.input, loc.ontId);
        const lines =
          i.action === 'update' ? updateScript(loc.input, loc.ontId, ports.map((p) => p.vlan))
          : i.action === 'remove-vlans' ? removeServicePortsScript(ports.filter((p) => vlanList(i.vlans).includes(p.vlan)))
          : deregisterScript(loc.input, loc.ontId, ports);
        for (const line of lines) await exec(s, line, { allowConfirm: /^undo service-port|^ont delete/.test(line.cmd) });
      } catch (e) {
        error = (e as Error).message;
        await s.run('quit').catch(() => undefined);
        await s.run('config').catch(() => undefined);
      }
    });
    const ok = !error;
    const l = where.input;
    const action = await this.prisma.oltAction.create({
      data: {
        oltId,
        kind,
        sn: where.sn,
        frame: l.frame ?? null,
        slot: l.slot ?? null,
        port: l.port ?? null,
        ontId: where.ontId,
        vlans: (i.vlans ?? []) as Prisma.InputJsonValue,
        customerId: i.customerId ?? null,
        transcript: steps.map((x) => `${o.name}# ${x.cmd}\n${x.output}`).join('\n').slice(0, 1_000_000),
        ok,
        error: error ? String(error).slice(0, 300) : null,
        staffId: actor.id,
      },
    });
    await this.audit.log({ actor, action: `olt.${i.action}`, entityType: 'olt', entityId: oltId, meta: { sn: where.sn, fsp: `${l.frame}/${l.slot}/${l.port}`, ontId: where.ontId, vlans: i.vlans ?? [], ok }, ip });
    // Refresh what we know about this OLT in the background.
    void this.poll(oltId).catch(() => undefined);
    return { ok, ontIds, steps, error, actionId: action.id };
  }

  // ───────────────────────── VLANs and profiles ─────────────────────────

  vlanPreview(oltId: string, vlan: number, type: 'smart' | 'mux' | 'standard', withUplink: boolean) {
    return this.find(oltId).then((o) => this.wrap(async () => ({ oltName: o.name, lines: createVlanScript(vlan, type, withUplink && o.uplinkPort ? o.uplinkPort : null), warnings: withUplink && !o.uplinkPort ? ['No uplink port set on this OLT: the VLAN is created but not added to an uplink'] : [] })));
  }

  async createVlan(actor: AuthUser, oltId: string, vlan: number, type: 'smart' | 'mux' | 'standard', withUplink: boolean, ip: string | null) {
    const o = await this.find(oltId);
    const { lines } = await this.vlanPreview(oltId, vlan, type, withUplink);
    return this.runSimple(actor, o, 'CREATE_VLAN', lines, [vlan], ip, (line, out) => /already exists/i.test(out) && line.cmd.startsWith('vlan '));
  }

  async profilesPreview(oltId: string, p: ProfileInput) {
    const o = await this.find(oltId);
    return { oltName: o.name, lines: await this.wrap(async () => createProfilesScript(p)), warnings: ['Profile commands follow standard Huawei syntax; check them against your firmware before confirming.'] };
  }

  async createProfiles(actor: AuthUser, oltId: string, p: ProfileInput, ip: string | null) {
    const o = await this.find(oltId);
    const lines = await this.wrap(async () => createProfilesScript(p));
    return this.runSimple(actor, o, 'CREATE_PROFILE', lines, [p.vlan], ip);
  }

  private async runSimple(actor: AuthUser, o: Olt, kind: OltActionKind, lines: ScriptLine[], vlans: number[], ip: string | null, okAnyway?: (line: ScriptLine, out: string) => boolean): Promise<ProvisionResult> {
    const steps: CommandResult[] = [];
    let error: string | null = null;
    await this.withSession(o, async (s) => {
      for (const line of lines) {
        const r = await s.run(line.cmd, { timeoutMs: 60_000 });
        const fine = r.ok || Boolean(okAnyway?.(line, r.output));
        steps.push({ cmd: line.cmd, output: r.output, ok: fine });
        if (!fine) {
          error = r.failure;
          await s.run('quit').catch(() => undefined);
          break;
        }
      }
    });
    const action = await this.prisma.oltAction.create({ data: { oltId: o.id, kind, vlans, transcript: steps.map((x) => `${o.name}# ${x.cmd}\n${x.output}`).join('\n'), ok: !error, error, staffId: actor.id } });
    await this.audit.log({ actor, action: `olt.${kind.toLowerCase()}`, entityType: 'olt', entityId: o.id, meta: { vlans, ok: !error }, ip });
    return { ok: !error, ontIds: {}, steps, error, actionId: action.id };
  }

  // ───────────────────────── History ─────────────────────────

  async actions(q: { oltId?: string; q?: string; all?: boolean }): Promise<OltActionDto[]> {
    const term = q.q?.trim();
    const customers = term ? await this.prisma.customer.findMany({ where: { OR: [{ fullName: { contains: term } }, { pppoeUsername: { contains: term } }] }, select: { id: true } }) : [];
    const rows = await this.prisma.oltAction.findMany({
      where: {
        ...(q.oltId ? { oltId: q.oltId } : {}),
        ...(term ? { OR: [{ sn: { contains: term.toUpperCase() } }, { customerId: { in: customers.map((c) => c.id) } }, { olt: { name: { contains: term } } }] } : {}),
      },
      include: { olt: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    const list = q.all ? rows : rows.filter((r, i) => !r.sn || rows.findIndex((x) => x.sn === r.sn) === i); // latest per serial
    const cids = [...new Set(list.map((r) => r.customerId).filter((x): x is string => Boolean(x)))];
    const sids = [...new Set(list.map((r) => r.staffId).filter((x): x is string => Boolean(x)))];
    const [cs, ss] = await Promise.all([
      this.prisma.customer.findMany({ where: { id: { in: cids } }, select: { id: true, fullName: true, pppoeUsername: true } }),
      this.prisma.staff.findMany({ where: { id: { in: sids } }, select: { id: true, name: true } }),
    ]);
    const cmap = new Map(cs.map((c) => [c.id, c]));
    const smap = new Map(ss.map((s) => [s.id, s.name]));
    const macs = await this.prisma.radAcct.findMany({ where: { username: { in: cs.map((c) => c.pppoeUsername) } }, orderBy: { acctstarttime: 'desc' }, select: { username: true, callingstationid: true }, take: 2000 });
    const mac = new Map<string, string>();
    for (const m of macs) if (!mac.has(m.username) && m.callingstationid) mac.set(m.username, m.callingstationid);
    return list.map((r) => {
      const c = r.customerId ? cmap.get(r.customerId) : undefined;
      return { id: r.id, oltId: r.oltId, oltName: r.olt.name, kind: r.kind as OltActionKind, sn: r.sn, fsp: r.frame === null ? null : `${r.frame}/${r.slot}/${r.port}`, ontId: r.ontId, vlans: (r.vlans as number[]) ?? [], customerId: r.customerId, customerName: c?.fullName ?? null, pppoeUsername: c?.pppoeUsername ?? null, mac: c ? (mac.get(c.pppoeUsername) ?? null) : null, ok: r.ok, error: r.error, byName: r.staffId ? (smap.get(r.staffId) ?? null) : null, createdAt: r.createdAt.toISOString() };
    });
  }

  async actionTranscript(id: string) {
    const a = await this.prisma.oltAction.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Not found');
    return { transcript: a.transcript };
  }
}
