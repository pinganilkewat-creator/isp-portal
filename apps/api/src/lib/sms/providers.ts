/**
 * SMS gateways used in Nepal. Both take form fields and comma-separated 10-digit numbers.
 *  - Sparrow SMS API v2 (docs.sparrowsms.com): POST /v2/sms/ token, from, to, text.
 *    Success: 200 {count, response_code: 200, response}; errors: 403 {response_code: 10xx, response}.
 *  - Aakash SMS v3 (aakashsms.com/documentation): POST /sms/v3/send auth_token, to, text.
 *    Returns {error, message, data: {valid: [{id, mobile, status}], invalid: [...]}}.
 */

export interface SendResult {
  ok: boolean;
  ref: string | null;
  error: string | null;
}

export interface SmsProvider {
  readonly name: 'sparrow' | 'aakash' | 'log';
  send(to: string, text: string): Promise<SendResult>;
  credits(): Promise<string | null>;
}

async function postForm(url: string, fields: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

const fail = (error: string): SendResult => ({ ok: false, ref: null, error: error.slice(0, 255) });

export class SparrowSms implements SmsProvider {
  readonly name = 'sparrow' as const;
  constructor(private readonly cfg: { token: string; from: string; baseUrl: string }) {}

  async send(to: string, text: string): Promise<SendResult> {
    try {
      const { status, body } = await postForm(`${this.cfg.baseUrl}sms/`, { token: this.cfg.token, from: this.cfg.from, to, text });
      if (status === 200 && Number(body.response_code) === 200) return { ok: true, ref: null, error: null };
      return fail(`Sparrow ${body.response_code ?? status}: ${body.response ?? 'no details'}`);
    } catch (e) {
      return fail(`Sparrow unreachable: ${(e as Error).message}`);
    }
  }

  async credits(): Promise<string | null> {
    const res = await fetch(`${this.cfg.baseUrl}credit/?${new URLSearchParams({ token: this.cfg.token })}`, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json().catch(() => ({}))) as { credits_available?: unknown };
    return body.credits_available === undefined ? null : String(body.credits_available);
  }
}

export class AakashSms implements SmsProvider {
  readonly name = 'aakash' as const;
  constructor(private readonly cfg: { token: string; baseUrl: string }) {}

  async send(to: string, text: string): Promise<SendResult> {
    try {
      const { body } = await postForm(`${this.cfg.baseUrl}sms/v3/send`, { auth_token: this.cfg.token, to, text });
      const data = body.data as { valid?: { id?: unknown; status?: string }[]; invalid?: { mobile?: string }[] } | undefined;
      if (body.error === false && data?.valid?.length) return { ok: true, ref: data.valid[0].id ? String(data.valid[0].id) : null, error: null };
      if (body.error === false && data?.invalid?.length) return fail(`Aakash rejected the number ${data.invalid[0].mobile ?? ''}`.trim());
      return fail(`Aakash: ${body.message ?? 'no details'}`);
    } catch (e) {
      return fail(`Aakash unreachable: ${(e as Error).message}`);
    }
  }

  async credits(): Promise<string | null> {
    const { body } = await postForm(`${this.cfg.baseUrl}sms/v1/credit`, { auth_token: this.cfg.token });
    return body.available_credit === undefined ? null : String(body.available_credit);
  }
}

/** Development: records the message, sends nothing. */
export class LogSms implements SmsProvider {
  readonly name = 'log' as const;
  readonly sent: { to: string; text: string }[] = [];
  async send(to: string, text: string): Promise<SendResult> {
    this.sent.push({ to, text });
    return { ok: true, ref: `log-${this.sent.length}`, error: null };
  }
  async credits() {
    return null;
  }
}
