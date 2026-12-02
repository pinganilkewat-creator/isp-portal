import { createHash, randomInt } from 'node:crypto';

/**
 * Minimal RADIUS dynamic-authorization packets (RFC 5176) for talking to MikroTik:
 * Disconnect-Request and CoA-Request, plus reply verification.
 */

export const Code = {
  DisconnectRequest: 40,
  DisconnectAck: 41,
  DisconnectNak: 42,
  CoaRequest: 43,
  CoaAck: 44,
  CoaNak: 45,
} as const;

export const Attr = {
  UserName: 1,
  NasIpAddress: 4,
  FramedIpAddress: 8,
  VendorSpecific: 26,
  AcctSessionId: 44,
  ErrorCause: 101,
} as const;

export const MIKROTIK_VENDOR_ID = 14988;
export const MikrotikAttr = { RateLimit: 8 } as const;

export type AttrValue = { type: number; value: Buffer };

export function stringAttr(type: number, value: string): AttrValue {
  return { type, value: Buffer.from(value, 'utf8') };
}

export function ipAttr(type: number, ip: string): AttrValue {
  return { type, value: Buffer.from(ip.split('.').map(Number)) };
}

export function vendorAttr(vendorId: number, vendorType: number, value: string): AttrValue {
  const data = Buffer.from(value, 'utf8');
  const v = Buffer.alloc(6 + data.length);
  v.writeUInt32BE(vendorId, 0);
  v.writeUInt8(vendorType, 4);
  v.writeUInt8(2 + data.length, 5);
  data.copy(v, 6);
  return { type: Attr.VendorSpecific, value: v };
}

function encodeAttrs(attrs: AttrValue[]): Buffer {
  return Buffer.concat(
    attrs.map(({ type, value }) => {
      if (value.length > 253) throw new Error(`RADIUS attribute ${type} is too long`);
      return Buffer.concat([Buffer.from([type, value.length + 2]), value]);
    }),
  );
}

function md5(...parts: Buffer[]): Buffer {
  const h = createHash('md5');
  for (const p of parts) h.update(p);
  return h.digest();
}

/** Builds a request. The Request Authenticator is MD5(Code+ID+Length+16 zero octets+Attributes+Secret). */
export function encodeRequest(code: number, attrs: AttrValue[], secret: string, id = randomInt(0, 256)): Buffer {
  const body = encodeAttrs(attrs);
  const length = 20 + body.length;
  const header = Buffer.alloc(4);
  header.writeUInt8(code, 0);
  header.writeUInt8(id, 1);
  header.writeUInt16BE(length, 2);
  const auth = md5(header, Buffer.alloc(16), body, Buffer.from(secret, 'utf8'));
  return Buffer.concat([header, auth, body]);
}

export interface DecodedPacket {
  code: number;
  id: number;
  authenticator: Buffer;
  attrs: AttrValue[];
}

export function decodePacket(buf: Buffer): DecodedPacket {
  if (buf.length < 20) throw new Error('RADIUS packet too short');
  const length = buf.readUInt16BE(2);
  if (length > buf.length || length < 20) throw new Error('Bad RADIUS length');
  const attrs: AttrValue[] = [];
  let off = 20;
  while (off < length) {
    const type = buf[off];
    const len = buf[off + 1];
    if (len < 2 || off + len > length) throw new Error('Bad RADIUS attribute');
    attrs.push({ type, value: buf.subarray(off + 2, off + len) });
    off += len;
  }
  return { code: buf[0], id: buf[1], authenticator: buf.subarray(4, 20), attrs };
}

/** Response Authenticator = MD5(Code+ID+Length+RequestAuth+Attributes+Secret). */
export function verifyResponse(response: Buffer, request: Buffer, secret: string): boolean {
  if (response.length < 20 || response[1] !== request[1]) return false;
  const length = response.readUInt16BE(2);
  const expected = md5(response.subarray(0, 4), request.subarray(4, 20), response.subarray(20, length), Buffer.from(secret, 'utf8'));
  return expected.equals(response.subarray(4, 20));
}

/** Builds a reply as a NAS would. Used by tests. */
export function encodeResponse(code: number, request: Buffer, attrs: AttrValue[], secret: string): Buffer {
  const body = encodeAttrs(attrs);
  const header = Buffer.alloc(4);
  header.writeUInt8(code, 0);
  header.writeUInt8(request[1], 1);
  header.writeUInt16BE(20 + body.length, 2);
  const auth = md5(header, request.subarray(4, 20), body, Buffer.from(secret, 'utf8'));
  return Buffer.concat([header, auth, body]);
}

const ERROR_CAUSES: Record<number, string> = {
  401: 'Unsupported attribute',
  402: 'Missing attribute',
  403: 'NAS identification mismatch',
  404: 'Invalid request',
  503: 'Session context not found',
  504: 'Session context not removable',
  506: 'Resources unavailable',
};

export function errorCauseText(packet: DecodedPacket): string | null {
  const a = packet.attrs.find((x) => x.type === Attr.ErrorCause);
  if (!a || a.value.length !== 4) return null;
  const n = a.value.readUInt32BE(0);
  return ERROR_CAUSES[n] ?? `Error-Cause ${n}`;
}
