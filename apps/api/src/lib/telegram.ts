/** Telegram Bot API: send a text message to a chat (a staff group or the owner). */
export interface TelegramConfig {
  token: string;
  chatId: string;
  /** For tests */
  baseUrl?: string;
}

export async function sendTelegram(cfg: TelegramConfig, text: string): Promise<{ ok: boolean; error: string | null }> {
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(cfg.token)) return { ok: false, error: 'The bot token looks wrong (it is like 123456:ABC-…)' };
  if (!/^-?\d+$|^@[A-Za-z0-9_]{5,}$/.test(cfg.chatId)) return { ok: false, error: 'The chat ID looks wrong (a number like -1001234567890, or @channelname)' };
  try {
    const res = await fetch(`${cfg.baseUrl ?? 'https://api.telegram.org'}/bot${cfg.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    return body.ok ? { ok: true, error: null } : { ok: false, error: `Telegram: ${body.description ?? res.status}`.slice(0, 255) };
  } catch (e) {
    return { ok: false, error: `Telegram unreachable: ${(e as Error).message}`.slice(0, 255) };
  }
}

// ───────────────────────── Bot API calls (multi-bot dispatcher) ─────────────────────────

/** Telegram's API base; TELEGRAM_API_BASE points tests at a fake server. */
export const telegramBase = () => (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, '');
export const BOT_TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

export interface TgResult<T> {
  ok: boolean;
  result?: T;
  error: string | null;
  /** Seconds Telegram asks us to wait (HTTP 429) */
  retryAfter?: number;
  code?: number;
}

/** Calls a Bot API method. Errors never contain the token. */
export async function tgCall<T>(token: string, method: string, body?: Record<string, unknown> | FormData, timeoutMs = 15_000): Promise<TgResult<T>> {
  const clean = (s: string) => s.split(token).join('<token>').slice(0, 300);
  try {
    const res = await fetch(`${telegramBase()}/bot${token}/${method}`, {
      method: 'POST',
      ...(body instanceof FormData ? { body } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
    if (j.ok) return { ok: true, result: j.result, error: null };
    return { ok: false, error: clean(`Telegram: ${j.description ?? `HTTP ${res.status}`}`), retryAfter: j.parameters?.retry_after, code: j.error_code ?? res.status };
  } catch (e) {
    return { ok: false, error: clean(`Telegram unreachable: ${(e as Error).message}`) };
  }
}

/** Escapes text for parse_mode HTML. */
export const tgEsc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
