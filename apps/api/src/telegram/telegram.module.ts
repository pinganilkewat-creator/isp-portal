/**
 * Multi-bot Telegram: several bots, each task routed to its own group (and forum topic),
 * daily digests at a set time, alerts on events, and replies to commands typed in the group.
 *
 * Updates arrive by webhook when the API has a public HTTPS address (PUBLIC_API_URL),
 * otherwise by long polling (getUpdates), so it also works behind NAT on a Raspberry Pi.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Global,
  Headers,
  HttpCode,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  normalizeOntSerial,
  serialLabel,
  TELEGRAM_TASK_KEYS,
  TELEGRAM_TASKS,
  type NotificationLogDto,
  type NotificationRuleDto,
  type TelegramBotDto,
  type TelegramOverview,
  type TelegramTaskKey,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Public, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { decrypt, encrypt } from '../common/crypto';
import { env } from '../config/env';
import { toCsv } from '../lib/sheets/text-formats';
import { BOT_TOKEN_RE, tgCall, tgEsc as esc } from '../lib/telegram';
import { PrismaService } from '../prisma/prisma.service';

const NPT = 345 * 60_000;
const DAY = 86_400_000;
const nptDayStart = (offsetDays = 0) => new Date(Math.floor((Date.now() + NPT) / DAY) * DAY - NPT + offsetDays * DAY);
const nptDate = (d: Date) => new Date(d.getTime() + NPT).toISOString().slice(0, 10);
const npr = (n: number) => `NPR ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const MAX_ROWS = 30;
const MAX_CHARS = 3800;
const CHAT_RE = /^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a task sends: a title, summary lines (HTML), and optional rows (also exported as CSV). */
export interface Digest {
  title: string;
  lines: string[];
  headers?: string[];
  rows?: (string | number | null)[][];
  /** One HTML line per row (escape your values with tgEsc) */
  item?: (row: (string | number | null)[]) => string;
  empty?: string;
  file?: string;
}
export type DigestBuilder = (rule: { powerThresholdDbm: number }) => Promise<Digest>;

type Bot = { id: string; name: string; botUsername: string | null; tokenEnc: string; webhookSecret: string; isActive: boolean; mode: string; updateOffset: bigint };
type Target = { bot: Bot; chatId: string; threadId: number | null };
interface SendOpts { taskKey: string; direction?: 'outbound' | 'inbound_command'; replyTo?: number }

