/**
 * The technician field app: my jobs (tickets and new connections), steps with GPS,
 * photos and the customer's signature, the house location for the fibre map, and ONT scanning.
 * Technicians act only on jobs given to them (supervisors with jobs.assign on any).
 */
import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Injectable, NotFoundException, Param, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Request, Response } from 'express';
import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizeOntSerial, type FieldFile, type FieldJob, type FieldJobs, type OntLookup } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { InstallationsService } from './installations.service';
import { InventoryService } from './inventory.service';
import { TicketsService } from './tickets.service';

/** Read when used, so UPLOAD_DIR from .env (loaded at startup) is honoured. */
const uploadDir = () => resolve(process.env.UPLOAD_DIR || join(process.cwd(), 'uploads'), 'job-files');
const MAX_BYTES = 8 * 1024 * 1024;
type Upload = { originalname: string; mimetype: string; buffer: Buffer; size: number };
type Kind = 'ticket' | 'install';

/** Only real JPEG/PNG/WebP images: checked by their first bytes, not the name. */
function imageType(b: Buffer): { mime: string; ext: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

@Injectable()
export class FieldService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tickets: TicketsService,
    private readonly installs: InstallationsService,
    private readonly inventory: InventoryService,
    private readonly audit: AuditService,
  ) {}

  private boss(actor: AuthUser) {
    return actor.permissions?.includes('jobs.assign') ?? false;
  }

  private async job(actor: AuthUser, kind: Kind, id: string, mustBeMine = true) {
    if (kind === 'ticket') {
      const t = await this.prisma.ticket.findUnique({ where: { id }, include: { customer: { select: { id: true, fullName: true, phone: true, address: true, lat: true, lng: true, pppoeUsername: true } } } });
      if (!t) throw new NotFoundException('Job not found');
      if (mustBeMine && t.assignedToId !== actor.id && !this.boss(actor)) throw new ForbiddenException('This job is not yours');
      return { kind, id, customerId: t.customerId, installationId: null as string | null, t, i: null };
    }
    const i = await this.prisma.installation.findUnique({ where: { id } });
    if (!i) throw new NotFoundException('Job not found');
    if (mustBeMine && i.assignedToId !== actor.id && !this.boss(actor)) throw new ForbiddenException('This job is not yours');
    return { kind, id, customerId: i.customerId, installationId: i.id, t: null, i };
  }

  async jobs(actor: AuthUser): Promise<FieldJobs> {
    const mine = await this.tickets.myJobs(actor);
    const ids = [...mine.offered, ...mine.active, ...mine.pool.slice(0, 30)].map((t) => t.id);
    const rows = await this.prisma.ticket.findMany({ where: { id: { in: ids } }, select: { id: true, site: true, scheduledFor: true, customer: { select: { id: true, fullName: true, phone: true, address: true, lat: true, lng: true, pppoeUsername: true } } } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const files = await this.prisma.jobFile.groupBy({ by: ['ticketId'], where: { ticketId: { in: ids } }, _count: { _all: true } });
    const fileCount = new Map(files.map((f) => [f.ticketId, f._count._all]));
    const toJob = (t: (typeof mine.active)[number], group: FieldJob['group']): FieldJob => {
      const r = byId.get(t.id);
      return {
        kind: 'ticket',
        id: t.id,
        group,
        number: t.number,
        title: t.subject,
        category: t.category,
        priority: t.priority,
        workStatus: t.workStatus,
        customerId: r?.customer?.id ?? null,
        customerName: r?.customer?.fullName ?? null,
        username: r?.customer?.pppoeUsername ?? null,
        phone: r?.customer?.phone ?? null,
        address: r?.site ?? r?.customer?.address ?? null,
        lat: r?.customer?.lat ?? null,
        lng: r?.customer?.lng ?? null,
        scheduledFor: r?.scheduledFor?.toISOString() ?? null,
        files: fileCount.get(t.id) ?? 0,
      };
    };
    const installs = await this.prisma.installation.findMany({
      where: { assignedToId: actor.id, status: { in: ['REQUESTED', 'SURVEYED', 'SCHEDULED', 'INSTALLED'] } },
      orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'asc' }],
      take: 100,
    });
    const ifiles = await this.prisma.jobFile.groupBy({ by: ['installationId'], where: { installationId: { in: installs.map((i) => i.id) } }, _count: { _all: true } });
    const icount = new Map(ifiles.map((f) => [f.installationId, f._count._all]));
    return {
      jobs: [
        ...mine.active.map((t) => toJob(t, 'active')),
        ...installs.map(
          (i): FieldJob => ({
            kind: 'install',
            id: i.id,
            group: 'active',
            number: i.number,
            title: 'New connection',
            category: 'INSTALLATION',
            priority: 'NORMAL',
            workStatus: i.status,
            customerId: i.customerId,
            customerName: i.name,
            username: null,
            phone: i.phone,
            address: [i.address, i.location].filter(Boolean).join(', '),
            lat: i.lat,
            lng: i.lng,
            scheduledFor: i.scheduledAt?.toISOString() ?? null,
            files: icount.get(i.id) ?? 0,
          }),
        ),
        ...mine.offered.map((t) => toJob(t, 'offered')),
        ...mine.pool.slice(0, 30).map((t) => toJob(t, 'pool')),
      ],
      doneLast30: mine.done.length,
    };
  }

  /** A ticket step from the field, with where the technician was. */
  async ticketStep(actor: AuthUser, id: string, action: 'accept' | 'decline' | 'start' | 'complete' | 'note', d: { remark?: string; lat?: number; lng?: number }, ip: string | null) {
    const remark = d.remark?.trim() || null;
    const r = await this.tickets[action](actor, id, remark, ip);
    if (d.lat !== undefined && d.lng !== undefined) {
      const last = await this.prisma.ticketWorkLog.findFirst({ where: { ticketId: id, staffId: actor.id }, orderBy: { at: 'desc' } });
      if (last) await this.prisma.ticketWorkLog.update({ where: { id: last.id }, data: { lat: d.lat, lng: d.lng } });
    }
    return r;
  }

  async installStep(actor: AuthUser, id: string, d: { status: 'SURVEYED' | 'SCHEDULED' | 'INSTALLED'; note?: string; lat?: number; lng?: number }, ip: string | null) {
    const j = await this.job(actor, 'install', id);
    const note = d.note?.trim() ? `${j.i!.notes ? `${j.i!.notes}\n` : ''}[${new Date().toISOString().slice(0, 16).replace('T', ' ')}] ${d.note.trim()}` : undefined;
    const r = await this.installs.update(actor, id, { status: d.status, ...(note ? { notes: note } : {}), ...(d.status === 'SCHEDULED' && !j.i!.scheduledAt ? { scheduledAt: new Date().toISOString() } : {}) }, ip);
    if (d.lat !== undefined && d.lng !== undefined && j.i!.lat === null) await this.prisma.installation.update({ where: { id }, data: { lat: d.lat, lng: d.lng } });
    return r;
  }

  /** Saves where the house is (for the fibre map and the next visit). */
  async setLocation(actor: AuthUser, kind: Kind, id: string, d: { lat: number; lng: number }, ip: string | null) {
    const j = await this.job(actor, kind, id);
    if (j.installationId) await this.prisma.installation.update({ where: { id: j.installationId }, data: { lat: d.lat, lng: d.lng } });
    if (j.customerId) await this.prisma.customer.update({ where: { id: j.customerId }, data: { lat: d.lat, lng: d.lng } });
    if (!j.customerId && !j.installationId) throw new BadRequestException('This job has no customer to place');
    await this.audit.log({ actor, action: 'field.location', entityType: kind === 'ticket' ? 'ticket' : 'installation', entityId: id, meta: { lat: d.lat, lng: d.lng }, ip });
    return { ok: true };
  }

  async addFile(actor: AuthUser, kind: Kind, id: string, file: Upload | undefined, d: { kind: 'PHOTO' | 'SIGNATURE'; caption?: string; lat?: number; lng?: number }, ip: string | null): Promise<FieldFile> {
    await this.job(actor, kind, id);
    if (!file?.buffer?.length) throw new BadRequestException('Attach a photo');
    if (file.size > MAX_BYTES) throw new BadRequestException('The photo is larger than 8 MB');
    const t = imageType(file.buffer);
    if (!t) throw new BadRequestException('Only JPEG, PNG or WebP images');
    if ((await this.prisma.jobFile.count({ where: kind === 'ticket' ? { ticketId: id } : { installationId: id } })) >= 30) throw new BadRequestException('A job can have at most 30 files');
    mkdirSync(uploadDir(), { recursive: true });
    const row = await this.prisma.jobFile.create({
      data: { ticketId: kind === 'ticket' ? id : null, installationId: kind === 'install' ? id : null, kind: d.kind, caption: d.caption?.trim().slice(0, 120) || null, fileName: 'pending', mime: t.mime, size: file.size, lat: d.lat ?? null, lng: d.lng ?? null, staffId: actor.id },
    });
    const name = `${row.id}.${t.ext}`;
    writeFileSync(join(uploadDir(), name), file.buffer, { mode: 0o640 });
    await this.prisma.jobFile.update({ where: { id: row.id }, data: { fileName: name } });
    await this.audit.log({ actor, action: `field.${d.kind.toLowerCase()}`, entityType: kind === 'ticket' ? 'ticket' : 'installation', entityId: id, meta: { file: row.id, size: file.size }, ip });
    return this.fileDto(row);
  }

  private fileDto(f: { id: string; kind: string; caption: string | null; mime: string; size: number; lat: number | null; lng: number | null; staffId: string | null; createdAt: Date }): FieldFile {
    return { id: f.id, kind: f.kind as FieldFile['kind'], caption: f.caption, mime: f.mime, size: f.size, lat: f.lat, lng: f.lng, staffId: f.staffId, createdAt: f.createdAt.toISOString(), url: `/api/field/files/${f.id}` };
  }

  async files(actor: AuthUser, kind: Kind, id: string): Promise<FieldFile[]> {
    await this.job(actor, kind, id, false);
    const rows = await this.prisma.jobFile.findMany({ where: kind === 'ticket' ? { ticketId: id } : { installationId: id }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => this.fileDto(r));
  }

  async sendFile(id: string, res: Response) {
    const f = await this.prisma.jobFile.findUnique({ where: { id } });
    const path = f ? join(uploadDir(), f.fileName) : null;
    if (!f || !path || !existsSync(path) || !path.startsWith(uploadDir())) throw new NotFoundException('File not found');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    createReadStream(path).pipe(res);
  }

  /** What a scanned serial is: in our stock? already given out? seen in GenieACS? */
  async lookupOnt(raw: string): Promise<OntLookup> {
    const serial = raw.trim().toUpperCase();
    if (!/^[A-Z0-9-]{6,32}$/.test(serial)) throw new BadRequestException('That does not look like an ONT serial');
    const hex = normalizeOntSerial(serial);
    const stock = await this.prisma.inventorySerial.findFirst({ where: { OR: [{ serial }, ...(hex ? [{ serial: hex }] : [])] }, include: { item: { select: { id: true, name: true } } } });
    const devices = await this.prisma.device.findMany({ where: { missingSince: null }, select: { id: true, serialNumber: true, productClass: true, lastInformAt: true, rxPowerDbm: true, customerId: true }, take: 50_000 });
    const dev = devices.find((d) => d.serialNumber.toUpperCase() === serial || (hex && normalizeOntSerial(d.serialNumber) === hex));
    return {
      serial,
      stock: stock ? { id: stock.id, serial: stock.serial, item: stock.item.name, itemId: stock.item.id, status: stock.status, customerId: stock.customerId } : null,
      device: dev ? { id: dev.id, model: dev.productClass, lastInformAt: dev.lastInformAt?.toISOString() ?? null, rxPowerDbm: dev.rxPowerDbm, customerId: dev.customerId } : null,
    };
  }

  /** Gives the scanned ONT to this job's customer: out of stock, and linked in the ACS list if GenieACS has seen it. */
  async assignOnt(actor: AuthUser, kind: Kind, id: string, raw: string, ip: string | null) {
    const j = await this.job(actor, kind, id);
    if (!j.customerId && !j.installationId) throw new BadRequestException('This job has no customer');
    const found = await this.lookupOnt(raw);
    const out: string[] = [];
    if (found.stock) {
      if (found.stock.status !== 'IN_STOCK') throw new BadRequestException(`Serial ${found.stock.serial} is ${found.stock.status.toLowerCase().replace('_', ' ')}`);
      await this.inventory.issue(actor, { itemId: found.stock.itemId, serial: found.stock.serial, customerId: j.customerId ?? undefined, installationId: j.installationId ?? undefined, note: `Field app (${kind} ${id})` }, ip);
      out.push(`${found.stock.item} ${found.stock.serial} issued from stock`);
    }
    if (found.device && j.customerId) {
      if (found.device.customerId && found.device.customerId !== j.customerId) throw new BadRequestException('GenieACS shows this ONT on another customer');
      const other = await this.prisma.device.findFirst({ where: { customerId: j.customerId, id: { not: found.device.id } } });
      if (other) await this.prisma.device.update({ where: { id: other.id }, data: { customerId: null } });
      await this.prisma.device.update({ where: { id: found.device.id }, data: { customerId: j.customerId } });
      out.push('linked to the customer in ONT devices');
    }
    if (!out.length) throw new BadRequestException('This serial is not in stock and GenieACS has not seen it yet');
    await this.audit.log({ actor, action: 'field.ont', entityType: kind === 'ticket' ? 'ticket' : 'installation', entityId: id, meta: { serial: found.serial, result: out }, ip });
    return { serial: found.serial, done: out };
  }
}

