/**
 * WireGuard tunnels between the portal server (the hub) and each MikroTik.
 *
 * Each router gets a fixed tunnel address and its own key pair. Once the tunnel is up, the router sends RADIUS
 * from its tunnel address and the portal reaches its API and CoA port through the tunnel, so routers at other
 * sites need no public IP and nothing is opened to the internet except the hub's UDP port.
 *
 * The portal can't configure the server's WireGuard interface itself (that needs root). It builds the server
 * config; if WIREGUARD_CONFIG_PATH is set it also writes that file, and deploy/wireguard reloads it.
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { Prisma, type Router } from '@prisma/client';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RouterDto, WireGuardHubDto, WireGuardScript } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { decrypt, encrypt } from '../common/crypto';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { toRouterDto } from './mappers';
import { withRouterOs } from '../lib/routeros/client';
import { routerOsOptions } from './router-access';

const HUB_KEY = 'wireguard.hub';
const IFACE = 'wg-isp';
const ROUTER_IFACE = 'wg-isp';
const ROUTER_LISTEN_PORT = 13240;
const API_USER = 'isp-portal';

interface HubSettings {
  endpoint: string;
  port: number;
  subnet: string;
  privateKeyEnc: string;
  publicKey: string;
}

// ───────────────────────── IPv4 helpers ─────────────────────────

const ipToInt = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const intToIp = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');

/** "10.88.0.0/24" → network, prefix, first and last usable address. */
export function parseSubnet(cidr: string) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!m || m[1].split('.').some((o) => Number(o) > 255)) throw new BadRequestException('Enter the tunnel network as an address and prefix, e.g. 10.88.0.0/24');
  const prefix = Number(m[2]);
  if (prefix < 16 || prefix > 29) throw new BadRequestException('Use a tunnel network from /16 to /29');
  const size = 2 ** (32 - prefix);
  const network = Math.floor(ipToInt(m[1]) / size) * size;
  return { network, prefix, first: network + 1, last: network + size - 2, cidr: `${intToIp(network)}/${prefix}` };
}

/** WireGuard key pair as base64 strings, the format both wg and RouterOS use. */
export function wgKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const b64 = (s: string | undefined) => Buffer.from(s ?? '', 'base64url').toString('base64');
  return { privateKey: b64(privateKey.export({ format: 'jwk' }).d), publicKey: b64(publicKey.export({ format: 'jwk' }).x) };
}

const q = (s: string) => `"${s.replace(/["\\$]/g, (c) => `\\${c}`)}"`;

// ───────────────────────── DTOs ─────────────────────────

export class WireGuardHubInput {
  @IsString() @MaxLength(253) @Matches(/^[A-Za-z0-9.-]+$/, { message: 'Enter a host name or public IP, without http:// or a port' })
  endpoint: string;
  @IsOptional() @IsInt() @Min(1) @Max(65535) port?: number;
  @IsOptional() @IsString() @MaxLength(20) subnet?: string;
}

// ───────────────────────── Service ─────────────────────────

