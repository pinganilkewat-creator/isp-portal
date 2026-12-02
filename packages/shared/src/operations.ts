// ───────────────────────── Phone numbers and SMS ─────────────────────────

/** Nepali mobile numbers: 98xxxxxxxx / 97xxxxxxxx / 96xxxxxxxx, with or without +977. Returns 10 digits or null. */
export function normalizeNepalMobile(input: string | null | undefined): string | null {
  if (!input) return null;
  let n = input.replace(/[\s\-().]/g, '');
  if (n.startsWith('+977')) n = n.slice(4);
  else if (n.startsWith('00977')) n = n.slice(5);
  else if (n.startsWith('977') && n.length === 13) n = n.slice(3);
  return /^9[678]\d{8}$/.test(n) ? n : null;
}

export type SmsEvent =
  | 'EXPIRY_REMINDER'
  | 'EXPIRED'
  | 'PAYMENT'
  | 'OUTAGE'
  | 'TICKET_CREATED'
  | 'TICKET_RESOLVED'
  | 'ADMIN_ALERT'
  | 'CREDIT_GIVEN'
  | 'PROMISE_REMINDER'
  | 'RENEW_REMINDER'
  | 'UPGRADE_OFFER'
  | 'PORTAL_INVITE'
  | 'PORTAL_CODE'
  | 'SUSPENDED'
  | 'RESTORED'
  | 'QUOTA_80'
  | 'ONT_OFFLINE'
  | 'DUES_CLEARED'
  | 'CHARGE_ADDED';

/** 'auto' sends at once; 'approve' prepares the SMS and waits for staff to press Send (Notifications → To send). */
export type SmsDelivery = 'auto' | 'approve';

export type MessageLanguage = 'en' | 'ne' | 'both';

export interface SmsTemplate {
  enabled: boolean;
  /** English text */
  text: string;
  /** Nepali written in English letters (Roman Nepali) */
  textNe?: string;
  /** Which text to send; 'both' sends English then Nepali in one message */
  language?: MessageLanguage;
  /** Send as SMS (default true) */
  sms?: boolean;
  /** Also show it in the customer portal's Messages */
  inApp?: boolean;
  /** Send at once, or prepare it for staff to send by hand */
  delivery?: SmsDelivery;
}

export interface QuickMessage {
  title: string;
  text: string;
}

export interface SmsSettings {
  templates: Record<SmsEvent, SmsTemplate>;
  /** Days before expiry to send the reminder */
  reminderDays: number;
  /** Staff numbers that receive ADMIN_ALERT messages */
  adminPhones: string[];
  /** No customer SMS between these hours (Nepal time), e.g. 21 to 7 */
  quietStart: number;
  quietEnd: number;
  /** Named numbers that get staff alerts (adminPhones still count too) */
  alertContacts: AlertContact[];
  /** Which kinds of staff alert to text */
  alerts: AlertSwitches;
  /** Most staff-alert SMS per day (Nepal time); 0 = no limit */
  alertDailyLimit: number;
  /** Added on a new line at the end of customer SMS (empty = none) */
  signature: string;
  /** Staff may send their own SMS (single and bulk) */
  manualAllowed: boolean;
  /** Saved texts staff can pick when sending by hand (up to 10) */
  quickMessages: QuickMessage[];
}

export interface AlertContact {
  name: string;
  phone: string;
  enabled: boolean;
}

export interface AlertSwitches {
  /** A router failing its health check, and when it is back */
  routers: boolean;
  /** Half or more of the ONTs silent for a day, and when they are back */
  ontsSilent: boolean;
  ontWeak: boolean;
  incidents: boolean;
  lowStock: boolean;
  /** Wallets below their low-balance alert */
  lowWallet: boolean;
}