// ───────────────────────── Controller ─────────────────────────

class StepDto {
  @IsOptional() @IsString() @MaxLength(2000) remark?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
}
class InstallStepDto {
  @IsIn(['SURVEYED', 'SCHEDULED', 'INSTALLED']) status: 'SURVEYED' | 'SCHEDULED' | 'INSTALLED';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
}
class LocationDto {
  @IsNumber() @Min(-90) @Max(90) lat: number;
  @IsNumber() @Min(-180) @Max(180) lng: number;
}
class FileDto {
  @IsIn(['PHOTO', 'SIGNATURE']) kind: 'PHOTO' | 'SIGNATURE';
  @IsOptional() @IsString() @MaxLength(120) caption?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) lng?: number;
}
class OntDto {
  @IsString() @MaxLength(40) serial: string;
}
const KIND = (k: string): Kind => {
  if (k !== 'ticket' && k !== 'install') throw new NotFoundException();
  return k;
};
const ACTIONS = ['accept', 'decline', 'start', 'complete', 'note'] as const;
const ip = (r: Request) => r.ip ?? null;

@Controller('field')
@RequirePermissions('tickets.read')
export class FieldController {
  constructor(private readonly s: FieldService) {}

  @Get('jobs') jobs(@CurrentUser() u: AuthUser) { return this.s.jobs(u); }
  @Post('tickets/:id/:action') @HttpCode(200)
  step(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('action') action: string, @Body() d: StepDto, @Req() r: Request) {
    if (!ACTIONS.includes(action as (typeof ACTIONS)[number])) throw new NotFoundException();
    return this.s.ticketStep(u, id, action as (typeof ACTIONS)[number], d, ip(r));
  }
  @Post('installs/:id/status') @HttpCode(200) installStep(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: InstallStepDto, @Req() r: Request) { return this.s.installStep(u, id, d, ip(r)); }
  @Post(':kind/:id/location') @HttpCode(200) location(@CurrentUser() u: AuthUser, @Param('kind') k: string, @Param('id') id: string, @Body() d: LocationDto, @Req() r: Request) { return this.s.setLocation(u, KIND(k), id, d, ip(r)); }
  @Get(':kind/:id/files') files(@CurrentUser() u: AuthUser, @Param('kind') k: string, @Param('id') id: string) { return this.s.files(u, KIND(k), id); }
  @Post(':kind/:id/files')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES, files: 1 } }))
  addFile(@CurrentUser() u: AuthUser, @Param('kind') k: string, @Param('id') id: string, @UploadedFile() file: Upload | undefined, @Body() d: FileDto, @Req() r: Request) {
    return this.s.addFile(u, KIND(k), id, file, d, ip(r));
  }
  @Get('files/:id') file(@Param('id') id: string, @Res() res: Response) { return this.s.sendFile(id, res); }
  @Get('ont') lookup(@Query() q: OntDto) { return this.s.lookupOnt(q.serial); }
  @Post(':kind/:id/ont') @HttpCode(200) ont(@CurrentUser() u: AuthUser, @Param('kind') k: string, @Param('id') id: string, @Body() d: OntDto, @Req() r: Request) { return this.s.assignOnt(u, KIND(k), id, d.serial, ip(r)); }
}
