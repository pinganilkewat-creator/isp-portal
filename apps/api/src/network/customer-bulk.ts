/**
 * Bulk work on customers: import PPPoE users from Excel / CSV / a MikroTik export, export them (optionally with
 * PPPoE passwords) as Excel / CSV / a MikroTik script, the import template, tab counts and bulk actions.
 */
import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Plan } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, Matches } from 'class-validator';
import type { Request, Response } from 'express';
import { isIP } from 'node:net';
import {
  bsToAd,
  BULK_ACTIONS,
  detectColumns,
  IMPORT_COLUMNS,
  IMPORT_FIELDS,
  isValidMac,
  MAX_IMPORT_ROWS,
  normalizeNepalMobile,
  type BulkAction,
  type BulkResult,
  type ImportCommitResult,
  type ImportField,
  type ImportOptions,
  type ImportPreview,
  type ImportRowResult,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { StaffAlertsService } from '../alerts/staff-alerts';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { isReseller } from '../billing/scope';
import { looksLikeMikrotik, parseCsv, parseMikrotikSecrets, toCsv, toMikrotikScript } from '../lib/sheets/text-formats';
import { readXlsx, writeXlsx, type CellValue } from '../lib/sheets/xlsx';
import { PrismaService } from '../prisma/prisma.service';
import { CustomersService, ListCustomersDto, type CreateCustomerDto, type UpdateCustomerDto } from './customers';
import { IpPoolsService } from './ip-pools';
import { assertPlanAvailable } from './plan-access';

const USERNAME = /^[A-Za-z0-9._@-]{3,64}$/;
const PPPOE_PASSWORD = /^[\x21-\x7e]{6,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

type UploadedFileLike = { originalname: string; buffer: Buffer; size: number };

// ───────────────────────── DTOs ─────────────────────────

/** Import options arrive as multipart form fields (strings). */
export class ImportOptionsDto {
  @IsIn(['skip', 'update', 'rename']) existing: 'skip' | 'update' | 'rename' = 'skip';
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9._-]{0,12}$/, { message: 'Prefix: up to 12 letters, numbers, dots, dashes or underscores' }) prefix?: string;
  @IsOptional() @IsIn(['clash', 'all']) prefixWhen?: 'clash' | 'all';
  /** JSON object: package name (lower case) → plan id */
  @IsOptional() @IsString() packageMap?: string;
  @IsOptional() @IsString() defaultBranchId?: string;
  @IsOptional() @IsString() defaultResellerId?: string;
}

export class ExportDto extends ListCustomersDto {
  @IsIn(['xlsx', 'csv', 'mikrotik']) format: 'xlsx' | 'csv' | 'mikrotik' = 'xlsx';
  @IsOptional() @IsIn(['1']) passwords?: string;
  /** Comma-separated customer ids (the rows ticked on the page) */
  @IsOptional() @IsString() ids?: string;
}

export class TemplateDto {
  @IsIn(['xlsx', 'csv']) format: 'xlsx' | 'csv' = 'xlsx';
}

export class BulkDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsString({ each: true }) ids: string[];
  @IsIn(BULK_ACTIONS) action: BulkAction;
  @IsOptional() @IsString() planId?: string;
  /** Branch id, or "" for none */
  @IsOptional() @IsString() branchId?: string;
  /** Reseller id, or "" for none */
  @IsOptional() @IsString() resellerId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3650) days?: number;
  /** Why the days are added (required for extend) */
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

// ───────────────────────── Helpers ─────────────────────────

/** Parses the date formats other portals export. Returns YYYY-MM-DD (AD), or an error message. */
export function parseImportDate(raw: string): { date: string } | { error: string } {
  const s = raw.trim().replace(/[T\s].*$/, '');
  let y: number, m: number, d: number;
  let ymd = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (ymd) [y, m, d] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
  else if ((ymd = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) [d, m, y] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])]; // Nepal writes day first
  else return { error: `Can't read the date "${raw}" — use YYYY-MM-DD` };
  if (m < 1 || m > 12 || d < 1 || d > 32) return { error: `"${raw}" is not a real date` };
  if (y >= 2070 && y <= 2100) {
    // Bikram Sambat (e.g. 2083-08-15)
    try {
      return { date: bsToAd(y, m, d) };
    } catch {
      return { error: `"${raw}" is not a real BS date` };
    }
  }
  if (y < 2000 || y > 2069) return { error: `The year in "${raw}" looks wrong` };
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return { error: `"${raw}" is not a real date` };
  return { date: dt.toISOString().slice(0, 10) };
}

function parseStatus(raw: string): 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | null | 'unknown' {
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (['active', 'enabled', 'enable', 'yes', '1', 'true', 'online', 'offline', 'running', 'on'].includes(v)) return 'ACTIVE';
  if (['suspended', 'suspend', 'disabled', 'disable', 'inactive', 'blocked', 'block', 'no', '0', 'false', 'off', 'closed', 'terminated'].includes(v)) return 'SUSPENDED';
  if (['expired', 'expire', 'ended', 'lapsed'].includes(v)) return 'EXPIRED';
  return 'unknown';
}