export const SMS_PLACEHOLDERS: Record<SmsEvent, string[]> = {
  EXPIRY_REMINDER: ['name', 'plan', 'expiry', 'days', 'amount', 'company'],
  EXPIRED: ['name', 'plan', 'amount', 'company'],
  PAYMENT: ['name', 'amount', 'receipt', 'expiry', 'company'],
  OUTAGE: ['name', 'area', 'company'],
  TICKET_CREATED: ['name', 'ticket', 'company'],
  TICKET_RESOLVED: ['name', 'ticket', 'company'],
  ADMIN_ALERT: ['summary'],
  CREDIT_GIVEN: ['name', 'plan', 'amount', 'due', 'company'],
  PROMISE_REMINDER: ['name', 'amount', 'due', 'company'],
  RENEW_REMINDER: ['name', 'plan', 'amount', 'company'],
  UPGRADE_OFFER: ['name', 'plan', 'next', 'speed', 'price', 'company'],
  PORTAL_INVITE: ['name', 'link', 'username', 'company'],
  PORTAL_CODE: ['code', 'company'],
  SUSPENDED: ['name', 'username', 'plan', 'company'],
  RESTORED: ['name', 'username', 'plan', 'expiry', 'company'],
  QUOTA_80: ['name', 'username', 'plan', 'percent', 'expiry', 'company'],
  ONT_OFFLINE: ['name', 'username', 'hours', 'company'],
  DUES_CLEARED: ['name', 'username', 'amount', 'receipt', 'expiry', 'company'],
  CHARGE_ADDED: ['name', 'username', 'item', 'amount', 'balance', 'company'],
};

/** Money and package-end messages wait for staff to press Send unless set otherwise. */
export const APPROVE_BY_DEFAULT: SmsEvent[] = ['PAYMENT', 'EXPIRY_REMINDER', 'EXPIRED', 'PROMISE_REMINDER', 'DUES_CLEARED', 'CHARGE_ADDED', 'CREDIT_GIVEN'];

/** Which events a customer receives (the rest are for staff or one-off codes). */
export const CUSTOMER_EVENTS: SmsEvent[] = ['PAYMENT', 'DUES_CLEARED', 'CHARGE_ADDED', 'EXPIRY_REMINDER', 'EXPIRED', 'RENEW_REMINDER', 'SUSPENDED', 'RESTORED', 'CREDIT_GIVEN', 'PROMISE_REMINDER', 'QUOTA_80', 'ONT_OFFLINE', 'OUTAGE', 'TICKET_CREATED', 'TICKET_RESOLVED', 'UPGRADE_OFFER', 'PORTAL_INVITE'];

export const SMS_EVENT_INFO: Record<SmsEvent, { title: string; when: string }> = {
  DUES_CLEARED: { title: 'Dues cleared', when: 'When a payment clears everything the customer owed (overdue renewals, credit recharges or charges). Sent with, or instead of, the payment message.' },
  CHARGE_ADDED: { title: 'Charge added', when: 'When staff add a charge to the customer (previous dues, installation, router…), with what they now owe.' },
  PAYMENT: { title: 'Recharge / payment received', when: 'Right after a payment is recorded, paid online, or a recharge card is used.' },
  EXPIRY_REMINDER: { title: 'Package ending soon', when: 'The reminder before a package ends (7 days before unless changed under Automation below).' },
  EXPIRED: { title: 'Package ended', when: 'When the package ran out and the line became Expired (nobody pressed anything). Staff pressing Suspend sends “Account suspended” instead.' },
  RENEW_REMINDER: { title: 'Please renew (after it ended)', when: 'Sent by staff from Did not renew, to lines whose package has ended.' },
  SUSPENDED: { title: 'Account suspended', when: 'When staff suspend a line with the Suspend button (not when a package simply runs out).' },
  RESTORED: { title: 'Service restored', when: 'When a suspended or ended line is made Active again by staff. A payment sends the payment text instead.' },
  CREDIT_GIVEN: { title: 'Renewed on credit', when: 'When a line is renewed before payment (credit recharge), with the date to pay by.' },
  PROMISE_REMINDER: { title: 'Promise-to-pay reminder', when: 'On the morning of the date the customer promised to pay (and the day before, if that is on under Follow-up), with what is still pending.' },
  QUOTA_80: { title: 'Data quota 80 % used', when: 'Once per package period when a line has used 80 % of its package’s data limit (packages with a limit only).' },
  ONT_OFFLINE: { title: 'Router offline for 2 hours', when: 'Once when the customer’s ONT/router has not contacted the ACS for 2 hours; again only after it was back online.' },
  OUTAGE: { title: 'Outage notice', when: 'Sent from an incident to the customers of the affected router or area.' },
  TICKET_CREATED: { title: 'Complaint received', when: 'When a support ticket is opened for the customer.' },
  TICKET_RESOLVED: { title: 'Complaint resolved', when: 'When the customer’s ticket is marked resolved.' },
  UPGRADE_OFFER: { title: 'Upgrade offer', when: 'Sent by staff from Upgrade suggestions.' },
  PORTAL_INVITE: { title: 'Portal invitation', when: 'Sent from Settings → General to customers without a portal password.' },
  PORTAL_CODE: { title: 'Portal sign-in code', when: 'The one-time code to set the portal password. Always on.' },
  ADMIN_ALERT: { title: 'Staff alert', when: 'Router down, ONTs silent, low stock and the other staff alerts.' },
};