@Injectable()
export class WireGuardService {
  private readonly log = new Logger('WireGuard');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async hubSettings(): Promise<HubSettings | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: HUB_KEY } });
    return (row?.value as unknown as HubSettings) ?? null;
  }

  private async requireHub() {
    const hub = await this.hubSettings();
    if (!hub) throw new BadRequestException('Set up the WireGuard server first (Routers → WireGuard VPN server)');
    return { ...hub, ...parseSubnet(hub.subnet) };
  }

  async hub(): Promise<WireGuardHubDto> {
    const [hub, peers] = await Promise.all([this.hubSettings(), this.prisma.router.count({ where: { wgTunnelIp: { not: null } } })]);
    const subnet = hub ? parseSubnet(hub.subnet) : null;
    return {
      configured: Boolean(hub),
      endpoint: hub?.endpoint ?? '',
      port: hub?.port ?? 51820,
      subnet: hub?.subnet ?? '10.88.0.0/24',
      serverIp: subnet ? intToIp(subnet.first) : '10.88.0.1',
      interfaceName: IFACE,
      publicKey: hub?.publicKey ?? null,
      autoApply: Boolean(env().wireguardConfigPath),
      peers,
    };
  }

  async saveHub(actor: AuthUser, dto: WireGuardHubInput, ip: string | null): Promise<WireGuardHubDto> {
    const current = await this.hubSettings();
    const subnet = parseSubnet(dto.subnet ?? current?.subnet ?? '10.88.0.0/24').cidr;
    if (current && subnet !== current.subnet) {
      const peers = await this.prisma.router.count({ where: { wgTunnelIp: { not: null } } });
      if (peers) throw new ConflictException(`${peers} router(s) already have tunnel addresses in ${current.subnet}. Remove their tunnels before changing the network.`);
    }
    const keys = current ? { privateKeyEnc: current.privateKeyEnc, publicKey: current.publicKey } : (() => {
      const k = wgKeyPair();
      return { privateKeyEnc: encrypt(k.privateKey), publicKey: k.publicKey };
    })();
    const value: HubSettings = { endpoint: dto.endpoint.trim(), port: dto.port ?? current?.port ?? 51820, subnet, ...keys };
    await this.prisma.setting.upsert({
      where: { key: HUB_KEY },
      create: { key: HUB_KEY, value: value as unknown as Prisma.InputJsonValue, updatedById: actor.id },
      update: { value: value as unknown as Prisma.InputJsonValue, updatedById: actor.id },
    });
    await this.audit.log({ actor, action: current ? 'wireguard.hub_update' : 'wireguard.hub_create', entityType: 'setting', entityId: HUB_KEY, meta: { endpoint: value.endpoint, port: value.port, subnet }, ip });
    await this.sync();
    return this.hub();
  }

  /** The server's WireGuard config: its own key plus one peer per router. Contains the server private key. */
  async serverConfig(): Promise<string> {
    const hub = await this.requireHub();
    const routers = await this.prisma.router.findMany({ where: { wgTunnelIp: { not: null } }, orderBy: { wgTunnelIp: 'asc' } });
    return [
      `# ${IFACE}: WireGuard tunnels to your MikroTik routers. Written by the ISP portal on ${new Date().toISOString()}.`,
      `# Do not edit by hand: changes in the portal overwrite this file.`,
      `[Interface]`,
      `Address = ${intToIp(hub.first)}/${hub.prefix}`,
      `ListenPort = ${hub.port}`,
      `PrivateKey = ${decrypt(hub.privateKeyEnc)}`,
      ...routers.flatMap((r) => [
        ``,
        `# ${r.name}${r.location ? ` (${r.location})` : ''}`,
        `[Peer]`,
        `PublicKey = ${r.wgPublicKey}`,
        `AllowedIPs = ${r.wgTunnelIp}/32`,
      ]),
      ``,
    ].join('\n');
  }

  async serverConfigFor(actor: AuthUser, ip: string | null) {
    const config = await this.serverConfig();
    await this.audit.log({ actor, action: 'wireguard.server_config_viewed', entityType: 'setting', entityId: HUB_KEY, ip });
    return { config, path: env().wireguardConfigPath };
  }

  /** Rewrites the server config file when WIREGUARD_CONFIG_PATH is set. Never throws: a failure is logged and reported. */
  async sync(): Promise<string | null> {
    const path = env().wireguardConfigPath;
    if (!path || !(await this.hubSettings())) return null;
    try {
      const text = await this.serverConfig();
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      await writeFile(tmp, text, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, path);
      return null;
    } catch (e) {
      const msg = `Could not write ${path}: ${(e as Error).message}`;
      this.log.error(msg);
      return msg;
    }
  }

  /** Next free tunnel address, skipping the server's and every address a router already uses. */
  private async nextTunnelIp(tx: Prisma.TransactionClient, hub: { first: number; last: number }) {
    const used = new Set(
      (await tx.router.findMany({ select: { wgTunnelIp: true, nasIp: true } })).flatMap((r) => [r.wgTunnelIp, r.nasIp]).filter(Boolean),
    );
    for (let n = hub.first + 1; n <= hub.last; n++) {
      const ip = intToIp(n);
      if (!used.has(ip)) return ip;
    }
    throw new ConflictException('The tunnel network is full. Use a bigger network for the WireGuard server.');
  }

  /**
   * Fields for a new tunnel: address, key pair and (when the router has no API login yet) a generated
   * isp-portal API login that the script creates. Used by router create and by "set up tunnel".
   */
  async tunnelFields(tx: Prisma.TransactionClient, existing?: Pick<Router, 'apiUsername' | 'apiPasswordEnc'>) {
    const hub = await this.requireHub();
    const keys = wgKeyPair();
    const tunnelIp = await this.nextTunnelIp(tx, hub);
    const needsApi = !existing?.apiUsername || !existing.apiPasswordEnc;
    return {
      tunnelIp,
      data: {
        wgTunnelIp: tunnelIp,
        wgPublicKey: keys.publicKey,
        wgPrivateKeyEnc: encrypt(keys.privateKey),
        wgCreatedAt: new Date(),
        ...(needsApi ? { apiUsername: API_USER, apiPasswordEnc: encrypt(randomBytes(18).toString('base64url')), apiTls: false, apiPort: 8728 } : {}),
      },
    };
  }

  private async findRouter(id: string) {
    const r = await this.prisma.router.findUnique({ where: { id }, include: { nas: true } });
    if (!r) throw new NotFoundException('Router not found');
    return r;
  }

  /** Gives an existing router a tunnel. The router keeps its current NAS IP until "switch". */
  async enable(actor: AuthUser, id: string, ip: string | null): Promise<RouterDto> {
    const r = await this.findRouter(id);
    if (r.wgTunnelIp) return toRouterDto(r);
    if (r.routerosVersion !== '7') throw new BadRequestException('WireGuard needs RouterOS 7. Upgrade the router, or set its RouterOS version to v7 if it already runs 7.');
    const updated = await this.prisma.$transaction(async (tx) => {
      const { data } = await this.tunnelFields(tx, r);
      return tx.router.update({ where: { id }, data });
    });
    await this.audit.log({ actor, action: 'router.wireguard_enable', entityType: 'router', entityId: id, meta: { name: r.name, tunnelIp: updated.wgTunnelIp }, ip });
    await this.sync();
    return toRouterDto(updated);
  }

  /** Logs in to the router's API at its tunnel address: proves the tunnel and the API user both work. */
  async checkTunnel(id: string): Promise<{ ok: boolean; message: string }> {
    const r = await this.findRouter(id);
    if (!r.wgTunnelIp) throw new BadRequestException('Set up the tunnel first');
    if (!r.apiUsername || !r.apiPasswordEnc) return { ok: false, message: 'Add an API login to this router so the portal can test the tunnel' };
    try {
      const ident = await withRouterOs({ ...routerOsOptions({ ...r, apiHost: r.wgTunnelIp }), timeoutMs: 6000 }, async (c) => (await c.run('/system/identity/print'))[0]?.name);
      return { ok: true, message: `Connected to ${ident ?? r.name} at ${r.wgTunnelIp} through the tunnel` };
    } catch (e) {
      return { ok: false, message: `Not reachable at ${r.wgTunnelIp} yet (${(e as Error).message}). Check the script ran, the server's WireGuard is up, and UDP ${(await this.hubSettings())?.port ?? 51820} reaches the server.` };
    }
  }

  /** Points RADIUS, CoA and the API at the tunnel address. */
  async switchToTunnel(actor: AuthUser, id: string, ip: string | null): Promise<RouterDto> {
    const r = await this.findRouter(id);
    if (!r.wgTunnelIp) throw new BadRequestException('Set up the tunnel first');
    const tunnelIp = r.wgTunnelIp;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (r.nasId) await tx.nas.update({ where: { id: r.nasId }, data: { nasname: tunnelIp } });
      return tx.router.update({ where: { id }, data: { nasIp: tunnelIp, apiHost: tunnelIp } });
    }).catch((e) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Another router already uses ${tunnelIp} as its NAS IP`);
      throw e;
    });
    await this.audit.log({ actor, action: 'router.wireguard_switch', entityType: 'router', entityId: id, meta: { name: r.name, from: r.nasIp, to: tunnelIp }, ip });
    return toRouterDto(updated);
  }

  async disable(actor: AuthUser, id: string, ip: string | null): Promise<RouterDto> {
    const r = await this.findRouter(id);
    if (!r.wgTunnelIp) return toRouterDto(r);
    if (r.nasIp === r.wgTunnelIp) throw new BadRequestException('RADIUS still uses the tunnel address. Edit the router and set its NAS IP to its direct address first.');
    const updated = await this.prisma.router.update({
      where: { id },
      data: { wgTunnelIp: null, wgPublicKey: null, wgPrivateKeyEnc: null, wgCreatedAt: null, ...(r.apiHost === r.wgTunnelIp ? { apiHost: null } : {}) },
    });
    await this.audit.log({ actor, action: 'router.wireguard_remove', entityType: 'router', entityId: id, meta: { name: r.name, tunnelIp: r.wgTunnelIp }, ip });
    await this.sync();
    return toRouterDto(updated);
  }

  /**
   * RouterOS 7 commands. Before the switch the script only builds the tunnel; RADIUS keeps working on the old
   * address. After the switch (or for routers created on the tunnel) it is the whole setup.
   */
  async script(actor: AuthUser, id: string, phase: WireGuardScript['phase'] | undefined, ip: string | null): Promise<WireGuardScript> {
    const r = await this.findRouter(id);
    if (!r.wgTunnelIp || !r.wgPrivateKeyEnc) throw new BadRequestException('This router has no tunnel yet');
    const hub = await this.requireHub();
    const serverIp = intToIp(hub.first);
    const p: WireGuardScript['phase'] = phase ?? (r.nasIp === r.wgTunnelIp ? 'full' : 'tunnel');

    const tunnel = [
      `# --- WireGuard tunnel to the ISP portal server ---`,
      `/interface wireguard remove [find name=${q(ROUTER_IFACE)}]`,
      `/interface wireguard add name=${q(ROUTER_IFACE)} listen-port=${ROUTER_LISTEN_PORT} mtu=1420 private-key=${q(decrypt(r.wgPrivateKeyEnc))} comment="ISP portal tunnel"`,
      `/interface wireguard peers add interface=${q(ROUTER_IFACE)} public-key=${q(hub.publicKey)} endpoint-address=${q(hub.endpoint)} endpoint-port=${hub.port} allowed-address=${serverIp}/32 persistent-keepalive=25s comment="ISP portal server"`,
      `/ip address remove [find comment="ISP portal tunnel"]`,
      `/ip address add address=${r.wgTunnelIp}/${hub.prefix} interface=${q(ROUTER_IFACE)} comment="ISP portal tunnel"`,
      `# Let the portal server reach the API, CoA and ping through the tunnel (and nothing else from it)`,
      `/ip firewall filter remove [find comment="ISP portal tunnel"]`,
      `/ip firewall filter add chain=input in-interface=${q(ROUTER_IFACE)} src-address=${serverIp} action=accept comment="ISP portal tunnel"`,
      `:do { /ip firewall filter move [find comment="ISP portal tunnel"] destination=0 } on-error={}`,
    ];

    let apiLines: string[] = [];
    if (r.apiUsername === API_USER && r.apiPasswordEnc) {
      const pw = decrypt(r.apiPasswordEnc);
      apiLines = [
        `# --- API login the portal uses (live users, traffic, disconnects); only works from the server's tunnel address ---`,
        `:do { /user group add name=${API_USER} policy=read,write,api,test,!ftp,!ssh,!telnet,!winbox,!web,!reboot,!policy,!sensitive,!sniff,!password } on-error={}`,
        `:do { /user add name=${API_USER} group=${API_USER} password=${q(pw)} address=${serverIp}/32 } on-error={ /user set [find name=${API_USER}] group=${API_USER} password=${q(pw)} address=${serverIp}/32 }`,
        `/ip service set api disabled=no`,
      ];
    }

    const radius = [
      `# --- Send PPPoE and hotspot logins to the portal through the tunnel ---`,
      `/radius remove [find comment="ISP portal"]`,
      `/radius add address=${serverIp} secret=${q(r.nas?.secret ?? '')} service=ppp,hotspot src-address=${r.wgTunnelIp} timeout=3s comment="ISP portal"`,
      `/radius incoming set accept=yes port=${r.coaPort}`,
      `/ppp aaa set use-radius=yes accounting=yes interim-update=5m`,
      `:do { /ip hotspot profile set [find] use-radius=yes radius-accounting=yes radius-interim-update=5m } on-error={}`,
    ];

    const head = [
      `# ISP portal: ${r.name}${r.location ? ` (${r.location})` : ''}. RouterOS 7.1 or newer.`,
      `# Contains this router's private key${p === 'tunnel' ? '' : ' and RADIUS secret'}. Treat it like a password.`,
      `# Tunnel address ${r.wgTunnelIp}, portal server ${serverIp} via ${hub.endpoint}:${hub.port}`,
    ];
    const body =
      p === 'tunnel' ? [...tunnel, ...apiLines, `# Then check: /ping ${serverIp} count=3`] :
      p === 'radius' ? radius :
      [...tunnel, ...apiLines, ...radius, `# Then check: /ping ${serverIp} count=3`];
    await this.audit.log({ actor, action: 'router.wireguard_script_viewed', entityType: 'router', entityId: id, meta: { phase: p }, ip });
    return { phase: p, script: [...head, ...body].join('\n') };
  }
}

