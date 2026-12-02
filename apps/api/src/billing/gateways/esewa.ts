import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * eSewa ePay v2 (https://developer.esewa.com.np/pages/Epay).
 * Request and response signatures are base64 HMAC-SHA256 over "field=value" pairs joined by commas,
 * in the order given by signed_field_names.
 */

export interface EsewaConfig {
  productCode: string;
  secretKey: string;
  formUrl: string;
  statusUrl: string;
}

export function esewaSign(secret: string, fields: Record<string, string>, signedFieldNames: string): string {
  const message = signedFieldNames
    .split(',')
    .map((name) => `${name}=${fields[name] ?? ''}`)
    .join(',');
  return createHmac('sha256', secret).update(message).digest('base64');
}

/** "1,000.0" -> 1000 */
export function parseEsewaAmount(v: unknown): number {
  return Number(String(v).replace(/,/g, ''));
}

/** Form fields for the browser to POST to eSewa. total_amount is sent with 2 decimals. */
export function buildEsewaForm(
  cfg: EsewaConfig,
  input: { amount: string; transactionUuid: string; successUrl: string; failureUrl: string },
): Record<string, string> {
  const fields: Record<string, string> = {
    amount: input.amount,
    tax_amount: '0',
    product_service_charge: '0',
    product_delivery_charge: '0',
    total_amount: input.amount,
    transaction_uuid: input.transactionUuid,
    product_code: cfg.productCode,
    success_url: input.successUrl,
    failure_url: input.failureUrl,
    signed_field_names: 'total_amount,transaction_uuid,product_code',
  };
  fields.signature = esewaSign(cfg.secretKey, fields, fields.signed_field_names);
  return fields;
}

export interface EsewaCallback {
  transaction_code?: string;
  status: string;
  total_amount: string;
  transaction_uuid: string;
  product_code: string;
  signed_field_names: string;
  signature: string;
}

/** Decodes the base64 `data` eSewa appends to success_url and checks its signature. */
export function verifyEsewaCallback(cfg: EsewaConfig, data: string): { ok: true; body: EsewaCallback } | { ok: false; reason: string } {
  let body: EsewaCallback;
  try {
    body = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
  } catch {
    return { ok: false, reason: 'Unreadable eSewa response' };
  }
  if (!body?.signed_field_names || !body.signature) return { ok: false, reason: 'Unsigned eSewa response' };
  const expected = Buffer.from(esewaSign(cfg.secretKey, body as unknown as Record<string, string>, body.signed_field_names));
  const given = Buffer.from(body.signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: 'eSewa signature mismatch' };
  if (body.product_code !== cfg.productCode) return { ok: false, reason: 'Wrong eSewa merchant code' };
  return { ok: true, body };
}

export interface EsewaStatus {
  status: 'COMPLETE' | 'PENDING' | 'FULL_REFUND' | 'PARTIAL_REFUND' | 'AMBIGUOUS' | 'NOT_FOUND' | 'CANCELED' | string;
  refId: string | null;
  totalAmount: number;
}

/** Server-to-server confirmation. This, not the browser redirect, decides whether money arrived. */
export async function esewaStatus(cfg: EsewaConfig, transactionUuid: string, totalAmount: string): Promise<EsewaStatus> {
  const url = new URL(cfg.statusUrl);
  url.searchParams.set('product_code', cfg.productCode);
  url.searchParams.set('total_amount', totalAmount);
  url.searchParams.set('transaction_uuid', transactionUuid);
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } });
  const body = (await res.json().catch(() => null)) as { status?: string; ref_id?: string | null; total_amount?: unknown; error_message?: string } | null;
  if (!body?.status) throw new Error(`eSewa status check failed (${res.status}${body?.error_message ? `: ${body.error_message}` : ''})`);
  return { status: body.status, refId: body.ref_id ?? null, totalAmount: parseEsewaAmount(body.total_amount) };
}
