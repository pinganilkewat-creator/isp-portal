import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma, type DeviceProfile } from '@prisma/client';
import { BUILT_IN_PROFILES, type DeviceProfileFields } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { AcsService } from './acs.service';
import { REFRESH_PROVISION, refreshProvisionScript } from './provision-scripts';

const PATH = /^[A-Za-z0-9_\-]+(\.([A-Za-z0-9_\-]+|\*))*$/;

@Injectable()
export class ProfilesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProfilesService.name);
  private cache: { at: number; rows: DeviceProfile[] } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly acs: AcsService,
    private readonly audit: AuditService,
  ) {}

  /** Adds any built-in profiles that don't exist yet (never overwrites edits). */
  async onApplicationBootstrap() {
    for (const p of BUILT_IN_PROFILES) {
      await this.prisma.deviceProfile.upsert({ where: { name: p.name }, update: {}, create: { ...p, builtIn: true } }).catch(() => undefined);
      // Fields added later are filled in on built-in profiles that don't have them yet.
      if (p.temperaturePath) await this.prisma.deviceProfile.updateMany({ where: { name: p.name, builtIn: true, temperaturePath: null }, data: { temperaturePath: p.temperaturePath } }).catch(() => undefined);
    }
  }

  async all(): Promise<DeviceProfile[]> {
    if (this.cache && Date.now() - this.cache.at < 30_000) return this.cache.rows;
    const rows = await this.prisma.deviceProfile.findMany({ orderBy: [{ priority: 'desc' }, { name: 'asc' }] });
    this.cache = { at: Date.now(), rows };
    return rows;
  }

  private validate(p: Partial<DeviceProfileFields>) {
    const errors: string[] = [];
    for (const [k, v] of Object.entries(p)) {
      if (k.endsWith('Path') && v && !PATH.test(String(v))) errors.push(`${k} isn't a valid parameter path`);
    }
    for (const k of ['manufacturerPattern', 'productClassPattern'] as const) {
      if (p[k]) {
        try {
          new RegExp(p[k]!, 'i');
        } catch {
          errors.push(`${k} isn't a valid regular expression`);
        }
      }
    }
    if (p.dataModel === 'TR181' && Object.entries(p).some(([k, v]) => k.endsWith('Path') && typeof v === 'string' && v.startsWith('InternetGatewayDevice.'))) {
      errors.push('A TR-181 profile should use Device.* paths');
    }
    if (errors.length) throw new BadRequestException(errors);
  }

  async create(actor: AuthUser, input: DeviceProfileFields, ip: string | null) {
    this.validate(input);
    try {
      const p = await this.prisma.deviceProfile.create({ data: { ...input, builtIn: false } });
      this.cache = null;
      await this.audit.log({ actor, action: 'device_profile.create', entityType: 'device_profile', entityId: p.id, meta: { name: p.name }, ip });
      await this.pushRefreshProvision().catch((e) => this.logger.warn(`Refresh provision not updated: ${(e as Error).message}`));
      return p;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A profile with that name exists');
      throw e;
    }
  }

  async update(actor: AuthUser, id: string, input: Partial<DeviceProfileFields>, ip: string | null) {
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<DeviceProfileFields>;
    this.validate(clean);
    const p = await this.prisma.deviceProfile.update({ where: { id }, data: clean }).catch(() => {
      throw new NotFoundException('Profile not found');
    });
    this.cache = null;
    await this.audit.log({ actor, action: 'device_profile.update', entityType: 'device_profile', entityId: id, meta: { fields: Object.keys(clean) }, ip });
    await this.pushRefreshProvision().catch((e) => this.logger.warn(`Refresh provision not updated: ${(e as Error).message}`));
    return p;
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const p = await this.prisma.deviceProfile.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Profile not found');
    await this.prisma.deviceProfile.delete({ where: { id } });
    this.cache = null;
    await this.audit.log({ actor, action: 'device_profile.delete', entityType: 'device_profile', entityId: id, meta: { name: p.name }, ip });
    await this.pushRefreshProvision().catch(() => undefined);
  }

  /**
   * Installs (or updates) the GenieACS provision + preset that keeps every ONT's optical, Wi-Fi and WAN
   * values fresh. A fresh GenieACS has no presets, so without this GenieACS never reads those values.
   */
  async pushRefreshProvision(): Promise<{ profiles: number }> {
    const profiles = await this.all();
    await this.acs.acs.putProvision(REFRESH_PROVISION, refreshProvisionScript(profiles));
    await this.acs.acs.putPreset(REFRESH_PROVISION, {
      weight: 100,
      events: {},
      precondition: '',
      configurations: [{ type: 'provision', name: REFRESH_PROVISION, args: null }],
    });
    return { profiles: profiles.length };
  }
}