/** Roman-Nepali drafts. Read and correct before switching an event to Nepali. */
export const DEFAULT_NEPALI: Partial<Record<SmsEvent, string>> = {
  PAYMENT: 'Priya {name}, tapaiko NPR {amount} bhuktani prapta bhayo (rasid {receipt}). Internet {expiry} samma chalchha. Dhanyabad! - {company}',
  EXPIRY_REMINDER: 'Priya {name}, tapaiko {plan} internet {expiry} ma sakinchha ({days} din baki). Sewa nakatiyos bhanera NPR {amount} recharge garnuhos. - {company}',
  EXPIRED: 'Priya {name}, tapaiko {plan} internet sakiyo. Sewa phera chalu garna NPR {amount} recharge garnuhos. - {company}',
  RENEW_REMINDER: 'Priya {name}, tapaiko {plan} internet sakiyeko chha. NPR {amount} tirera phera online hunuhos. - {company}',
  SUSPENDED: 'Priya {name}, tapaiko internet sewa ({username}) bakyauta bhayeko le band gariyeko chha. Sewa phera chalu garna recharge garnuhos. - {company}',
  RESTORED: 'Priya {name}, dhanyabad! Tapaiko internet sewa ({username}) phera chalu bhayo. {plan} package {expiry} samma chha. - {company}',
  CREDIT_GIVEN: 'Priya {name}, tapaiko {plan} internet udharo ma chalu gariyo. Kripaya {due} bhitra NPR {amount} tirnuhos. - {company}',
  PROMISE_REMINDER: 'Priya {name}, sahamati anusar NPR {amount} {due} bhitra tirnu parne samjhana. Dhanyabad. - {company}',
  QUOTA_80: 'Priya {name}, tapaile {plan} package ({username}) ko {percent}% data prayog garnubhayo. Sima pachhi renew nagaresamma speed ghatna sakchha. - {company}',
  DUES_CLEARED: 'Priya {name}, NPR {amount} prapta bhayo (rasid {receipt}). Tapaiko sabai bakyauta chukta bhayo. Dhanyabad! - {company}',
  CHARGE_ADDED: 'Priya {name}, tapaiko khata ({username}) ma {item} ko NPR {amount} thapiyo. Jamma tirnu parne: NPR {balance}. - {company}',
  ONT_OFFLINE: 'Priya {name}, tapaiko internet router ({username}) {hours} ghanta dekhi offline chha. Router chalu chha ki herna hola, samasya rahe hamilai phone garnuhos. - {company}',
  OUTAGE: 'Priya {name}, {area} ma network samasya samadhan gardai chhaun. Sewa chadai chalu hunechha. Asuvidha ko lagi maaf garnuhos. - {company}',
  TICKET_CREATED: 'Priya {name}, tapaiko gunaso {ticket} prapta bhayo. Hamro team le chadai samparka garnechha. - {company}',
  TICKET_RESOLVED: 'Priya {name}, gunaso {ticket} samadhan bhayo. Samasya rahe portal ma reply garnuhos. - {company}',
};

