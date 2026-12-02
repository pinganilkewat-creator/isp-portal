import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeLength, encodeLength, encodeSentence, withRouterOs } from './client';

describe('RouterOS word lengths', () => {
  for (const n of [0, 1, 0x7f, 0x80, 0x3fff, 0x4000, 0x1fffff, 0x200000, 0xfffffff, 0x10000000]) {
    it(`round-trips ${n}`, () => {
      const enc = encodeLength(n);
      expect(decodeLength(enc, 0)).toEqual([n, enc.length]);
    });
  }
  it('asks for more bytes when a length is cut off', () => {
    expect(decodeLength(Buffer.from([0x80]), 0)).toBeNull();
  });
});

/** Parses sentences the way a router would, for the fake server below. */
function readSentences(buf: Buffer): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let off = 0;
  while (off < buf.length) {
    const [n, used] = decodeLength(buf, off)!;
    off += used;
    if (n === 0) {
      out.push(cur);
      cur = [];
    } else {
      cur.push(buf.subarray(off, off + n).toString());
      off += n;
    }
  }
  return out;
}

let server: Server | undefined;
afterEach(() => server?.close());

function fakeRouter(handler: (words: string[]) => string[][]): Promise<number> {
  return new Promise((resolve) => {
    server = createServer((sock) => {
      sock.on('data', (d) => {
        for (const words of readSentences(d)) {
          // Reply in two TCP chunks to exercise buffering
          const reply = Buffer.concat(handler(words).map(encodeSentence));
          const mid = Math.floor(reply.length / 2);
          sock.write(reply.subarray(0, mid));
          setTimeout(() => sock.write(reply.subarray(mid)), 5);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve((server!.address() as { port: number }).port));
  });
}

describe('RouterOS client against a fake router', () => {
  it('logs in, lists active PPPoE users with a query, and removes one', async () => {
    const seen: string[][] = [];
    const port = await fakeRouter((words) => {
      seen.push(words);
      if (words[0] === '/login') {
        return words.includes('=password=secret') ? [['!done']] : [['!trap', '=message=invalid user name or password'], ['!done']];
      }
      if (words[0] === '/ppp/active/print') {
        return [['!re', '=.id=*1A', '=name=alice', '=address=10.0.0.5', '=caller-id=AA:BB:CC:00:11:22', '=uptime=1h2m'], ['!done']];
      }
      if (words[0] === '/ppp/active/remove') return [['!done']];
      return [['!trap', '=message=no such command'], ['!done']];
    });

    const rows = await withRouterOs({ host: '127.0.0.1', port, username: 'api', password: 'secret' }, async (c) => {
      const active = await c.run('/ppp/active/print', {}, { name: 'alice' });
      await c.run('/ppp/active/remove', { '.id': active[0]['.id'] });
      return active;
    });

    expect(rows).toEqual([{ '.id': '*1A', name: 'alice', address: '10.0.0.5', 'caller-id': 'AA:BB:CC:00:11:22', uptime: '1h2m' }]);
    expect(seen[1]).toEqual(['/ppp/active/print', '?name=alice']);
    expect(seen[2]).toEqual(['/ppp/active/remove', '=.id=*1A']);
  });

  it('reports a failed login', async () => {
    const port = await fakeRouter(() => [['!trap', '=message=invalid user name or password'], ['!done']]);
    await expect(
      withRouterOs({ host: '127.0.0.1', port, username: 'api', password: 'nope' }, async () => 'unreachable'),
    ).rejects.toThrow('Login failed: invalid user name or password');
  });

  it('reports an unreachable router', async () => {
    await expect(
      withRouterOs({ host: '127.0.0.1', port: 1, username: 'a', password: 'b', timeoutMs: 500 }, async () => 1),
    ).rejects.toThrow("Can't connect");
  });
});
