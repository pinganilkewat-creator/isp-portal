import { createSocket } from 'node:dgram';
import {
  Attr,
  Code,
  decodePacket,
  encodeRequest,
  errorCauseText,
  ipAttr,
  MIKROTIK_VENDOR_ID,
  MikrotikAttr,
  stringAttr,
  vendorAttr,
  verifyResponse,
  type AttrValue,
} from './packet';

export interface CoaTarget {
  host: string;
  port: number;
  secret: string;
}

export interface SessionSelector {
  username: string;
  acctSessionId?: string | null;
  framedIp?: string | null;
}

export interface CoaResult {
  ok: boolean;
  /** "ack", "nak", "timeout", "invalid" or "error" */
  outcome: 'ack' | 'nak' | 'timeout' | 'invalid' | 'error';
  message: string;
}

function selectorAttrs(s: SessionSelector): AttrValue[] {
  const attrs = [stringAttr(Attr.UserName, s.username)];
  if (s.acctSessionId) attrs.push(stringAttr(Attr.AcctSessionId, s.acctSessionId));
  if (s.framedIp) attrs.push(ipAttr(Attr.FramedIpAddress, s.framedIp));
  return attrs;
}

/** Sends one request and waits for a verified reply, retrying on silence. */
export function sendRequest(
  target: CoaTarget,
  code: number,
  attrs: AttrValue[],
  { timeoutMs = 2000, retries = 1 }: { timeoutMs?: number; retries?: number } = {},
): Promise<CoaResult> {
  const packet = encodeRequest(code, attrs, target.secret);
  const ackCode = code === Code.DisconnectRequest ? Code.DisconnectAck : Code.CoaAck;
  const nakCode = code === Code.DisconnectRequest ? Code.DisconnectNak : Code.CoaNak;

  return new Promise((resolve) => {
    const socket = createSocket(target.host.includes(':') ? 'udp6' : 'udp4');
    let attempts = 0;
    let timer: NodeJS.Timeout | undefined;
    let settled = false;

    const finish = (r: CoaResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve(r);
    };

    const send = () => {
      attempts++;
      socket.send(packet, target.port, target.host, (err) => {
        if (err) finish({ ok: false, outcome: 'error', message: err.message });
      });
      timer = setTimeout(() => {
        if (attempts <= retries) send();
        else finish({ ok: false, outcome: 'timeout', message: `No reply from ${target.host}:${target.port}` });
      }, timeoutMs);
    };

    socket.on('error', (err) => finish({ ok: false, outcome: 'error', message: err.message }));
    socket.on('message', (msg) => {
      if (msg[1] !== packet[1]) return; // reply to something else
      if (!verifyResponse(msg, packet, target.secret)) {
        finish({ ok: false, outcome: 'invalid', message: 'Reply failed authentication. Check the RADIUS secret.' });
        return;
      }
      const reply = decodePacket(msg);
      if (reply.code === ackCode) finish({ ok: true, outcome: 'ack', message: 'Accepted by router' });
      else if (reply.code === nakCode) {
        finish({ ok: false, outcome: 'nak', message: `Router refused: ${errorCauseText(reply) ?? 'no reason given'}` });
      } else finish({ ok: false, outcome: 'invalid', message: `Unexpected reply code ${reply.code}` });
    });

    send();
  });
}

export function disconnect(target: CoaTarget, session: SessionSelector, opts?: { timeoutMs?: number; retries?: number }) {
  return sendRequest(target, Code.DisconnectRequest, selectorAttrs(session), opts);
}

/** Changes a live session's speed using the Mikrotik-Rate-Limit attribute. */
export function changeRateLimit(
  target: CoaTarget,
  session: SessionSelector,
  rateLimit: string,
  opts?: { timeoutMs?: number; retries?: number },
) {
  return sendRequest(
    target,
    Code.CoaRequest,
    [...selectorAttrs(session), vendorAttr(MIKROTIK_VENDOR_ID, MikrotikAttr.RateLimit, rateLimit)],
    opts,
  );
}