export const DEFAULT_SMS_SETTINGS: SmsSettings = {
  reminderDays: 3,
  adminPhones: [],
  quietStart: 21,
  quietEnd: 7,
  alertContacts: [],
  alerts: { routers: true, ontsSilent: true, ontWeak: true, incidents: true, lowStock: true, lowWallet: true },
  alertDailyLimit: 30,
  signature: '',
  manualAllowed: true,
  quickMessages: [],
  templates: {
    EXPIRY_REMINDER: { enabled: true, text: 'Dear {name}, your {plan} internet expires on {expiry} ({days} days). Renew NPR {amount} to stay connected. - {company}' },
    EXPIRED: { enabled: true, text: 'Dear {name}, your {plan} internet has expired. Pay NPR {amount} to reconnect instantly. - {company}' },
    PAYMENT: { enabled: true, text: 'Dear {name}, we received NPR {amount} (receipt {receipt}). Your internet runs until {expiry}. Thank you! - {company}' },
    OUTAGE: { enabled: true, text: 'Dear {name}, we are fixing a network problem in {area}. Service will be back soon. Sorry for the trouble. - {company}' },
    TICKET_CREATED: { enabled: true, text: 'Dear {name}, we got your complaint {ticket}. Our team will contact you soon. - {company}' },
    TICKET_RESOLVED: { enabled: true, text: 'Dear {name}, complaint {ticket} is resolved. Reply on the portal if the problem is still there. - {company}' },
    ADMIN_ALERT: { enabled: true, text: 'ISP alert: {summary}' },
    CREDIT_GIVEN: { enabled: true, text: 'Dear {name}, your {plan} internet is renewed on credit. Please pay NPR {amount} by {due} to keep it running. - {company}' },
    PROMISE_REMINDER: { enabled: true, text: 'Dear {name}, a reminder that NPR {amount} is due by {due} as agreed. Thank you. - {company}' },
    RENEW_REMINDER: { enabled: true, text: 'Dear {name}, your {plan} internet has ended. Renew for NPR {amount} to get back online. - {company}' },
    PORTAL_INVITE: { enabled: true, text: 'Dear {name}, see your plan and usage and manage your Wi-Fi at {link}. Sign in with {username}; the first time, tap "Get a code" to set your password. - {company}' },
    PORTAL_CODE: { enabled: true, text: '{code} is your code to set your {company} portal password. It works for 10 minutes. Never share it.' },
    UPGRADE_OFFER: { enabled: true, text: 'Dear {name}, you use a lot of data on {plan}. Upgrade to {next} ({speed}) for NPR {price} for a faster connection. - {company}' },
    SUSPENDED: { enabled: false, text: 'Dear {name}, your internet service ({username}) has been suspended due to overdue. Please recharge to resume internet service. - {company}' },
    RESTORED: { enabled: false, text: 'Dear {name}, thank you! Your internet service ({username}) is active again. Enjoy your {plan} package, valid until {expiry}. - {company}' },
    QUOTA_80: { enabled: false, text: 'Dear {name}, you have used {percent}% of the data in your {plan} package ({username}). After the limit your speed may be reduced until renewal. - {company}' },
    DUES_CLEARED: { enabled: true, delivery: 'approve', text: 'Dear {name}, we received NPR {amount} (receipt {receipt}). All your dues are now cleared. Thank you! - {company}' },
    CHARGE_ADDED: { enabled: true, delivery: 'approve', text: 'Dear {name}, NPR {amount} for {item} was added to your account ({username}). Total due: NPR {balance}. - {company}' },
    ONT_OFFLINE: { enabled: false, text: 'Dear {name}, your internet router ({username}) has been offline for {hours} hours. Please check that it is powered on, or call us if the problem continues. - {company}' },
  },
};

for (const e of APPROVE_BY_DEFAULT) DEFAULT_SMS_SETTINGS.templates[e].delivery = 'approve';

/**
 * The message for a template in its chosen language, with the signature on a new line.
 * 'both' sends English, a new line, then Nepali.
 */
export function composeMessage(t: SmsTemplate, values: Record<string, string | number | null | undefined>, signature = '', event?: SmsEvent): string {
  const ne = t.textNe?.trim() || (event ? DEFAULT_NEPALI[event] : '') || '';
  const lang = t.language ?? 'en';
  const parts = lang === 'ne' && ne ? [ne] : lang === 'both' && ne ? [t.text, ne] : [t.text];
  const body = parts.map((p) => renderTemplate(p, values)).join('\n');
  return signature.trim() ? `${body}\n${signature.trim()}` : body;
}

/** Fills {placeholders}; unknown ones are left visible so a typo is easy to spot. */
export function renderTemplate(text: string, values: Record<string, string | number | null | undefined>): string {
  // {name} and {{name}} both work.
  return text.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (m, a: string | undefined, b: string | undefined) => {
    const k = (a ?? b)!;
    return values[k] === undefined || values[k] === null ? m : String(values[k]);
  });
}

