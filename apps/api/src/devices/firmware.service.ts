import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { FirmwareCampaign } from '@prisma/client';
import type { CampaignDto, FirmwareFile } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { AcsError } from '../lib/genieacs/client';
import { PrismaService } from '../prisma/prisma.service';
import { AcsService } from './acs.service';
import { DevicesService } from './devices.service';

const QUEUE_TIMEOUT_MS = 3 * 3_600_000;
const FAULT_CHECK_AFTER_MS = 10 * 60_000;

function safeRegex(pattern: string | null | undefined): RegExp | null {
  if (!pattern) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    throw new BadRequestException(`"${pattern}" isn't a valid regular expression`);
  }
}

/** Firmware rollouts: a file from GenieACS sent to matching ONTs a batch at a time, verified by version. */
@Injectable()
export class FirmwareService {
  private readonly logger = new Logger(FirmwareService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly acs: AcsService,
    private readonly devices: DevicesService,
    private readonly audit: AuditService,
  ) {}

  async files(): Promise<FirmwareFile[]> {
    return (await this.acs.acs.listFiles()).map((f) => ({
      id: f._id,
      fileType: f.metadata?.fileType ?? null,
      oui: f.metadata?.oui ?? null,
      productClass: f.metadata?.productClass ?? null,
      version: f.metadata?.version ?? null,
      length: f.length,
      uploadDate: f.uploadDate ?? null,
    }));
  }

  async upload(actor: AuthUser, name: string, data: Buffer, meta: { version: string; oui?: string; productClass?: string }, ip: string | null) {
    if (!/^[\w.\-]{1,120}$/.test(name)) throw new BadRequestException('Use a file name of letters, numbers, dots, dashes or underscores');
    if (!data.length) throw new BadRequestException('The file is empty');
    await this.acs.acs.uploadFile(name, data, { fileType: '1 Firmware Upgrade Image', ...meta });
    await this.audit.log({ actor, action: 'firmware.upload', meta: { name, bytes: data.length, ...meta }, ip });
    return this.files();
  }

  private async toDto(c: FirmwareCampaign): Promise<CampaignDto> {
    const groups = await this.prisma.campaignTarget.groupBy({ by: ['status'], where: { campaignId: c.id }, _count: { _all: true } });
    const counts = { PENDING: 0, QUEUED: 0, SUCCESS: 0, FAILED: 0, SKIPPED: 0 };
    for (const g of groups) counts[g.status] = g._count._all;
    return {
      id: c.id,
      name: c.name,
      fileId: c.fileId,
      targetVersion: c.targetVersion,
      manufacturerPattern: c.manufacturerPattern,
      productClassPattern: c.productClassPattern,
      status: c.status,
      batchSize: c.batchSize,
      createdAt: c.createdAt.toISOString(),
      counts,
    };
  }

  async list(): Promise<CampaignDto[]> {
    const rows = await this.prisma.firmwareCampaign.findMany({ orderBy: { createdAt: 'desc' } });
    return Promise.all(rows.map((c) => this.toDto(c)));
  }

  async targets(id: string) {
    const rows = await this.prisma.campaignTarget.findMany({
      where: { campaignId: id },
      include: { device: { select: { id: true, serialNumber: true, productClass: true, softwareVersion: true } } },
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
      take: 1000,
    });
    return rows.map((t) => ({ id: t.id, status: t.status, attempts: t.attempts, message: t.message, device: t.device, updatedAt: t.updatedAt.toISOString() }));
  }

  /** Creates a draft and fills in the ONTs it would touch, so the admin sees the list before starting. */
  async create(actor: AuthUser, input: { name: string; fileId: string; targetVersion: string; manufacturerPattern: string; productClassPattern?: string | null; batchSize: number }, ip: string | null) {
    const man = safeRegex(input.manufacturerPattern)!;
    const pc = safeRegex(input.productClassPattern);
    if (!(await this.files()).some((f) => f.id === input.fileId)) throw new BadRequestException('That file is not in GenieACS');
    const devices = (await this.prisma.device.findMany({ where: { missingSince: null } })).filter((d) => man.test(d.manufacturer) && (!pc || pc.test(d.productClass)));
    if (!devices.length) throw new BadRequestException('No ONTs match this manufacturer and model');
    const c = await this.prisma.firmwareCampaign.create({
      data: {
        name: input.name.trim(),
        fileId: input.fileId,
        targetVersion: input.targetVersion.trim(),
        manufacturerPattern: input.manufacturerPattern,
        productClassPattern: input.productClassPattern || null,
        batchSize: input.batchSize,
        createdById: actor.id,
        targets: {
          create: devices.map((d) => ({
            deviceId: d.id,
            status: d.softwareVersion === input.targetVersion.trim() ? 'SKIPPED' : 'PENDING',
            message: d.softwareVersion === input.targetVersion.trim() ? 'Already on this version' : null,
          })),
        },
      },
    });
    await this.audit.log({ actor, action: 'firmware.campaign_create', entityType: 'firmware_campaign', entityId: c.id, meta: { name: c.name, devices: devices.length, file: c.fileId }, ip });
    return this.toDto(c);
  }

