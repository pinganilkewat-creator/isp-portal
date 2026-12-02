import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { AakashSms, SparrowSms } from './providers';

let server: Server | undefined;
afterEach(() => server?.close());

function fake(handler: (path: string, form: URLSearchParams) => { status: number; json: unknown }): Promise<string> {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const out = handler(req.url ?? '', new URLSearchParams(body));
        res.writeHead(out.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out.json));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server!.address() as { port: number }).port}/`));
  });
}

describe('Sparrow SMS', () => {
  it('sends form fields and reads success', async () => {
    const base = await fake((path, f) => {
      expect(path).toBe('/sms/');
      expect(Object.fromEntries(f)).toEqual({ token: 'tok', from: 'MyISP', to: '9801234567', text: 'hello' });
      return { status: 200, json: { count: 1, response_code: 200, response: '1 mesages has been queued for delivery' } };
    });
    expect(await new SparrowSms({ token: 'tok', from: 'MyISP', baseUrl: base }).send('9801234567', 'hello')).toEqual({ ok: true, ref: null, error: null });
  });
  it('reports documented 403 errors', async () => {
    const base = await fake(() => ({ status: 403, json: { response_code: 1013, response: 'Insufficient Credits' } }));
    const r = await new SparrowSms({ token: 't', from: 'f', baseUrl: base }).send('9801234567', 'x');
    expect(r).toEqual({ ok: false, ref: null, error: 'Sparrow 1013: Insufficient Credits' });
  });
});

describe('Aakash SMS', () => {
  it('reads the valid list for the message id', async () => {
    const base = await fake((path, f) => {
      expect(path).toBe('/sms/v3/send');
      expect(f.get('auth_token')).toBe('tok');
      return { status: 200, json: { error: false, message: '1 messages has been queued for delivery.', data: { valid: [{ id: 2673160, mobile: '977981******', credit: 1, network: 'ncell', status: 'queued' }], invalid: [] } } };
    });
    expect(await new AakashSms({ token: 'tok', baseUrl: base }).send('9811234567', 'hi')).toEqual({ ok: true, ref: '2673160', error: null });
  });
  it('treats an invalid-only response as a failure', async () => {
    const base = await fake(() => ({ status: 200, json: { error: false, message: '0 messages', data: { valid: [], invalid: [{ mobile: '988585584', status: 'aborted' }] } } }));
    expect((await new AakashSms({ token: 't', baseUrl: base }).send('988585584', 'x')).error).toBe('Aakash rejected the number 988585584');
  });
  it('reports error messages', async () => {
    const base = await fake(() => ({ status: 200, json: { error: true, message: 'Not enough balance.', data: [] } }));
    expect((await new AakashSms({ token: 't', baseUrl: base }).send('9801234567', 'x')).error).toBe('Aakash: Not enough balance.');
  });
});
