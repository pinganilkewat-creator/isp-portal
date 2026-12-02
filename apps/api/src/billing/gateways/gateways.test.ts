import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { buildEsewaForm, esewaSign, esewaStatus, parseEsewaAmount, verifyEsewaCallback } from './esewa';
import { khaltiInitiate, khaltiLookup } from './khalti';

const UAT = { productCode: 'EPAYTEST', secretKey: '8gBm/:&EnhH.1/q', formUrl: 'x', statusUrl: 'x' };

describe('eSewa signatures', () => {
  it('produces standard base64 HMAC-SHA256 over "field=value" pairs', () => {
    // Expected value from: printf 'total_amount=100,transaction_uuid=11-201-13,product_code=EPAYTEST' |
    //   openssl dgst -sha256 -hmac '8gBm/:&EnhH.1/q' -binary | base64
    // eSewa's docs print a different result for this input, but their UAT server accepts signatures made
    // this way and rejects others with ES104 "Invalid payload signature" (checked 2026-11-29).
    expect(
      esewaSign(UAT.secretKey, { total_amount: '100', transaction_uuid: '11-201-13', product_code: 'EPAYTEST' }, 'total_amount,transaction_uuid,product_code'),
    ).toBe('5DZywcrTKD0gia/rsSMcrRHmJl+4Tbol6S+lWgdJ94E=');
  });

  it('builds a signed form', () => {
    const f = buildEsewaForm(UAT, { amount: '1500.00', transactionUuid: 'ISP-abc-1', successUrl: 'https://s', failureUrl: 'https://f' });
    expect(f.total_amount).toBe('1500.00');
    expect(f.signature).toBe(esewaSign(UAT.secretKey, { total_amount: '1500.00', transaction_uuid: 'ISP-abc-1', product_code: 'EPAYTEST' }, 'total_amount,transaction_uuid,product_code'));
  });

  it('accepts a correctly signed callback and rejects a tampered one', () => {
    const body = {
      transaction_code: '0LD5CEH',
      status: 'COMPLETE',
      total_amount: '1,500.0',
      transaction_uuid: 'ISP-abc-1',
      product_code: 'EPAYTEST',
      signed_field_names: 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names',
    };
    const signed = { ...body, signature: esewaSign(UAT.secretKey, body, body.signed_field_names) };
    const encode = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64');
    expect(verifyEsewaCallback(UAT, encode(signed)).ok).toBe(true);
    expect(verifyEsewaCallback(UAT, encode({ ...signed, total_amount: '1.0' }))).toEqual({ ok: false, reason: 'eSewa signature mismatch' });
    expect(verifyEsewaCallback(UAT, 'not base64 json').ok).toBe(false);
    expect(parseEsewaAmount('1,500.0')).toBe(1500);
  });
});

let server: Server | undefined;
afterEach(() => server?.close());

function fakeGateway(handler: (path: string, body: string, auth: string | undefined) => { status: number; json: unknown }): Promise<string> {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const out = handler(req.url ?? '', body, req.headers.authorization);
        res.writeHead(out.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out.json));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server!.address() as { port: number }).port}/`));
  });
}

describe('eSewa status check', () => {
  it('reads the status API', async () => {
    const base = await fakeGateway((path) => {
      expect(path).toContain('product_code=EPAYTEST');
      expect(path).toContain('transaction_uuid=ISP-1');
      return { status: 200, json: { product_code: 'EPAYTEST', transaction_uuid: 'ISP-1', total_amount: 100.0, status: 'COMPLETE', ref_id: '0001TS9' } };
    });
    const r = await esewaStatus({ ...UAT, statusUrl: base }, 'ISP-1', '100.00');
    expect(r).toEqual({ status: 'COMPLETE', refId: '0001TS9', totalAmount: 100 });
  });
});

describe('Khalti client', () => {
  it('initiates with Key auth and paisa, then looks up', async () => {
    const base = await fakeGateway((path, body, auth) => {
      expect(auth).toBe('Key test_secret');
      const b = JSON.parse(body);
      if (path.endsWith('initiate/')) {
        expect(b.amount).toBe(150000);
        return { status: 200, json: { pidx: 'PIDX1', payment_url: 'https://test-pay.khalti.com/?pidx=PIDX1', expires_in: 1800 } };
      }
      if (b.pidx === 'PIDX1') return { status: 200, json: { pidx: 'PIDX1', total_amount: 150000, status: 'Completed', transaction_id: 'TX1', fee: 0, refunded: false } };
      return { status: 400, json: { pidx: b.pidx, total_amount: 150000, status: 'User canceled', transaction_id: null } };
    });
    const cfg = { secretKey: 'test_secret', apiUrl: base };
    const init = await khaltiInitiate(cfg, { amountPaisa: 150000, purchaseOrderId: 'p1', purchaseOrderName: 'Renewal', returnUrl: 'https://r', websiteUrl: 'https://w' });
    expect(init.pidx).toBe('PIDX1');
    expect(await khaltiLookup(cfg, 'PIDX1')).toEqual({ status: 'Completed', totalAmountPaisa: 150000, transactionId: 'TX1' });
    expect((await khaltiLookup(cfg, 'OTHER')).status).toBe('User canceled');
  });

  it('refuses amounts under NPR 10 before calling Khalti', async () => {
    await expect(
      khaltiInitiate({ secretKey: 'x', apiUrl: 'http://127.0.0.1:1/' }, { amountPaisa: 999, purchaseOrderId: 'p', purchaseOrderName: 'n', returnUrl: 'r', websiteUrl: 'w' }),
    ).rejects.toThrow('at least NPR 10');
  });
});
