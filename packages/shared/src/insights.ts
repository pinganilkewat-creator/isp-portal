// Follow-up, business reports and RADIUS logs (phase 6).

export type ContactChannel = 'CALL' | 'SMS' | 'VISIT' | 'OTHER';
export type ContactOutcome = 'REACHED' | 'NO_ANSWER' | 'PROMISED' | 'REFUSED' | 'WRONG_NUMBER';

export const CONTACT_OUTCOME_LABELS: Record<ContactOutcome, string> = {
  REACHED: 'Talked to them',
  NO_ANSWER: 'No answer',
  PROMISED: 'Promised to pay',
  REFUSED: 'Not renewing',
  WRONG_NUMBER: 'Wrong number',
};

import type { PromiseState } from './ledger';

export interface ContactDto {
  id: string;
  channel: ContactChannel;
  outcome: ContactOutcome;
  note: string | null;
  /** YYYY-MM-DD (Nepal calendar day, in AD) */
  promiseDate: string | null;
  promiseState: PromiseState | null;
  /** Promised amount (null when none was given) */
  promiseAmount: string | null;
  /** Still to pay of the promise */
  promiseRemaining: string | null;
  staffName: string | null;
  createdAt: string;
}

/** Who a customer belongs to, for branch and reseller columns. */
export interface CustomerRef {
  id: string;
  code: string;
  fullName: string;
  pppoeUsername: string;
  phone: string | null;
  branchName: string | null;
  resellerName: string | null;
}

export interface DidNotRenewRow {
  customer: CustomerRef;
  planName: string | null;
  planPrice: string | null;
  endedAt: string;
  daysAgo: number;
  lastPaidAt: string | null;
  lastContact: ContactDto | null;
}

export interface DidNotRenewReport {
  days: number;
  lines: number;
  monthlyValueLost: string;
  endedThisWeek: number;
  ended8to30: number;
  brokenPromises: number;
  rows: DidNotRenewRow[];
}

export type RenewalRequestStatus = 'OPEN' | 'SCHEDULED' | 'RENEWED' | 'CLOSED';

export interface RenewalRequestDto {
  id: string;
  customer: CustomerRef;
  planName: string | null;
  expiresAt: string | null;
  status: RenewalRequestStatus;
  note: string | null;
  staffNote: string | null;
  scheduledFor: string | null;
  handledByName: string | null;
  createdAt: string;
  closedAt: string | null;
}

export interface OutstandingRow {
  invoiceId: string;
  number: string;
  customer: CustomerRef;
  amountDue: string;
  dueDate: string | null;
  pastDueDays: number;
  creditGiven: boolean;
  lastContact: ContactDto | null;
}

export interface OutstandingReport {
  buckets: { key: string; label: string; amount: string; invoices: number }[];
  byBranch: { name: string; invoices: number; owed: string; over30: number }[];
  byReseller: { name: string; invoices: number; owed: string; over30: number }[];
  rows: OutstandingRow[];
}

export type Likelihood = 'likely' | 'uncertain' | 'at_risk';

export interface ForecastRow {
  customer: CustomerRef;
  endsAt: string;
  planName: string;
  amount: string;
  likelihood: Likelihood;
  why: string;
}

export interface ForecastReport {
  days: number;
  due: { amount: string; lines: number };
  likely: { amount: string; lines: number };
  uncertain: { amount: string; lines: number };
  atRisk: { amount: string; lines: number };
  /** null when there isn't enough history (fewer than 10 recent renewals) */
  expected: { amount: string; keepRate: number } | null;
  byWeek: { week: number; likely: string; uncertain: string; atRisk: string }[];
  rows: ForecastRow[];
}

// ───────────────────────── Business reports ─────────────────────────

export interface RevenueRow {
  id: string | null;
  name: string;
  collected: string;
  payments: number;
  renewals: number;
  newCustomers: number;
  lost: number;
  commission?: string;
  target: string | null;
}

export interface RevenueReport {
  month: string;
  label: string;
  from: string;
  to: string;
  totals: { collected: string; payments: number; renewals: number; newCustomers: number; lost: number; commission: string };
  ispTarget: string | null;
  byBranch: RevenueRow[];
  byReseller: RevenueRow[];
}

export interface StaffActivityRow {
  staffId: string;
  name: string;
  roleName: string;
  scope: string | null;
  recharges: number;
  recharged: string;
  credits: number;
  contacts: number;
  promises: number;
  kept: number;
  broken: number;
  requests: number;
  target: string | null;
}

