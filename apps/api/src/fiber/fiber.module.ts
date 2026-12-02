/**
 * Fibre network map: POPs, OLTs, poles, closures, splitters and distribution boxes on a map,
 * the cables between them, and which splitter port each customer hangs from — so a broken
 * splitter or PON shows exactly which customers are affected.
 */
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import { FIBER_KINDS, FIBER_RATIOS, haversineM, type FiberSearchCustomer, type FiberKind, type FiberMap, type FiberNodeDetail, type FiberNodeDto, type FiberLinkDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';

type NodeRow = Prisma.FiberNodeGetPayload<object>;
type LinkRow = Prisma.FiberLinkGetPayload<object>;

const nodeDto = (n: NodeRow): FiberNodeDto => ({
  id: n.id,
  kind: n.kind as FiberKind,
  name: n.name,
  lat: n.lat,
  lng: n.lng,
  parentId: n.parentId,
  parentPort: n.parentPort,
  oltId: n.oltId,
  ponPort: n.ponPort,
  ratio: n.ratio,
  note: n.note,
});
const linkDto = (l: LinkRow): FiberLinkDto => ({ id: l.id, fromId: l.fromId, toId: l.toId, cores: l.cores, path: (l.path as [number, number][] | null) ?? [], lengthM: l.lengthM, label: l.label });

@Injectable()
export class FiberService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async map(): Promise<FiberMap> {
    const [nodes, links, customers, olts] = await Promise.all([
      this.prisma.fiberNode.findMany({ orderBy: { createdAt: 'asc' } }),
      this.prisma.fiberLink.findMany(),
      this.prisma.customer.findMany({
        where: { lat: { not: null }, lng: { not: null } },
        select: { id: true, code: true, fullName: true, pppoeUsername: true, phone: true, lat: true, lng: true, status: true, fiberNodeId: true, fiberPort: true, address: true },
        take: 50_000,
      }),
      this.prisma.olt.findMany({ select: { id: true, name: true, status: true } }),
    ]);
    return {
      nodes: nodes.map(nodeDto),
      links: links.map(linkDto),
      customers: customers.map((c) => ({ id: c.id, code: c.code, name: c.fullName, username: c.pppoeUsername, phone: c.phone, lat: c.lat!, lng: c.lng!, status: c.status, nodeId: c.fiberNodeId, port: c.fiberPort, address: c.address })),
      olts: olts.map((o) => ({ id: o.id, name: o.name, status: o.status })),
    };
  }

  private validNode(d: Partial<NodeInput>) {
    if (d.kind !== undefined && !FIBER_KINDS.includes(d.kind)) throw new BadRequestException('Unknown node type');
    if (d.ratio !== undefined && d.ratio !== null && !FIBER_RATIOS.includes(d.ratio)) throw new BadRequestException(`Ports: ${FIBER_RATIOS.join(', ')}`);
    if (d.ponPort && !/^\d{1,2}\/\d{1,2}\/\d{1,3}$/.test(d.ponPort)) throw new BadRequestException('PON port like 0/1/3');
  }

  /** Port numbers used on a splitter/box by child nodes and customers. */
  private async usedPorts(nodeId: string, except?: { nodeId?: string; customerId?: string }) {
    const [kids, custs] = await Promise.all([
      this.prisma.fiberNode.findMany({ where: { parentId: nodeId, parentPort: { not: null }, ...(except?.nodeId ? { id: { not: except.nodeId } } : {}) }, select: { parentPort: true } }),
      this.prisma.customer.findMany({ where: { fiberNodeId: nodeId, fiberPort: { not: null }, ...(except?.customerId ? { id: { not: except.customerId } } : {}) }, select: { fiberPort: true } }),
    ]);
    return new Set([...kids.map((k) => k.parentPort!), ...custs.map((c) => c.fiberPort!)]);
  }

  private async checkPort(parentId: string, port: number | null | undefined, except: { nodeId?: string; customerId?: string }) {
    const parent = await this.prisma.fiberNode.findUnique({ where: { id: parentId } });
    if (!parent) throw new BadRequestException('The upstream node no longer exists');
    if (port === null || port === undefined) return;
    if (!parent.ratio) throw new BadRequestException(`${parent.name} has no output ports set`);
    if (port < 1 || port > parent.ratio) throw new BadRequestException(`${parent.name} has ports 1 to ${parent.ratio}`);
    if ((await this.usedPorts(parentId, except)).has(port)) throw new BadRequestException(`Port ${port} on ${parent.name} is already used`);
  }

  async addNode(actor: AuthUser, d: NodeInput, ip: string | null) {
    this.validNode(d);
    if (d.parentId) await this.checkPort(d.parentId, d.parentPort, {});
    if (d.oltId && !(await this.prisma.olt.findUnique({ where: { id: d.oltId } }))) throw new BadRequestException('That OLT does not exist');
    const n = await this.prisma.fiberNode.create({ data: { kind: d.kind, name: d.name.trim(), lat: d.lat, lng: d.lng, parentId: d.parentId ?? null, parentPort: d.parentPort ?? null, oltId: d.oltId ?? null, ponPort: d.ponPort ?? null, ratio: d.ratio ?? null, note: d.note ?? null } });
    // A cable from the upstream node, so the map shows the connection straight away
    if (d.parentId && d.withLink !== false) await this.prisma.fiberLink.create({ data: { fromId: d.parentId, toId: n.id, cores: d.kind === 'FDB' || d.kind === 'SPLITTER' ? 2 : 12, lengthM: await this.straight(d.parentId, n) } });
    await this.audit.log({ actor, action: 'fiber.node.add', entityType: 'fiber_node', entityId: n.id, meta: { kind: n.kind, name: n.name }, ip });
    return nodeDto(n);
  }

  private async straight(fromId: string, to: { lat: number; lng: number }) {
    const f = await this.prisma.fiberNode.findUnique({ where: { id: fromId } });
    return f ? Math.round(haversineM([f.lat, f.lng], [to.lat, to.lng])) : null;
  }

  async updateNode(actor: AuthUser, id: string, d: Partial<NodeInput>, ip: string | null) {
    const cur = await this.prisma.fiberNode.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Node not found');
    this.validNode(d);
    const parentId = d.parentId === undefined ? cur.parentId : d.parentId;
    const parentPort = d.parentPort === undefined ? cur.parentPort : d.parentPort;
    if (parentId) {
      // No loops: the new parent must not be this node or one of its descendants
      for (let at: string | null = parentId, hops = 0; at; hops++) {
        if (at === id || hops > 500) throw new BadRequestException('That would make a loop in the network');
        at = (await this.prisma.fiberNode.findUnique({ where: { id: at }, select: { parentId: true } }))?.parentId ?? null;
      }
      if (parentId !== cur.parentId || parentPort !== cur.parentPort) await this.checkPort(parentId, parentPort, { nodeId: id });
    }
    if (d.ratio !== undefined && d.ratio !== null) {
      const used = [...(await this.usedPorts(id))];
      if (used.some((p) => p > d.ratio!)) throw new BadRequestException(`Ports above ${d.ratio} are in use`);
    }
    const n = await this.prisma.fiberNode.update({
      where: { id },
      data: {
        ...(d.kind !== undefined ? { kind: d.kind } : {}),
        ...(d.name !== undefined ? { name: d.name.trim() } : {}),
        ...(d.lat !== undefined ? { lat: d.lat } : {}),
        ...(d.lng !== undefined ? { lng: d.lng } : {}),
        parentId,
        parentPort: parentId ? parentPort : null,
        ...(d.oltId !== undefined ? { oltId: d.oltId } : {}),
        ...(d.ponPort !== undefined ? { ponPort: d.ponPort } : {}),
        ...(d.ratio !== undefined ? { ratio: d.ratio } : {}),
        ...(d.note !== undefined ? { note: d.note } : {}),
      },
    });
    await this.audit.log({ actor, action: 'fiber.node.update', entityType: 'fiber_node', entityId: id, meta: { ...d } as Record<string, unknown>, ip });
    return nodeDto(n);
  }

  async removeNode(actor: AuthUser, id: string, ip: string | null) {
    const n = await this.prisma.fiberNode.findUnique({ where: { id } });
    if (!n) throw new NotFoundException('Node not found');
    const custs = await this.prisma.customer.count({ where: { fiberNodeId: id } });
    if (custs) throw new BadRequestException(`${custs} customers are connected to ${n.name}; move them first`);
    await this.prisma.$transaction([
      this.prisma.fiberNode.updateMany({ where: { parentId: id }, data: { parentId: n.parentId, parentPort: null } }),
      this.prisma.fiberNode.delete({ where: { id } }),
    ]);
    await this.audit.log({ actor, action: 'fiber.node.remove', entityType: 'fiber_node', entityId: id, meta: { name: n.name }, ip });
  }

  async addLink(actor: AuthUser, d: LinkInput, ip: string | null) {
    if (d.fromId === d.toId) throw new BadRequestException('A cable needs two different ends');
    const [a, b] = await Promise.all([this.prisma.fiberNode.findUnique({ where: { id: d.fromId } }), this.prisma.fiberNode.findUnique({ where: { id: d.toId } })]);
    if (!a || !b) throw new BadRequestException('Both ends must be nodes on the map');
    const path = (d.path ?? []).filter((p) => Array.isArray(p) && p.length === 2);
    const pts: [number, number][] = [[a.lat, a.lng], ...path, [b.lat, b.lng]];
    const len = d.lengthM ?? Math.round(pts.slice(1).reduce((s, p, i) => s + haversineM(pts[i], p), 0));
    const l = await this.prisma.fiberLink.create({ data: { fromId: d.fromId, toId: d.toId, cores: d.cores ?? 12, path: path as Prisma.InputJsonValue, lengthM: len, label: d.label ?? null } });
    await this.audit.log({ actor, action: 'fiber.link.add', entityType: 'fiber_link', entityId: l.id, meta: { from: a.name, to: b.name, cores: l.cores }, ip });
    return linkDto(l);
  }

  async updateLink(actor: AuthUser, id: string, d: Partial<LinkInput>, ip: string | null) {
    if (!(await this.prisma.fiberLink.findUnique({ where: { id } }))) throw new NotFoundException('Cable not found');
    const l = await this.prisma.fiberLink.update({ where: { id }, data: { ...(d.cores !== undefined ? { cores: d.cores } : {}), ...(d.label !== undefined ? { label: d.label } : {}), ...(d.lengthM !== undefined ? { lengthM: d.lengthM } : {}), ...(d.path !== undefined ? { path: d.path as Prisma.InputJsonValue } : {}) } });
    await this.audit.log({ actor, action: 'fiber.link.update', entityType: 'fiber_link', entityId: id, meta: { cores: d.cores, label: d.label }, ip });
    return linkDto(l);
  }

  async removeLink(actor: AuthUser, id: string, ip: string | null) {
    if (!(await this.prisma.fiberLink.findUnique({ where: { id } }))) throw new NotFoundException('Cable not found');
    await this.prisma.fiberLink.delete({ where: { id } });
    await this.audit.log({ actor, action: 'fiber.link.remove', entityType: 'fiber_link', entityId: id, ip });
  }

  /** Puts a customer on the map and/or on a splitter port. */
  async placeCustomer(actor: AuthUser, id: string, d: CustomerPlaceInput, ip: string | null) {
    const c = await this.prisma.customer.findUnique({ where: { id }, select: { id: true, code: true, fiberNodeId: true, fiberPort: true } });
    if (!c) throw new NotFoundException('Customer not found');
    const nodeId = d.nodeId === undefined ? c.fiberNodeId : d.nodeId;
    const port = d.port === undefined ? c.fiberPort : d.port;
    if (nodeId && (nodeId !== c.fiberNodeId || port !== c.fiberPort)) await this.checkPort(nodeId, port, { customerId: id });
    await this.prisma.customer.update({ where: { id }, data: { ...(d.lat !== undefined ? { lat: d.lat } : {}), ...(d.lng !== undefined ? { lng: d.lng } : {}), fiberNodeId: nodeId, fiberPort: nodeId ? port : null } });
    await this.audit.log({ actor, action: 'fiber.customer.place', entityType: 'customer', entityId: id, meta: { code: c.code, ...d }, ip });
    return { ok: true };
  }

  /** Everything below a node (the subtree), and the customers who would lose service if it failed. */
  async detail(id: string): Promise<FiberNodeDetail> {
    const node = await this.prisma.fiberNode.findUnique({ where: { id } });
    if (!node) throw new NotFoundException('Node not found');
    const all = await this.prisma.fiberNode.findMany();
    const byParent = new Map<string, NodeRow[]>();
    for (const n of all) if (n.parentId) byParent.set(n.parentId, [...(byParent.get(n.parentId) ?? []), n]);
    const sub: NodeRow[] = [];
    const queue = [node];
    while (queue.length) {
      const n = queue.shift()!;
      sub.push(n);
      queue.push(...(byParent.get(n.id) ?? []));
    }
    const ids = sub.map((n) => n.id);
    // Through the OLT too: ONTs registered on this OLT (or this PON port)
    const oltWhere: Prisma.OltOntWhereInput[] = sub
      .filter((n) => n.oltId)
      .map((n) => {
        const pon = n.ponPort?.split('/').map(Number);
        return { oltId: n.oltId!, customerId: { not: null }, ...(pon ? { frame: pon[0], slot: pon[1], port: pon[2] } : {}) };
      });
    const viaOlt = oltWhere.length ? (await this.prisma.oltOnt.findMany({ where: { OR: oltWhere }, select: { customerId: true } })).map((o) => o.customerId!) : [];
    const affected = await this.prisma.customer.findMany({
      where: { OR: [{ fiberNodeId: { in: ids } }, ...(viaOlt.length ? [{ id: { in: viaOlt } }] : [])] },
      select: { id: true, code: true, fullName: true, phone: true, status: true, fiberNodeId: true, fiberPort: true },
      orderBy: { fullName: 'asc' },
    });
    const upstream: FiberNodeDto[] = [];
    for (let at = node.parentId, hops = 0; at && hops < 50; hops++) {
      const p = all.find((n) => n.id === at);
      if (!p) break;
      upstream.push(nodeDto(p));
      at = p.parentId;
    }
    const kids = byParent.get(id) ?? [];
    const custHere = affected.filter((c) => c.fiberNodeId === id);
    const ports = node.ratio
      ? Array.from({ length: node.ratio }, (_, i) => {
          const port = i + 1;
          const k = kids.find((x) => x.parentPort === port);
          const c = custHere.find((x) => x.fiberPort === port);
          return { port, node: k ? { id: k.id, name: k.name, kind: k.kind as FiberKind } : null, customer: c ? { id: c.id, name: c.fullName, code: c.code } : null };
        })
      : [];
    const olt = node.oltId ? await this.prisma.olt.findUnique({ where: { id: node.oltId }, select: { name: true } }) : null;
    return {
      node: nodeDto(node),
      oltName: olt?.name ?? null,
      upstream,
      children: kids.map(nodeDto),
      ports,
      downstreamNodes: sub.length - 1,
      affected: affected.map((c) => ({ id: c.id, code: c.code, name: c.fullName, phone: c.phone, status: c.status, nodeId: c.fiberNodeId, port: c.fiberPort })),
    };
  }

  async search(q: string) {
    const term = q.trim();
    if (term.length < 2) return { customers: [], nodes: [] };
    const [customers, nodes] = await Promise.all([
      this.prisma.customer.findMany({
        where: { OR: [{ pppoeUsername: { startsWith: term } }, { pppoeUsername: { contains: term } }, { fullName: { contains: term } }, { code: { contains: term } }, { phone: { contains: term } }] },
        select: { id: true, code: true, fullName: true, pppoeUsername: true, phone: true, status: true, lat: true, lng: true, address: true, fiberNodeId: true, fiberPort: true },
        orderBy: { pppoeUsername: 'asc' },
        take: 15,
      }),
      this.prisma.fiberNode.findMany({ where: { name: { contains: term } }, take: 10 }),
    ]);
    const exact = term.toLowerCase();
    customers.sort((a, b) => Number(b.pppoeUsername.toLowerCase() === exact) - Number(a.pppoeUsername.toLowerCase() === exact));
    return {
      customers: customers.map((c): FiberSearchCustomer => ({ id: c.id, code: c.code, name: c.fullName, username: c.pppoeUsername, phone: c.phone, status: c.status, lat: c.lat, lng: c.lng, address: c.address, nodeId: c.fiberNodeId, port: c.fiberPort })),
      nodes: nodes.map(nodeDto),
    };
  }

  /** Customers not on the map yet (to place them one by one). */
  async unplaced(q: string | undefined, page: number) {
    const where: Prisma.CustomerWhereInput = { OR: [{ lat: null }, { lng: null }], status: { not: 'TERMINATED' }, ...(q?.trim() ? { AND: [{ OR: [{ pppoeUsername: { contains: q.trim() } }, { fullName: { contains: q.trim() } }, { address: { contains: q.trim() } }] }] } : {}) };
    const [total, rows] = await Promise.all([
      this.prisma.customer.count({ where }),
      this.prisma.customer.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * 50, take: 50, select: { id: true, code: true, fullName: true, pppoeUsername: true, phone: true, status: true, address: true, fiberNodeId: true, fiberPort: true } }),
    ]);
    return { total, items: rows.map((c): FiberSearchCustomer => ({ id: c.id, code: c.code, name: c.fullName, username: c.pppoeUsername, phone: c.phone, status: c.status, lat: null, lng: null, address: c.address, nodeId: c.fiberNodeId, port: c.fiberPort })) };
  }
}

