/** Billing response shapes and helpers shared by the API and both apps. Money is sent as strings ("1500.00"). */

export type InvoiceKind = 'RENEWAL' | 'MANUAL';
export type InvoiceStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'VOID';
export type PaymentMethod = 'CASH' | 'BANK' | 'ESEWA' | 'KHALTI' | 'VOUCHER' | 'OTHER';
export type PaymentStatus = 'PENDING' | 'COMPLETED' | 'FAILED' | 'VOID';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  BANK: 'Bank transfer',
  ESEWA: 'eSewa',
  KHALTI: 'Khalti',
  VOUCHER: 'Recharge card',
  OTHER: 'Other',
};

export interface InvoiceItemDto {
  description: string;
  quantity: number;
  unitPrice: string;
  amount: string;
}

export interface InvoiceDto {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  customerCode: string;
  kind: InvoiceKind;
  status: InvoiceStatus;
  planName: string | null;
  periodDays: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  total: string;
  amountPaid: string;
  balanceDue: string;
  dueDate: string | null;
  issuedAt: string;
  paidAt: string | null;
  voidReason: string | null;
  notes: string | null;
  items: InvoiceItemDto[];
  /** Renewed before payment: when the credit was given (dueDate is the end of the grace) */
  creditGivenAt: string | null;
  /** Days of service given on credit; they come off the period when paid */
  creditGraceDays: number | null;
  /** Unpaid (or part paid) and past its due date */
  overdue: boolean;
}

export interface PaymentDto {
  id: string;
  receiptNo: string | null;
  customerId: string;
  customerName: string;
  customerCode: string;
  amount: string;
  method: PaymentMethod;
  status: PaymentStatus;
  reference: string | null;
  failedReason: string | null;
  receivedBy: string | null;
  notes: string | null;
  createdAt: string;
  completedAt: string | null;
}

/** What happened when money was applied to an account. */
export interface SettlementResult {
  invoicesPaid: string[];
  renewedUntil: string | null;
  reconnected: boolean;
  creditBalance: string;
}

export interface CustomerBilling {
  creditBalance: string;
  amountDue: string;
  /** Price of one renewal of the current plan */
  renewalPrice: string | null;
  invoices: InvoiceDto[];
  payments: PaymentDto[];
  resellerName: string | null;
}

export interface BillingSummary {
  collectedToday: string;
  collectedThisMonth: string;
  outstanding: string;
  unpaidInvoices: number;
  pendingOnline: number;
  byMethodThisMonth: { method: PaymentMethod; total: string; count: number }[];
}

export interface BillingSettings {
  companyName: string;
  address: string;
  phone: string;
  email: string;
  pan: string;
  currency: string;
  invoicePrefix: string;
  receiptPrefix: string;
  /** Create the renewal invoice this many days before expiry */
  renewalLeadDays: number;
  /** Renew expired customers automatically when their credit covers the plan */
  autoRenewFromCredit: boolean;
  invoiceFooter: string;
  /** Staff may give a customer whose package ended a few days of service before they pay ("credit recharge") */
  creditRenewalEnabled: boolean;
  /** Usual grace for a credit recharge; the days come off the next period when it is paid */
  creditGraceDays: number;
  /** Longest grace a staff member may give */
  creditMaxGraceDays: number;
  /** Manual invoices fall due this many days after they are issued; unpaid past that they are Overdue */
  invoiceDueDays: number;
}

export const DEFAULT_BILLING_SETTINGS: BillingSettings = {
  companyName: 'Your ISP',
  address: '',
  phone: '',
  email: '',
  pan: '',
  currency: 'NPR',
  invoicePrefix: 'INV',
  receiptPrefix: 'RCPT',
  renewalLeadDays: 3,
  autoRenewFromCredit: true,
  invoiceFooter: 'Thank you for your payment.',
  creditRenewalEnabled: true,
  creditGraceDays: 3,
  creditMaxGraceDays: 7,
  invoiceDueDays: 7,
};

export interface GatewayStatus {
  esewa: { enabled: boolean; mode: 'test' | 'live' };
  khalti: { enabled: boolean; mode: 'test' | 'live' };
}

export interface VoucherBatchDto {
  id: string;
  name: string;
  value: string;
  count: number;
  used: number;
  disabled: number;
  expiresAt: string | null;
  createdAt: string;
}

export interface VoucherDto {
  code: string;
  value: string;
  status: 'UNUSED' | 'USED' | 'DISABLED';
  usedByCustomerId: string | null;
  usedAt: string | null;
}