/** SMS segments: 160 characters each in GSM text, 70 if the text has Nepali (Unicode) characters. */
export function smsSegments(text: string): { unicode: boolean; length: number; segments: number } {
  // eslint-disable-next-line no-control-regex
  const unicode = /[^\x00-\x7f]/.test(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  const length = [...text].length;
  return { unicode, length, segments: length <= single ? 1 : Math.ceil(length / multi) };
}

// ───────────────────────── Tickets ─────────────────────────

export const TICKET_CATEGORIES = {
  NO_INTERNET: 'No internet',
  SLOW: 'Slow internet',
  WIFI: 'Wi-Fi or router',
  BILLING: 'Billing',
  RELOCATION: 'Moving / relocation',
  INSTALLATION: 'New connection',
  MAINTENANCE: 'Maintenance / repair',
  FIBER: 'Fiber cut / line fault',
  COLLECTION: 'Payment collection visit',
  RECOVERY: 'Equipment pickup',
  OTHER: 'Other',
} as const;
export type TicketCategory = keyof typeof TICKET_CATEGORIES;
export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED';
export type TicketPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  WAITING_CUSTOMER: 'Waiting for customer',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

/** Hours to resolve, by priority (used for the due time). */
export const TICKET_SLA_HOURS: Record<TicketPriority, number> = { URGENT: 4, HIGH: 12, NORMAL: 24, LOW: 72 };

export interface TicketListItem {
  id: string;
  number: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  source: string;
  customerId: string | null;
  customerName: string | null;
  customerCode: string | null;
  assignedToId: string | null;
  assignedToName: string | null;
  dueAt: string | null;
  overdue: boolean;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  resolvedAt?: string | null;
  workStatus: WorkStatus;
  assignedAt: string | null;
  acceptedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  scheduledFor: string | null;
  site: string | null;
  customerPhone?: string | null;
  /** What the customer first wrote (first public message), in a customer's ticket history. */
  firstMessage?: string | null;
}

export interface TicketMessageDto {
  id: string;
  authorKind: 'staff' | 'customer' | 'system';
  authorName: string | null;
  body: string;
  internal: boolean;
  createdAt: string;
}

export interface TicketDetail extends TicketListItem {
  messages: TicketMessageDto[];
  resolvedAt: string | null;
  workLog: WorkLogEntry[];
}

// ───────────────────────── Jobs (work on tickets) ─────────────────────────

export type WorkStatus = 'OPEN' | 'ASSIGNED' | 'ACCEPTED' | 'ONGOING' | 'COMPLETED';
export const WORK_STATUS_LABELS: Record<WorkStatus, string> = {
  OPEN: 'Not taken',
  ASSIGNED: 'Waiting to be accepted',
  ACCEPTED: 'Accepted',
  ONGOING: 'Ongoing',
  COMPLETED: 'Completed',
};
export type WorkAction = 'CREATED' | 'ASSIGNED' | 'ACCEPTED' | 'DECLINED' | 'STARTED' | 'COMPLETED' | 'REOPENED' | 'NOTE';
export const WORK_ACTION_LABELS: Record<WorkAction, string> = {
  CREATED: 'Created',
  ASSIGNED: 'Assigned',
  ACCEPTED: 'Accepted',
  DECLINED: 'Declined',
  STARTED: 'Started work',
  COMPLETED: 'Completed',
  REOPENED: 'Reopened',
  NOTE: 'Update',
};

export interface WorkLogEntry {
  id: string;
  action: WorkAction;
  staffName: string | null;
  remark: string | null;
  at: string;
}

/** Minutes between the steps of a job (null when a step hasn't happened). */
export function jobDurations(t: { createdAt: string; assignedAt: string | null; acceptedAt: string | null; startedAt: string | null; completedAt: string | null }) {
  const m = (a: string | null, b: string | null) => (a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60_000)) : null);
  return {
    toAccept: m(t.assignedAt ?? t.createdAt, t.acceptedAt),
    toStart: m(t.acceptedAt, t.startedAt),
    working: m(t.startedAt ?? t.acceptedAt, t.completedAt),
    total: m(t.createdAt, t.completedAt),
  };
}

/** 95 → "1 h 35 min", 2000 → "1 d 9 h" */
export function formatMinutes(min: number | null): string {
  if (min === null) return '—';
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  return `${d} d${h ? ` ${h} h` : ''}`;
}