// ───────────────────────── Controller ─────────────────────────

class NodeInput {
  @IsIn(FIBER_KINDS) kind: FiberKind;
  @IsString() @MaxLength(80) name: string;
  @IsNumber() @Min(-90) @Max(90) lat: number;
  @IsNumber() @Min(-180) @Max(180) lng: number;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() parentId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(128) parentPort?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() oltId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(12) ponPort?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() ratio?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(255) note?: string | null;
  /** Draw a cable from the parent automatically (default yes) */
  @IsOptional() withLink?: boolean;
}
class NodePatch {
  @IsOptional() @IsIn(FIBER_KINDS) kind?: FiberKind;
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() parentId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(128) parentPort?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() oltId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(12) ponPort?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() ratio?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(255) note?: string | null;
}
class LinkInput {
  @IsString() fromId: string;
  @IsString() toId: string;
  @IsOptional() @IsInt() @Min(1) @Max(288) cores?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(500) path?: [number, number][];
  @IsOptional() @IsNumber() @Min(0) @Max(200_000) lengthM?: number;
  @IsOptional() @IsString() @MaxLength(80) label?: string;
}
class LinkPatch {
  @IsOptional() @IsInt() @Min(1) @Max(288) cores?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(500) path?: [number, number][];
  @IsOptional() @IsNumber() @Min(0) @Max(200_000) lengthM?: number;
  @IsOptional() @IsString() @MaxLength(80) label?: string;
}
class CustomerPlaceInput {
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(-90) @Max(90) lat?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(-180) @Max(180) lng?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() nodeId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(128) port?: number | null;
}
class UnplacedQuery {
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
}
class SearchQuery {
  @IsString() @MaxLength(80) q: string;
}