const lower = (s: string) => s.trim().toLowerCase();

/** End-of-day UTC for an expiry date: a line paid "until 2026-12-31" works all of that day in Nepal. */
const expiryInstant = (ymd: string) => new Date(`${ymd}T18:14:59.000Z`);

interface ParsedFile {
  format: ImportPreview['format'];
  headers: string[];
  rows: { line: number; cells: string[] }[];
}

interface RowPlan {
  result: ImportRowResult;
  create?: CreateCustomerDto & { status?: 'ACTIVE' | 'SUSPENDED' };
  update?: { id: string; dto: UpdateCustomerDto; password?: string };
}

// ───────────────────────── Service ─────────────────────────

@Injectable()
export class CustomerBulkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomersService,
    private readonly pools: IpPoolsService,
    private readonly audit: AuditService,
    private readonly alerts: StaffAlertsService,
  ) {}

  parseFile(name: string, buf: Buffer): ParsedFile {
    if (!buf?.length) throw new BadRequestException('The file is empty');
    if (buf.length > MAX_FILE_BYTES) throw new BadRequestException('The file is larger than 5 MB. Split it into smaller files.');
    let format: ParsedFile['format'];
    let table: string[][];
    if (buf[0] === 0x50 && buf[1] === 0x4b) {
      format = 'xlsx';
      try {
        table = readXlsx(buf, ['customers', 'customer', 'users', 'pppoe']).rows;
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    } else if (buf[0] === 0xd0 && buf[1] === 0xcf) {
      throw new BadRequestException('Old Excel (.xls) files can\'t be read. Open it in Excel and "Save as" .xlsx or CSV, then upload again.');
    } else {
      const text = buf.toString('utf8');
      if (text.includes('�') && !/\.(csv|txt|rsc)$/i.test(name)) throw new BadRequestException('Upload an .xlsx, .csv or MikroTik export (.rsc / .txt) file');
      if (looksLikeMikrotik(text)) {
        format = 'mikrotik';
        table = parseMikrotikSecrets(text);
      } else {
        format = 'csv';
        table = parseCsv(text);
      }
    }
    const headerIdx = table.findIndex((r) => r.some((c) => c.trim()));
    if (headerIdx < 0) throw new BadRequestException('The file has no rows');
    const headers = table[headerIdx].map((h) => h.trim());
    const rows = table
      .slice(headerIdx + 1)
      .map((cells, i) => ({ line: headerIdx + i + 2, cells }))
      .filter((r) => r.cells.some((c) => c && c.trim()));
    if (rows.length > MAX_IMPORT_ROWS) throw new BadRequestException(`The file has ${rows.length} rows; import at most ${MAX_IMPORT_ROWS} at a time`);
    return { format, headers, rows };
  }

  /** Reads and checks every row without changing anything. */
  async analyse(actor: AuthUser, fileName: string, buf: Buffer, opts: ImportOptions): Promise<{ preview: ImportPreview; plans: RowPlan[] }> {
    const file = this.parseFile(fileName, buf);
    const { map, ignored } = detectColumns(file.headers);
    const missingRequired = (['pppoeUsername', 'package'] as ImportField[]).filter((f) => map[f] === undefined);
    if (opts.existing !== 'update' && map.pppoePassword === undefined) missingRequired.push('pppoePassword');

    const [plans, branches, resellers] = await Promise.all([
      this.prisma.plan.findMany(),
      this.prisma.branch.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
      this.prisma.reseller.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
    ]);
    const planBy = new Map<string, Plan>();
    for (const p of plans) {
      planBy.set(lower(p.name), p);
      if (p.code) planBy.set(lower(p.code), p);
    }
    const planById = new Map(plans.map((p) => [p.id, p]));
    const packageMap = new Map(Object.entries(opts.packageMap ?? {}).map(([k, v]) => [lower(k), v]));
    const branchBy = new Map(branches.map((b) => [lower(b.name), b.id]));
    const resellerBy = new Map(resellers.map((r) => [lower(r.name), r.id]));
    const defaultBranch = !actor.branchId && opts.defaultBranchId ? (branches.find((b) => b.id === opts.defaultBranchId)?.id ?? null) : null;
    if (opts.defaultBranchId && !actor.branchId && !defaultBranch) throw new BadRequestException('Choose an active branch');
    const defaultReseller = !isReseller(actor) && opts.defaultResellerId ? (resellers.find((r) => r.id === opts.defaultResellerId)?.id ?? null) : null;
    if (opts.defaultResellerId && !isReseller(actor) && !defaultReseller) throw new BadRequestException('Choose an active reseller');

    const get = (cells: string[], f: ImportField) => (map[f] === undefined ? '' : (cells[map[f]!] ?? '').trim());
    const prefix = (opts.prefix ?? '').trim();
    if (opts.existing === 'rename' && !prefix) throw new BadRequestException('Enter a prefix to add to usernames that already exist, e.g. a_');
    const prefixAll = Boolean(prefix) && opts.prefixWhen === 'all';
    const usernames = file.rows.map((r) => get(r.cells, 'pppoeUsername')).filter(Boolean);
    const lookup = [...usernames, ...(prefix ? usernames.map((u) => prefix + u) : [])];
    const existing = new Map(
      (await this.prisma.customer.findMany({ where: { pppoeUsername: { in: lookup } }, select: { id: true, pppoeUsername: true, branchId: true, resellerId: true, staticIp: true, fullName: true, code: true } })).map((c) => [lower(c.pppoeUsername), c]),
    );
    const ips = file.rows.map((r) => get(r.cells, 'staticIp')).filter((x) => isIP(x) === 4);
    const ipOwners = new Map((await this.prisma.customer.findMany({ where: { staticIp: { in: ips } }, select: { staticIp: true, pppoeUsername: true } })).map((c) => [c.staticIp!, lower(c.pppoeUsername)]));
    const staticRangesOk = new Map<string, string | null>();
    const planAllowed = new Map<string, string | null>();
    const seen = new Map<string, number>();
    const seenIps = new Map<string, number>();
    const unknown = new Map<string, { name: string; rows: number }>();
    const out: RowPlan[] = [];

    for (const row of file.rows) {
      const v = (f: ImportField) => get(row.cells, f);
      const errors: string[] = [];
      const warnings: string[] = [];
      const fileUsername = v('pppoeUsername');
      let username = prefixAll && fileUsername ? prefix + fileUsername : fileUsername;
      let fullName = v('fullName');
      const packageName = v('package');
      const result: ImportRowResult = { line: row.line, pppoeUsername: username, fullName, packageName, planName: null, expiresAt: null, action: 'create', errors, warnings, existingCustomer: null, originalUsername: prefixAll && fileUsername ? fileUsername : null };

      let ex = username ? existing.get(lower(username)) : undefined;
      if (ex) {
        result.existingCustomer = { name: ex.fullName, code: ex.code };
        const who = `${ex.fullName} (${ex.code})`;
        if (opts.existing === 'rename' && !prefixAll) {
          const renamed = prefix + username;
          const taken = existing.get(lower(renamed));
          if (taken) errors.push(`Same username already exists here: ${who}, and ${renamed} is taken too (${taken.fullName}, ${taken.code})`);
          else {
            warnings.push(`Same username already exists here: ${who}. Imported as ${renamed}`);
            result.originalUsername = username;
            username = renamed;
            result.pppoeUsername = renamed;
            ex = undefined;
          }
        } else if (opts.existing === 'skip') {
          result.action = 'skip';
          warnings.push(`Same username already exists here: ${who}. Skipped`);
        } else if (opts.existing === 'rename') {
          errors.push(`Same username already exists here even with the prefix: ${who}`);
        } else if ((actor.branchId && ex.branchId !== actor.branchId) || (isReseller(actor) && ex.resellerId !== actor.resellerId)) errors.push('This username belongs to a customer you can’t change');
        else {
          result.action = 'update';
          warnings.push(`Same username already exists here: ${who}. It will be overwritten from this file; check it is the same person`);
        }
      }

      if (!username) errors.push('PPPoE username is empty');
      else if (!USERNAME.test(username)) errors.push(`Username "${username}" has characters that aren't allowed (letters, numbers, . _ - @; 3–64 long)`);
      const key = lower(username);
      if (username && seen.has(key)) errors.push(`Same username as line ${seen.get(key)}`);
      else if (username) seen.set(key, row.line);

      if (!fullName && result.action === 'create') {
        if (username) {
          fullName = username;
          result.fullName = username;
          warnings.push('No name: the username is used as the name');
        } else errors.push('Full name is empty');
      } else if (fullName.length > 120) errors.push('Full name is longer than 120 characters');
      else if (fullName && fullName.length < 2) errors.push('Full name is too short');

      const password = v('pppoePassword');
      if (password && !PPPOE_PASSWORD.test(password)) errors.push('PPPoE password must be 6–64 characters with no spaces');
      if (!password && result.action === 'create') errors.push('PPPoE password is empty');

      let plan: Plan | undefined;
      if (packageName) {
        const mapped = packageMap.get(lower(packageName));
        plan = mapped ? planById.get(mapped) : planBy.get(lower(packageName));
        if (!plan) {
          const u = unknown.get(lower(packageName)) ?? { name: packageName, rows: 0 };
          u.rows++;
          unknown.set(lower(packageName), u);
          errors.push(`Package "${packageName}" isn't one of your price plans — match it above`);
        } else if (!plan.isActive) errors.push(`Package "${plan.name}" is switched off`);
        else {
          if (!planAllowed.has(plan.id)) {
            try {
              await assertPlanAvailable(this.prisma, actor, plan);
              planAllowed.set(plan.id, null);
            } catch (e) {
              planAllowed.set(plan.id, (e as Error).message);
            }
          }
          const why = planAllowed.get(plan.id);
          if (why) errors.push(why);
          result.planName = plan.name;
        }
      } else if (result.action === 'create') errors.push('Package is empty');

      let expiresAt: string | null = null;
      const rawExpiry = v('expiresAt');
      if (rawExpiry) {
        const d = parseImportDate(rawExpiry);
        if ('error' in d) errors.push(d.error);
        else expiresAt = d.date;
      }
      result.expiresAt = expiresAt;
      if (expiresAt && actor.role !== 'SUPER_ADMIN') errors.push('Only a super admin can import expiry dates: leave the expiry column empty and renew through Billing');
      if (expiresAt && expiryInstant(expiresAt) <= new Date()) warnings.push('The package has already ended: imported as Expired');

      const status = parseStatus(v('status'));
      if (status === 'unknown') warnings.push(`Status "${v('status')}" not understood: imported as Active`);

      const rawPhone = v('phone');
      let phone: string | null = rawPhone || null;
      if (rawPhone) {
        const n = normalizeNepalMobile(rawPhone);
        if (n) phone = n;
        else if (rawPhone.length > 20) errors.push('Mobile number is too long');
        else warnings.push(`"${rawPhone}" isn't a Nepal mobile number: SMS won't reach it`);
      }
      const email = v('email');
      if (email && !EMAIL.test(email)) errors.push(`"${email}" isn't an email address`);
      const address = v('address');
      if (address.length > 255) errors.push('Address is longer than 255 characters');

      const staticIp = v('staticIp');
      if (staticIp) {
        if (isIP(staticIp) !== 4) errors.push(`"${staticIp}" isn't an IPv4 address`);
        else {
          const owner = ipOwners.get(staticIp);
          if (owner && owner !== key) errors.push(`Static IP ${staticIp} already belongs to "${owner}"`);
          if (seenIps.has(staticIp)) errors.push(`Same static IP as line ${seenIps.get(staticIp)}`);
          seenIps.set(staticIp, row.line);
          if (!staticRangesOk.has(staticIp)) {
            try {
              await this.pools.assertStaticIpAllowed(staticIp);
              staticRangesOk.set(staticIp, null);
            } catch (e) {
              staticRangesOk.set(staticIp, (e as Error).message);
            }
          }
          const why = staticRangesOk.get(staticIp);
          if (why) errors.push(why);
        }
      }
      let mac = v('macAddress');
      if (mac) {
        mac = mac.replace(/-/g, ':').toUpperCase();
        if (!isValidMac(mac)) errors.push(`"${v('macAddress')}" isn't a MAC address`);
      }

      // Map location: both or neither, inside sensible ranges; "27.7062, 85.3262" in one cell also works.
      let lat: number | null = null;
      let lng: number | null = null;
      const latRaw = v('latitude');
      const lngRaw = v('longitude');
      const both = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(latRaw || '');
      if (both && !lngRaw) [lat, lng] = [Number(both[1]), Number(both[2])];
      else if (latRaw || lngRaw) {
        lat = Number(latRaw);
        lng = Number(lngRaw);
        if (!latRaw || !lngRaw) errors.push('Give both latitude and longitude');
      }
      if ((lat !== null || lng !== null) && !(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat!) <= 90 && Math.abs(lng!) <= 180)) errors.push(`"${latRaw}, ${lngRaw}" isn't a map location`);
      else if (lat !== null && lng !== null && !(lat > 26 && lat < 31 && lng > 80 && lng < 89)) warnings.push('Location is outside Nepal: check latitude and longitude are not swapped');

      let branchId: string | null | undefined;
      const branchName = v('branch');
      if (actor.branchId) {
        if (branchName) warnings.push('Branch column ignored: you add customers to your own branch');
      } else if (branchName) {
        branchId = branchBy.get(lower(branchName));
        if (!branchId) errors.push(`Branch "${branchName}" not found`);
      } else if (defaultBranch && result.action === 'create') branchId = defaultBranch;

      let resellerId: string | null | undefined;
      const resellerName = v('reseller');
      if (isReseller(actor)) {
        if (resellerName) warnings.push('Reseller column ignored: customers are added under you');
      } else if (resellerName) {
        resellerId = resellerBy.get(lower(resellerName));
        if (!resellerId) errors.push(`Reseller "${resellerName}" not found`);
      } else if (defaultReseller && result.action === 'create') resellerId = defaultReseller;

      const oldId = v('oldAccountId');
      const notes = [oldId ? `Old account ID: ${oldId}` : '', v('notes')].filter(Boolean).join('\n') || null;

      if (errors.length) result.action = 'error';
      const planRow: RowPlan = { result };
      if (result.action === 'create') {
        planRow.create = {
          fullName,
          pppoeUsername: username,
          pppoePassword: password,
          planId: plan!.id,
          phone,
          email: email || null,
          address: address || null,
          staticIp: staticIp || null,
          macAddress: mac || null,
          ...(lat !== null && lng !== null ? { lat, lng } : {}),
          expiresAt: expiresAt ? expiryInstant(expiresAt).toISOString() : null,
          notes,
          ...(branchId !== undefined ? { branchId } : {}),
          ...(resellerId !== undefined ? { resellerId } : {}),
          status: status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
        };
      } else if (result.action === 'update') {
        const dto: UpdateCustomerDto = {};
        if (fullName) dto.fullName = fullName;
        if (phone) dto.phone = phone;
        if (email) dto.email = email;
        if (address) dto.address = address;
        if (plan) dto.planId = plan.id;
        if (expiresAt) {
          dto.expiresAt = expiryInstant(expiresAt).toISOString();
          dto.expiryReason = `Imported from ${fileName}`;
        }
        if (staticIp) dto.staticIp = staticIp;
        if (mac) dto.macAddress = mac;
        if (lat !== null && lng !== null) {
          dto.lat = lat;
          dto.lng = lng;
        }
        if (branchId !== undefined) dto.branchId = branchId;
        if (resellerId !== undefined) dto.resellerId = resellerId;
        if (status === 'SUSPENDED') dto.status = 'SUSPENDED';
        else if (status === 'ACTIVE' && (!expiresAt || expiryInstant(expiresAt) > new Date())) dto.status = 'ACTIVE';
        planRow.update = { id: ex!.id, dto, password: password || undefined };
      }
      out.push(planRow);
    }

    const totals = { rows: out.length, create: 0, update: 0, skip: 0, error: 0 };
    for (const p of out) totals[p.result.action]++;
    const clashes = out.filter((p) => p.result.existingCustomer).length;
    const columns: ImportPreview['columns'] = {};
    for (const f of IMPORT_FIELDS) if (map[f] !== undefined) columns[f] = file.headers[map[f]!];
    return {
      preview: {
        fileName,
        format: file.format,
        columns,
        ignoredColumns: ignored,
        missingRequired,
        unknownPackages: [...unknown.values()].sort((a, b) => b.rows - a.rows),
        totals,
        clashes,
        rows: out.map((p) => p.result),
      },
      plans: out,
    };
  }

  async commit(actor: AuthUser, fileName: string, buf: Buffer, opts: ImportOptions, ip: string | null): Promise<ImportCommitResult> {
    const { preview, plans } = await this.analyse(actor, fileName, buf, opts);
    if (preview.missingRequired.length) throw new BadRequestException(`The file has no ${preview.missingRequired.map((f) => IMPORT_COLUMNS[f].header).join(', ')} column`);
    const res: ImportCommitResult = { clashes: preview.clashes, created: 0, updated: 0, skipped: 0, failed: 0, rows: [] };
    for (const p of plans) {
      const r = p.result;
      try {
        if (p.create) {
          const { status, ...dto } = p.create;
          await this.customers.createRecord(actor, dto, ip, { status, source: 'import' });
          res.created++;
        } else if (p.update) {
          if (Object.keys(p.update.dto).length) await this.customers.update(actor, p.update.id, p.update.dto, ip);
          if (p.update.password) await this.customers.setPppoePassword(actor, p.update.id, p.update.password, ip);
          res.updated++;
        } else if (r.action === 'skip') res.skipped++;
        else res.failed++;
      } catch (e) {
        r.action = 'error';
        r.errors.push((e as Error).message);
        res.failed++;
      }
      if (r.action !== 'create' && r.action !== 'update') res.rows.push(r);
      else if (r.warnings.length) res.rows.push(r);
    }
    if (preview.clashes) await this.clashAlert(actor, fileName, plans.map((p) => p.result).filter((r) => r.existingCustomer));
    await this.audit.log({
      actor,
      action: 'customer.import',
      entityType: 'customer',
      meta: { file: fileName.slice(0, 120), format: preview.format, created: res.created, updated: res.updated, skipped: res.skipped, failed: res.failed },
      ip,
    });
    return res;
  }

  /** Tells admins (bell + Telegram) which usernames in an import already belonged to someone here. */
  private async clashAlert(actor: AuthUser, fileName: string, rows: ImportRowResult[]) {
    const what = (r: ImportRowResult) =>
      r.action === 'skip' ? 'skipped' : r.action === 'update' ? 'OVERWRITTEN from the file' : r.action === 'create' ? `imported as ${r.pppoeUsername}` : `not imported (${r.errors[0] ?? 'error'})`;
    const lines = rows.map((r) => `Line ${r.line}: ${r.originalUsername ?? r.pppoeUsername} (${r.fullName || 'no name'}) - already ${r.existingCustomer!.name} (${r.existingCustomer!.code}) here; ${what(r)}`);
    const title = `Import "${fileName.slice(0, 80)}": ${rows.length} username${rows.length === 1 ? '' : 's'} already existed`;
    await this.alerts.raise({
      kind: 'import_clash',
      title,
      body: `Imported by ${actor.label}.\n${lines.join('\n')}`,
      permission: 'customers.write',
      meta: { file: fileName.slice(0, 120), by: actor.label, rows: rows.map((r) => ({ line: r.line, username: r.originalUsername ?? r.pppoeUsername, importedAs: r.action === 'create' ? r.pppoeUsername : null, action: r.action, existing: r.existingCustomer })) },
      telegram: `⚠️ ${title}\nBy ${actor.label}\n${lines.slice(0, 25).join('\n')}${lines.length > 25 ? `\n…and ${lines.length - 25} more (see Alerts in the admin)` : ''}`,
    });
  }

  // ───────────── Export ─────────────

  async export(actor: AuthUser, q: ExportDto, ip: string | null): Promise<{ body: Buffer | string; type: string; filename: string; count: number }> {
    const withPasswords = q.passwords === '1' || q.format === 'mikrotik';
    const where = q.ids ? { AND: [await this.customers.listWhere(actor, { ...q, tab: undefined } as ListCustomersDto), { id: { in: q.ids.split(',').slice(0, 2000) } }] } : await this.customers.listWhere(actor, q);
    const rows = await this.prisma.customer.findMany({ where, include: { plan: true }, orderBy: { createdAt: 'desc' }, take: 20_000 });
    const names = await this.customers.ownerNames(rows);
    const passwords = new Map<string, string>();
    if (withPasswords) {
      for (let i = 0; i < rows.length; i += 1000) {
        const chunk = rows.slice(i, i + 1000).map((r) => r.pppoeUsername);
        for (const pw of await this.prisma.radCheck.findMany({ where: { username: { in: chunk }, attribute: 'Cleartext-Password' }, select: { username: true, value: true } })) passwords.set(pw.username, pw.value);
      }
    }
    const statusLabel = (s: string, exp: Date | null) => (s === 'ACTIVE' && exp && exp <= new Date() ? 'Expired' : { ACTIVE: 'Active', SUSPENDED: 'Suspended', EXPIRED: 'Expired', TERMINATED: 'Closed' }[s] ?? s);
    const ymd = (d: Date | null) => (d ? new Date(d.getTime() + 345 * 60_000).toISOString().slice(0, 10) : '');
    const stamp = new Date(Date.now() + 345 * 60_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');

    await this.audit.log({ actor, action: withPasswords ? 'customer.export_with_passwords' : 'customer.export', entityType: 'customer', meta: { format: q.format, count: rows.length }, ip });

    if (q.format === 'mikrotik') {
      const script = toMikrotikScript(
        rows.map((c) => ({
          name: c.pppoeUsername,
          password: passwords.get(c.pppoeUsername) ?? null,
          profile: c.plan?.name.replace(/\s+/g, '-') ?? 'default',
          comment: c.fullName,
          remoteAddress: c.staticIp,
          callerId: c.macAddress,
          disabled: c.status !== 'ACTIVE' || Boolean(c.expiresAt && c.expiresAt <= new Date()),
        })),
      );
      return { body: script, type: 'text/plain; charset=utf-8', filename: `pppoe-users-${stamp}.rsc`, count: rows.length };
    }

    const header: string[] = [...IMPORT_FIELDS.map((f) => IMPORT_COLUMNS[f].header), 'Days left', 'Customer since'];
    const data: CellValue[][] = rows.map((c) => {
      const values: Record<ImportField, CellValue> = {
        fullName: c.fullName,
        pppoeUsername: c.pppoeUsername,
        pppoePassword: withPasswords ? (passwords.get(c.pppoeUsername) ?? '') : '',
        package: c.plan?.name ?? '',
        phone: c.phone ?? '',
        email: c.email ?? '',
        address: c.address ?? '',
        expiresAt: ymd(c.expiresAt),
        status: statusLabel(c.status, c.expiresAt),
        staticIp: c.staticIp ?? '',
        macAddress: c.macAddress ?? '',
        latitude: c.lat ?? '',
        longitude: c.lng ?? '',
        branch: c.branchId ? (names.branches.get(c.branchId) ?? '') : '',
        reseller: c.resellerId ? (names.resellers.get(c.resellerId) ?? '') : '',
        oldAccountId: c.code,
        notes: c.notes ?? '',
      };
      const days = c.expiresAt ? Math.ceil((c.expiresAt.getTime() - Date.now()) / 86_400_000) : '';
      return [...IMPORT_FIELDS.map((f) => values[f]), days, ymd(c.createdAt)];
    });
    if (!withPasswords) {
      // Leave the password column out entirely rather than empty, so nobody mistakes it for "no password".
      const pi = IMPORT_FIELDS.indexOf('pppoePassword');
      header.splice(pi, 1);
      data.forEach((r) => r.splice(pi, 1));
    }
    if (q.format === 'csv') return { body: toCsv([header, ...data]), type: 'text/csv; charset=utf-8', filename: `customers-${stamp}.csv`, count: rows.length };
    // Everything as text (keeps leading zeros and stops Excel turning IDs into numbers), except "Days left".
    const text = header.map((_, i) => i).filter((i) => header[i] !== 'Days left');
    const widths = header.map((h) => Math.min(40, Math.max(12, h.length + 2, ...data.slice(0, 200).map((r) => String(r[header.indexOf(h)] ?? '').length + 2))));
    return {
      body: writeXlsx([{ name: 'Customers', rows: [header, ...data], header: true, widths, textColumns: text }]),
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: `customers-${stamp}.xlsx`,
      count: rows.length,
    };
  }

  // ───────────── Template ─────────────

  async template(format: 'xlsx' | 'csv'): Promise<{ body: Buffer | string; type: string; filename: string }> {
    const header = IMPORT_FIELDS.map((f) => IMPORT_COLUMNS[f].header);
    const plans = await this.prisma.plan.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
    const ex1 = IMPORT_FIELDS.map((f) => (f === 'package' && plans[0] ? plans[0].name : IMPORT_COLUMNS[f].example));
    const ex2 = IMPORT_FIELDS.map((f) =>
      ({ fullName: 'Sita Kumari Rai', pppoeUsername: 'sita.rai', pppoePassword: 'Sita#4455', package: plans[1]?.name ?? plans[0]?.name ?? '20Mbps Monthly', phone: '9812345678', expiresAt: '2083-09-15', status: 'Suspended', oldAccountId: '0050336' } as Partial<Record<ImportField, string>>)[f] ?? '',
    );
    if (format === 'csv') return { body: toCsv([header, ex1, ex2]), type: 'text/csv; charset=utf-8', filename: 'customer-import-template.csv' };
    const [branches, resellers] = await Promise.all([
      this.prisma.branch.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { name: true } }),
      this.prisma.reseller.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { name: true } }),
    ]);
    const textCols = IMPORT_FIELDS.map((f, i) => (['package'].includes(f) ? -1 : i)).filter((i) => i >= 0);
    return {
      body: writeXlsx([
        { name: 'Customers', rows: [header, ex1, ex2], header: true, textColumns: textCols, widths: IMPORT_FIELDS.map((f) => ({ fullName: 24, pppoeUsername: 20, pppoePassword: 18, package: 26, address: 24, notes: 30 } as Partial<Record<ImportField, number>>)[f] ?? 16) },
        {
          name: 'Instructions',
          header: true,
          widths: [20, 12, 90],
          rows: [
            ['Column', 'Required', 'What to put'],
            ...IMPORT_FIELDS.map((f) => [IMPORT_COLUMNS[f].header, IMPORT_COLUMNS[f].required ? 'Yes' : '', IMPORT_COLUMNS[f].help]),
            [],
            ['Tips', '', 'Fill the "Customers" sheet, one customer per row, and delete the two example rows. Keep the heading row.'],
            ['', '', 'Headings from other portals (Username, Password, Plan, Profile, Mobile, Expiry…) and MikroTik PPP secret exports are recognised too.'],
            ['', '', 'Up to 5,000 rows per file. Before anything is saved you see a preview with every problem, and can match unknown package names to your plans.'],
            ['', '', 'Customers keep their old PPPoE password, so their routers keep working after you move them over.'],
          ],
        },
        { name: 'Packages', header: true, widths: [32, 10, 12, 14], rows: [['Package', 'Code', 'Price (NPR)', 'Validity (days)'], ...plans.map((p) => [p.name, p.code ?? '', Number(p.price), p.validityDays])] },
        { name: 'Branches & resellers', header: true, widths: [30, 30], rows: [['Branch', 'Reseller'], ...Array.from({ length: Math.max(branches.length, resellers.length) }, (_, i) => [branches[i]?.name ?? '', resellers[i]?.name ?? ''])] },
      ]),
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: 'customer-import-template.xlsx',
    };
  }

  // ───────────── Bulk actions ─────────────

  async bulk(actor: AuthUser, dto: BulkDto, ip: string | null): Promise<BulkResult> {
    const ids = [...new Set(dto.ids)];
    if (dto.action === 'plan' && !dto.planId) throw new BadRequestException('Choose a package');
    if (dto.action === 'extend' && !dto.days) throw new BadRequestException('Enter the number of days');
    if (dto.action === 'extend') {
      this.customers.assertCanSetExpiry(actor);
      if ((dto.reason?.trim().length ?? 0) < 3) throw new BadRequestException('Write why the days are added (for example: outage compensation 2 Dec)');
    }
    if (dto.action === 'branch' && dto.branchId === undefined) throw new BadRequestException('Choose a branch');
    if (dto.action === 'reseller' && dto.resellerId === undefined) throw new BadRequestException('Choose a reseller');
    const rows = await this.prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true, expiresAt: true } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const res: BulkResult = { ok: 0, failed: [] };
    for (const id of ids) {
      const c = byId.get(id);
      if (!c) { res.failed.push({ id, name: id, error: 'Customer not found' }); continue; }
      try {
        let body: UpdateCustomerDto;
        switch (dto.action) {
          case 'plan': body = { planId: dto.planId }; break;
          case 'branch': body = { branchId: dto.branchId || null }; break;
          case 'reseller': body = { resellerId: dto.resellerId || null }; break;
          case 'suspend': body = { status: 'SUSPENDED' }; break;
          case 'activate': body = { status: 'ACTIVE' }; break;
          case 'extend': {
            const from = Math.max(Date.now(), c.expiresAt?.getTime() ?? 0);
            body = { expiresAt: new Date(from + dto.days! * 86_400_000).toISOString(), expiryReason: `+${dto.days} days (bulk): ${dto.reason!.trim()}` };
            break;
          }
        }
        await this.customers.update(actor, id, body, ip);
        res.ok++;
      } catch (e) {
        res.failed.push({ id, name: c.fullName, error: (e as Error).message });
      }
    }
    await this.audit.log({ actor, action: 'customer.bulk', entityType: 'customer', meta: { action: dto.action, ok: res.ok, failed: res.failed.length, days: dto.days, planId: dto.planId }, ip });
    return res;
  }
}