export interface MyJobs {
  /** Assigned to me, waiting for me to accept */
  offered: TicketListItem[];
  /** Accepted or ongoing, mine */
  active: TicketListItem[];
  /** Not taken by anyone: I may take one */
  pool: TicketListItem[];
  /** Completed by me in the last 30 days */
  done: TicketListItem[];
}

export interface WorkReport {
  from: string;
  to: string;
  staff: {
    staffId: string;
    name: string;
    accepted: number;
    declined: number;
    completed: number;
    open: number;
    /** Average minutes */
    avgToAccept: number | null;
    avgWorking: number | null;
    avgTotal: number | null;
  }[];
  jobs: (TicketListItem & { completedRemark: string | null })[];
}

// ───────────────────────── Installations ─────────────────────────

export type InstallStatus = 'REQUESTED' | 'SURVEYED' | 'SCHEDULED' | 'INSTALLED' | 'ACTIVATED' | 'CANCELLED';
export const INSTALL_STEPS: InstallStatus[] = ['REQUESTED', 'SURVEYED', 'SCHEDULED', 'INSTALLED', 'ACTIVATED'];
export const INSTALL_STATUS_LABELS: Record<InstallStatus, string> = {
  REQUESTED: 'Requested',
  SURVEYED: 'Site surveyed',
  SCHEDULED: 'Scheduled',
  INSTALLED: 'Installed',
  ACTIVATED: 'Activated',
  CANCELLED: 'Cancelled',
};

export interface InstallationDto {
  id: string;
  number: string;
  name: string;
  phone: string;
  address: string;
  location: string | null;
  planId: string | null;
  planName: string | null;
  status: InstallStatus;
  assignedToId: string | null;
  assignedToName: string | null;
  scheduledAt: string | null;
  installedAt: string | null;
  customerId: string | null;
  notes: string | null;
  cancelReason: string | null;
  createdAt: string;
  materials: { itemName: string; serial: string | null; quantity: string; unit: string }[];
}

// ───────────────────────── Inventory ─────────────────────────

export const INVENTORY_CATEGORIES = ['ONT', 'ROUTER', 'CABLE', 'SPLITTER', 'CONNECTOR', 'OTHER'] as const;
export type InventoryCategory = (typeof INVENTORY_CATEGORIES)[number];

export interface InventoryItemDto {
  id: string;
  sku: string;
  name: string;
  category: InventoryCategory;
  unit: string;
  trackSerials: boolean;
  inStock: string;
  assigned: number;
  faulty: number;
  reorderLevel: string;
  lowStock: boolean;
  unitCost: string | null;
}

export interface SerialDto {
  id: string;
  serial: string;
  status: 'IN_STOCK' | 'ASSIGNED' | 'FAULTY' | 'RETIRED';
  customerId: string | null;
  customerName: string | null;
  installationId: string | null;
  assignedAt: string | null;
  note: string | null;
  /** The ONT in GenieACS with this serial, if any */
  deviceId: string | null;
}

export interface StockMovementDto {
  id: string;
  itemName: string;
  serial: string | null;
  change: string;
  reason: string;
  customerName: string | null;
  note: string | null;
  staffName: string | null;
  createdAt: string;
}

// ───────────────────────── Incidents and SMS log ─────────────────────────

export interface IncidentDto {
  id: string;
  source: string;
  host: string | null;
  title: string;
  severity: string;
  state: 'OPEN' | 'RESOLVED';
  routerId: string | null;
  routerName: string | null;
  affectedCustomers: number;
  notifiedAt: string | null;
  notifiedCount: number;
  startedAt: string;
  resolvedAt: string | null;
}

export interface SmsMessageDto {
  id: string;
  toNumber: string;
  body: string;
  purpose: string;
  status: 'SENT' | 'FAILED' | 'SKIPPED' | 'PENDING' | 'DISCARDED';
  provider: string;
  error: string | null;
  createdAt: string;
}

export interface SmsStatusDto {
  provider: 'sparrow' | 'aakash' | 'log';
  configured: boolean;
  credits: string | null;
  sentToday: number;
  failedToday: number;
}

// ───────────────────────── Reports ─────────────────────────

