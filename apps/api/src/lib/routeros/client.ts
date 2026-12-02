import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

/**
 * Minimal MikroTik RouterOS API client (the binary API on port 8728, or 8729 with TLS).
 * Works with RouterOS 6.43+ and 7.x. Runs one command at a time per connection.
 */

export interface RouterOsOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  tls?: boolean;
  /** RouterOS usually has a self-signed certificate, so verification is off unless asked for. */
  tlsVerify?: boolean;
  timeoutMs?: number;
}

export class RouterOsError extends Error {
  constructor(
    message: string,
    readonly category?: string,
  ) {
    super(message);
    this.name = 'RouterOsError';
  }
}

export type Row = Record<string, string>;

export function encodeLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x4000) return Buffer.from([(len >> 8) | 0x80, len & 0xff]);
  if (len < 0x200000) return Buffer.from([(len >> 16) | 0xc0, (len >> 8) & 0xff, len & 0xff]);
  if (len < 0x10000000) return Buffer.from([((len >>> 24) & 0xff) | 0xe0, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  return Buffer.from([0xf0, (len >>> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
}

/** Returns [length, bytesUsed] or null if more bytes are needed. */
export function decodeLength(buf: Buffer, off: number): [number, number] | null {
  if (off >= buf.length) return null;
  const b = buf[off];
  const need = (b & 0x80) === 0 ? 1 : (b & 0xc0) === 0x80 ? 2 : (b & 0xe0) === 0xc0 ? 3 : (b & 0xf0) === 0xe0 ? 4 : 5;
  if (off + need > buf.length) return null;
  switch (need) {
    case 1:
      return [b, 1];
    case 2:
      return [((b & 0x3f) << 8) | buf[off + 1], 2];
    case 3:
      return [((b & 0x1f) << 16) | (buf[off + 1] << 8) | buf[off + 2], 3];
    case 4:
      return [((b & 0x0f) * 0x1000000) + (buf[off + 1] << 16) + (buf[off + 2] << 8) + buf[off + 3], 4];
    default:
      return [buf.readUInt32BE(off + 1), 5];
  }
}

export function encodeSentence(words: string[]): Buffer {
  const parts: Buffer[] = [];
  for (const w of words) {
    const b = Buffer.from(w, 'utf8');
    parts.push(encodeLength(b.length), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

export class RouterOsClient {
  private socket?: Socket;
  private buffer = Buffer.alloc(0);
  private sentence: string[] = [];
  private pending?: {
    rows: Row[];
    resolve(rows: Row[]): void;
    reject(e: Error): void;
    trap?: RouterOsError;
  };

  constructor(private readonly opts: RouterOsOptions) {}

  async connect(): Promise<void> {
    const { host, port, tls, tlsVerify, timeoutMs = 8000 } = this.opts;
    await new Promise<void>((resolve, reject) => {
      const onError = (e: Error) => reject(new RouterOsError(`Can't connect to ${host}:${port} (${e.message})`));
      const socket = tls
        ? tlsConnect({ host, port, rejectUnauthorized: Boolean(tlsVerify), servername: host }, resolve)
        : netConnect({ host, port }, resolve);
      socket.setTimeout(timeoutMs, () => socket.destroy(new Error('timed out')));
      socket.once('error', onError);
      socket.on('data', (d) => this.onData(d));
      socket.on('close', () => this.pending?.reject(new RouterOsError('Connection closed by router')));
      this.socket = socket;
    });
    this.socket!.removeAllListeners('error');
    this.socket!.on('error', (e) => this.pending?.reject(new RouterOsError(e.message)));
    await this.run('/login', { name: this.opts.username, password: this.opts.password }).catch((e: Error) => {
      this.close();
      throw new RouterOsError(`Login failed: ${e.message}`);
    });
  }

  /** Runs a command. `args` become "=key=value" words; `query` become "?key=value" filters. */
  run(command: string, args: Record<string, string> = {}, query: Record<string, string> = {}): Promise<Row[]> {
    if (!this.socket) return Promise.reject(new RouterOsError('Not connected'));
    if (this.pending) return Promise.reject(new RouterOsError('Another command is still running'));
    const words = [
      command,
      ...Object.entries(args).map(([k, v]) => `=${k}=${v}`),
      ...Object.entries(query).map(([k, v]) => `?${k}=${v}`),
    ];
    return new Promise<Row[]>((resolve, reject) => {
      this.pending = { rows: [], resolve, reject };
      this.socket!.write(encodeSentence(words));
    });
  }

  close() {
    this.socket?.destroy();
    this.socket = undefined;
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let off = 0;
    for (;;) {
      const len = decodeLength(this.buffer, off);
      if (!len) break;
      const [n, used] = len;
      if (off + used + n > this.buffer.length) break;
      const word = this.buffer.subarray(off + used, off + used + n).toString('utf8');
      off += used + n;
      if (n === 0) {
        this.onSentence(this.sentence);
        this.sentence = [];
      } else {
        this.sentence.push(word);
      }
    }
    this.buffer = this.buffer.subarray(off);
  }

  private onSentence(words: string[]) {
    const p = this.pending;
    if (!p) return;
    const [type, ...rest] = words;
    const attrs: Row = {};
    for (const w of rest) {
      if (!w.startsWith('=')) continue;
      const i = w.indexOf('=', 1);
      attrs[w.slice(1, i)] = w.slice(i + 1);
    }
    switch (type) {
      case '!re':
        p.rows.push(attrs);
        break;
      case '!trap':
        p.trap = new RouterOsError(attrs.message ?? 'Command failed', attrs.category);
        break;
      case '!fatal':
        this.pending = undefined;
        p.reject(new RouterOsError(rest.join(' ') || 'Fatal error'));
        break;
      case '!done':
      case '!empty':
        if (type === '!empty') break; // RouterOS 7.18+ sends !empty before !done for empty results
        this.pending = undefined;
        if (p.trap) p.reject(p.trap);
        else p.resolve(attrs.ret !== undefined ? [...p.rows, { ret: attrs.ret }] : p.rows);
        break;
    }
  }
}

/** Connects, runs `fn`, and always closes the connection. */
export async function withRouterOs<T>(opts: RouterOsOptions, fn: (c: RouterOsClient) => Promise<T>): Promise<T> {
  const client = new RouterOsClient(opts);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}