export interface StaffActivityReport {
  month: string;
  label: string;
  totals: { recharges: number; recharged: string; contacts: number; promises: number; kept: number; requests: number; credits: number };
  rows: StaffActivityRow[];
}

export type MoneyChangeKind = 'CREDIT_GIVEN' | 'PAYMENT_VOID' | 'INVOICE_VOID' | 'MANUAL_INVOICE' | 'EXPIRY_SET' | 'WALLET_TOPUP' | 'WALLET_ADJUST';

export const MONEY_CHANGE_LABELS: Record<MoneyChangeKind, string> = {
  CREDIT_GIVEN: 'Credit given',
  PAYMENT_VOID: 'Payment voided',
  INVOICE_VOID: 'Invoice voided',
  MANUAL_INVOICE: 'Manual invoice',
  EXPIRY_SET: 'Expiry date set',
  WALLET_TOPUP: 'Wallet top-up',
  WALLET_ADJUST: 'Wallet adjustment',
};

export interface MoneyChangeDto {
  id: string;
  kind: MoneyChangeKind;
  amount: string;
  staffName: string | null;
  customerId: string | null;
  detail: string;
  createdAt: string;
}

export interface MoneyChangesReport {
  perDay: { day: string; staffName: string; changes: number; moved: string; net: string }[];
  rows: MoneyChangeDto[];
}

export interface UpgradeRow {
  customer: CustomerRef;
  planName: string;
  planSpeedKbps: number;
  planPrice: string;
  usedBytes: number;
  why: string;
  reason: 'quota' | 'heavy';
  next: { id: string; name: string; downloadKbps: number; price: string } | null;
  difference: string | null;
}

export interface UpgradeReport {
  total: number;
  quota: number;
  heavy: number;
  extraIfAllUpgraded: string;
  withBiggerPlan: number;
  rows: UpgradeRow[];
}

// ───────────────────────── RADIUS logs ─────────────────────────

export interface AuthLogRow {
  id: number;
  at: string;
  username: string;
  nasIp: string;
  nasName: string | null;
  accepted: boolean;
  reason: string;
  mac: string;
  customerId: string | null;
}

