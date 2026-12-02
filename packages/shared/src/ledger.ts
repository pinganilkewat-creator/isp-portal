/**
 * Customer ledger and promises to pay.
 *
 * Ledger: every charge (invoice) and every payment in date order, with a running balance. Balance > 0 means the
 * customer owes that much; < 0 means they have paid in advance. Voided invoices and payments are listed but
 * don't count, so the balance always equals "invoices still owed − unspent credit".
 *
 * Promise to pay: "I will pay NPR X by <date>". Payments made after the promise count toward it (oldest
 * promise first), so a part payment leaves the rest pending. A promise whose date has passed with money still
 * pending is broken.
 */

export type LedgerKind = 'invoice' | 'payment';

export interface LedgerEntry {
  id: string;
  at: string;
  kind: LedgerKind;
  /** Invoice or receipt number */
  ref: string | null;
  description: string;
  /** Charged (adds to what the customer owes) */
  debit: string | null;
  /** Paid (reduces what the customer owes) */
  credit: string | null;
  /** Running balance after this line: > 0 owed, < 0 in advance. Null for voided lines. */
  balance: string | null;
  voided: boolean;
  /** Invoice: UNPAID / PARTIAL / PAID / VOID. Payment: method. */
  status: string;
  by: string | null;
}

export interface CustomerLedger {
  entries: LedgerEntry[];
  totals: {
    charged: string;
    paid: string;
    /** > 0: the customer owes this; < 0: paid in advance */
    balance: string;
    /** Open invoices still unpaid */
    openInvoices: number;
    lastPaymentAt: string | null;
  };
  promises: PromiseDto[];
}

export type PromiseState = 'pending' | 'partial' | 'kept' | 'broken' | 'cancelled';

export const PROMISE_STATE_LABELS: Record<PromiseState, string> = {
  pending: 'Waiting',
  partial: 'Part paid',
  kept: 'Kept',
  broken: 'Broken',
  cancelled: 'Cancelled',
};

export interface PromiseDto {
  id: string;
  customerId: string;
  /** YYYY-MM-DD, Nepal day the customer said they will pay by */
  date: string;
  /** Promised amount; null for older promises recorded without one */
  amount: string | null;
  paid: string;
  /** Still to pay of the promised amount (0 when kept) */
  remaining: string;
  state: PromiseState;
  /** When the last needed payment arrived */
  keptAt: string | null;
  /** Days until the date (negative = days late) */
  daysLeft: number;
  note: string | null;
  staffName: string | null;
  createdAt: string;
}

export interface PromiseInput {
  id: string;
  amount: number | null;
  /** YYYY-MM-DD */
  date: string;
  createdAt: Date;
  cancelled: boolean;
}

export interface PaymentInput {
  amount: number;
  at: Date;
}

const cents = (n: number) => Math.round(n * 100);

/** Whole days from `fromYmd` to `toYmd` (YYYY-MM-DD). */
export function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86_400_000);
}

/**
 * Works out how much of each promise has been paid. Each payment goes to the oldest promise made before it
 * that still has money pending; a promise without an amount is kept by any payment after it.
 */
export function allocatePromises(
  promises: PromiseInput[],
  payments: PaymentInput[],
  today: string,
): Map<string, { paid: number; remaining: number; state: PromiseState; keptAt: Date | null }> {
  const list = [...promises].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const state = new Map(list.map((p) => [p.id, { paidC: 0, keptAt: null as Date | null }]));
  for (const pay of [...payments].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    let left = cents(pay.amount);
    for (const p of list) {
      if (left <= 0) break;
      if (p.cancelled || p.createdAt.getTime() > pay.at.getTime()) continue;
      const s = state.get(p.id)!;
      if (s.keptAt) continue;
      if (p.amount === null) {
        s.keptAt = pay.at;
        continue; // an amount-less promise doesn't use the money up
      }
      const need = cents(p.amount) - s.paidC;
      const use = Math.min(need, left);
      s.paidC += use;
      left -= use;
      if (s.paidC >= cents(p.amount)) s.keptAt = pay.at;
    }
  }
  const out = new Map<string, { paid: number; remaining: number; state: PromiseState; keptAt: Date | null }>();
  for (const p of list) {
    const s = state.get(p.id)!;
    const remainingC = p.amount === null ? (s.keptAt ? 0 : 0) : Math.max(0, cents(p.amount) - s.paidC);
    let st: PromiseState;
    if (p.cancelled) st = 'cancelled';
    else if (s.keptAt) st = 'kept';
    else if (p.date < today) st = 'broken';
    else st = s.paidC > 0 ? 'partial' : 'pending';
    out.set(p.id, { paid: s.paidC / 100, remaining: remainingC / 100, state: st, keptAt: s.keptAt });
  }
  return out;
}

/** The promise that matters most for a customer right now: broken first, then the nearest open one. */
export function headlinePromise<T extends Pick<PromiseDto, 'state' | 'date'>>(list: T[]): T | null {
  const open = list.filter((p) => p.state === 'broken' || p.state === 'pending' || p.state === 'partial');
  open.sort((a, b) => (a.state === 'broken' ? 0 : 1) - (b.state === 'broken' ? 0 : 1) || a.date.localeCompare(b.date));
  return open[0] ?? null;
}

/** Report of promises across customers. */
export interface PromisesReport {
  counts: { dueToday: number; upcoming: number; broken: number; partial: number; keptThisMonth: number };
  /** Money still promised and not yet paid (open + broken) */
  pendingAmount: string;
  items: (PromiseDto & { customer: { id: string; code: string; fullName: string; pppoeUsername: string; phone: string | null; branchName: string | null } })[];
}

export const PROMISE_FILTERS = ['open', 'today', 'broken', 'kept', 'all'] as const;
export type PromiseFilter = (typeof PROMISE_FILTERS)[number];

/** Payment state shown on the customers list. */
export interface CustomerMoneyFlag {
  /** Amount owed on open invoices, "0.00" when nothing is owed */
  due: string;
  promise: Pick<PromiseDto, 'id' | 'state' | 'date' | 'remaining' | 'amount' | 'daysLeft'> | null;
}
