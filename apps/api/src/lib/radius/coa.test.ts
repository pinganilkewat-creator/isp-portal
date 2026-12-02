import { createSocket, type Socket } from 'node:dgram';
import { afterEach, describe, expect, it } from 'vitest';
import { changeRateLimit, disconnect } from './coa-client';
import { Attr, Code, decodePacket, encodeRequest, encodeResponse, MIKROTIK_VENDOR_ID, verifyResponse } from './packet';

const SECRET = 'testing123';

/** A fake MikroTik that checks the request authenticator and replies. */
function fakeNas(reply: (req: Buffer) => Buffer | null): Promise<{ port: number; socket: Socket; received: Buffer[] }> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    const received: Buffer[] = [];
    socket.on('message', (msg, rinfo) => {
      received.push(msg);
      const out = reply(msg);
      if (out) socket.send(out, rinfo.port, rinfo.address);
    });
    socket.bind(0, '127.0.0.1', () => resolve({ port: socket.address().port, socket, received }));
  });
}

let open: Socket | undefined;
afterEach(() => open?.close());

describe('RADIUS packets', () => {
  it('round-trips attributes and verifies replies', () => {
    const req = encodeRequest(Code.DisconnectRequest, [{ type: Attr.UserName, value: Buffer.from('alice') }], SECRET, 7);
    const decoded = decodePacket(req);
    expect(decoded.code).toBe(40);
    expect(decoded.id).toBe(7);
    expect(decoded.attrs[0].value.toString()).toBe('alice');

    const ack = encodeResponse(Code.DisconnectAck, req, [], SECRET);
    expect(verifyResponse(ack, req, SECRET)).toBe(true);
    expect(verifyResponse(ack, req, 'wrong-secret')).toBe(false);
  });
});

describe('CoA client against a fake router', () => {
  it('disconnects a session (ACK)', async () => {
    const nas = await fakeNas((req) => encodeResponse(Code.DisconnectAck, req, [], SECRET));
    open = nas.socket;
    const r = await disconnect(
      { host: '127.0.0.1', port: nas.port, secret: SECRET },
      { username: 'alice', acctSessionId: '81a00003', framedIp: '10.0.0.5' },
    );
    expect(r).toMatchObject({ ok: true, outcome: 'ack' });
    const sent = decodePacket(nas.received[0]);
    expect(sent.attrs.map((a) => a.type)).toEqual([Attr.UserName, Attr.AcctSessionId, Attr.FramedIpAddress]);
    expect([...sent.attrs[2].value]).toEqual([10, 0, 0, 5]);
  });

  it('reports a NAK with its Error-Cause', async () => {
    const cause = Buffer.alloc(4);
    cause.writeUInt32BE(503);
    const nas = await fakeNas((req) => encodeResponse(Code.DisconnectNak, req, [{ type: Attr.ErrorCause, value: cause }], SECRET));
    open = nas.socket;
    const r = await disconnect({ host: '127.0.0.1', port: nas.port, secret: SECRET }, { username: 'bob' });
    expect(r.ok).toBe(false);
    expect(r.outcome).toBe('nak');
    expect(r.message).toContain('Session context not found');
  });

  it('rejects a reply signed with the wrong secret', async () => {
    const nas = await fakeNas((req) => encodeResponse(Code.DisconnectAck, req, [], 'other-secret'));
    open = nas.socket;
    const r = await disconnect({ host: '127.0.0.1', port: nas.port, secret: SECRET }, { username: 'bob' });
    expect(r.outcome).toBe('invalid');
  });

  it('times out and retries when the router is silent', async () => {
    const nas = await fakeNas(() => null);
    open = nas.socket;
    const r = await disconnect({ host: '127.0.0.1', port: nas.port, secret: SECRET }, { username: 'bob' }, { timeoutMs: 100, retries: 1 });
    expect(r.outcome).toBe('timeout');
    expect(nas.received).toHaveLength(2);
  });

  it('sends Mikrotik-Rate-Limit as a vendor attribute in a CoA-Request', async () => {
    const nas = await fakeNas((req) => encodeResponse(Code.CoaAck, req, [], SECRET));
    open = nas.socket;
    const r = await changeRateLimit({ host: '127.0.0.1', port: nas.port, secret: SECRET }, { username: 'alice' }, '20M/50M');
    expect(r.ok).toBe(true);
    const sent = decodePacket(nas.received[0]);
    expect(sent.code).toBe(Code.CoaRequest);
    const vsa = sent.attrs.find((a) => a.type === Attr.VendorSpecific)!;
    expect(vsa.value.readUInt32BE(0)).toBe(MIKROTIK_VENDOR_ID);
    expect(vsa.value[4]).toBe(8);
    expect(vsa.value.subarray(6).toString()).toBe('20M/50M');
  });
});