  async setStatus(actor: AuthUser, id: string, status: 'RUNNING' | 'PAUSED' | 'CANCELLED', ip: string | null) {
    const c = await this.prisma.firmwareCampaign.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Campaign not found');
    if (c.status === 'DONE' || c.status === 'CANCELLED') throw new ConflictException('This campaign has finished');
    const updated = await this.prisma.firmwareCampaign.update({
      where: { id },
      data: { status, ...(status === 'RUNNING' && !c.startedAt ? { startedAt: new Date() } : {}), ...(status === 'CANCELLED' ? { finishedAt: new Date() } : {}) },
    });
    if (status === 'CANCELLED') await this.prisma.campaignTarget.updateMany({ where: { campaignId: id, status: 'PENDING' }, data: { status: 'SKIPPED', message: 'Campaign cancelled' } });
    await this.audit.log({ actor, action: `firmware.campaign_${status.toLowerCase()}`, entityType: 'firmware_campaign', entityId: id, ip });
    if (status === 'RUNNING') await this.tick().catch((e) => this.logger.warn(`Campaign tick failed: ${e}`));
    return this.toDto(updated);
  }

  /** One step of every running campaign: confirm finished upgrades, then fill free slots. */
  async tick() {
    if (!this.acs.enabled) return;
    const running = await this.prisma.firmwareCampaign.findMany({ where: { status: 'RUNNING' } });
    for (const c of running) {
      const queued = await this.prisma.campaignTarget.findMany({ where: { campaignId: c.id, status: 'QUEUED' }, include: { device: true } });
      let inFlight = 0;
      for (const t of queued) {
        const d = (await this.devices.syncOne(t.device.acsId).catch(() => null)) ?? t.device;
        const age = Date.now() - (t.queuedAt?.getTime() ?? 0);
        if (d.softwareVersion === c.targetVersion) {
          await this.prisma.campaignTarget.update({ where: { id: t.id }, data: { status: 'SUCCESS', message: `Now on ${d.softwareVersion}` } });
          continue;
        }
        if (age > FAULT_CHECK_AFTER_MS) {
          const fault = (await this.acs.acs.faults(t.device.acsId).catch(() => [])).find((f) => new Date(f.timestamp) >= (t.queuedAt ?? new Date(0)));
          if (fault) {
            await this.prisma.campaignTarget.update({ where: { id: t.id }, data: { status: 'FAILED', message: `${fault.code}: ${fault.message}`.slice(0, 255) } });
            continue;
          }
        }
        if (age > QUEUE_TIMEOUT_MS) {
          await this.prisma.campaignTarget.update({ where: { id: t.id }, data: { status: 'FAILED', message: `Still on ${d.softwareVersion ?? 'unknown'} after 3 hours` } });
          continue;
        }
        inFlight++;
      }

      const pending = await this.prisma.campaignTarget.findMany({ where: { campaignId: c.id, status: 'PENDING' }, include: { device: true }, take: Math.max(0, c.batchSize - inFlight) });
      for (const t of pending) {
        if (t.device.softwareVersion === c.targetVersion) {
          await this.prisma.campaignTarget.update({ where: { id: t.id }, data: { status: 'SKIPPED', message: 'Already on this version' } });
          continue;
        }
        try {
          await this.acs.acs.createTask(t.device.acsId, { name: 'download', file: c.fileId, fileType: '1 Firmware Upgrade Image' }, { timeoutMs: 10_000 });
          await this.prisma.campaignTarget.update({ where: { id: t.id }, data: { status: 'QUEUED', queuedAt: new Date(), attempts: { increment: 1 }, message: 'Download sent' } });
        } catch (e) {
          await this.prisma.campaignTarget.update({ where: { id: t.id }, data: { status: 'FAILED', attempts: { increment: 1 }, message: (e instanceof AcsError ? e.message : String(e)).slice(0, 255) } });
        }
      }

      const left = await this.prisma.campaignTarget.count({ where: { campaignId: c.id, status: { in: ['PENDING', 'QUEUED'] } } });
      if (!left) await this.prisma.firmwareCampaign.update({ where: { id: c.id }, data: { status: 'DONE', finishedAt: new Date() } });
    }
  }
}
