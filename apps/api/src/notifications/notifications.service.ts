import { BadRequestException, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_AUTOMATION,
  type AutomationPreview,
  type AutomationSettings,
  DEFAULT_SMS_SETTINGS,
  composeMessage,
  formatMoney,
  SMS_EVENT_INFO,
  type GatewaySettings,
  type GatewaySettingsInput,
  type MessageLanguage,
  type PendingSmsDto,
  normalizeNepalMobile,
  renderTemplate,
  type SmsEvent,
  type SmsMessageDto,
  type SmsSettings,
  type SmsStatusDto,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { AakashSms, LogSms, SparrowSms, type SmsProvider } from '../lib/sms/providers';
import { decrypt, encrypt } from '../common/crypto';
import { isEmail, sendMail, type MailMessage } from '../lib/mail/smtp';
import { sendTelegram } from '../lib/telegram';
import { TelegramHub } from '../telegram/telegram.module';
import { PrismaService } from '../prisma/prisma.service';

const KEY = 'sms.settings';
const GATEWAYS_KEY = 'gateways';

/** Gateway settings as stored (secrets encrypted with APP_ENCRYPTION_KEY). */
interface StoredGateways {
  sms: { provider: 'aakash' | 'sparrow' | 'log' | null; tokenEnc: string | null; from: string; lowCreditWarn: number };
  email: { host: string; port: number; security: 'starttls' | 'tls' | 'none'; username: string; passwordEnc: string | null; fromAddress: string; fromName: string };
  telegram: { tokenEnc: string | null; chatId: string; alerts: boolean; dailySummary: boolean };
  monthlyReport: { enabled: boolean; to: string[]; lastSentMonth: string | null };
}
const DEFAULT_GATEWAYS: StoredGateways = {
  sms: { provider: null, tokenEnc: null, from: '', lowCreditWarn: 100 },
  email: { host: '', port: 587, security: 'starttls', username: '', passwordEnc: null, fromAddress: '', fromName: '' },
  telegram: { tokenEnc: null, chatId: '', alerts: true, dailySummary: false },
  monthlyReport: { enabled: false, to: [], lastSentMonth: null },
};
const SAMPLE = { name: 'Ram Sharma', username: 'ram.sharma', plan: '20 Mbps Home', expiry: '15 Dec', days: 7, amount: '1,000.00', receipt: 'RCP-000123', due: '2083-09-01', percent: 80, hours: 2, ticket: 'TKT-2026-000123', area: 'Kalanki', next: '40 Mbps Home', speed: '40 Mbps', price: '1,500.00', link: 'https://portal.example.com', code: '482913', summary: 'Router Core-1 is down', company: 'Your ISP' };
const ALERTED_KEY = 'alerts.sent';
const RE_ALERT_MS = 24 * 3_600_000;

export interface SendInput {
  to: string | null | undefined;
  text: string;
  purpose: string;
  customerId?: string | null;
  /** Same key = same message; sent at most once */
  dedupeKey?: string;
  /** Hold until quiet hours end (reminders); event replies like payment receipts go out at once */
  respectQuietHours?: boolean;
  /** Part of a bulk message */
  broadcastId?: string;
}

export type SendOutcome = 'sent' | 'failed' | 'duplicate' | 'invalid_number' | 'quiet_hours' | 'disabled' | 'queued';

/** Nepal-time hour now. */
function localHour(tz: string, d = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(d));
}