export interface AuthLogReport {
  hours: number;
  attempts: number;
  accepted: number;
  rejected: number;
  distinctUsers: number;
  reasons: { reason: string; count: number }[];
  items: AuthLogRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AcctLogRow {
  id: string;
  sessionId: string;
  username: string;
  customerId: string | null;
  ip: string;
  mac: string;
  nasIp: string;
  nasName: string | null;
  active: boolean;
  startedAt: string | null;
  stoppedAt: string | null;
  durationSec: number;
  uploadBytes: number;
  downloadBytes: number;
  terminateCause: string;
}

export interface AcctLogReport {
  days: number;
  sessions: number;
  active: number;
  stopped: number;
  uploadBytes: number;
  downloadBytes: number;
  items: AcctLogRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AuditStats {
  total: number;
  categories: { key: string; label: string; count: number }[];
}

/** Audit actions grouped for the audit page tiles and filter. */
export const AUDIT_CATEGORIES: { key: string; label: string; prefixes: string[] }[] = [
  { key: 'auth', label: 'Sign-ins', prefixes: ['auth.'] },
  { key: 'customer', label: 'Customers', prefixes: ['customer.', 'installation.'] },
  { key: 'payment', label: 'Payments', prefixes: ['payment.', 'voucher.'] },
  { key: 'invoice', label: 'Invoices and credit', prefixes: ['invoice.'] },
  { key: 'device', label: 'ONTs and network', prefixes: ['device.', 'router.', 'session.', 'ippool.', 'incident.', 'radius.'] },
  { key: 'ticket', label: 'Tickets', prefixes: ['ticket.'] },
  { key: 'plan', label: 'Plans', prefixes: ['plan.'] },
  { key: 'staff', label: 'Staff and roles', prefixes: ['staff.', 'role.', 'branch.', 'reseller.'] },
  { key: 'config', label: 'Settings', prefixes: ['settings.', 'sms.', 'target.'] },
];

// ───────────────────────── Dashboard ─────────────────────────

export interface DashboardOverview {
  customers: { total: number; active: number; online: number; expired: number; suspended: number; newThisMonth: number; newLastMonth: number; monthLabel: string };
  radius: { accepted: number; rejected: number; usersLoggedIn: number; attempts: number; topRefused: { username: string; reason: string; attempts: number }[] } | null;
  topUsage: { customerId: string | null; name: string; username: string; bytes: number }[] | null;
  attention: { key: string; label: string; count: number; to: string }[];
  staffToday: { staffId: string; name: string; payments: number; amount: string; cash: string }[] | null;
  recentLogins: { at: string; username: string; accepted: boolean; reason: string }[] | null;
}

export interface DashboardCollections {
  month: string;
  label: string;
  from: string;
  to: string;
  /** Day number of today within the month, or null if the month is over */
  today: number | null;
  days: number;
  collected: string;
  payments: number;
  perDay: string;
  prevLabel: string;
  prevCollected: string;
  /** Change against the whole previous month, in percent; null when the previous month had nothing */
  changePct: number | null;
  stillOwed: string;
  owedInvoices: number;
  byDay: { day: number; date: string; amount: string; payments: number }[];
  byMethod: { method: string; amount: string; payments: number }[];
  last6: { month: string; label: string; amount: string }[];
}

// ───────────────────────── Webhooks and API keys ─────────────────────────

/** Outgoing webhook events, and the audit actions that raise each one. */
export const WEBHOOK_EVENTS: { event: string; label: string; actions: string[] }[] = [
  { event: 'customer.created', label: 'Customer added', actions: ['customer.create'] },
  { event: 'customer.updated', label: 'Customer changed (plan, expiry, status…)', actions: ['customer.update'] },
  { event: 'customer.expired', label: 'Package ended, line expired', actions: ['customer.expired'] },
  { event: 'customer.disconnected', label: 'Session disconnected by staff', actions: ['customer.disconnect', 'session.disconnect'] },
  { event: 'customer.fup_started', label: 'Customer moved to FUP speed', actions: ['customer.fup_on'] },
  { event: 'customer.renewal_requested', label: 'Customer asked to renew', actions: ['customer.renewal_request'] },
  { event: 'customer.contacted', label: 'Follow-up contact logged', actions: ['customer.contact'] },
  { event: 'payment.completed', label: 'Payment received', actions: ['payment.record', 'payment.online_completed'] },
  { event: 'payment.voided', label: 'Payment voided', actions: ['payment.void'] },
  { event: 'invoice.created', label: 'Invoice created', actions: ['invoice.create', 'invoice.renewal'] },
  { event: 'invoice.voided', label: 'Invoice voided', actions: ['invoice.void'] },
  { event: 'invoice.credit_given', label: 'Credit recharge given', actions: ['invoice.credit_given'] },
  { event: 'voucher.redeemed', label: 'Recharge card redeemed', actions: ['voucher.redeem'] },
  { event: 'ticket.created', label: 'Ticket opened', actions: ['ticket.create'] },
  { event: 'ticket.updated', label: 'Ticket changed', actions: ['ticket.update'] },
  { event: 'installation.created', label: 'New connection requested', actions: ['installation.create'] },
  { event: 'installation.activated', label: 'New connection activated', actions: ['installation.activate'] },
  { event: 'incident.opened', label: 'Network incident opened', actions: ['incident.open'] },
  { event: 'incident.resolved', label: 'Network incident resolved', actions: ['incident.resolve'] },
  { event: 'router.down', label: 'Router down', actions: ['router.down'] },
  { event: 'router.up', label: 'Router back up', actions: ['router.up'] },
  { event: 'radius.repeated_reject', label: 'Router repeatedly rejected by RADIUS', actions: ['radius.repeated_reject'] },
  { event: 'staff.changed', label: 'Staff added or changed', actions: ['staff.create', 'staff.update'] },
];

export function webhookEventFor(action: string): string | null {
  return WEBHOOK_EVENTS.find((e) => e.actions.includes(action))?.event ?? null;
}

export interface WebhookEndpointDto {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  isActive: boolean;
  failing: number;
  lastDeliveryAt: string | null;
  lastStatus: string | null;
  createdAt: string;
  delivered24h: number;
  failed24h: number;
}

export interface WebhookDeliveryDto {
  id: string;
  endpointId: string;
  endpointUrl: string;
  event: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  attempts: number;
  responseCode: number | null;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
  deliveredAt: string | null;
  nextAttemptAt: string | null;
  payload: unknown;
}

export const API_SCOPES = [
  { scope: 'customers:read', label: 'Read customers' },
  { scope: 'invoices:read', label: 'Read invoices' },
  { scope: 'payments:read', label: 'Read payments' },
] as const;
export type ApiScope = (typeof API_SCOPES)[number]['scope'];

export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  allowedIps: string[];
  rateLimitPerMin: number;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  revokedAt: string | null;
  createdAt: string;
}