const ip = (r: Request) => r.ip ?? null;

@Controller('fiber')
export class FiberController {
  constructor(private readonly s: FiberService) {}

  @Get('map') @RequirePermissions('network.read') map() { return this.s.map(); }
  @Get('search') @RequirePermissions('network.read') search(@Query() q: SearchQuery) { return this.s.search(q.q); }
  @Get('unplaced') @RequirePermissions('network.read') unplaced(@Query() q: UnplacedQuery) { return this.s.unplaced(q.q, q.page); }
  @Get('nodes/:id') @RequirePermissions('network.read') detail(@Param('id') id: string) { return this.s.detail(id); }
  @Post('nodes') @RequirePermissions('network.write') addNode(@CurrentUser() u: AuthUser, @Body() d: NodeInput, @Req() r: Request) { return this.s.addNode(u, d, ip(r)); }
  @Patch('nodes/:id') @RequirePermissions('network.write') updateNode(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: NodePatch, @Req() r: Request) { return this.s.updateNode(u, id, d, ip(r)); }
  @Delete('nodes/:id') @HttpCode(204) @RequirePermissions('network.write') removeNode(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.s.removeNode(u, id, ip(r)); }
  @Post('links') @RequirePermissions('network.write') addLink(@CurrentUser() u: AuthUser, @Body() d: LinkInput, @Req() r: Request) { return this.s.addLink(u, d, ip(r)); }
  @Patch('links/:id') @RequirePermissions('network.write') updateLink(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: LinkPatch, @Req() r: Request) { return this.s.updateLink(u, id, d, ip(r)); }
  @Delete('links/:id') @HttpCode(204) @RequirePermissions('network.write') removeLink(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.s.removeLink(u, id, ip(r)); }
  @Patch('customers/:id') @RequirePermissions('network.write') place(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: CustomerPlaceInput, @Req() r: Request) { return this.s.placeCustomer(u, id, d, ip(r)); }
}

@Module({ controllers: [FiberController], providers: [FiberService], exports: [FiberService] })
export class FiberModule {}