// ───────────────────────── Controller ─────────────────────────

const fileInterceptor = FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

function importOptions(dto: ImportOptionsDto): ImportOptions {
  let packageMap: Record<string, string> = {};
  if (dto.packageMap) {
    try {
      const v = JSON.parse(dto.packageMap) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) packageMap = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'string').slice(0, 500)) as Record<string, string>;
    } catch {
      throw new BadRequestException('packageMap must be JSON');
    }
  }
  return { existing: dto.existing, packageMap, defaultBranchId: dto.defaultBranchId || null, defaultResellerId: dto.defaultResellerId || null, prefix: dto.prefix || null, prefixWhen: dto.prefixWhen ?? 'clash' };
}

function needFile(file: UploadedFileLike | undefined): UploadedFileLike {
  if (!file) throw new BadRequestException('Choose a file to upload');
  return file;
}

function send(res: Response, f: { body: Buffer | string; type: string; filename: string }) {
  res.setHeader('Content-Type', f.type);
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(f.body);
}

/** Registered before CustomersController so these paths aren't taken for customer ids. */
@Controller('customers')
export class CustomerBulkController {
  constructor(
    private readonly bulk: CustomerBulkService,
    private readonly customers: CustomersService,
  ) {}

  @Get('counts')
  @RequirePermissions('customers.read')
  counts(@CurrentUser() u: AuthUser, @Query() q: ListCustomersDto) {
    return this.customers.tabCounts(u, q);
  }

