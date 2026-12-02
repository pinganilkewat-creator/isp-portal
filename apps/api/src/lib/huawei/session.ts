/**
 * An SSH session to a Huawei OLT's command line.
 *
 * - The OLT's host key must match the SHA-256 fingerprint saved in the portal (no "trust on first use"
 *   behind the user's back; fetchHostKey() lets an admin see and confirm it first).
 * - Optionally reached through a MikroTik router (SSH jump: the router forwards the TCP connection, which
 *   needs `/ip ssh set forwarding-enabled=both` on RouterOS).
 * - Handles Huawei's interactive CLI: the "---- More ----" pager, "{ <cr>|... }:" parameter prompts and
 *   (only when allowed) "(y/n)" confirmations.
 */
import { createHash } from 'node:crypto';
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2';
import { failureOf } from './parse';

export interface SshTarget {
  host: string;
  port: number;
  username: string;
  password: string;
  /** "SHA256:base64…" — required except when fetching the key */
  hostKeySha256: string | null;
}

export interface OltConnection {
  olt: SshTarget;
  /** Reach the OLT through this router */
  via?: SshTarget | null;
  timeoutMs?: number;
}

export class OltError extends Error {
  constructor(message: string, readonly code: 'UNREACHABLE' | 'AUTH' | 'HOSTKEY' | 'TIMEOUT' | 'COMMAND' | 'NO_KEY' = 'COMMAND') {
    super(message);
  }
}