function shortDate(d: Date, tz: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' }).format(d);
}

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);
  private provider: SmsProvider | null = null;
  private providerSource: 'portal' | 'env' = 'env';
  private running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly hub: TelegramHub,
  ) {}

  async onModuleInit() {
    await this.refreshProvider().catch((e) => this.logger.warn(`SMS gateway settings not loaded: ${e}`));
  }

  /** The SMS gateway: the one saved under Notifications → Gateway settings, else the API's .env. */
  get sms(): SmsProvider {
    if (!this.provider) this.provider = this.envProvider();
    return this.provider;
  }

  private envProvider(): SmsProvider {
    const c = env().sms;
    this.providerSource = 'env';
    return c.provider === 'sparrow' && c.token
      ? new SparrowSms({ token: c.token, from: c.from, baseUrl: c.baseUrl })
      : c.provider === 'aakash' && c.token
        ? new AakashSms({ token: c.token, baseUrl: c.baseUrl })
        : new LogSms();
  }

  async refreshProvider() {
    const g = await this.storedGateways();
    const token = g.sms.tokenEnc ? decrypt(g.sms.tokenEnc) : '';
    const base = env().sms.baseUrl;
    if (g.sms.provider === 'aakash' && token) {
      this.provider = new AakashSms({ token, baseUrl: env().sms.provider === 'aakash' ? base : 'https://sms.aakashsms.com/' });
      this.providerSource = 'portal';
    } else if (g.sms.provider === 'sparrow' && token) {
      this.provider = new SparrowSms({ token, from: g.sms.from, baseUrl: env().sms.provider === 'sparrow' ? base : 'https://api.sparrowsms.com/v2/' });
      this.providerSource = 'portal';
    } else if (g.sms.provider === 'log') {
      this.provider = new LogSms();
      this.providerSource = 'portal';
    } else this.provider = this.envProvider();
  }

  // ───────────────────────── Gateways (SMS, e-mail, Telegram) ─────────────────────────

  private async storedGateways(): Promise<StoredGateways> {
    const row = await this.prisma.setting.findUnique({ where: { key: GATEWAYS_KEY } });
    const v = (row?.value as Partial<StoredGateways> | undefined) ?? {};
    return {
      sms: { ...DEFAULT_GATEWAYS.sms, ...(v.sms ?? {}) },
      email: { ...DEFAULT_GATEWAYS.email, ...(v.email ?? {}) },
      telegram: { ...DEFAULT_GATEWAYS.telegram, ...(v.telegram ?? {}) },
      monthlyReport: { ...DEFAULT_GATEWAYS.monthlyReport, ...(v.monthlyReport ?? {}) },
    };
  }

  async getGateways(): Promise<GatewaySettings> {
    const g = await this.storedGateways();
    const e = env().sms;
    return {
      sms: {
        provider: g.sms.provider ?? e.provider,
        tokenSet: Boolean(g.sms.tokenEnc) || (g.sms.provider === null && Boolean(e.token)),
        from: g.sms.from || (g.sms.provider === null ? e.from : ''),
        lowCreditWarn: g.sms.lowCreditWarn,
        source: this.providerSource,
      },
      email: { host: g.email.host, port: g.email.port, security: g.email.security, username: g.email.username, passwordSet: Boolean(g.email.passwordEnc), fromAddress: g.email.fromAddress, fromName: g.email.fromName },
      telegram: { tokenSet: Boolean(g.telegram.tokenEnc), chatId: g.telegram.chatId, alerts: g.telegram.alerts, dailySummary: g.telegram.dailySummary },
      monthlyReport: { enabled: g.monthlyReport.enabled, to: g.monthlyReport.to, lastSentMonth: g.monthlyReport.lastSentMonth },
    };
  }

  async setGateways(actor: AuthUser, input: GatewaySettingsInput, ip: string | null): Promise<GatewaySettings> {
    const g = await this.storedGateways();
    const secret = (v: string | undefined, current: string | null) => (v === undefined ? current : v.trim() ? encrypt(v.trim()) : null);
    const changed: string[] = [];
    if (input.sms) {
      const s = input.sms;
      if (s.provider !== undefined) g.sms.provider = s.provider;
      g.sms.tokenEnc = secret(s.token, g.sms.tokenEnc);
      if (s.from !== undefined) g.sms.from = s.from.trim().slice(0, 30);
      if (s.lowCreditWarn !== undefined) {
        if (!(Number.isInteger(s.lowCreditWarn) && s.lowCreditWarn >= 0 && s.lowCreditWarn <= 100000)) throw new BadRequestException('Low-credit warning is 0 to 100000');
        g.sms.lowCreditWarn = s.lowCreditWarn;
      }
      if (g.sms.provider && g.sms.provider !== 'log' && !g.sms.tokenEnc) throw new BadRequestException('Paste the token from your SMS account');
      if (g.sms.provider === 'sparrow' && !g.sms.from) throw new BadRequestException('Sparrow needs the sender identity they gave you');
      changed.push('sms');
    }
    if (input.email) {
      const m = input.email;
      if (m.host !== undefined) {
        if (m.host && !/^[a-z0-9.-]+$/i.test(m.host.trim())) throw new BadRequestException('Enter the SMTP host name, like smtp.gmail.com');
        g.email.host = m.host.trim();
      }
      if (m.port !== undefined) {
        if (!(Number.isInteger(m.port) && m.port > 0 && m.port < 65536)) throw new BadRequestException('Port is 1 to 65535');
        g.email.port = m.port;
      }
      if (m.security !== undefined) g.email.security = m.security;
      if (m.username !== undefined) g.email.username = m.username.trim().slice(0, 191);
      g.email.passwordEnc = secret(m.password, g.email.passwordEnc);
      if (m.fromAddress !== undefined) {
        if (m.fromAddress && !isEmail(m.fromAddress)) throw new BadRequestException('The “from” address is not an e-mail address');
        g.email.fromAddress = m.fromAddress.trim();
      }
      if (m.fromName !== undefined) g.email.fromName = m.fromName.trim().slice(0, 80);
      if (g.email.security === 'none' && g.email.username && !['localhost', '127.0.0.1'].includes(g.email.host)) throw new BadRequestException('Use STARTTLS or TLS: the password must not travel unencrypted');
      changed.push('email');
    }
    if (input.telegram) {
      const t = input.telegram;
      g.telegram.tokenEnc = secret(t.token, g.telegram.tokenEnc);
      if (t.chatId !== undefined) {
        if (t.chatId && !/^-?\d+$|^@[A-Za-z0-9_]{5,}$/.test(t.chatId.trim())) throw new BadRequestException('Chat ID is a number like -1001234567890, or @channelname');
        g.telegram.chatId = t.chatId.trim();
      }
      if (t.alerts !== undefined) g.telegram.alerts = t.alerts;
      if (t.dailySummary !== undefined) g.telegram.dailySummary = t.dailySummary;
      changed.push('telegram');
    }
    if (input.monthlyReport) {
      const r = input.monthlyReport;
      if (r.enabled !== undefined) g.monthlyReport.enabled = r.enabled;
      if (r.to !== undefined) {
        const list = r.to.map((x) => x.trim()).filter(Boolean);
        if (list.length > 5) throw new BadRequestException('Up to 5 addresses');
        const bad = list.find((x) => !isEmail(x));
        if (bad) throw new BadRequestException(`Not an e-mail address: ${bad}`);
        g.monthlyReport.to = list;
      }
      changed.push('monthlyReport');
    }
    await this.prisma.setting.upsert({ where: { key: GATEWAYS_KEY }, update: { value: g as unknown as Prisma.InputJsonValue, updatedById: actor.id }, create: { key: GATEWAYS_KEY, value: g as unknown as Prisma.InputJsonValue, updatedById: actor.id } });
    await this.refreshProvider();
    // Never log secrets: only which sections changed.
    await this.audit.log({ actor, action: 'settings.gateways', meta: { sections: changed }, ip });
    return this.getGateways();
  }

  async markMonthlyReportSent(month: string) {
    const g = await this.storedGateways();
    g.monthlyReport.lastSentMonth = month;
    await this.prisma.setting.upsert({ where: { key: GATEWAYS_KEY }, update: { value: g as unknown as Prisma.InputJsonValue }, create: { key: GATEWAYS_KEY, value: g as unknown as Prisma.InputJsonValue } });
  }

  async emailConfigured(): Promise<boolean> {
    const g = await this.storedGateways();
    return Boolean(g.email.host && g.email.fromAddress);
  }

  /** Sends an e-mail through the ISP's SMTP account and logs it. */
  async sendEmail(m: Omit<MailMessage, 'from'>, purpose: string): Promise<{ ok: boolean; error: string | null }> {
    const g = await this.storedGateways();
    const log = (status: 'SENT' | 'FAILED', error: string | null) =>
      this.prisma.smsMessage.create({ data: { channel: 'EMAIL', toNumber: m.to.join(', ').slice(0, 191), body: `${m.subject}\n\n${m.text}`.slice(0, 60000), purpose, status, provider: 'smtp', error } }).catch(() => undefined);
    if (!g.email.host || !g.email.fromAddress) {
      await log('FAILED', 'E-mail is not set up (Notifications → Gateway settings)');
      return { ok: false, error: 'E-mail is not set up yet: fill in Gateway settings → Email (SMTP)' };
    }
    try {
      await sendMail(
        { host: g.email.host, port: g.email.port, security: g.email.security, username: g.email.username || undefined, password: g.email.passwordEnc ? decrypt(g.email.passwordEnc) : undefined },
        { ...m, from: { address: g.email.fromAddress, name: g.email.fromName || undefined } },
      );
      await log('SENT', null);
      return { ok: true, error: null };
    } catch (e) {
      const error = (e as Error).message.slice(0, 255);
      await log('FAILED', error);
      return { ok: false, error };
    }
  }

  /** Sends a Telegram message to the staff chat, if set up. */
  async sendTelegramMessage(text: string, purpose: string, opts: { force?: boolean } = {}): Promise<{ ok: boolean; error: string | null }> {
    // Routed through the bot registry when that task has a bot and group (Notifications → Telegram bots).
    const task = purpose === 'ADMIN_ALERT' ? 'nas_alerts' : purpose === 'JOB' ? 'support_tickets' : null;
    if (task && (await this.hub.routes(task))) {
      const r = await this.hub.event(task, text);
      await this.prisma.smsMessage.create({ data: { channel: 'TELEGRAM', toNumber: `rule:${task}`, body: text.slice(0, 60000), purpose, status: r.ok ? 'SENT' : 'FAILED', provider: 'telegram', error: r.error } }).catch(() => undefined);
      return r;
    }
    const g = await this.storedGateways();
    if (!g.telegram.tokenEnc || !g.telegram.chatId) return { ok: false, error: 'Telegram is not set up yet: add the bot token and chat ID' };
    if (!opts.force && purpose === 'ADMIN_ALERT' && !g.telegram.alerts) return { ok: false, error: 'Staff alerts to Telegram are switched off' };
    const r = await sendTelegram({ token: decrypt(g.telegram.tokenEnc), chatId: g.telegram.chatId }, text);
    await this.prisma.smsMessage.create({ data: { channel: 'TELEGRAM', toNumber: g.telegram.chatId, body: text.slice(0, 60000), purpose, status: r.ok ? 'SENT' : 'FAILED', provider: 'telegram', error: r.error } }).catch(() => undefined);
    return r;
  }

  async telegramSettings() {
    const g = await this.storedGateways();
    return { configured: Boolean(g.telegram.tokenEnc && g.telegram.chatId) || (await this.hub.routes('nas_alerts')), dailySummary: g.telegram.dailySummary, lowCreditWarn: g.sms.lowCreditWarn, monthlyReport: g.monthlyReport };
  }

  /** Adds a message to the customer's portal Messages. */
  async inApp(customerId: string, title: string, body: string, kind: 'EVENT' | 'BROADCAST' | 'ANNOUNCEMENT' = 'EVENT', broadcastId?: string) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { code: true } });
    if (!c) return;
    await this.prisma.$transaction([
      this.prisma.customerMessage.create({ data: { customerId, kind, title: title.slice(0, 120), body } }),
      this.prisma.smsMessage.create({ data: { channel: 'INAPP', toNumber: c.code, body, purpose: kind === 'EVENT' ? title.slice(0, 16) : kind, customerId, status: 'SENT', provider: 'portal', broadcastId: broadcastId ?? null } }),
    ]);
  }

  /** Values every customer template can use. */
  async customerValues(customerId: string): Promise<Record<string, string | number> | null> {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, include: { plan: true } });
    if (!c) return null;
    const company = (await this.prisma.setting.findUnique({ where: { key: 'billing.settings' } }))?.value as { companyName?: string } | undefined;
    const tz = env().businessTimeZone;
    return {
      name: c.fullName.split(' ')[0],
      fullname: c.fullName,
      username: c.pppoeUsername,
      plan: c.plan?.name ?? '',
      expiry: c.expiresAt ? shortDate(c.expiresAt, tz) : '',
      days: c.expiresAt ? Math.max(0, Math.ceil((c.expiresAt.getTime() - Date.now()) / 86_400_000)) : '',
      amount: c.plan ? formatMoney(c.plan.price.toFixed(2), '').trim() : '',
      company: company?.companyName ?? 'Your ISP',
      isp: company?.companyName ?? 'Your ISP',
    };
  }

  /**
   * Customers whose ONT/router has not contacted the ACS for 2 hours (but less than 2 days, so long-dead
   * devices don't keep texting). One message per outage: the key includes the last contact time.
   */
  async ontOfflineNotices(now = Date.now()): Promise<number> {
    const s = await this.getSettings();
    if (!s.templates.ONT_OFFLINE.enabled) return 0;
    const devices = await this.prisma.device.findMany({
      where: { customerId: { not: null }, missingSince: null, lastInformAt: { lte: new Date(now - 2 * 3_600_000), gte: new Date(now - 48 * 3_600_000) }, customer: { status: 'ACTIVE' } },
      select: { id: true, customerId: true, lastInformAt: true },
      take: 2000,
    });
    let sent = 0;
    for (const d of devices) {
      const hours = Math.floor((now - d.lastInformAt!.getTime()) / 3_600_000);
      const r = await this.toCustomer('ONT_OFFLINE', d.customerId!, { hours }, { dedupeKey: `ONT:${d.id}:${d.lastInformAt!.toISOString()}`, respectQuietHours: true });
      if (r === 'sent') sent++;
    }
    return sent;
  }

  /** Sends a template to any number with sample values (Send test on each template). */
  async testTemplate(actor: AuthUser, input: { event: SmsEvent; to: string; text?: string; textNe?: string; language?: MessageLanguage }, ip: string | null) {
    const s = await this.getSettings();
    const t = { ...s.templates[input.event], ...(input.text !== undefined ? { text: input.text } : {}), ...(input.textNe !== undefined ? { textNe: input.textNe } : {}), ...(input.language ? { language: input.language } : {}) };
    const company = (await this.prisma.setting.findUnique({ where: { key: 'billing.settings' } }))?.value as { companyName?: string } | undefined;
    const text = composeMessage(t, { ...SAMPLE, company: company?.companyName ?? SAMPLE.company, isp: company?.companyName ?? SAMPLE.company }, s.signature, input.event);
    const r = await this.send({ to: input.to, text, purpose: 'TEST' });
    await this.audit.log({ actor, action: 'sms.test', meta: { to: input.to, event: input.event, result: r }, ip });
    return { result: r, text };
  }

  // ───────────────────────── Settings ─────────────────────────

  async getSettings(): Promise<SmsSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } });
    const saved = (row?.value as Partial<SmsSettings> | undefined) ?? {};
    return {
      ...DEFAULT_SMS_SETTINGS,
      ...saved,
      templates: Object.fromEntries(Object.entries(DEFAULT_SMS_SETTINGS.templates).map(([k, d]) => [k, { ...d, ...((saved.templates as Record<string, object> | undefined)?.[k] ?? {}) }])) as SmsSettings['templates'],
      quickMessages: saved.quickMessages ?? [],
      alerts: { ...DEFAULT_SMS_SETTINGS.alerts, ...(saved.alerts ?? {}) },
      alertContacts: saved.alertContacts ?? [],
    };
  }

  async setSettings(actor: AuthUser, input: Partial<SmsSettings>, ip: string | null): Promise<SmsSettings> {
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<SmsSettings>;
    const next = { ...(await this.getSettings()), ...clean };
    if (clean.adminPhones) {
      const bad = clean.adminPhones.filter((p) => !normalizeNepalMobile(p));
      if (bad.length) throw new BadRequestException(`Not a mobile number: ${bad.join(', ')}`);
      next.adminPhones = clean.adminPhones.map((p) => normalizeNepalMobile(p)!);
    }
    if (clean.alertContacts) {
      if (clean.alertContacts.length > 10) throw new BadRequestException('Up to 10 alert contacts');
      next.alertContacts = clean.alertContacts.map((c) => {
        const phone = normalizeNepalMobile(c.phone);
        if (!phone) throw new BadRequestException(`Not a mobile number: ${c.phone}`);
        const name = String(c.name ?? '').trim().slice(0, 40);
        if (!name) throw new BadRequestException('Give each alert contact a name');
        return { name, phone, enabled: Boolean(c.enabled) };
      });
    }
    next.alerts = Object.fromEntries(Object.keys(DEFAULT_SMS_SETTINGS.alerts).map((k) => [k, Boolean((next.alerts as unknown as Record<string, unknown>)[k])])) as unknown as SmsSettings['alerts'];
    if (!(Number.isInteger(next.alertDailyLimit) && next.alertDailyLimit >= 0 && next.alertDailyLimit <= 500)) throw new BadRequestException('Daily alert limit is 0 to 500');
    if (!(next.reminderDays >= 1 && next.reminderDays <= 15)) throw new BadRequestException('Send reminders 1 to 15 days before expiry');
    for (const h of [next.quietStart, next.quietEnd]) if (!(Number.isInteger(h) && h >= 0 && h <= 23)) throw new BadRequestException('Quiet hours are 0 to 23');
    for (const [k, t] of Object.entries(next.templates)) {
      if (!t.text?.trim()) throw new BadRequestException(`The ${k} message is empty`);
      if (t.text.length > 612) throw new BadRequestException(`The ${k} message is too long (4 SMS maximum)`);
      if (t.textNe && t.textNe.length > 612) throw new BadRequestException(`The Nepali ${k} message is too long (4 SMS maximum)`);
      if (t.language && !['en', 'ne', 'both'].includes(t.language)) throw new BadRequestException('Language is English, Nepali or both');
    }
    next.signature = String(next.signature ?? '').trim();
    if (next.signature.length > 60) throw new BadRequestException('The signature is at most 60 characters');
    if (/[^\x20-\x7e]/.test(next.signature)) throw new BadRequestException('Signature: plain English letters only (it counts toward SMS length)');
    next.manualAllowed = Boolean(next.manualAllowed);
    next.quickMessages = (next.quickMessages ?? []).map((q) => ({ title: String(q.title ?? '').trim().slice(0, 40), text: String(q.text ?? '').trim() }));
    if (next.quickMessages.length > 10) throw new BadRequestException('Up to 10 quick messages');
    for (const q of next.quickMessages) {
      if (!q.title || !q.text) throw new BadRequestException('Each quick message needs a title and a text');
      if (q.text.length > 612) throw new BadRequestException(`Quick message “${q.title}” is too long`);
    }
    await this.prisma.setting.upsert({ where: { key: KEY }, update: { value: next as unknown as Prisma.InputJsonValue, updatedById: actor.id }, create: { key: KEY, value: next as unknown as Prisma.InputJsonValue, updatedById: actor.id } });
    await this.audit.log({ actor, action: 'settings.sms', meta: { fields: Object.keys(clean) }, ip });
    return next;
  }

  inQuietHours(s: SmsSettings): boolean {
    const h = localHour(env().businessTimeZone);
    return s.quietStart > s.quietEnd ? h >= s.quietStart || h < s.quietEnd : h >= s.quietStart && h < s.quietEnd;
  }

  // ───────────────────────── Sending ─────────────────────────

  /**
   * Sends one SMS and logs it. A dedupe key is claimed before sending, so two workers can't both send
   * the same reminder; if sending then fails, the failure is recorded under that key.
   */
  async send(input: SendInput): Promise<SendOutcome> {
    const s = await this.getSettings();
    if (input.respectQuietHours && this.inQuietHours(s)) return 'quiet_hours';
    const to = normalizeNepalMobile(input.to);
    const provider = this.sms.name;
    if (!to) {
      if (input.dedupeKey) {
        await this.prisma.smsMessage.create({ data: { toNumber: String(input.to ?? '').slice(0, 20), body: input.text, purpose: input.purpose, customerId: input.customerId ?? null, dedupeKey: input.dedupeKey, status: 'SKIPPED', provider, error: 'No valid mobile number', broadcastId: input.broadcastId ?? null } }).catch(() => undefined);
      }
      return 'invalid_number';
    }
    let row;
    try {
      row = await this.prisma.smsMessage.create({ data: { toNumber: to, body: input.text, purpose: input.purpose, customerId: input.customerId ?? null, dedupeKey: input.dedupeKey ?? null, status: 'SKIPPED', provider, broadcastId: input.broadcastId ?? null } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return 'duplicate';
      throw e;
    }
    const r = await this.sms.send(to, input.text);
    await this.prisma.smsMessage.update({ where: { id: row.id }, data: { status: r.ok ? 'SENT' : 'FAILED', providerRef: r.ref, error: r.error } });
    if (!r.ok) this.logger.warn(`SMS to ${to} failed: ${r.error}`);
    return r.ok ? 'sent' : 'failed';
  }

  /** Sends a customer the message for an event, if that event is turned on. */
  async toCustomer(event: SmsEvent, customerId: string, values: Record<string, string | number | null>, opts: { dedupeKey?: string; respectQuietHours?: boolean } = {}): Promise<SendOutcome> {
    const s = await this.getSettings();
    const t = s.templates[event];
    if (!t?.enabled) return 'disabled';
    const base = await this.customerValues(customerId);
    if (!base) return 'invalid_number';
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { phone: true } });
    // The one-time portal code is never signed or copied into the portal.
    const isCode = event === 'PORTAL_CODE';
    const text = composeMessage(t, { ...base, ...values }, isCode ? '' : s.signature, event);
    if (t.inApp && !isCode) {
      // Same dedupe as the SMS: only add it once.
      const already = opts.dedupeKey ? await this.prisma.smsMessage.findUnique({ where: { dedupeKey: opts.dedupeKey }, select: { id: true } }) : null;
      if (!already) await this.inApp(customerId, SMS_EVENT_INFO[event].title, composeMessage(t, { ...base, ...values }, '', event)).catch((e) => this.logger.warn(`In-app message failed: ${e}`));
    }
    if (t.sms === false) return 'disabled';
    if (t.delivery === 'approve' && !isCode) return this.queue({ to: c?.phone, text, purpose: event, customerId, dedupeKey: opts.dedupeKey });
    return this.send({ to: c?.phone, text, purpose: event, customerId, ...opts });
  }

  // ───────────────────────── Prepared SMS waiting for staff (To send) ─────────────────────────

  /** Prepares an SMS for staff to send by hand. The dedupe key stops the same one being prepared twice. */
  private async queue(input: { to: string | null | undefined; text: string; purpose: string; customerId: string; dedupeKey?: string }): Promise<SendOutcome> {
    const to = normalizeNepalMobile(input.to);
    try {
      await this.prisma.smsMessage.create({
        data: { toNumber: to ?? String(input.to ?? '').slice(0, 20), body: input.text, purpose: input.purpose, customerId: input.customerId, dedupeKey: input.dedupeKey ?? null, status: to ? 'PENDING' : 'SKIPPED', provider: this.sms.name, error: to ? null : 'No valid mobile number' },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return 'duplicate';
      throw e;
    }
    return to ? 'queued' : 'invalid_number';
  }

  /** Prepared messages that no longer make sense (the customer renewed, or the promise was kept) are set aside. */
  private async discardStale(): Promise<number> {
    const rows = await this.prisma.smsMessage.findMany({ where: { status: 'PENDING', purpose: { in: ['EXPIRY_REMINDER', 'EXPIRED', 'RENEW_REMINDER', 'PROMISE_REMINDER'] } }, select: { id: true, purpose: true, dedupeKey: true, customerId: true, createdAt: true } });
    if (!rows.length) return 0;
    const customers = await this.prisma.customer.findMany({ where: { id: { in: rows.map((r) => r.customerId!).filter(Boolean) } }, select: { id: true, expiresAt: true, status: true } });
    const byId = new Map(customers.map((c) => [c.id, c]));
    const stale: string[] = [];
    for (const r of rows) {
      const c = r.customerId ? byId.get(r.customerId) : undefined;
      if (!c) { stale.push(r.id); continue; }
      if (r.purpose === 'PROMISE_REMINDER') {
        const paid = await this.prisma.payment.count({ where: { customerId: c.id, status: 'COMPLETED', completedAt: { gte: r.createdAt } } });
        const open = await this.prisma.invoice.count({ where: { customerId: c.id, status: { in: ['UNPAID', 'PARTIAL'] } } });
        if (paid && !open) stale.push(r.id);
        continue;
      }
      // Reminder keys end with the expiry date they were about; a renewal moves the date on.
      const keyDate = r.dedupeKey?.split(':').slice(2).join(':');
      if (keyDate && c.expiresAt && c.expiresAt.toISOString() !== keyDate && c.expiresAt > new Date()) stale.push(r.id);
    }
    if (stale.length) await this.prisma.smsMessage.updateMany({ where: { id: { in: stale }, status: 'PENDING' }, data: { status: 'DISCARDED', error: 'No longer needed: the customer renewed or paid' } });
    return stale.length;
  }

  async pending(q: { event?: string; q?: string }): Promise<PendingSmsDto[]> {
    await this.discardStale();
    const term = q.q?.trim();
    const rows = await this.prisma.smsMessage.findMany({
      where: { status: 'PENDING', ...(q.event ? { purpose: q.event } : {}), ...(term ? { OR: [{ toNumber: { contains: term } }, { body: { contains: term } }] } : {}) },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const ids = [...new Set(rows.map((r) => r.customerId).filter((x): x is string => Boolean(x)))];
    const [customers, owed] = await Promise.all([
      this.prisma.customer.findMany({ where: { id: { in: ids } }, include: { branch: { select: { name: true } } } }),
      this.prisma.invoice.groupBy({ by: ['customerId'], where: { customerId: { in: ids }, status: { in: ['UNPAID', 'PARTIAL'] } }, _sum: { total: true, amountPaid: true } }),
    ]);
    const byId = new Map(customers.map((c) => [c.id, c]));
    const due = new Map(owed.map((o) => [o.customerId, Number(o._sum.total ?? 0) - Number(o._sum.amountPaid ?? 0)]));
    return rows
      .filter((r) => r.customerId && byId.has(r.customerId))
      .map((r) => {
        const c = byId.get(r.customerId!)!;
        return {
          id: r.id,
          event: r.purpose,
          eventTitle: SMS_EVENT_INFO[r.purpose as SmsEvent]?.title ?? r.purpose,
          text: r.body,
          phone: normalizeNepalMobile(c.phone),
          customer: { id: c.id, code: c.code, fullName: c.fullName, pppoeUsername: c.pppoeUsername, branchName: c.branch?.name ?? null },
          now: { daysLeft: c.expiresAt ? Math.ceil((c.expiresAt.getTime() - Date.now()) / 86_400_000) : null, due: (due.get(c.id) ?? 0).toFixed(2), status: c.status },
          createdAt: r.createdAt.toISOString(),
        };
      });
  }

  async pendingCount(): Promise<number> {
    return this.prisma.smsMessage.count({ where: { status: 'PENDING' } });
  }

  /** Staff pressed Send: sends to the customer's registered number now, with the (possibly edited) text. */
  async sendPending(actor: AuthUser, id: string, text: string | undefined, ip: string | null): Promise<{ result: 'sent' | 'failed'; error: string | null }> {
    const row = await this.prisma.smsMessage.findUnique({ where: { id } });
    if (!row || row.status !== 'PENDING') throw new BadRequestException('This message was already sent or set aside');
    const c = row.customerId ? await this.prisma.customer.findUnique({ where: { id: row.customerId }, select: { phone: true } }) : null;
    const to = normalizeNepalMobile(c?.phone ?? row.toNumber);
    if (!to) throw new BadRequestException('The customer has no valid mobile number. Add one on their profile first.');
    const body = (text ?? row.body).trim();
    if (!body) throw new BadRequestException('The message is empty');
    if (body.length > 612) throw new BadRequestException('The message is too long (4 SMS maximum)');
    // Claim it first, so two staff pressing Send at once can't both send it.
    const claimed = await this.prisma.smsMessage.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'SKIPPED', toNumber: to, body, provider: this.sms.name } });
    if (!claimed.count) throw new BadRequestException('This message was already sent or set aside');
    const r = await this.sms.send(to, body);
    await this.prisma.smsMessage.update({ where: { id }, data: { status: r.ok ? 'SENT' : 'FAILED', providerRef: r.ref, error: r.error } });
    await this.audit.log({ actor, action: 'sms.sent_by_staff', entityType: 'customer', entityId: row.customerId ?? undefined, meta: { event: row.purpose, edited: body !== row.body, result: r.ok ? 'sent' : 'failed' }, ip });
    return { result: r.ok ? 'sent' : 'failed', error: r.error };
  }

  async discardPending(actor: AuthUser, id: string, ip: string | null) {
    const r = await this.prisma.smsMessage.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'DISCARDED', error: `Not sent (${actor.label})` } });
    if (!r.count) throw new BadRequestException('This message was already sent or set aside');
    await this.audit.log({ actor, action: 'sms.discarded', meta: { id }, ip });
    return { ok: true };
  }

  // ───────────────────────── Event hooks (called by other modules) ─────────────────────────

  async paymentReceived(paymentId: string) {
    const p = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { customer: true } });
    if (!p || p.status !== 'COMPLETED') return;
    const tz = env().businessTimeZone;
    await this.toCustomer(
      'PAYMENT',
      p.customerId,
      { amount: formatMoney(p.amount.toFixed(2), '').trim(), receipt: p.receiptNo ?? '', expiry: p.customer.expiresAt ? shortDate(p.customer.expiresAt, tz) : '' },
      { dedupeKey: `PAY:${p.id}` },
    ).catch((e) => this.logger.warn(`Payment SMS failed: ${e}`));

    // Dues cleared: this payment finished paying something that was owed (an overdue renewal, a credit
    // recharge or a charge), and nothing is left open.
    const open = await this.prisma.invoice.count({ where: { customerId: p.customerId, status: { in: ['UNPAID', 'PARTIAL'] } } });
    if (open) return;
    const settled = await this.prisma.invoice.findMany({ where: { customerId: p.customerId, status: 'PAID', paidAt: { gte: new Date(p.createdAt.getTime() - 5000) } }, select: { kind: true, dueDate: true, paidAt: true, creditGivenAt: true } });
    const wasDue = settled.some((i) => i.kind !== 'RENEWAL' || i.creditGivenAt || (i.dueDate && i.paidAt && i.dueDate < i.paidAt));
    if (!wasDue) return;
    await this.toCustomer('DUES_CLEARED', p.customerId, { amount: formatMoney(p.amount.toFixed(2), '').trim(), receipt: p.receiptNo ?? '', expiry: p.customer.expiresAt ? shortDate(p.customer.expiresAt, tz) : '' }, { dedupeKey: `DUE:${p.id}` }).catch((e) => this.logger.warn(`Dues-cleared SMS failed: ${e}`));
  }

  /** A charge (manual invoice) was added to the customer. */
  async chargeAdded(invoiceId: string) {
    const inv = await this.prisma.invoice.findUnique({ where: { id: invoiceId }, include: { items: true } });
    if (!inv || inv.status === 'VOID' || inv.status === 'PAID') return;
    const owed = await this.prisma.invoice.aggregate({ where: { customerId: inv.customerId, status: { in: ['UNPAID', 'PARTIAL'] } }, _sum: { total: true, amountPaid: true } });
    const balance = Number(owed._sum.total ?? 0) - Number(owed._sum.amountPaid ?? 0);
    await this.toCustomer(
      'CHARGE_ADDED',
      inv.customerId,
      { amount: formatMoney(inv.total.toFixed(2), '').trim(), item: inv.items.map((i) => i.description).join(', ').slice(0, 60), balance: formatMoney(balance.toFixed(2), '').trim() },
      { dedupeKey: `CHG:${inv.id}` },
    ).catch((e) => this.logger.warn(`Charge SMS failed: ${e}`));
  }

  // ───────────────────────── Scheduled messages ─────────────────────────

  private async once(name: string, fn: () => Promise<void>) {
    if (!env().jobsEnabled || this.running.has(name)) return;
    this.running.add(name);
    try {
      await fn();
    } catch (e) {
      this.logger.warn(`Job ${name} failed: ${(e as Error).message}`);
    } finally {
      this.running.delete(name);
    }
  }

  // ───────────────────────── Automation rules ─────────────────────────

  async getAutomation(): Promise<AutomationSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: 'automation' } });
    const v = (row?.value as Partial<AutomationSettings> | undefined) ?? {};
    // Before this page existed, the reminder lead time lived in the SMS settings.
    const legacyDays = (await this.getSettings()).reminderDays;
    return {
      remindBefore: { ...DEFAULT_AUTOMATION.remindBefore, days: legacyDays, ...(v.remindBefore ?? {}) },
      remindAfter: { ...DEFAULT_AUTOMATION.remindAfter, ...(v.remindAfter ?? {}) },
      autoExpire: { ...DEFAULT_AUTOMATION.autoExpire, ...(v.autoExpire ?? {}) },
    };
  }

  async setAutomation(actor: AuthUser, input: AutomationSettings, ip: string | null): Promise<AutomationSettings> {
    const ok = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
    if (!ok(input.remindBefore.days, 30)) throw new BadRequestException('Remind 1 to 30 days before the package ends');
    if (!(Number.isInteger(input.remindAfter.days) && input.remindAfter.days >= 0 && input.remindAfter.days <= 30)) throw new BadRequestException('Remind 0 to 30 days after the package ended');
    const value = { remindBefore: { enabled: Boolean(input.remindBefore.enabled), days: input.remindBefore.days }, remindAfter: { enabled: Boolean(input.remindAfter.enabled), days: input.remindAfter.days }, autoExpire: { enabled: Boolean(input.autoExpire.enabled) } };
    await this.prisma.setting.upsert({ where: { key: 'automation' }, update: { value, updatedById: actor.id }, create: { key: 'automation', value, updatedById: actor.id } });
    await this.audit.log({ actor, action: 'settings.automation', meta: value, ip });
    return value;
  }

  /** Lines whose package ends within the reminder window and haven't paid ahead. */
  private async remindBeforeTargets(a: AutomationSettings, now: number) {
    const rows = await this.prisma.customer.findMany({
      where: { status: 'ACTIVE', expiresAt: { gt: new Date(now), lte: new Date(now + a.remindBefore.days * 86_400_000) }, phone: { not: null } },
      include: { plan: true },
      take: 1000,
    });
    return rows.filter((c) => !(c.plan && c.creditBalance.greaterThanOrEqualTo(c.plan.price)));
  }

  /** Lines whose package ended between N and N+1 days ago and are still not renewed. */
  private remindAfterTargets(a: AutomationSettings, now: number) {
    return this.prisma.customer.findMany({
      where: {
        status: { in: ['EXPIRED', 'ACTIVE'] },
        expiresAt: { lte: new Date(now - a.remindAfter.days * 86_400_000), gt: new Date(now - (a.remindAfter.days + 1) * 86_400_000) },
        phone: { not: null },
      },
      include: { plan: true },
      take: 1000,
    });
  }

  async automationPreview(): Promise<AutomationPreview> {
    const a = await this.getAutomation();
    const now = Date.now();
    const notSent = async (rows: { id: string; expiresAt: Date | null }[], prefix: string) => {
      if (!rows.length) return 0;
      const keys = rows.map((c) => `${prefix}:${c.id}:${c.expiresAt!.toISOString()}`);
      const sent = await this.prisma.smsMessage.count({ where: { dedupeKey: { in: keys } } });
      return rows.length - sent;
    };
    const [before, after, toExpire, expiredLog, sms] = await Promise.all([
      a.remindBefore.enabled ? this.remindBeforeTargets(a, now) : Promise.resolve([]),
      a.remindAfter.enabled ? this.remindAfterTargets(a, now) : Promise.resolve([]),
      a.autoExpire.enabled ? this.prisma.customer.count({ where: { status: 'ACTIVE', expiresAt: { lte: new Date(now) } } }) : Promise.resolve(0),
      this.prisma.auditLog.findMany({ where: { action: 'customer.expired' }, orderBy: { createdAt: 'desc' }, take: 15 }),
      this.prisma.smsMessage.findMany({ where: { purpose: { in: ['EXPIRY_REMINDER', 'EXPIRED'] } }, orderBy: { createdAt: 'desc' }, take: 15 }),
    ]);
    const names = new Map(
      (await this.prisma.customer.findMany({ where: { id: { in: expiredLog.map((e) => e.entityId!).filter(Boolean) } }, select: { id: true, pppoeUsername: true } })).map((c) => [c.id, c.pppoeUsername]),
    );
    const recent: AutomationPreview['recent'] = [
      ...expiredLog.map((e) => ({
        at: e.createdAt.toISOString(),
        kind: 'expired' as const,
        detail: `${names.has(e.entityId ?? '') ? `Line "${names.get(e.entityId ?? '')}"` : 'A line since deleted'} expired (package ended ${String((e.meta as { expiresAt?: string } | null)?.expiresAt ?? '').slice(0, 10)}); RADIUS access stopped.`,
        by: 'system',
      })),
      ...sms.map((m) => ({ at: m.createdAt.toISOString(), kind: m.purpose === 'EXPIRED' ? ('ended_notice' as const) : ('reminder' as const), detail: `${m.purpose === 'EXPIRED' ? 'Ended notice' : 'Reminder'} to ${m.toNumber}: ${m.status.toLowerCase()}`, by: 'system' })),
    ]
      .sort((x, y) => y.at.localeCompare(x.at))
      .slice(0, 15);
    return { settings: a, remindBefore: await notSent(before, 'REM'), remindAfter: await notSent(after, 'EXP'), toExpire, recent };
  }

  /** Expiry reminders and "ended" notices, as set on the Automation page. Each goes out once per expiry date. */
  async sendCustomerReminders(): Promise<{ reminders: number; expired: number }> {
    const a = await this.getAutomation();
    const tz = env().businessTimeZone;
    const now = Date.now();
    const out = { reminders: 0, expired: 0 };
    const soon = a.remindBefore.enabled ? await this.remindBeforeTargets(a, now) : [];
    for (const c of soon) {
      // Customers already paid up (credit covers the plan) don't need a reminder.
      if (c.plan && c.creditBalance.greaterThanOrEqualTo(c.plan.price)) continue;
      const days = Math.max(1, Math.ceil((c.expiresAt!.getTime() - now) / 86_400_000));
      const r = await this.toCustomer('EXPIRY_REMINDER', c.id, { expiry: shortDate(c.expiresAt!, tz), days, amount: c.plan ? formatMoney(c.plan.price.toFixed(2), '').trim() : '' }, { dedupeKey: `REM:${c.id}:${c.expiresAt!.toISOString()}`, respectQuietHours: true });
      if (r === 'sent' || r === 'failed' || r === 'queued') out.reminders++;
    }
    const lapsed = a.remindAfter.enabled ? await this.remindAfterTargets(a, now) : [];
    for (const c of lapsed) {
      const r = await this.toCustomer('EXPIRED', c.id, { amount: c.plan ? formatMoney(c.plan.price.toFixed(2), '').trim() : '' }, { dedupeKey: `EXP:${c.id}:${c.expiresAt!.toISOString()}`, respectQuietHours: true });
      if (r === 'sent' || r === 'failed' || r === 'queued') out.expired++;
    }
    return out;
  }

  /** Numbers that get staff alerts: enabled alert contacts plus the older staff-number list. */
  private alertRecipients(s: SmsSettings): string[] {
    return [...new Set([...s.alertContacts.filter((c) => c.enabled).map((c) => c.phone), ...s.adminPhones])];
  }

  /**
   * Texts a staff alert to every alert contact, at most once per `key`, within the daily limit.
   * Over the limit, it is recorded as skipped instead of sent.
   */
  async sendStaffAlert(summary: string, key: string): Promise<{ sent: number; skipped: number }> {
    const s = await this.getSettings();
    const out = { sent: 0, skipped: 0 };
    if (!s.templates.ADMIN_ALERT.enabled) return out;
    const text = renderTemplate(s.templates.ADMIN_ALERT.text, { summary }).slice(0, 459);
    const tg = await this.telegramSettings();
    if (tg.configured) {
      const already = await this.prisma.smsMessage.findFirst({ where: { channel: 'TELEGRAM', purpose: 'ADMIN_ALERT', body: text, createdAt: { gte: new Date(Date.now() - 3_600_000) } }, select: { id: true } });
      if (!already) await this.sendTelegramMessage(text, 'ADMIN_ALERT').catch(() => undefined);
    }
    const npt = 345 * 60_000;
    const midnight = new Date(Math.floor((Date.now() + npt) / 86_400_000) * 86_400_000 - npt);
    for (const phone of this.alertRecipients(s)) {
      const today = await this.prisma.smsMessage.count({ where: { purpose: 'ADMIN_ALERT', status: 'SENT', createdAt: { gte: midnight } } });
      if (s.alertDailyLimit > 0 && today >= s.alertDailyLimit) {
        await this.prisma.smsMessage
          .create({ data: { toNumber: phone, body: text, purpose: 'ADMIN_ALERT', dedupeKey: `ADMIN:${phone}:${key}`, status: 'SKIPPED', provider: this.sms.name, error: 'Daily alert limit reached' } })
          .catch(() => undefined);
        out.skipped++;
        continue;
      }
      const r = await this.send({ to: phone, text, purpose: 'ADMIN_ALERT', dedupeKey: `ADMIN:${phone}:${key}` });
      if (r === 'sent') out.sent++;
    }
    return out;
  }

  /**
   * Router went down or came back. One message per change; a router that keeps flapping
   * sends one message, then stays quiet until it has been stable for an hour.
   */
  async routerAlert(router: { id: string; name: string; nasIp: string }, up: boolean, detail: string) {
    const s = await this.getSettings();
    if (!s.alerts.routers) return;
    const row = await this.prisma.setting.findUnique({ where: { key: ALERTED_KEY } });
    const alerted = { ...((row?.value as Record<string, string> | undefined) ?? {}) };
    const k = `ROUTER:${router.id}`;
    const [lastState, lastAt] = (alerted[k] ?? '').split('|');
    const now = Date.now();
    const state = up ? 'up' : 'down';
    if (lastState === state) return;
    // Back up after a down we told them about always goes out; otherwise wait out flapping.
    if (!(up && lastState === 'down') && lastAt && now - Date.parse(lastAt) < 3_600_000) return;
    if (up && !lastState) return; // never reported down: nothing to say
    await this.sendStaffAlert(up ? `Router ${router.name} (${router.nasIp}) is back up.` : `Router ${router.name} (${router.nasIp}) is down: ${detail}`.slice(0, 200), `${k}:${state}:${new Date(now).toISOString().slice(0, 16)}`);
    alerted[k] = `${state}|${new Date(now).toISOString()}`;
    await this.prisma.setting.upsert({ where: { key: ALERTED_KEY }, update: { value: alerted }, create: { key: ALERTED_KEY, value: alerted } });
  }

  /**
   * One digest SMS to staff listing things that went wrong since the last one: ONTs with weak signal or mostly
   * silent, open network incidents and low stock. Each item is repeated at most once a day while it lasts.
   */
  async sendAdminDigest(): Promise<string | null> {
    const s = await this.getSettings();
    if (!s.templates.ADMIN_ALERT.enabled || !this.alertRecipients(s).length) return null;
    const thresholds = ((await this.prisma.setting.findUnique({ where: { key: 'optical.thresholds' } }))?.value as { weakBelow?: number } | undefined) ?? {};
    const weakBelow = thresholds.weakBelow ?? -27;
    const row = await this.prisma.setting.findUnique({ where: { key: ALERTED_KEY } });
    const alerted = { ...((row?.value as Record<string, string> | undefined) ?? {}) };
    const fresh = (key: string) => !alerted[key] || Date.now() - new Date(alerted[key]).getTime() > RE_ALERT_MS;

    const dayAgo = new Date(Date.now() - 86_400_000);
    const [weak, incidents, items, ontTotal, ontSilent] = await Promise.all([
      s.alerts.ontWeak ? this.prisma.device.findMany({ where: { rxPowerDbm: { lte: weakBelow }, missingSince: null }, include: { customer: { select: { code: true } } }, take: 50 }) : [],
      s.alerts.incidents ? this.prisma.incident.findMany({ where: { state: 'OPEN' }, take: 20 }) : [],
      s.alerts.lowStock ? this.prisma.inventoryItem.findMany({ include: { serials: { where: { status: 'IN_STOCK' }, select: { id: true } } } }) : [],
      this.prisma.device.count({ where: { missingSince: null } }),
      this.prisma.device.count({ where: { missingSince: null, OR: [{ lastInformAt: null }, { lastInformAt: { lt: dayAgo } }] } }),
    ]);
    const parts: string[] = [];
    const newWeak = weak.filter((d) => fresh(`WEAK:${d.id}`));
    if (newWeak.length) parts.push(`${newWeak.length} ONT weak signal (${newWeak.slice(0, 3).map((d) => `${d.customer?.code ?? d.serialNumber} ${d.rxPowerDbm}dBm`).join(', ')}${newWeak.length > 3 ? '…' : ''})`);
    const newInc = incidents.filter((i) => fresh(`INC:${i.id}`));
    if (newInc.length) parts.push(`${newInc.length} network alert (${newInc.slice(0, 2).map((i) => i.title).join('; ')})`);
    const low = items.filter((i) => {
      const stock = i.trackSerials ? i.serials.length : Number(i.quantity);
      return Number(i.reorderLevel) > 0 && stock <= Number(i.reorderLevel) && fresh(`STOCK:${i.id}`);
    });
    if (low.length) parts.push(`low stock: ${low.slice(0, 3).map((i) => i.name).join(', ')}`);
    const lowWallets = s.alerts.lowWallet
      ? (await this.prisma.wallet.findMany({ where: { status: 'ACTIVE', lowBalanceAlert: { not: null } } })).filter((w) => w.balance.lessThan(w.lowBalanceAlert!) && fresh(`WALLET:${w.id}`))
      : [];
    if (lowWallets.length) parts.push(`low wallet balance: ${lowWallets.slice(0, 3).map((w) => `${w.name} ${w.balance.toFixed(0)}`).join(', ')}`);
    // Half or more ONTs silent for a day usually means the ACS or the network path to it is down.
    let silentChange: 'down' | 'up' | null = null;
    if (s.alerts.ontsSilent && ontTotal >= 2) {
      const silent = ontSilent * 2 >= ontTotal;
      if (silent && alerted.CPE_SILENT !== 'down') {
        parts.push(`${ontSilent} of ${ontTotal} ONTs have not contacted the ACS for a day`);
        silentChange = 'down';
      } else if (!silent && alerted.CPE_SILENT === 'down') {
        parts.push('ONTs are contacting the ACS again');
        silentChange = 'up';
      }
    }
    if (!parts.length) return null;

    const summary = parts.join('. ');
    await this.sendStaffAlert(summary, `DIGEST:${new Date().toISOString().slice(0, 13)}`);
    const stamp = new Date().toISOString();
    for (const d of newWeak) alerted[`WEAK:${d.id}`] = stamp;
    for (const i of newInc) alerted[`INC:${i.id}`] = stamp;
    for (const i of low) alerted[`STOCK:${i.id}`] = stamp;
    for (const w of lowWallets) alerted[`WALLET:${w.id}`] = stamp;
    if (silentChange) alerted.CPE_SILENT = silentChange;
    await this.prisma.setting.upsert({ where: { key: ALERTED_KEY }, update: { value: alerted }, create: { key: ALERTED_KEY, value: alerted } });
    return renderTemplate(s.templates.ADMIN_ALERT.text, { summary });
  }

  @Cron(CronExpression.EVERY_30_MINUTES)
  reminderJob() {
    return this.once('sms-reminders', async () => {
      const r = await this.sendCustomerReminders();
      if (r.reminders || r.expired) this.logger.log(`SMS: ${r.reminders} expiry reminders, ${r.expired} expired notices`);
    });
  }

  @Cron(CronExpression.EVERY_HOUR)
  digestJob() {
    return this.once('admin-digest', async () => {
      await this.sendAdminDigest();
    });
  }

  // ───────────────────────── Reads ─────────────────────────

  async log(q: { purpose?: string; status?: string; channel?: string; q?: string; broadcastId?: string; page: number; pageSize: number }) {
    const term = q.q?.trim();
    const where: Prisma.SmsMessageWhereInput = {
      ...(q.purpose ? { purpose: q.purpose } : {}),
      ...(q.status ? { status: q.status as SmsMessageDto['status'] } : {}),
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.broadcastId ? { broadcastId: q.broadcastId } : {}),
      ...(term ? { OR: [{ toNumber: { contains: term } }, { body: { contains: term } }] } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.smsMessage.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.smsMessage.count({ where }),
    ]);
    return {
      items: rows.map((m): SmsMessageDto & { channel: string; customerId: string | null } => ({ id: m.id, channel: m.channel, toNumber: m.toNumber, body: m.body, purpose: m.purpose, status: m.status, provider: m.provider, error: m.error, customerId: m.customerId, createdAt: m.createdAt.toISOString() })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async status(): Promise<SmsStatusDto> {
    const since = new Date(Date.now() - 86_400_000);
    const [sent, failed] = await Promise.all([
      this.prisma.smsMessage.count({ where: { status: 'SENT', createdAt: { gte: since } } }),
      this.prisma.smsMessage.count({ where: { status: 'FAILED', createdAt: { gte: since } } }),
    ]);
    return {
      provider: this.sms.name,
      configured: this.sms.name !== 'log',
      credits: await this.sms.credits().catch(() => null),
      sentToday: sent,
      failedToday: failed,
    };
  }

  async test(actor: AuthUser, to: string, ip: string | null) {
    const r = await this.send({ to, text: 'Test message from your ISP portal.', purpose: 'TEST' });
    await this.audit.log({ actor, action: 'sms.test', meta: { to, result: r }, ip });
    return { result: r };
  }
}
