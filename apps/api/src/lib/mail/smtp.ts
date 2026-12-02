/**
 * A small SMTP client (RFC 5321) for the ISP's own mail account: Gmail, Office 365, Zoho, cPanel hosting.
 * Supports implicit TLS (465), STARTTLS (587) and plain (25, local relays), AUTH PLAIN / LOGIN, UTF-8 text
 * and file attachments. Certificates are always verified.
 */
import { randomBytes } from 'node:crypto';
import { connect as netConnect, isIP, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';

export interface SmtpConfig {
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  username?: string;
  password?: string;
  /** Extra trusted CA certificate (a company mail server with its own CA). Verification is never turned off. */
  ca?: Buffer;
  timeoutMs?: number;
}

export interface MailMessage {
  from: { address: string; name?: string };
  to: string[];
  subject: string;
  text: string;
  attachments?: { filename: string; contentType: string; content: Buffer }[];
}

export class SmtpError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export const isEmail = (s: string) => EMAIL.test(s.trim());

/** RFC 2047 encoded-word for non-ASCII headers. */
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const b64lines = (b: Buffer) => b.toString('base64').replace(/.{1,76}/g, '$&\r\n');

export function buildMime(m: MailMessage, now = new Date()): string {
  const boundary = `=_isp_${randomBytes(12).toString('hex')}`;
  const from = m.from.name ? `${header(m.from.name.replace(/["\r\n]/g, ''))} <${m.from.address}>` : m.from.address;
  const head = [
    `From: ${from}`,
    `To: ${m.to.join(', ')}`,
    `Subject: ${header(m.subject.replace(/[\r\n]/g, ' '))}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${m.from.address.split('@')[1] ?? 'localhost'}>`,
    'MIME-Version: 1.0',
  ];
  const textPart = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64lines(Buffer.from(m.text, 'utf8'))].join('\r\n');
  if (!m.attachments?.length) return [...head, textPart].join('\r\n');
  const parts = [
    `--${boundary}\r\n${textPart}`,
    ...m.attachments.map((a) =>
      [`--${boundary}`, `Content-Type: ${a.contentType}; name="${a.filename}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${a.filename}"`, '', b64lines(a.content)].join('\r\n'),
    ),
    `--${boundary}--`,
  ];
  return [...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', ...parts].join('\r\n');
}

/** Reads SMTP replies (multi-line "250-..." until "250 ..."). */
class Conversation {
  private buf = '';
  private waiting: { resolve(r: { code: number; text: string }): void; reject(e: Error): void } | null = null;
  private pending: { code: number; text: string }[] = [];
  private lines: string[] = [];

  constructor(public socket: Socket | TLSSocket) {
    this.attach(socket);
  }

  attach(socket: Socket | TLSSocket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (d: string) => this.onData(d));
    socket.on('error', (e) => this.fail(e));
    socket.on('close', () => this.fail(new SmtpError('The mail server closed the connection')));
  }

  private onData(d: string) {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        const reply = { code: Number(line.slice(0, 3)), text: this.lines.map((l) => l.slice(4)).join('\n') };
        this.lines = [];
        if (this.waiting) { const w = this.waiting; this.waiting = null; w.resolve(reply); } else this.pending.push(reply);
      }
    }
  }

  private fail(e: Error) {
    if (this.waiting) { const w = this.waiting; this.waiting = null; w.reject(e); }
  }

  read(): Promise<{ code: number; text: string }> {
    const next = this.pending.shift();
    if (next) return Promise.resolve(next);
    return new Promise((resolve, reject) => (this.waiting = { resolve, reject }));
  }

  async cmd(line: string, expect: number[], what = line.split(' ')[0]): Promise<{ code: number; text: string }> {
    this.socket.write(`${line}\r\n`);
    const r = await this.read();
    if (!expect.includes(r.code)) throw new SmtpError(`Mail server refused ${what}: ${r.code} ${r.text}`.slice(0, 300), r.code);
    return r;
  }
}

