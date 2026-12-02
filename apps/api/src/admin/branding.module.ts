import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, Put, Req, Res, StreamableFile } from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { BRAND_ASSETS, DEFAULT_BRANDING, whiteContrast, type BrandAssetKind, type BrandingSettings, type PublicBranding } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Public, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { loadRules } from '../auth/two-factor-policy';
import { env } from '../config/env';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

const KEY = 'branding';

/** The real type of an image from its first bytes (never trust the declared type). */
export function sniffImage(b: Buffer): string | null {
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (b.length > 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'image/x-icon';
  return null;
}

class BrandingDto {
  @IsOptional() @IsString() @MaxLength(60) appName?: string;
  @IsOptional() @IsString() @MaxLength(80) tabTitle?: string;
  @IsOptional() @IsString() @MaxLength(7) color?: string;
  @IsOptional() @IsString() @MaxLength(120) supportEmail?: string;
  @IsOptional() @IsString() @MaxLength(20) supportPhone?: string;
  @IsOptional() @IsString() @MaxLength(200) supportLink?: string;
  @IsOptional() @IsIn(['centered', 'split']) signInLayout?: 'centered' | 'split';
  @IsOptional() @IsString() @MaxLength(80) signInHeadline?: string;
  @IsOptional() @IsString() @MaxLength(240) signInMessage?: string;
  @IsOptional() @IsBoolean() showPoweredBy?: boolean;
}
class AssetDto {
  @IsIn(Object.keys(BRAND_ASSETS)) kind: BrandAssetKind;
  /** base64, with or without a data: URL prefix */
  @IsString() @MaxLength(800_000) data: string;
}

@Injectable()
export class BrandingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(): Promise<BrandingSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } });
    const v = (row?.value as Partial<BrandingSettings> | undefined) ?? {};
    return { ...DEFAULT_BRANDING, ...v, assets: { ...(v.assets ?? {}) } };
  }

  async publicView(): Promise<PublicBranding> {
    const { assets, ...rest } = await this.get();
    return { ...rest, urls: Object.fromEntries(Object.entries(assets).map(([k, id]) => [k, `/api/branding/assets/${id}`])) };
  }

  private async save(actor: AuthUser, next: BrandingSettings, fields: string[], ip: string | null) {
    await this.prisma.setting.upsert({ where: { key: KEY }, update: { value: next as unknown as object, updatedById: actor.id }, create: { key: KEY, value: next as unknown as object, updatedById: actor.id } });
    await this.audit.log({ actor, action: 'settings.branding', meta: { fields }, ip });
    return this.publicView();
  }

  async update(actor: AuthUser, input: BrandingDto, ip: string | null) {
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<BrandingSettings>;
    if (clean.color) {
      if (!/^#[0-9a-f]{6}$/i.test(clean.color)) throw new BadRequestException('Colour must look like #1d4ed8');
      if (whiteContrast(clean.color) < 4.5) throw new BadRequestException('That colour is too light: white text on it would be hard to read. Pick a darker one.');
    }
    if (clean.supportLink && !/^https:\/\//.test(clean.supportLink)) throw new BadRequestException('The support link must start with https://');
    for (const k of ['appName', 'tabTitle', 'supportEmail', 'supportPhone', 'signInHeadline', 'signInMessage'] as const) if (typeof clean[k] === 'string') clean[k] = clean[k]!.trim();
    return this.save(actor, { ...(await this.get()), ...clean }, Object.keys(clean), ip);
  }

  async reset(actor: AuthUser, ip: string | null) {
    const cur = await this.get();
    await this.prisma.brandAsset.deleteMany({ where: { id: { in: Object.values(cur.assets) } } });
    return this.save(actor, { ...DEFAULT_BRANDING }, ['reset'], ip);
  }

  async upload(actor: AuthUser, kind: BrandAssetKind, data: string, ip: string | null) {
    const rule = BRAND_ASSETS[kind];
    const bytes = Buffer.from(data.replace(/^data:[^,]*,/, ''), 'base64');
    if (bytes.length > rule.maxKb * 1024) throw new BadRequestException(`${rule.label}: at most ${rule.maxKb} KB`);
    const mime = sniffImage(bytes);
    if (!mime || !(rule.types as readonly string[]).includes(mime)) throw new BadRequestException(`${rule.label} must be ${rule.types.map((t) => t.split('/')[1].replace('x-icon', 'ICO').toUpperCase()).join(', ')}`);
    const cur = await this.get();
    const asset = await this.prisma.brandAsset.create({ data: { kind, mime, bytes, size: bytes.length } });
    if (cur.assets[kind]) await this.prisma.brandAsset.delete({ where: { id: cur.assets[kind] } }).catch(() => undefined);
    return this.save(actor, { ...cur, assets: { ...cur.assets, [kind]: asset.id } }, [`asset:${kind}`], ip);
  }

  async removeAsset(actor: AuthUser, kind: BrandAssetKind, ip: string | null) {
    const cur = await this.get();
    if (cur.assets[kind]) await this.prisma.brandAsset.delete({ where: { id: cur.assets[kind] } }).catch(() => undefined);
    const { [kind]: _gone, ...assets } = cur.assets;
    return this.save(actor, { ...cur, assets }, [`asset:${kind}`], ip);
  }
}

@Controller('branding')
@Public()
export class PublicBrandingController {
  constructor(
    private readonly branding: BrandingService,
    private readonly prisma: PrismaService,
  ) {}

  @Get() get() {
    return this.branding.publicView();
  }

  @Get('assets/:id')
  async asset(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const a = await this.prisma.brandAsset.findUnique({ where: { id } });
    if (!a) throw new NotFoundException();
    res.setHeader('Content-Type', a.mime);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    return new StreamableFile(Buffer.from(a.bytes));
  }
}

type Check = { key: string; title: string; status: 'working' | 'attention' | 'off'; summary: string; problems: { text: string; who: 'you' | 'server' }[]; link: string };

@Controller('settings')
@RequirePermissions('settings.manage')
export class BrandingAdminController {
  constructor(
    private readonly branding: BrandingService,
    private readonly prisma: PrismaService,
    private readonly notify: NotificationsService,
  ) {}

  @Get('branding') get() {
    return this.branding.publicView();
  }
  @Put('branding') update(@CurrentUser() u: AuthUser, @Body() dto: BrandingDto, @Req() r: Request) {
    return this.branding.update(u, dto, r.ip ?? null);
  }
  @Post('branding/reset') @HttpCode(200) reset(@CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.branding.reset(u, r.ip ?? null);
  }
  @Post('branding/assets') @HttpCode(200) upload(@CurrentUser() u: AuthUser, @Body() dto: AssetDto, @Req() r: Request) {
    return this.branding.upload(u, dto.kind, dto.data, r.ip ?? null);
  }
  @Delete('branding/assets/:kind') removeAsset(@CurrentUser() u: AuthUser, @Param('kind') kind: string, @Req() r: Request) {
    if (!(kind in BRAND_ASSETS)) throw new BadRequestException('Unknown image');
    return this.branding.removeAsset(u, kind as BrandAssetKind, r.ip ?? null);
  }

  /** Whether each integration really works here, and what is missing when it doesn't. */
  @Get('integrations')
  async integrations() {
    const day = new Date(Date.now() - 86_400_000);
    const month = new Date(Date.now() - 30 * 86_400_000);
    const e = env();
    const [routers, activeNas, logins, rejects, sms, smsStatus, devices, recentInform, hooks, hookFailing, keys, rules, staff, staff2fa, incidents, utc] = await Promise.all([
      this.prisma.router.count(),
      this.prisma.radAcct.findMany({ where: { OR: [{ acctstoptime: null }, { acctstarttime: { gte: day } }] }, select: { nasipaddress: true }, distinct: ['nasipaddress'] }),
      this.prisma.radPostAuth.count({ where: { authdate: { gte: day } } }),
      this.prisma.radPostAuth.count({ where: { authdate: { gte: day }, reply: { not: 'Access-Accept' } } }),
      this.prisma.smsMessage.groupBy({ by: ['status'], where: { createdAt: { gte: month } }, _count: { _all: true } }),
      this.notify.status(),
      this.prisma.device.count(),
      this.prisma.device.count({ where: { lastInformAt: { gte: day } } }),
      this.prisma.webhookEndpoint.count({ where: { isActive: true } }),
      this.prisma.webhookEndpoint.count({ where: { isActive: true, failing: { gt: 0 } } }),
      this.prisma.apiKey.count({ where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }),
      loadRules(this.prisma),
      this.prisma.staff.count({ where: { isActive: true } }),
      this.prisma.staff.count({ where: { isActive: true, totpEnabled: true } }),
      this.prisma.incident.count({ where: { startedAt: { gte: month } } }),
      this.prisma.dbTimeOffsetSeconds().catch(() => null),
    ]);
    const sent = sms.find((s) => s.status === 'SENT')?._count._all ?? 0;
    const failed = sms.find((s) => s.status === 'FAILED')?._count._all ?? 0;
    const checks: Check[] = [];
    const add = (c: Check) => checks.push(c);
    const utcOk = utc === 0;
    add({
      key: 'radius',
      title: 'Routers and RADIUS',
      status: !routers ? 'off' : !utcOk || (logins > 20 && rejects * 2 > logins) || activeNas.length === 0 ? 'attention' : 'working',
      summary: `${activeNas.length} of ${routers} router(s) active in the last 24 hours. ${logins} login attempts, ${rejects} refused.`,
      problems: [
        ...(!utcOk ? [{ text: "The database isn't running in UTC, so session times are wrong. Set default-time-zone to +00:00.", who: 'server' as const }] : []),
        ...(logins > 20 && rejects * 2 > logins ? [{ text: `More than half of the logins in the last 24 hours were refused (${rejects} of ${logins}). RADIUS logins shows why.`, who: 'you' as const }] : []),
        ...(routers && activeNas.length === 0 ? [{ text: 'No router has sent accounting in the last 24 hours. Check the RADIUS settings on the routers.', who: 'you' as const }] : []),
      ],
      link: '/logs/auth',
    });
    add({
      key: 'acs',
      title: 'ONTs and ACS (GenieACS)',
      status: !e.genieacs.enabled ? 'off' : devices === 0 ? 'attention' : recentInform * 2 < devices ? 'attention' : 'working',
      summary: !e.genieacs.enabled ? 'GenieACS is not configured.' : `${devices} ONTs known, ${recentInform} contacted the ACS in the last 24 hours.`,
      problems: !e.genieacs.enabled ? [{ text: 'Set GENIEACS_NBI_URL in the API .env to manage ONTs.', who: 'server' }] : devices === 0 ? [{ text: 'No ONT has contacted the ACS yet. Point the ONTs at your ACS URL (DHCP option 43 or their TR-069 settings).', who: 'you' }] : recentInform * 2 < devices ? [{ text: 'More than half of the ONTs have been silent for a day.', who: 'you' }] : [],
      link: '/devices',
    });
    add({
      key: 'sms',
      title: 'Customer messages (SMS)',
      status: !smsStatus.configured ? (sent || failed || (await this.prisma.smsMessage.count()) ? 'attention' : 'off') : failed > sent ? 'attention' : 'working',
      summary: smsStatus.configured ? `${smsStatus.provider}: ${sent} sent, ${failed} failed in 30 days${smsStatus.credits ? ` · balance ${smsStatus.credits}` : ''}.` : 'Messages are recorded but not sent.',
      problems: !smsStatus.configured ? [{ text: 'Set SMS_PROVIDER (sparrow or aakash) and SMS_TOKEN in the API .env so customers actually receive messages.', who: 'server' }] : failed > sent ? [{ text: 'More SMS failed than were sent this month. Check the provider balance and sender ID.', who: 'you' }] : [],
      link: '/settings/sms',
    });
    add({ key: 'payments', title: 'Online payments', status: 'off', summary: 'Customer self-service payments are switched off (the portal has no Bill screen).', problems: [], link: '/settings/billing' });
    add({ key: 'monitoring', title: 'Monitoring webhook (LibreNMS / Zabbix)', status: !e.monitoringHookToken ? 'off' : 'working', summary: e.monitoringHookToken ? `${incidents} incident(s) in 30 days.` : 'No monitoring token set.', problems: e.monitoringHookToken ? [] : [{ text: 'Set MONITORING_HOOK_TOKEN in the API .env to receive alerts from LibreNMS or Zabbix.', who: 'server' }], link: '/' });
    add({ key: 'webhooks', title: 'Webhooks', status: !hooks ? 'off' : hookFailing ? 'attention' : 'working', summary: hooks ? `${hooks} active endpoint(s)${hookFailing ? `, ${hookFailing} failing` : ''}.` : 'No endpoint added yet.', problems: hookFailing ? [{ text: 'An endpoint is failing. Open the delivery log to see the error.', who: 'you' }] : [], link: '/settings/webhooks' });
    add({ key: 'api', title: 'API keys', status: keys ? 'working' : 'off', summary: keys ? `${keys} active key(s).` : 'No active API key.', problems: [], link: '/settings/api-keys' });
    add({
      key: '2fa',
      title: 'Two-factor sign-in',
      status: !staff2fa && !rules.length ? 'off' : staff2fa < staff && rules.length ? 'attention' : 'working',
      summary: `${staff2fa} of ${staff} staff have it on; ${rules.length} rule(s).`,
      problems: rules.length && staff2fa < staff ? [{ text: `${staff - staff2fa} staff still need to set it up.`, who: 'you' }] : [],
      link: '/settings/two-factor',
    });
    return {
      checkedAt: new Date().toISOString(),
      checks,
      totals: { all: checks.length, working: checks.filter((c) => c.status === 'working').length, attention: checks.filter((c) => c.status === 'attention').length, off: checks.filter((c) => c.status === 'off').length },
    };
  }
}

@Module({ controllers: [PublicBrandingController, BrandingAdminController], providers: [BrandingService] })
export class BrandingModule {}
