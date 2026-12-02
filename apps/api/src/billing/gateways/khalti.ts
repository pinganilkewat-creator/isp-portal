/**
 * Khalti ePayment (https://docs.khalti.com/khalti-epayment/). Amounts are in paisa.
 * Only a lookup status of "Completed" means the money arrived.
 */

export interface KhaltiConfig {
  secretKey: string;
  apiUrl: string;
}

export class KhaltiError extends Error {}

async function post<T>(cfg: KhaltiConfig, path: string, body: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(cfg.apiUrl + path, {
    method: 'POST',
    headers: { Authorization: `Key ${cfg.secretKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

function errorText(data: unknown): string {
  if (!data || typeof data !== 'object') return 'no details';
  const d = data as Record<string, unknown>;
  if (typeof d.detail === 'string') return d.detail;
  return Object.entries(d)
    .filter(([k]) => k !== 'error_key' && k !== 'status_code')
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(' ') : String(v)}`)
    .join('; ');
}

export interface KhaltiInitiateInput {
  amountPaisa: number;
  purchaseOrderId: string;
  purchaseOrderName: string;
  returnUrl: string;
  websiteUrl: string;
  customer?: { name?: string; email?: string; phone?: string };
}

export async function khaltiInitiate(cfg: KhaltiConfig, input: KhaltiInitiateInput): Promise<{ pidx: string; paymentUrl: string; expiresAt: string | null }> {
  if (input.amountPaisa < 1000) throw new KhaltiError('Khalti payments must be at least NPR 10');
  const customerInfo = Object.fromEntries(Object.entries(input.customer ?? {}).filter(([, v]) => v));
  const { status, data } = await post<{ pidx?: string; payment_url?: string; expires_at?: string }>(cfg, 'epayment/initiate/', {
    return_url: input.returnUrl,
    website_url: input.websiteUrl,
    amount: input.amountPaisa,
    purchase_order_id: input.purchaseOrderId,
    purchase_order_name: input.purchaseOrderName,
    ...(Object.keys(customerInfo).length ? { customer_info: customerInfo } : {}),
  });
  if (status !== 200 || !data.pidx || !data.payment_url) throw new KhaltiError(`Khalti refused the payment (${errorText(data)})`);
  return { pidx: data.pidx, paymentUrl: data.payment_url, expiresAt: data.expires_at ?? null };
}

export type KhaltiStatus = 'Completed' | 'Pending' | 'Initiated' | 'Refunded' | 'Partially Refunded' | 'Expired' | 'User canceled' | string;

export interface KhaltiLookup {
  status: KhaltiStatus;
  totalAmountPaisa: number;
  transactionId: string | null;
}

export async function khaltiLookup(cfg: KhaltiConfig, pidx: string): Promise<KhaltiLookup> {
  // Expired and User canceled come back as HTTP 400 with a normal body.
  const { status, data } = await post<{ status?: string; total_amount?: number; transaction_id?: string | null }>(cfg, 'epayment/lookup/', { pidx });
  if (!data.status) throw new KhaltiError(`Khalti lookup failed (${status}: ${errorText(data)})`);
  return { status: data.status, totalAmountPaisa: Number(data.total_amount ?? 0), transactionId: data.transaction_id ?? null };
}

/** Statuses after which the payment can never complete. */
export const KHALTI_FINAL_FAILURES = new Set(['Expired', 'User canceled', 'Refunded']);