export interface ResellerDto {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  commissionPercent: string;
  walletBalance: string;
  isActive: boolean;
  customerCount: number;
  code: string | null;
  branchId: string | null;
  branchName: string | null;
  staffCount: number;
}

export interface ResellerTransactionDto {
  id: string;
  type: 'TOPUP' | 'DEDUCTION' | 'ADJUSTMENT';
  amount: string;
  balanceAfter: string;
  note: string | null;
  createdAt: string;
}

/** Customer portal: everything the Bill tab needs. */
export interface PortalBilling {
  creditBalance: string;
  amountDue: string;
  renewalPrice: string | null;
  expiresAt: string | null;
  gateways: GatewayStatus;
  invoices: InvoiceDto[];
  payments: PaymentDto[];
  company: Pick<BillingSettings, 'companyName' | 'address' | 'phone' | 'email' | 'pan' | 'currency' | 'invoiceFooter'>;
}

/** eSewa needs a browser form POST; the portal submits these fields to `url`. */
export interface EsewaCheckout {
  paymentId: string;
  url: string;
  fields: Record<string, string>;
}

export interface KhaltiCheckout {
  paymentId: string;
  paymentUrl: string;
}

// ───────────────────────── Helpers ─────────────────────────

/** "1500.5" -> "NPR 1,500.50" */
export function formatMoney(value: string | number | null | undefined, currency = 'NPR'): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${currency} ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** No I, L, O, 0 or 1, so a code can't be misread from a printed card. */
const VOUCHER_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Upper-cases, drops spaces/dashes and maps easily confused characters. Returns null if invalid. */
export function normalizeVoucherCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  // 0 and 1 are never generated, so codes containing them after mapping are invalid
  return /^[A-Z2-9]{12}$/.test(code) && [...code].every((ch) => VOUCHER_ALPHABET.includes(ch)) ? code : null;
}

/** "ABCDEFGHJKLM" -> "ABCD-EFGH-JKLM" */
export function formatVoucherCode(code: string): string {
  return code.match(/.{1,4}/g)?.join('-') ?? code;
}

export { VOUCHER_ALPHABET };

export interface BranchDto {
  id: string;
  name: string;
  code: string | null;
  address: string | null;
  phone: string | null;
  isActive: boolean;
  customers: number;
  staff: number;
  resellers: number;
  plans: number;
}

// ───────────────────────── Wallets ─────────────────────────

export type WalletOwnerType = 'ISP' | 'BRANCH' | 'RESELLER' | 'STAFF';
export type WalletTxnType = 'TOPUP' | 'TRANSFER_IN' | 'TRANSFER_OUT' | 'COLLECTION' | 'REFUND' | 'ADJUSTMENT' | 'DAILY_CLOSE';

export const WALLET_TXN_LABELS: Record<WalletTxnType, string> = {
  TOPUP: 'Top-up',
  TRANSFER_IN: 'Transfer in',
  TRANSFER_OUT: 'Transfer out',
  COLLECTION: 'Collection',
  REFUND: 'Refund (voided payment)',
  ADJUSTMENT: 'Adjustment',
  DAILY_CLOSE: 'Daily close',
};

export interface WalletDto {
  id: string;
  ownerType: WalletOwnerType;
  ownerId: string;
  name: string;
  /** What the wallet is for: prepaid float, or cash a staff member is holding */
  kind: 'float' | 'cash';
  status: 'ACTIVE' | 'SUSPENDED';
  balance: string;
  creditLimit: string;
  available: string;
  lowBalanceAlert: string | null;
  low: boolean;
  pendingRequests: number;
}

export interface WalletTxnDto {
  id: string;
  walletId: string;
  walletName: string;
  type: WalletTxnType;
  amount: string;
  balanceAfter: string;
  counterpartyName: string | null;
  note: string | null;
  byName: string | null;
  createdAt: string;
}

export interface WalletRequestDto {
  id: string;
  walletId: string;
  walletName: string;
  kind: 'TOPUP' | 'CREDIT_LIMIT' | 'DAILY_CLOSE';
  amount: string;
  expected: string | null;
  difference: string | null;
  note: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  byName: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface CloseSummary {
  walletId: string | null;
  /** Cash the system expects this person to hand over */
  expected: string;
  cashToday: string;
  paymentsToday: number;
  lastClose: { at: string; counted: string; expected: string; status: string } | null;
  pending: boolean;
}