export async function sendMail(cfg: SmtpConfig, m: MailMessage): Promise<{ accepted: string[] }> {
  if (!m.to.length) throw new SmtpError('No recipient');
  for (const a of [m.from.address, ...m.to]) if (!isEmail(a)) throw new SmtpError(`Not an e-mail address: ${a}`);
  const timeout = cfg.timeoutMs ?? 20_000;
  // SNI must be a host name, never an IP address; the certificate is still checked against the IP.
  const tlsOpts = { ...(isIP(cfg.host) ? {} : { servername: cfg.host }), host: cfg.host, rejectUnauthorized: true, minVersion: 'TLSv1.2' as const, ...(cfg.ca ? { ca: cfg.ca } : {}) };
  const socket: Socket | TLSSocket = await new Promise((resolve, reject) => {
    const s = cfg.security === 'tls' ? tlsConnect({ ...tlsOpts, port: cfg.port }, () => resolve(s)) : netConnect({ host: cfg.host, port: cfg.port }, () => resolve(s));
    s.setTimeout(timeout, () => { s.destroy(); reject(new SmtpError(`No answer from ${cfg.host}:${cfg.port}`)); });
    s.once('error', (e) => reject(new SmtpError(`Can't reach ${cfg.host}:${cfg.port} (${e.message})`)));
  });
  const c = new Conversation(socket);
  try {
    const greet = await c.read();
    if (greet.code !== 220) throw new SmtpError(`Mail server greeting: ${greet.code} ${greet.text}`);
    const me = 'isp-portal.local';
    let ehlo = await c.cmd(`EHLO ${me}`, [250]);
    if (cfg.security === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text)) throw new SmtpError('This server does not offer STARTTLS; choose TLS (port 465) instead');
      await c.cmd('STARTTLS', [220]);
      socket.removeAllListeners('data');
      socket.removeAllListeners('close');
      socket.removeAllListeners('error');
      const secure: TLSSocket = await new Promise((resolve, reject) => {
        const t = tlsConnect({ socket, ...tlsOpts }, () => resolve(t));
        t.once('error', (e) => reject(new SmtpError(`TLS failed: ${e.message}`)));
      });
      secure.setTimeout(timeout, () => secure.destroy());
      c.attach(secure);
      ehlo = await c.cmd(`EHLO ${me}`, [250]);
    }
    if (cfg.username) {
      if (cfg.security === 'none' && !['localhost', '127.0.0.1', '::1'].includes(cfg.host)) throw new SmtpError('Refusing to send the mail password without encryption');
      const methods = /AUTH[ =]([^\n]*)/i.exec(ehlo.text)?.[1]?.toUpperCase() ?? '';
      if (methods.includes('PLAIN')) {
        await c.cmd(`AUTH PLAIN ${Buffer.from(`\0${cfg.username}\0${cfg.password ?? ''}`).toString('base64')}`, [235], 'the username or password (AUTH)');
      } else {
        await c.cmd('AUTH LOGIN', [334]);
        await c.cmd(Buffer.from(cfg.username).toString('base64'), [334], 'the username');
        await c.cmd(Buffer.from(cfg.password ?? '').toString('base64'), [235], 'the password');
      }
    }
    await c.cmd(`MAIL FROM:<${m.from.address}>`, [250]);
    const accepted: string[] = [];
    for (const to of m.to) {
      try {
        await c.cmd(`RCPT TO:<${to}>`, [250, 251]);
        accepted.push(to);
      } catch (e) {
        if (m.to.length === 1) throw e;
      }
    }
    if (!accepted.length) throw new SmtpError('The server accepted none of the recipients');
    await c.cmd('DATA', [354]);
    // Dot-stuffing: a line starting with "." gets another "."
    const body = buildMime(m).replace(/\r\n\./g, '\r\n..');
    await c.cmd(`${body}\r\n.`, [250], 'the message');
    await c.cmd('QUIT', [221]).catch(() => undefined);
    return { accepted };
  } finally {
    c.socket.destroy();
  }
}