// ───────────────────────── Controllers ─────────────────────────

@Controller('wireguard')
export class WireGuardController {
  constructor(private readonly wg: WireGuardService) {}

  @Get()
  @RequirePermissions('network.read')
  hub() {
    return this.wg.hub();
  }

  @Put()
  @RequirePermissions('network.write')
  save(@CurrentUser() u: AuthUser, @Body() dto: WireGuardHubInput, @Req() req: Request) {
    return this.wg.saveHub(u, dto, req.ip ?? null);
  }

  @Get('server-config')
  @RequirePermissions('network.write')
  serverConfig(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.wg.serverConfigFor(u, req.ip ?? null);
  }
}

@Controller('routers/:id/wireguard')
export class RouterWireGuardController {
  constructor(private readonly wg: WireGuardService) {}

  @Post()
  @HttpCode(200)
  @RequirePermissions('network.write')
  enable(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.wg.enable(u, id, req.ip ?? null);
  }

  @Post('check')
  @HttpCode(200)
  @RequirePermissions('network.read')
  check(@Param('id') id: string) {
    return this.wg.checkTunnel(id);
  }

  @Post('switch')
  @HttpCode(200)
  @RequirePermissions('network.write')
  switch(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.wg.switchToTunnel(u, id, req.ip ?? null);
  }

  @Delete()
  @RequirePermissions('network.write')
  disable(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.wg.disable(u, id, req.ip ?? null);
  }

  @Get('script')
  @RequirePermissions('network.write')
  script(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    const phase = req.query.phase;
    const p = phase === 'full' || phase === 'tunnel' || phase === 'radius' ? phase : undefined;
    return this.wg.script(u, id, p, req.ip ?? null);
  }
}