@Injectable()
export class TelegramHub implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Telegram');
  private readonly builders = new Map<string, DigestBuilder>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly pollers = new Map<string, AbortController>();
  private scheduling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    this.registerDigest('expiring_users', () => this.expiring());
    this.registerDigest('due_users', () => this.due());
    this.registerDigest('amount_collected', () => this.collected());
    this.registerDigest('power_high_users', (r) => this.powerHigh(r.powerThresholdDbm));
    this.registerDigest('nas_alerts', () => this.networkDown());
    this.registerDigest('support_tickets', () => this.openTickets());
  }

  /** Other modules (e.g. the ACS) add the digest for their task here. */
  registerDigest(key: TelegramTaskKey, fn: DigestBuilder) {
    this.builders.set(key, fn);
  }

  async onModuleInit() {
    await this.ensureRules().catch((e) => this.log.warn(`rules: ${(e as Error).message}`));
    await this.migrateLegacy().catch((e) => this.log.warn(`legacy config: ${(e as Error).message}`));
    if (!env().jobsEnabled) return;
    const bots = await this.prisma.telegramBot.findMany({ where: { isActive: true } }).catch(() => []);
    for (const b of bots) void this.activate(b.id);
  }

  onModuleDestroy() {
    for (const c of this.pollers.values()) c.abort();
  }

  private async ensureRules() {
    for (const t of TELEGRAM_TASKS) {
      await this.prisma.notificationRule.upsert({ where: { taskKey: t.key }, update: { taskLabel: t.label }, create: { taskKey: t.key, taskLabel: t.label } });
    }
  }

  /** The older single-bot setting (Notifications → Gateways) becomes the first bot, routed to network and job alerts. */
  private async migrateLegacy() {
    if ((await this.prisma.telegramBot.count()) > 0) return;
    const row = await this.prisma.setting.findUnique({ where: { key: 'gateways' } });
    const tg = (row?.value as { telegram?: { tokenEnc?: string | null; chatId?: string; alerts?: boolean } } | null)?.telegram;
    if (!tg?.tokenEnc || !tg.chatId) return;
    const token = decrypt(tg.tokenEnc);
    const bot = await this.prisma.telegramBot.create({ data: { name: 'Staff alerts bot', tokenEnc: tg.tokenEnc, tokenTail: token.slice(-4), webhookSecret: randomBytes(24).toString('hex') } });
    for (const key of ['nas_alerts', 'support_tickets']) {
      await this.prisma.notificationRule.update({ where: { taskKey: key }, data: { botId: bot.id, chatId: tg.chatId, isEnabled: tg.alerts !== false } });
    }
    this.log.log('Moved the Telegram gateway setting into the bot registry');
  }

  // ───────────────────────── Webhook or polling ─────────────────────────

  /** The public base URL for webhooks, or null to use long polling. */
  webhookBase(): string | null {
    const mode = process.env.TELEGRAM_MODE;
    if (mode === 'polling') return null;
    const u = env().publicApiUrl;
    if (mode === 'webhook') return u;
    return /^https:\/\//.test(u) && !/\/\/(localhost|127\.|10\.|192\.168\.|\[::1\])/.test(u) ? u : null;
  }

  /** Registers the webhook (or starts polling) for an active bot; stops everything for an inactive one. */
  async activate(botId: string): Promise<{ ok: boolean; error: string | null }> {
    this.pollers.get(botId)?.abort();
    this.pollers.delete(botId);
    const bot = await this.prisma.telegramBot.findUnique({ where: { id: botId } });
    if (!bot) return { ok: false, error: 'Bot not found' };
    const token = decrypt(bot.tokenEnc);
    if (!bot.isActive) {
      await tgCall(token, 'deleteWebhook', {});
      await this.prisma.telegramBot.update({ where: { id: botId }, data: { mode: 'off' } });
      return { ok: true, error: null };
    }
    const base = this.webhookBase();
    if (base) {
      const r = await tgCall(token, 'setWebhook', { url: `${base}/api/webhooks/telegram/${bot.id}`, secret_token: bot.webhookSecret, allowed_updates: ['message', 'channel_post'] });
      await this.prisma.telegramBot.update({ where: { id: botId }, data: { mode: r.ok ? 'webhook' : 'off', lastError: r.error } });
      return r;
    }
    const r = await tgCall(token, 'deleteWebhook', {});
    if (!env().jobsEnabled) {
      await this.prisma.telegramBot.update({ where: { id: botId }, data: { mode: 'off', lastError: 'Background jobs are off on this server, so commands are not read' } });
      return { ok: r.ok, error: r.error };
    }
    await this.prisma.telegramBot.update({ where: { id: botId }, data: { mode: 'polling', lastError: r.error } });
    const ctl = new AbortController();
    this.pollers.set(botId, ctl);
    void this.poll(botId, ctl.signal);
    return { ok: true, error: null };
  }

  private async poll(botId: string, signal: AbortSignal) {
    const timeout = Number(process.env.TELEGRAM_POLL_TIMEOUT ?? 25);
    while (!signal.aborted) {
      const bot = await this.prisma.telegramBot.findUnique({ where: { id: botId } }).catch(() => null);
      if (!bot?.isActive) return;
      const r = await tgCall<{ update_id: number }[]>(decrypt(bot.tokenEnc), 'getUpdates', { offset: Number(bot.updateOffset), timeout, allowed_updates: ['message', 'channel_post'] }, (timeout + 10) * 1000);
      if (signal.aborted) return;
      if (!r.ok) {
        await this.prisma.telegramBot.update({ where: { id: botId }, data: { lastError: r.error } }).catch(() => undefined);
        if (r.code === 409) await tgCall(decrypt(bot.tokenEnc), 'deleteWebhook', {});
        await sleep(r.code === 401 ? 60_000 : 5_000);
        continue;
      }
      const updates = r.result ?? [];
      if (!updates.length && timeout < 5) await sleep(500);
      for (const u of updates) await this.handleUpdate(bot, u as unknown as TgUpdate).catch((e) => this.log.warn(`update: ${(e as Error).message}`));
      if (updates.length) {
        await this.prisma.telegramBot.update({ where: { id: botId }, data: { updateOffset: BigInt(Math.max(...updates.map((u) => u.update_id)) + 1), lastError: null } }).catch(() => undefined);
      }
    }
  }

  /** Called by the webhook controller after the secret check. */
  async webhook(botId: string, secret: string | undefined, update: TgUpdate): Promise<void> {
    const bot = await this.prisma.telegramBot.findUnique({ where: { id: botId } });
    const a = Buffer.from(secret ?? '');
    const b = Buffer.from(bot?.webhookSecret ?? 'x');
    if (!bot || a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException();
    if (!bot.isActive) {
      await this.writeLog({ taskKey: 'command', direction: 'inbound_command', botId, chatId: String(update.message?.chat.id ?? ''), summary: (update.message?.text ?? '').slice(0, 200), status: 'ignored', error: 'Bot is switched off' });
      return;
    }
    void this.handleUpdate(bot, update).catch((e) => this.log.warn(`update: ${(e as Error).message}`));
  }

  // ───────────────────────── Commands ─────────────────────────

  private async handleUpdate(bot: Bot, u: TgUpdate) {
    const msg = u.message ?? u.channel_post;
    const text = msg?.text?.trim();
    if (!msg || !text?.startsWith('/')) return;
    const [head] = text.split(/\s+/);
    const [cmd, to] = head.slice(1).toLowerCase().split('@');
    if (to && bot.botUsername && to !== bot.botUsername.toLowerCase()) return; // for another bot in the group
    const chatId = String(msg.chat.id);
    const thread = msg.is_topic_message && msg.message_thread_id ? msg.message_thread_id : null;
    const allowed = await this.prisma.notificationRule.findMany({ where: { botId: bot.id, chatId: { not: '' } }, select: { chatId: true } });
    const ok = allowed.some((r) => r.chatId === chatId || (msg.chat.username && r.chatId.toLowerCase() === `@${msg.chat.username.toLowerCase()}`));
    if (!ok) {
      await this.writeLog({ taskKey: 'command', direction: 'inbound_command', botId: bot.id, chatId, summary: head.slice(0, 100), status: 'ignored', error: 'This chat is not set up for this bot' });
      return;
    }
    const task = TELEGRAM_TASKS.find((t) => t.command === `/${cmd}`);
    const target: Target = { bot, chatId, threadId: thread };
    if (!task) {
      const help = [
        `<b>Commands</b>`,
        ...TELEGRAM_TASKS.filter((t) => t.command).map((t) => `${t.command} — ${esc(t.hint)}`),
        '/help — this list',
      ].join('\n');
      await this.send(target, help, { taskKey: cmd === 'help' || cmd === 'start' ? 'help' : 'command', direction: 'inbound_command', replyTo: msg.message_id });
      return;
    }
    const rule = await this.prisma.notificationRule.findUnique({ where: { taskKey: task.key } });
    const digest = await this.build(task.key, Number(rule?.powerThresholdDbm ?? -27));
    await this.deliver(target, digest, { taskKey: task.key, direction: 'inbound_command', replyTo: msg.message_id });
  }

  // ───────────────────────── Sending ─────────────────────────

  private async build(key: string, threshold: number): Promise<Digest> {
    const fn = this.builders.get(key);
    if (!fn) return { title: TELEGRAM_TASKS.find((t) => t.key === key)?.label ?? key, lines: ['Not available on this server.'] };
    return fn({ powerThresholdDbm: threshold });
  }

  /** Sends a digest: one message when it fits, else the top rows plus the full list as a CSV file. */
  private async deliver(t: Target, d: Digest, opts: SendOpts): Promise<{ ok: boolean; error: string | null }> {
    const head = [`<b>${esc(d.title)}</b>`, ...d.lines].join('\n');
    const rows = d.rows ?? [];
    const item = d.item ?? ((r) => esc(r.join(' · ')));
    if (!rows.length) return this.send(t, d.empty ? `${head}\n\n<i>${esc(d.empty)}</i>` : head, opts);
    const lines = rows.map(item);
    const full = `${head}\n\n${lines.join('\n')}`;
    if (rows.length <= MAX_ROWS && full.length <= MAX_CHARS) return this.send(t, full, opts);
    const shown: string[] = [];
    let len = head.length + 200;
    for (const l of lines) {
      if (shown.length >= 15 || len + l.length + 1 > 3300) break;
      shown.push(l);
      len += l.length + 1;
    }
    const r = await this.send(t, `${head}\n\n${shown.join('\n')}\n\n<i>…and ${rows.length - shown.length} more. The full list (${rows.length}) is in the CSV below.</i>`, opts);
    if (!r.ok) return r;
    const csv = toCsv([d.headers ?? [], ...rows]);
    return this.sendFile(t, `${d.file ?? opts.taskKey}-${nptDate(new Date())}.csv`, csv, `${d.title} — ${rows.length} rows`, { ...opts, replyTo: undefined });
  }

  /** Queues per chat so a group never gets more than about one message a second. */
  private queue<T>(t: Target, job: () => Promise<T>): Promise<T> {
    const key = `${t.bot.id}:${t.chatId}`;
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(job, job);
    const tail = next.then(() => sleep(1100), () => sleep(1100));
    this.chains.set(key, tail);
    void tail.then(() => this.chains.get(key) === tail && this.chains.delete(key));
    return next;
  }

  private async send(t: Target, html: string, opts: SendOpts): Promise<{ ok: boolean; error: string | null }> {
    return this.queue(t, async () => {
      const body = {
        chat_id: t.chatId,
        text: html.slice(0, 4096),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(t.threadId ? { message_thread_id: t.threadId } : {}),
        ...(opts.replyTo ? { reply_to_message_id: opts.replyTo, allow_sending_without_reply: true } : {}),
      };
      const token = decrypt(t.bot.tokenEnc);
      let r = await tgCall(token, 'sendMessage', body);
      if (!r.ok && r.retryAfter && r.retryAfter <= 30) {
        await sleep(r.retryAfter * 1000);
        r = await tgCall(token, 'sendMessage', body);
      }
      await this.writeLog({ taskKey: opts.taskKey, direction: opts.direction ?? 'outbound', botId: t.bot.id, chatId: t.chatId, summary: plain(html), status: r.ok ? 'sent' : 'failed', error: r.error });
      return { ok: r.ok, error: r.error };
    });
  }

  private async sendFile(t: Target, name: string, content: string, caption: string, opts: SendOpts) {
    return this.queue(t, async () => {
      const form = new FormData();
      form.set('chat_id', t.chatId);
      if (t.threadId) form.set('message_thread_id', String(t.threadId));
      form.set('caption', caption.slice(0, 1000));
      form.set('document', new Blob(['﻿', content], { type: 'text/csv' }), name);
      const r = await tgCall(decrypt(t.bot.tokenEnc), 'sendDocument', form, 60_000);
      await this.writeLog({ taskKey: opts.taskKey, direction: opts.direction ?? 'outbound', botId: t.bot.id, chatId: t.chatId, summary: `[file] ${name}: ${caption}`, status: r.ok ? 'sent' : 'failed', error: r.error });
      return { ok: r.ok, error: r.error };
    });
  }

  private async writeLog(l: { taskKey: string; direction: string; botId: string | null; chatId: string | null; summary: string; status: 'sent' | 'failed' | 'ignored'; error: string | null }) {
    await this.prisma.notificationLog
      .create({ data: { taskKey: l.taskKey.slice(0, 32), direction: l.direction, botId: l.botId, chatId: l.chatId?.slice(0, 40) ?? null, messageSummary: l.summary.slice(0, 500), status: l.status, errorMessage: l.error?.slice(0, 300) ?? null } })
      .catch(() => undefined);
  }

  /** The bot and chat a task goes to, when its rule and bot are both on. */
  private async route(key: string, manual = false): Promise<{ target: Target; threshold: number } | { error: string }> {
    const rule = await this.prisma.notificationRule.findUnique({ where: { taskKey: key }, include: { bot: true } });
    if (!rule) return { error: 'Unknown task' };
    if (!manual && !rule.isEnabled) return { error: 'This task is switched off' };
    if (!rule.bot) return { error: 'Choose a bot for this task first' };
    if (!rule.bot.isActive) return { error: `The bot “${rule.bot.name}” is switched off` };
    if (!rule.chatId) return { error: 'Enter the group chat ID first' };
    return { target: { bot: rule.bot, chatId: rule.chatId, threadId: rule.threadId }, threshold: Number(rule.powerThresholdDbm) };
  }

  /** True when the task is on and has a bot and chat (callers fall back to older paths otherwise). */
  async routes(key: TelegramTaskKey): Promise<boolean> {
    return 'target' in (await this.route(key));
  }

  /** An event (a router down, a job accepted…): sent only if the task's rule and bot are on. Plain text is escaped. */
  async event(key: TelegramTaskKey, message: string | Digest): Promise<{ ok: boolean; error: string | null }> {
    const r = await this.route(key);
    if ('error' in r) return { ok: false, error: r.error };
    return typeof message === 'string' ? this.send(r.target, esc(message), { taskKey: key }) : this.deliver(r.target, message, { taskKey: key });
  }

  /** "Trigger now" from the admin page: works even while the task is switched off. */
  async trigger(key: TelegramTaskKey) {
    const r = await this.route(key, true);
    if ('error' in r) throw new BadRequestException(r.error);
    return this.deliver(r.target, await this.build(key, r.threshold), { taskKey: key });
  }

  /** Every minute: send each enabled task's daily digest at its time (Nepal time), once a day. */
  @Cron(CronExpression.EVERY_MINUTE)
  async scheduled() {
    if (!env().jobsEnabled || this.scheduling) return;
    this.scheduling = true;
    try {
      const rules = await this.prisma.notificationRule.findMany({ where: { isEnabled: true, scheduleTime: { not: null } } });
      for (const rule of rules) {
        const [h, m] = rule.scheduleTime!.split(':').map(Number);
        const at = new Date(nptDayStart().getTime() + h * 3_600_000 + m * 60_000);
        const now = Date.now();
        if (now < at.getTime() || now - at.getTime() > 30 * 60_000) continue;
        const claimed = await this.prisma.notificationRule.updateMany({ where: { id: rule.id, OR: [{ lastRunAt: null }, { lastRunAt: { lt: at } }] }, data: { lastRunAt: new Date() } });
        if (!claimed.count) continue;
        const r = await this.route(rule.taskKey);
        if ('target' in r) await this.deliver(r.target, await this.build(rule.taskKey, r.threshold), { taskKey: rule.taskKey }).catch(() => undefined);
      }
    } finally {
      this.scheduling = false;
    }
  }

  // ───────────────────────── Digests ─────────────────────────

  private async expiring(): Promise<Digest> {
    const from = nptDayStart();
    const to = nptDayStart(4);
    const list = await this.prisma.customer.findMany({
      where: { status: { in: ['ACTIVE', 'EXPIRED'] }, expiresAt: { gte: from, lt: to } },
      orderBy: { expiresAt: 'asc' },
      select: { code: true, fullName: true, pppoeUsername: true, phone: true, expiresAt: true, plan: { select: { name: true } } },
      take: 2000,
    });
    const today = list.filter((c) => c.expiresAt! < nptDayStart(1)).length;
    return {
      title: '⏳ Expiring users (today + 3 days)',
      lines: [`Total: <b>${list.length}</b> · today: <b>${today}</b>`],
      headers: ['Code', 'Name', 'Username', 'Phone', 'Plan', 'Expires (AD)'],
      rows: list.map((c) => [c.code, c.fullName, c.pppoeUsername, c.phone, c.plan?.name ?? null, nptDate(c.expiresAt!)]),
      item: (r) => `• ${esc(r[1])} (<code>${esc(r[2])}</code>) — ${esc(r[5])}${r[3] ? ` · ${esc(r[3])}` : ''}`,
      empty: 'No account ends in the next 3 days.',
      file: 'expiring',
    };
  }

  private async due(): Promise<Digest> {
    const inv = await this.prisma.invoice.findMany({
      where: { status: { in: ['UNPAID', 'PARTIAL'] } },
      select: { customerId: true, total: true, amountPaid: true, dueDate: true, issuedAt: true },
    });
    const by = new Map<string, { due: number; oldest: Date }>();
    for (const i of inv) {
      const owed = Number(i.total) - Number(i.amountPaid);
      if (owed <= 0) continue;
      const when = i.dueDate ?? i.issuedAt;
      const cur = by.get(i.customerId);
      if (cur) {
        cur.due += owed;
        if (when < cur.oldest) cur.oldest = when;
      } else by.set(i.customerId, { due: owed, oldest: when });
    }
    const customers = await this.prisma.customer.findMany({ where: { id: { in: [...by.keys()] } }, select: { id: true, code: true, fullName: true, pppoeUsername: true, phone: true } });
    const rows = customers
      .map((c) => ({ c, ...by.get(c.id)! }))
      .sort((a, b) => a.oldest.getTime() - b.oldest.getTime())
      .map(({ c, due, oldest }) => [c.code, c.fullName, c.pppoeUsername, c.phone, Math.round(due * 100) / 100, Math.max(0, Math.floor((Date.now() - oldest.getTime()) / DAY))]);
    const total = rows.reduce((s, r) => s + Number(r[4]), 0);
    return {
      title: '📌 Due / unpaid users',
      lines: [`Customers with unpaid bills: <b>${rows.length}</b>`, `Total outstanding: <b>${esc(npr(total))}</b>`, rows.length ? 'Longest overdue first:' : ''].filter(Boolean),
      headers: ['Code', 'Name', 'Username', 'Phone', 'Due NPR', 'Days overdue'],
      rows,
      item: (r) => `• ${esc(r[1])} (<code>${esc(r[2])}</code>) — <b>${esc(npr(Number(r[4])))}</b>, ${esc(r[5])} d`,
      empty: 'Nobody owes anything. 🎉',
      file: 'due',
    };
  }

  private async collected(): Promise<Digest> {
    const from = nptDayStart();
    const pays = await this.prisma.payment.findMany({ where: { status: 'COMPLETED', completedAt: { gte: from } }, select: { amount: true, method: true, receivedById: true } });
    const sum = (f: (p: (typeof pays)[number]) => boolean) => pays.filter(f).reduce((s, p) => s + Number(p.amount), 0);
    const total = sum(() => true);
    const cash = sum((p) => p.method === 'CASH');
    const online = sum((p) => p.method === 'ESEWA' || p.method === 'KHALTI');
    const bank = sum((p) => p.method === 'BANK');
    const other = total - cash - online - bank;
    const staffIds = [...new Set(pays.map((p) => p.receivedById).filter((x): x is string => Boolean(x)))];
    const staff = new Map((await this.prisma.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const per = new Map<string, { amount: number; n: number }>();
    for (const p of pays) {
      const who = p.receivedById ? (staff.get(p.receivedById) ?? 'Unknown staff') : 'Online (customer paid)';
      const cur = per.get(who) ?? { amount: 0, n: 0 };
      cur.amount += Number(p.amount);
      cur.n++;
      per.set(who, cur);
    }
    const rows = [...per.entries()].sort((a, b) => b[1].amount - a[1].amount).map(([who, v]) => [who, v.n, Math.round(v.amount * 100) / 100]);
    return {
      title: `💰 Collection summary — ${nptDate(new Date())}`,
      lines: [
        `Total: <b>${esc(npr(total))}</b> (${pays.length} payments)`,
        `💵 Cash: ${esc(npr(cash))}`,
        `📱 Online / wallet: ${esc(npr(online))}`,
        `🏦 Bank: ${esc(npr(bank))}`,
        ...(other > 0 ? [`🎫 Voucher / other: ${esc(npr(other))}`] : []),
        ...(rows.length ? ['', '<b>By staff</b>'] : []),
      ],
      headers: ['Collected by', 'Payments', 'NPR'],
      rows,
      item: (r) => `• ${esc(r[0])} — ${esc(npr(Number(r[2])))} (${esc(r[1])})`,
      empty: 'Nothing collected yet today.',
      file: 'collected',
    };
  }

  /** ONTs at or below the threshold, with the OLT port when the OLT knows the ONT. Also used by the ACS alert. */
  async powerHigh(threshold: number, onlyIds?: string[]): Promise<Digest> {
    const devices = await this.prisma.device.findMany({
      where: { rxPowerDbm: { lte: threshold }, missingSince: null, ...(onlyIds ? { id: { in: onlyIds } } : {}) },
      orderBy: { rxPowerDbm: 'asc' },
      select: { serialNumber: true, productClass: true, rxPowerDbm: true, pppoeUsername: true, customerId: true, customer: { select: { fullName: true, pppoeUsername: true } } },
      take: 5000,
    });
    const serials = devices.map((d) => normalizeOntSerial(d.serialNumber)).filter((s): s is string => Boolean(s));
    const custIds = devices.map((d) => d.customerId).filter((x): x is string => Boolean(x));
    const onts = await this.prisma.oltOnt.findMany({ where: { OR: [{ sn: { in: serials } }, { customerId: { in: custIds } }] }, select: { sn: true, customerId: true, frame: true, slot: true, port: true, ontId: true, olt: { select: { name: true } } } });
    const where = (sn: string | null, cid: string | null) => {
      const o = onts.find((x) => (sn && x.sn === sn) || (cid && x.customerId === cid));
      return o ? `${o.olt.name} ${o.frame}/${o.slot}/${o.port}:${o.ontId}` : null;
    };
    const rows = devices.map((d) => {
      const sn = normalizeOntSerial(d.serialNumber);
      return [d.customer?.fullName ?? '(not linked)', d.customer?.pppoeUsername ?? d.pppoeUsername, sn ? serialLabel(sn) : d.serialNumber, d.productClass, where(sn, d.customerId), d.rxPowerDbm!.toFixed(2)];
    });
    return {
      title: onlyIds ? `🔴 ONT signal dropped below ${threshold.toFixed(2)} dBm` : `📶 Weak ONT signal (RX ≤ ${threshold.toFixed(2)} dBm)`,
      lines: [`ONTs: <b>${rows.length}</b>`],
      headers: ['Customer', 'Username', 'Serial', 'Model', 'OLT / PON', 'RX dBm'],
      rows,
      item: (r) => `• ${esc(r[0])} (<code>${esc(r[1] ?? '—')}</code>) ${esc(r[3])} ${esc(r[2])}${r[4] ? ` · ${esc(r[4])}` : ''} — <b>${esc(r[5])} dBm</b>`,
      empty: 'Every ONT has a good signal.',
      file: 'weak-signal',
    };
  }

  private async networkDown(): Promise<Digest> {
    const down = await this.prisma.monitorTarget.findMany({ where: { enabled: true, state: 'DOWN' }, orderBy: { since: 'asc' } });
    const all = await this.prisma.monitorTarget.count({ where: { enabled: true } });
    return {
      title: '🛰 Network status',
      lines: [`Monitored: <b>${all}</b> · down: <b>${down.length}</b>`],
      headers: ['Device', 'Type', 'Address', 'Down since (AD)'],
      rows: down.map((t) => [t.name, t.kind, t.host, new Date(t.since.getTime() + NPT).toISOString().slice(0, 16).replace('T', ' ')]),
      item: (r) => `🔴 ${esc(r[0])} (<code>${esc(r[2])}</code>) since ${esc(r[3])}`,
      empty: 'All monitored devices are up.',
      file: 'network-down',
    };
  }

  private async openTickets(): Promise<Digest> {
    const list = await this.prisma.ticket.findMany({
      where: { status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'] } },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
      select: { number: true, subject: true, priority: true, workStatus: true, createdAt: true, assignedToId: true, customer: { select: { fullName: true } } },
      take: 2000,
    });
    const staff = new Map((await this.prisma.staff.findMany({ where: { id: { in: list.map((t) => t.assignedToId).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const unassigned = list.filter((t) => !t.assignedToId).length;
    return {
      title: '🎫 Open tickets',
      lines: [`Open: <b>${list.length}</b> · not assigned: <b>${unassigned}</b>`],
      headers: ['Ticket', 'Subject', 'Customer', 'Priority', 'Job', 'Assigned to', 'Opened (AD)'],
      rows: list.map((t) => [t.number, t.subject, t.customer?.fullName ?? null, t.priority, t.workStatus, t.assignedToId ? (staff.get(t.assignedToId) ?? null) : null, nptDate(t.createdAt)]),
      item: (r) => `• <b>${esc(r[0])}</b> ${esc(r[1])}${r[2] ? ` — ${esc(r[2])}` : ''} · ${esc(String(r[4]).toLowerCase())}${r[5] ? ` (${esc(r[5])})` : ' (nobody)'}`,
      empty: 'No open tickets.',
      file: 'tickets',
    };
  }

  // ───────────────────────── Admin ─────────────────────────

  private botDto(b: Bot & { tokenTail: string; lastError: string | null; createdAt: Date; _count?: { rules: number } }, token?: string): TelegramBotDto {
    const t = token ?? decrypt(b.tokenEnc);
    return {
      id: b.id,
      name: b.name,
      botUsername: b.botUsername,
      tokenMasked: `${t.split(':')[0]}:…${b.tokenTail}`,
      isActive: b.isActive,
      mode: b.mode as TelegramBotDto['mode'],
      lastError: b.lastError,
      rules: b._count?.rules ?? 0,
      createdAt: b.createdAt.toISOString(),
    };
  }

  async overview(): Promise<TelegramOverview> {
    const [bots, rules, logs] = await Promise.all([
      this.prisma.telegramBot.findMany({ orderBy: { createdAt: 'asc' }, include: { _count: { select: { rules: true } } } }),
      this.prisma.notificationRule.findMany({ include: { bot: { select: { name: true } } } }),
      this.logs(50),
    ]);
    const order = (k: string) => TELEGRAM_TASK_KEYS.indexOf(k as TelegramTaskKey);
    return {
      bots: bots.map((b) => this.botDto(b)),
      rules: rules
        .filter((r) => order(r.taskKey) >= 0)
        .sort((a, b) => order(a.taskKey) - order(b.taskKey))
        .map(
          (r): NotificationRuleDto => ({
            taskKey: r.taskKey as TelegramTaskKey,
            taskLabel: r.taskLabel,
            botId: r.botId,
            botName: r.bot?.name ?? null,
            chatId: r.chatId,
            threadId: r.threadId,
            isEnabled: r.isEnabled,
            scheduleTime: r.scheduleTime,
            powerThresholdDbm: Number(r.powerThresholdDbm),
            lastRunAt: r.lastRunAt?.toISOString() ?? null,
          }),
        ),
      logs,
      webhookBase: this.webhookBase(),
    };
  }

  async logs(limit: number): Promise<NotificationLogDto[]> {
    const rows = await this.prisma.notificationLog.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
    const names = new Map((await this.prisma.telegramBot.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    return rows.map((l) => ({
      id: l.id,
      taskKey: l.taskKey,
      direction: l.direction as NotificationLogDto['direction'],
      botId: l.botId,
      botName: l.botId ? (names.get(l.botId) ?? '(deleted bot)') : null,
      chatId: l.chatId,
      messageSummary: l.messageSummary,
      status: l.status as NotificationLogDto['status'],
      errorMessage: l.errorMessage,
      createdAt: l.createdAt.toISOString(),
    }));
  }

  private async checkToken(token: string, exceptId?: string) {
    if (!BOT_TOKEN_RE.test(token)) throw new BadRequestException('That does not look like a bot token (it is like 123456789:AA…, from @BotFather)');
    const me = await tgCall<{ username?: string; is_bot?: boolean }>(token, 'getMe');
    if (!me.ok || !me.result?.is_bot) throw new BadRequestException(me.error ?? 'Telegram did not accept this token');
    const id = token.split(':')[0];
    for (const b of await this.prisma.telegramBot.findMany({ where: exceptId ? { id: { not: exceptId } } : {}, select: { tokenEnc: true, name: true } })) {
      if (decrypt(b.tokenEnc).split(':')[0] === id) throw new BadRequestException(`This bot is already added as “${b.name}”`);
    }
    return me.result.username ?? null;
  }

  async addBot(actor: AuthUser, d: { name: string; token: string }, ip: string | null) {
    const token = d.token.trim();
    const username = await this.checkToken(token);
    const b = await this.prisma.telegramBot.create({ data: { name: d.name.trim(), botUsername: username, tokenEnc: encrypt(token), tokenTail: token.slice(-4), webhookSecret: randomBytes(24).toString('hex') } });
    await this.audit.log({ actor, action: 'telegram.bot.add', entityType: 'telegram_bot', entityId: b.id, meta: { name: b.name, username }, ip });
    const a = await this.activate(b.id);
    return { bot: this.botDto(await this.prisma.telegramBot.findUniqueOrThrow({ where: { id: b.id }, include: { _count: { select: { rules: true } } } })), activation: a };
  }

  async updateBot(actor: AuthUser, id: string, d: { name?: string; token?: string; isActive?: boolean }, ip: string | null) {
    const cur = await this.prisma.telegramBot.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Bot not found');
    const data: { name?: string; isActive?: boolean; tokenEnc?: string; tokenTail?: string; botUsername?: string | null; updateOffset?: bigint; webhookSecret?: string } = {};
    if (d.name !== undefined) data.name = d.name.trim();
    if (d.isActive !== undefined) data.isActive = d.isActive;
    if (d.token) {
      const token = d.token.trim();
      data.botUsername = await this.checkToken(token, id);
      data.tokenEnc = encrypt(token);
      data.tokenTail = token.slice(-4);
      data.updateOffset = 0n;
      data.webhookSecret = randomBytes(24).toString('hex');
      if (cur.isActive) await tgCall(decrypt(cur.tokenEnc), 'deleteWebhook', {});
    }
    await this.prisma.telegramBot.update({ where: { id }, data });
    await this.audit.log({ actor, action: 'telegram.bot.update', entityType: 'telegram_bot', entityId: id, meta: { name: d.name, isActive: d.isActive, tokenChanged: Boolean(d.token) }, ip });
    const a = await this.activate(id);
    return { bot: this.botDto(await this.prisma.telegramBot.findUniqueOrThrow({ where: { id }, include: { _count: { select: { rules: true } } } })), activation: a };
  }

  async removeBot(actor: AuthUser, id: string, ip: string | null) {
    const b = await this.prisma.telegramBot.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Bot not found');
    this.pollers.get(id)?.abort();
    this.pollers.delete(id);
    await tgCall(decrypt(b.tokenEnc), 'deleteWebhook', {});
    await this.prisma.$transaction([this.prisma.notificationRule.updateMany({ where: { botId: id }, data: { botId: null, isEnabled: false } }), this.prisma.telegramBot.delete({ where: { id } })]);
    await this.audit.log({ actor, action: 'telegram.bot.remove', entityType: 'telegram_bot', entityId: id, meta: { name: b.name }, ip });
  }

  /** getMe, and a test message when a chat is given. */
  async testBot(id: string, d: { chatId?: string; threadId?: number | null }) {
    const b = await this.prisma.telegramBot.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Bot not found');
    const token = decrypt(b.tokenEnc);
    const me = await tgCall<{ username?: string }>(token, 'getMe');
    if (!me.ok) {
      await this.prisma.telegramBot.update({ where: { id }, data: { lastError: me.error } });
      return { ok: false, username: null, sent: false, error: me.error };
    }
    if (me.result?.username && me.result.username !== b.botUsername) await this.prisma.telegramBot.update({ where: { id }, data: { botUsername: me.result.username } });
    if (!d.chatId) return { ok: true, username: me.result?.username ?? null, sent: false, error: null };
    if (!CHAT_RE.test(d.chatId)) throw new BadRequestException('The chat ID looks wrong (a number like -1001234567890, or @channelname)');
    const r = await this.send({ bot: b, chatId: d.chatId, threadId: d.threadId ?? null }, `✅ <b>Test from your ISP portal</b>\nBot “${esc(b.name)}” can post here.`, { taskKey: 'test' });
    return { ok: r.ok, username: me.result?.username ?? null, sent: r.ok, error: r.error };
  }

  async saveRule(actor: AuthUser, key: string, d: RuleDto, ip: string | null) {
    if (!TELEGRAM_TASK_KEYS.includes(key as TelegramTaskKey)) throw new NotFoundException('Unknown task');
    const cur = await this.prisma.notificationRule.findUniqueOrThrow({ where: { taskKey: key } });
    const next = {
      botId: d.botId !== undefined ? d.botId : cur.botId,
      chatId: d.chatId !== undefined ? d.chatId.trim() : cur.chatId,
      threadId: d.threadId !== undefined ? d.threadId : cur.threadId,
      isEnabled: d.isEnabled ?? cur.isEnabled,
      scheduleTime: d.scheduleTime !== undefined ? d.scheduleTime || null : cur.scheduleTime,
      powerThresholdDbm: d.powerThresholdDbm ?? Number(cur.powerThresholdDbm),
    };
    if (next.chatId && !CHAT_RE.test(next.chatId)) throw new BadRequestException('The chat ID looks wrong (a number like -1001234567890, or @channelname)');
    if (next.botId && !(await this.prisma.telegramBot.findUnique({ where: { id: next.botId } }))) throw new BadRequestException('That bot no longer exists');
    if (next.isEnabled && (!next.botId || !next.chatId)) throw new BadRequestException('Choose a bot and enter the chat ID before switching this task on');
    await this.prisma.notificationRule.update({ where: { taskKey: key }, data: next });
    await this.audit.log({ actor, action: 'telegram.rule.update', entityType: 'notification_rule', entityId: key, meta: next, ip });
    return (await this.overview()).rules.find((r) => r.taskKey === key);
  }
}

interface TgMessage {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  chat: { id: number; type: string; username?: string };
  text?: string;
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  channel_post?: TgMessage;
}

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s*\n\s*/g, ' | ')
    .slice(0, 400);

// ───────────────────────── Controllers ─────────────────────────

class BotDto {
  @IsString() @MaxLength(80) name: string;
  @IsString() @MaxLength(100) token: string;
}
class BotPatchDto {
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(100) token?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class BotTestDto {
  @IsOptional() @IsString() @MaxLength(40) chatId?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) threadId?: number | null;
}
class RuleDto {
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(30) botId?: string | null;
  @IsOptional() @IsString() @MaxLength(40) chatId?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) threadId?: number | null;
  @IsOptional() @IsBoolean() isEnabled?: boolean;
  @IsOptional() @ValidateIf((_, v) => v !== null && v !== '') @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Time must be HH:MM (24-hour)' }) scheduleTime?: string | null;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-50) @Max(-5) powerThresholdDbm?: number;
}
class LogsQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit = 50;
  @IsOptional() @IsIn(['sent', 'failed', 'ignored']) status?: string;
}

@Controller('telegram')
@RequirePermissions('settings.manage')
export class TelegramController {
  constructor(private readonly hub: TelegramHub) {}

  @Get() overview() { return this.hub.overview(); }
  @Get('logs') logs(@Query() q: LogsQuery) { return this.hub.logs(q.limit); }
  @Post('bots') addBot(@CurrentUser() u: AuthUser, @Body() d: BotDto, @Req() r: Request) { return this.hub.addBot(u, d, r.ip ?? null); }
  @Patch('bots/:id') updateBot(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: BotPatchDto, @Req() r: Request) { return this.hub.updateBot(u, id, d, r.ip ?? null); }
  @Delete('bots/:id') @HttpCode(204) removeBot(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.hub.removeBot(u, id, r.ip ?? null); }
  @Post('bots/:id/test') @HttpCode(200) testBot(@Param('id') id: string, @Body() d: BotTestDto) { return this.hub.testBot(id, d); }
  @Put('rules/:key') saveRule(@CurrentUser() u: AuthUser, @Param('key') key: string, @Body() d: RuleDto, @Req() r: Request) { return this.hub.saveRule(u, key, d, r.ip ?? null); }
  @Post('rules/:key/trigger') @HttpCode(200) trigger(@Param('key') key: string) {
    if (!TELEGRAM_TASK_KEYS.includes(key as TelegramTaskKey)) throw new NotFoundException('Unknown task');
    return this.hub.trigger(key as TelegramTaskKey);
  }
}

/** Telegram calls this; it is checked by the per-bot secret Telegram sends back in a header. */
@Controller('webhooks/telegram')
export class TelegramWebhookController {
  constructor(private readonly hub: TelegramHub) {}

  @Public()
  @Post(':botId')
  @HttpCode(200)
  async receive(@Param('botId') botId: string, @Headers('x-telegram-bot-api-secret-token') secret: string | undefined, @Body() update: TgUpdate) {
    await this.hub.webhook(botId, secret, update);
    return { ok: true };
  }
}

@Global()
@Module({
  controllers: [TelegramController, TelegramWebhookController],
  providers: [TelegramHub],
  exports: [TelegramHub],
})
export class TelegramModule {}
