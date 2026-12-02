import { BadRequestException, Injectable } from '@nestjs/common';
import { DEFAULT_OPTICAL_THRESHOLDS, OLD_DEFAULT_OPTICAL_THRESHOLDS, validateOpticalThresholds, type OpticalThresholds } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';

const OPTICAL_KEY = 'optical.thresholds';

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getOpticalThresholds(): Promise<OpticalThresholds> {
    const row = await this.prisma.setting.findUnique({ where: { key: OPTICAL_KEY } });
    const stored = (row?.value ?? {}) as Partial<OpticalThresholds>;
    const merged = { ...DEFAULT_OPTICAL_THRESHOLDS, ...stored };
    const o = OLD_DEFAULT_OPTICAL_THRESHOLDS;
    if (merged.overloadAbove === o.overloadAbove && merged.goodMin === o.goodMin && merged.weakBelow === o.weakBelow) return { ...DEFAULT_OPTICAL_THRESHOLDS };
    // Fall back to defaults if the stored value was somehow corrupted.
    return validateOpticalThresholds(merged).length ? { ...DEFAULT_OPTICAL_THRESHOLDS } : merged;
  }

  async setOpticalThresholds(actor: AuthUser, input: OpticalThresholds, ip: string | null): Promise<OpticalThresholds> {
    const value: OpticalThresholds = {
      overloadAbove: input.overloadAbove,
      goodMin: input.goodMin,
      weakBelow: input.weakBelow,
    };
    const errors = validateOpticalThresholds(value);
    if (errors.length) throw new BadRequestException(errors);

    const before = await this.getOpticalThresholds();
    await this.prisma.setting.upsert({
      where: { key: OPTICAL_KEY },
      update: { value: { ...value }, updatedById: actor.id },
      create: { key: OPTICAL_KEY, value: { ...value }, updatedById: actor.id },
    });
    await this.audit.log({ actor, action: 'settings.optical_thresholds', entityType: 'setting', entityId: OPTICAL_KEY, meta: { before, after: value }, ip });
    return value;
  }
}