export interface ReportPeriodRow {
  period: string;
  collected: string;
  payments: number;
  byMethod: Record<string, string>;
  newCustomers: number;
  churned: number;
  renewals: number;
}

export interface ReportSummary {
  from: string;
  to: string;
  groupBy: 'day' | 'month';
  rows: ReportPeriodRow[];
  totals: { collected: string; payments: number; newCustomers: number; churned: number; renewals: number };
  activeCustomers: number;
  arpu: string;
  byPlan: { plan: string; customers: number; revenue: string }[];
  byReseller: { reseller: string; collected: string; payments: number }[];
  aging: { bucket: string; invoices: number; amount: string }[];
  tickets: { open: number; overdue: number; resolvedInPeriod: number; avgResolutionHours: number | null; byCategory: { category: string; count: number }[] };
}

// ───────────────────────── Automation rules ─────────────────────────

export interface AutomationSettings {
  /** SMS a line this many days before its package ends */
  remindBefore: { enabled: boolean; days: number };
  /** SMS a line this many days after its package ended, if not renewed (0 = as soon as it ends) */
  remindAfter: { enabled: boolean; days: number };
  /** Mark lines past their end Expired and stop RADIUS accepting them (every minute) */
  autoExpire: { enabled: boolean };
}

export const DEFAULT_AUTOMATION: AutomationSettings = {
  remindBefore: { enabled: true, days: 7 },
  remindAfter: { enabled: true, days: 0 },
  autoExpire: { enabled: true },
};

export interface AutomationPreview {
  settings: AutomationSettings;
  /** Lines each rule would act on at its next run */
  remindBefore: number;
  remindAfter: number;
  toExpire: number;
  recent: { at: string; kind: 'expired' | 'reminder' | 'ended_notice'; detail: string; by: string }[];
}

// ───────────────────────── Branding ─────────────────────────

export const BRAND_ASSETS = {
  logo: { label: 'Logo', maxKb: 256, types: ['image/png', 'image/jpeg', 'image/webp'] },
  logoDark: { label: 'Logo for dark backgrounds', maxKb: 256, types: ['image/png', 'image/jpeg', 'image/webp'] },
  icon: { label: 'Square icon', maxKb: 128, types: ['image/png', 'image/jpeg', 'image/webp'] },
  favicon: { label: 'Favicon', maxKb: 64, types: ['image/png', 'image/x-icon'] },
  background: { label: 'Sign-in background picture', maxKb: 512, types: ['image/png', 'image/jpeg', 'image/webp'] },
} as const;
export type BrandAssetKind = keyof typeof BRAND_ASSETS;

export interface BrandingSettings {
  appName: string;
  tabTitle: string;
  /** Main colour, #rrggbb; must be readable behind white text */
  color: string;
  assets: Partial<Record<BrandAssetKind, string>>;
  supportEmail: string;
  supportPhone: string;
  supportLink: string;
  signInLayout: 'centered' | 'split';
  signInHeadline: string;
  signInMessage: string;
  showPoweredBy: boolean;
}

export const DEFAULT_BRANDING: BrandingSettings = {
  appName: '',
  tabTitle: '',
  color: '',
  assets: {},
  supportEmail: '',
  supportPhone: '',
  supportLink: '',
  signInLayout: 'centered',
  signInHeadline: '',
  signInMessage: '',
  showPoweredBy: true,
};

/** What the apps read before sign-in: settings plus image URLs. */
export interface PublicBranding extends Omit<BrandingSettings, 'assets'> {
  urls: Partial<Record<BrandAssetKind, string>>;
}

/** WCAG contrast ratio of white text on this colour. */
export function whiteContrast(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const ch = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  return 1.05 / (lum + 0.05);
}

/** Lighter and darker steps of a brand colour, to stand in for the indigo scale. */
export function brandScale(hex: string): Record<string, string> {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return {};
  const rgb = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const mix = (t: number, to: number) => `#${rgb.map((c) => Math.round(c + (to - c) * t).toString(16).padStart(2, '0')).join('')}`;
  return { '50': mix(0.92, 255), '100': mix(0.84, 255), '200': mix(0.68, 255), '300': mix(0.48, 255), '400': mix(0.24, 255), '500': mix(0.1, 255), '600': hex, '700': mix(0.15, 0), '800': mix(0.3, 0), '900': mix(0.45, 0), '950': mix(0.6, 0) };
}