export const fingerprint = (key: Buffer) => `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
const sameFp = (a: string, b: string) => a.replace(/^SHA256:/i, '').replace(/=+$/, '') === b.trim().replace(/^SHA256:/i, '').replace(/=+$/, '');

function connect(target: SshTarget, sock: NodeJS.ReadableStream | undefined, timeoutMs: number, captureKey?: (fp: string) => void): Promise<Client> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    let hostKeyProblem: string | null = null;
    const cfg: ConnectConfig = {
      host: sock ? undefined : target.host,
      port: sock ? undefined : target.port,
      sock: sock as ConnectConfig['sock'],
      username: target.username,
      password: target.password,
      readyTimeout: timeoutMs,
      keepaliveInterval: 10_000,
      // Old OLT firmware only speaks older algorithms; these are still offered after the modern ones.
      algorithms: {
        kex: ['curve25519-sha256', 'curve25519-sha256@libssh.org', 'ecdh-sha2-nistp256', 'diffie-hellman-group14-sha256', 'diffie-hellman-group14-sha1', 'diffie-hellman-group-exchange-sha256', 'diffie-hellman-group1-sha1'],
        cipher: ['aes128-gcm@openssh.com', 'aes256-gcm@openssh.com', 'aes128-ctr', 'aes256-ctr', 'aes128-cbc', 'aes256-cbc', '3des-cbc'],
        serverHostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
        hmac: ['hmac-sha2-256', 'hmac-sha2-512', 'hmac-sha1'],
      },
      hostVerifier: (key: Buffer) => {
        const fp = fingerprint(key);
        if (captureKey) {
          captureKey(fp);
          return false; // only reading the key
        }
        if (!target.hostKeySha256) { hostKeyProblem = 'No host key fingerprint saved'; return false; }
        if (!sameFp(fp, target.hostKeySha256)) { hostKeyProblem = `The host key changed (now ${fp}). If the OLT/router really was replaced, save the new fingerprint.`; return false; }
        return true;
      },
    };
    c.on('ready', () => resolve(c));
    c.on('error', (e: Error & { level?: string }) => {
      if (captureKey) return reject(new OltError('read-key-done'));
      if (hostKeyProblem) return reject(new OltError(`${target.host}: ${hostKeyProblem}`, hostKeyProblem.startsWith('No host') ? 'NO_KEY' : 'HOSTKEY'));
      if (e.level === 'client-authentication') return reject(new OltError(`${target.host}: the username or password was refused`, 'AUTH'));
      if (/timed out/i.test(e.message)) return reject(new OltError(`${target.host}: no answer (timed out)`, 'TIMEOUT'));
      reject(new OltError(`${target.host}: ${e.message}`, 'UNREACHABLE'));
    });
    c.connect(cfg);
  });
}

/** Reads the host key fingerprint (for an admin to compare and save). Nothing is logged in. */
export async function fetchHostKey(target: Omit<SshTarget, 'hostKeySha256' | 'password' | 'username'> & { username?: string }, via?: SshTarget | null, timeoutMs = 10_000): Promise<string> {
  let fp: string | null = null;
  let jump: Client | null = null;
  try {
    let sock: NodeJS.ReadableStream | undefined;
    if (via) {
      jump = await connect(via, undefined, timeoutMs);
      sock = await forward(jump, target.host, target.port);
    }
    await connect({ host: target.host, port: target.port, username: target.username ?? 'portal', password: '', hostKeySha256: null }, sock, timeoutMs, (k) => (fp = k)).catch(() => undefined);
  } finally {
    jump?.end();
  }
  if (!fp) throw new OltError(`${target.host}:${target.port} did not answer with an SSH host key`, 'UNREACHABLE');
  return fp;
}

function forward(jump: Client, host: string, port: number): Promise<ClientChannel> {
  return new Promise((resolve, reject) =>
    jump.forwardOut('127.0.0.1', 0, host, port, (err, stream) => (err ? reject(new OltError(`The router would not forward to ${host}:${port} (${err.message}). On the MikroTik run: /ip ssh set forwarding-enabled=both`, 'UNREACHABLE')) : resolve(stream))),
  );
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]|\x1b[()][A-Za-z0-9]|[\x00-\x08\x0b\x0c\x0e-\x1f]/g;
const MORE = /-+\s*More\s*\(\s*Press 'Q' to break\s*\)\s*-+/i;
const PARAM_PROMPT = /\{\s*<cr>[^}]*\}\s*:\s*$/;
const CONFIRM = /\(y\/n\)\s*(\[[yn]\])?\s*:\s*$/i;
const PROMPT = /(^|\n)[^\s#>]{1,64}(\([^)\n]{0,60}\))?[#>]\s*$/;

/** Cleans the pager and control characters out of the captured text. */
export function cleanOutput(raw: string): string {
  return raw.replace(/\r/g, '').replace(MORE, '').replace(ANSI, '').replace(/\n{3,}/g, '\n\n');
}

export class OltSession {
  private buf = '';
  private constructor(private readonly client: Client, private readonly jump: Client | null, private readonly shell: ClientChannel, private readonly timeoutMs: number) {
    shell.on('data', (d: Buffer) => (this.buf += d.toString('latin1')));
  }

  static async open(c: OltConnection): Promise<OltSession> {
    const timeout = c.timeoutMs ?? 20_000;
    let jump: Client | null = null;
    let sock: NodeJS.ReadableStream | undefined;
    if (c.via) {
      jump = await connect(c.via, undefined, timeout);
      sock = await forward(jump, c.olt.host, c.olt.port);
    }
    let client: Client;
    try {
      client = await connect(c.olt, sock, timeout);
    } catch (e) {
      jump?.end();
      throw e;
    }
    const shell: ClientChannel = await new Promise((resolve, reject) => client.shell({ term: 'vt100', cols: 250, rows: 500 }, (err, s) => (err ? reject(new OltError(err.message)) : resolve(s))));
    const s = new OltSession(client, jump, shell, timeout);
    await s.waitPrompt();
    // Privileged mode, no "smart" parameter prompts, long pages; then config mode.
    await s.run('enable');
    await s.run('undo smart', { ignoreFailure: true });
    await s.run('scroll 512', { ignoreFailure: true });
    await s.run('config');
    return s;
  }

  private async waitPrompt(opts: { allowConfirm?: boolean; timeoutMs?: number } = {}): Promise<string> {
    const deadline = Date.now() + (opts.timeoutMs ?? this.timeoutMs);
    let seen = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
      if (this.buf.length === seen) {
        const tail = this.buf.slice(-300);
        if (MORE.test(tail.slice(-120))) { this.buf = this.buf.replace(MORE, ''); this.shell.write(' '); continue; }
        if (PARAM_PROMPT.test(tail)) { this.buf += '\n'; this.shell.write('\n'); continue; }
        if (CONFIRM.test(tail)) {
          this.shell.write(opts.allowConfirm ? 'y\n' : 'n\n');
          this.buf += opts.allowConfirm ? '\n' : '\n[answered no]\n';
          continue;
        }
        if (PROMPT.test(tail.replace(ANSI, '').replace(/\r/g, ''))) {
          const out = this.buf;
          this.buf = '';
          return out;
        }
      }
      seen = this.buf.length;
    }
    throw new OltError('The OLT stopped answering (timed out)', 'TIMEOUT');
  }

  /** Runs one command and returns its output (without the echoed command and the prompt). */
  async run(cmd: string, opts: { allowConfirm?: boolean; ignoreFailure?: boolean; timeoutMs?: number } = {}): Promise<{ output: string; ok: boolean; failure: string | null }> {
    if (/[\r\n]/.test(cmd)) throw new OltError('A command may not contain line breaks');
    this.shell.write(`${cmd}\n`);
    const raw = cleanOutput(await this.waitPrompt(opts));
    const lines = raw.split('\n');
    if (lines[0]?.trim().endsWith(cmd.trim())) lines.shift();
    lines.pop();
    const output = lines.join('\n').trim();
    const failure = failureOf(output);
    return { output, ok: !failure, failure };
  }

  close() {
    try {
      this.shell.write('quit\n');
      this.shell.end();
    } catch {
      /* already gone */
    }
    this.client.end();
    this.jump?.end();
  }
}
