import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { SimplePdf } from '../pdf/simple-pdf';
import { sendTelegram } from '../telegram';
import { buildMime, isEmail, sendMail } from './smtp';

/** A tiny SMTP server that records what it receives. */
function fakeSmtp(opts: { starttls?: { key: Buffer; cert: Buffer }; authMethods?: string; rejectPassword?: boolean } = {}) {
  const got: { lines: string[]; data: string; tls: boolean } = { lines: [], data: '', tls: false };
  const server: Server = createServer((raw: Socket) => {
    let sock: Socket | TLSSocket = raw;
    let inData = false;
    let buf = '';
    let authStep = 0;
    const say = (s: string) => sock.write(`${s}\r\n`);
    const onLine = (line: string) => {
      if (inData) {
        if (line === '.') { inData = false; say('250 2.0.0 queued'); } else got.data += `${line}\n`;
        return;
      }
      got.lines.push(line);
      const cmd = line.split(' ')[0].toUpperCase();
      if (authStep === 1) { authStep = 2; say('334 UGFzc3dvcmQ6'); return; }
      if (authStep === 2) { authStep = 0; say(opts.rejectPassword ? '535 5.7.8 Bad credentials' : '235 ok'); return; }
      if (cmd === 'EHLO') say(`250-fake\r\n250-AUTH ${opts.authMethods ?? 'PLAIN LOGIN'}${opts.starttls && !got.tls ? '\r\n250-STARTTLS' : ''}\r\n250 8BITMIME`);
      else if (cmd === 'STARTTLS') {
        say('220 go ahead');
        raw.removeAllListeners('data');
        const t = new TLSSocket(raw, { isServer: true, key: opts.starttls!.key, cert: opts.starttls!.cert });
        got.tls = true;
        sock = t;
        t.on('data', onData);
      } else if (cmd === 'AUTH') {
        if (line.toUpperCase().startsWith('AUTH LOGIN')) { authStep = 1; say('334 VXNlcm5hbWU6'); } else say(opts.rejectPassword ? '535 5.7.8 Bad credentials' : '235 ok');
      } else if (cmd === 'MAIL' || cmd === 'RCPT') say('250 ok');
      else if (cmd === 'DATA') { inData = true; say('354 go'); }
      else if (cmd === 'QUIT') { say('221 bye'); sock.end(); }
      else say('500 what');
    };
    const onData = (d: Buffer) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); onLine(l); }
    };
    raw.on('data', onData);
    say('220 fake ESMTP');
  });
  return new Promise<{ port: number; got: typeof got; close(): void }>((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as { port: number }).port, got, close: () => server.close() })));
}

let closers: (() => void)[] = [];
afterEach(() => { closers.forEach((c) => c()); closers = []; });

const msg = { from: { address: 'billing@isp.test', name: 'Net Stream' }, to: ['owner@isp.test'], subject: 'Report — मंसिर', text: 'Hello\n.hidden dot line\nनमस्ते' };

describe('SMTP', () => {
  it('validates addresses', () => {
    expect(isEmail('a@b.co')).toBe(true);
    expect(isEmail('a b@c.d')).toBe(false);
    expect(isEmail('x@y')).toBe(false);
  });

  it('builds MIME with UTF-8 subject, base64 body and attachment', () => {
    const mime = buildMime({ ...msg, attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF') }] });
    expect(mime).toContain('Subject: =?UTF-8?B?');
    expect(mime).toContain('multipart/mixed');
    expect(mime).toContain('filename="r.pdf"');
    expect(mime).toContain(Buffer.from('%PDF').toString('base64'));
  });

  it('sends over a local relay with AUTH PLAIN, dot-stuffing the body', async () => {
    const s = await fakeSmtp();
    closers.push(s.close);
    const r = await sendMail({ host: '127.0.0.1', port: s.port, security: 'none', username: 'u', password: 'p' }, msg);
    expect(r.accepted).toEqual(['owner@isp.test']);
    expect(s.got.lines).toContain(`AUTH PLAIN ${Buffer.from('\0u\0p').toString('base64')}`);
    expect(s.got.lines).toContain('MAIL FROM:<billing@isp.test>');
    expect(s.got.data).toContain('Content-Transfer-Encoding: base64');
  });

  it('falls back to AUTH LOGIN and reports a wrong password clearly', async () => {
    const s = await fakeSmtp({ authMethods: 'LOGIN', rejectPassword: true });
    closers.push(s.close);
    await expect(sendMail({ host: '127.0.0.1', port: s.port, security: 'none', username: 'u', password: 'bad' }, msg)).rejects.toThrow(/password.*535/);
  });

  it('refuses to send a password unencrypted to a remote host', async () => {
    await expect(sendMail({ host: 'mail.example.com', port: 25, security: 'none', username: 'u', password: 'p', timeoutMs: 100 }, msg)).rejects.toThrow();
  });

  it('rejects a certificate it does not trust', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'smtp-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    } catch {
      return;
    }
    const s = await fakeSmtp({ starttls: { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) } });
    closers.push(s.close);
    await expect(sendMail({ host: '127.0.0.1', port: s.port, security: 'starttls', username: 'u', password: 'p' }, msg)).rejects.toThrow(/TLS failed/);
    expect(s.got.lines.some((l) => l.startsWith('AUTH'))).toBe(false);
  });

  it('upgrades with STARTTLS before logging in', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'smtp-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    } catch {
      return; // no openssl on this machine
    }
    const s = await fakeSmtp({ starttls: { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) } });
    closers.push(s.close);
    await sendMail({ host: '127.0.0.1', port: s.port, security: 'starttls', username: 'u', password: 'p', ca: readFileSync(join(dir, 'c.pem')) }, msg);
    expect(s.got.tls).toBe(true);
    const i = s.got.lines.indexOf('STARTTLS');
    expect(i).toBeGreaterThan(-1);
    expect(s.got.lines.findIndex((l) => l.startsWith('AUTH'))).toBeGreaterThan(i);
  });
});

describe('PDF', () => {
  it('writes a valid multi-page PDF', () => {
    const pdf = new SimplePdf();
    pdf.text('Monthly report', { size: 18, bold: true });
    pdf.gap(30);
    pdf.paragraph('A long paragraph '.repeat(40));
    pdf.heading('Table');
    pdf.table(['Name', 'Amount'], Array.from({ length: 80 }, (_, i) => [`Row ${i} (x)`, `NPR ${i},000.00`]));
    const buf = pdf.toBuffer('Net Stream');
    const s = buf.toString('latin1');
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s.trimEnd().endsWith('%%EOF')).toBe(true);
    const count = Number(/\/Count (\d+)/.exec(s)?.[1]);
    expect(count).toBeGreaterThan(1);
    expect(s).toContain('(Row 0 \\(x\\)) Tj');
    // xref offsets point at the objects
    const xref = Number(/startxref\n(\d+)/.exec(s)?.[1]);
    expect(s.slice(xref, xref + 4)).toBe('xref');
    const first = /xref\n0 \d+\n0000000000 65535 f \n(\d{10})/.exec(s)![1];
    expect(s.slice(Number(first), Number(first) + 7)).toBe('1 0 obj');
  });
});

describe('Telegram', () => {
  it('checks the token and chat id before calling', async () => {
    expect((await sendTelegram({ token: 'nope', chatId: '1' }, 'x')).error).toMatch(/token/);
    expect((await sendTelegram({ token: '123456:ABCDEFGHIJKLMNOPQRSTUVWX', chatId: 'abc' }, 'x')).error).toMatch(/chat ID/);
  });
});