  @Get('import/template')
  @RequirePermissions('customers.read')
  async template(@Query() q: TemplateDto, @Res() res: Response) {
    send(res, await this.bulk.template(q.format));
  }

  @Post('import/preview')
  @HttpCode(200)
  @RequirePermissions('customers.bulk', 'customers.write')
  @UseInterceptors(fileInterceptor)
  preview(@CurrentUser() u: AuthUser, @UploadedFile() file: UploadedFileLike | undefined, @Body() dto: ImportOptionsDto) {
    const f = needFile(file);
    return this.bulk.analyse(u, f.originalname, f.buffer, importOptions(dto)).then((r) => r.preview);
  }

  @Post('import/commit')
  @HttpCode(200)
  @RequirePermissions('customers.bulk', 'customers.write')
  @UseInterceptors(fileInterceptor)
  commit(@CurrentUser() u: AuthUser, @UploadedFile() file: UploadedFileLike | undefined, @Body() dto: ImportOptionsDto, @Req() req: Request) {
    const f = needFile(file);
    return this.bulk.commit(u, f.originalname, f.buffer, importOptions(dto), req.ip ?? null);
  }

  @Get('export')
  @RequirePermissions('customers.read')
  async export(@CurrentUser() u: AuthUser, @Query() q: ExportDto, @Req() req: Request, @Res() res: Response) {
    if ((q.passwords === '1' || q.format === 'mikrotik') && !u.permissions?.includes('customers.bulk')) {
      res.status(403).json({ statusCode: 403, message: 'Exporting PPPoE passwords needs the "Bulk import and export" permission' });
      return;
    }
    const f = await this.bulk.export(u, q, req.ip ?? null);
    res.setHeader('X-Row-Count', String(f.count));
    send(res, f);
  }

  @Post('bulk')
  @HttpCode(200)
  @RequirePermissions('customers.bulk', 'customers.write')
  run(@CurrentUser() u: AuthUser, @Body() dto: BulkDto, @Req() req: Request) {
    return this.bulk.bulk(u, dto, req.ip ?? null);
  }
}
