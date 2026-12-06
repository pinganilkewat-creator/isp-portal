/**
 * Bulk import and export of PPPoE customers.
 *
 * One column layout is used for the downloadable template, the export and the import, so an export from here
 * can be imported back. Imports also understand the column names other billing portals and MikroTik use.
 */

export const IMPORT_FIELDS = [
  'fullName',
  'pppoeUsername',
  'pppoePassword',
  'package',
  'phone',
  'email',
  'address',
  'expiresAt',
  'status',
  'staticIp',
  'macAddress',
  'latitude',
  'longitude',
  'branch',
  'reseller',
  'oldAccountId',
  'notes',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Column headings in the template and the export, and what each one means. */
export const IMPORT_COLUMNS: Record<ImportField, { header: string; required: boolean; help: string; example: string }> = {
  fullName: { header: 'Full name', required: true, help: 'Customer name', example: 'Ram Bahadur Thapa' },
  pppoeUsername: { header: 'PPPoE username', required: true, help: '3–64 letters, numbers, . _ - @ — must be unique', example: 'ram.thapa' },
  pppoePassword: { header: 'PPPoE password', required: true, help: '6–64 characters, no spaces (keep the old password so the router keeps working)', example: 'Ram@2083' },
  package: { header: 'Package', required: true, help: 'Package name or code exactly as in Price plans (unknown names can be matched in the preview)', example: '50Mbps Monthly' },
  phone: { header: 'Mobile', required: false, help: '10-digit mobile number', example: '9841000000' },
  email: { header: 'Email', required: false, help: '', example: '' },
  address: { header: 'Address', required: false, help: '', example: 'Kalanki, Kathmandu' },
  expiresAt: { header: 'Expiry date', required: false, help: 'YYYY-MM-DD (AD) or a BS date like 2083-09-15. Empty = today + the package validity', example: '2026-12-31' },
  status: { header: 'Status', required: false, help: 'Active or Suspended (empty = Active; a past expiry date makes it Expired)', example: 'Active' },
  staticIp: { header: 'Static IP', required: false, help: 'Only for customers with a fixed public/private IP', example: '' },
  latitude: { header: 'Latitude', required: false, help: 'House location for the fibre map, decimal degrees (Kathmandu ≈ 27.7)', example: '27.7062' },
  longitude: { header: 'Longitude', required: false, help: 'House location, decimal degrees (Kathmandu ≈ 85.32)', example: '85.3262' },
  macAddress: { header: 'MAC lock', required: false, help: 'Router MAC to lock the login to, AA:BB:CC:DD:EE:FF', example: '' },
  branch: { header: 'Branch', required: false, help: 'Branch name (empty = no branch, or the default chosen when importing)', example: '' },
  reseller: { header: 'Reseller', required: false, help: 'Reseller name (empty = sold by the ISP)', example: '' },
  oldAccountId: { header: 'Old account ID', required: false, help: 'ID from the previous system, kept in the notes', example: '0050335' },
  notes: { header: 'Notes', required: false, help: '', example: '' },
};

/** Lower-case, letters and digits only, for matching headings. */
export const normalizeHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Headings other systems use for each field (normalised). The first match wins. */
const ALIASES: Record<ImportField, string[]> = {
  fullName: ['fullname', 'name', 'customername', 'customer', 'subscriber', 'subscribername', 'clientname', 'client', 'comment'],
  pppoeUsername: ['pppoeusername', 'username', 'user', 'pppoeuser', 'pppusername', 'login', 'loginid', 'userid', 'pppoeid', 'secretname'],
  pppoePassword: ['pppoepassword', 'password', 'pass', 'secret', 'ppppassword', 'pppoepass', 'userpassword'],
  package: ['package', 'packagename', 'plan', 'planname', 'profile', 'internetplan', 'serviceplan', 'bandwidthpackage', 'tariff', 'packagecode', 'plancode'],
  phone: ['mobile', 'phone', 'mobilenumber', 'phonenumber', 'contact', 'contactnumber', 'mobileno', 'phoneno', 'cell'],
  email: ['email', 'emailaddress', 'mail'],
  address: ['address', 'location', 'area', 'fulladdress'],
  expiresAt: ['expirydate', 'expiry', 'expires', 'expiresat', 'expiration', 'expirationdate', 'expiredate', 'validtill', 'validuntil', 'nextrenewal', 'renewaldate', 'enddate'],
  status: ['status', 'state', 'accountstatus'],
  staticIp: ['staticip', 'ipaddress', 'ip', 'remoteaddress', 'framedip', 'fixedip'],
  macAddress: ['maclock', 'macaddress', 'mac', 'callerid', 'callingstationid'],
  latitude: ['latitude', 'lat', 'gpslat', 'gpslatitude', 'y'],
  longitude: ['longitude', 'lng', 'lon', 'long', 'gpslng', 'gpslongitude', 'x'],
  branch: ['branch', 'branchname', 'zone'],
  reseller: ['reseller', 'resellername', 'dealer', 'agent', 'franchise'],
  oldAccountId: ['oldaccountid', 'accountid', 'customerid', 'id', 'accountno', 'accountnumber', 'customercode', 'code'],
  notes: ['notes', 'note', 'remarks', 'remark', 'description'],
};

/**
 * Works out which column holds which field. A MikroTik "PPP secrets" export (Name, Password, Profile, Comment…)
 * is recognised: there "Name" is the login and "Comment" the customer's name.
 */
export function detectColumns(headers: string[]): { map: Partial<Record<ImportField, number>>; source: 'mikrotik' | 'generic'; ignored: string[] } {
  const norm = headers.map(normalizeHeader);
  const mikrotik = norm.includes('name') && norm.includes('profile') && norm.includes('password') && !norm.some((h) => ALIASES.pppoeUsername.includes(h));
  const map: Partial<Record<ImportField, number>> = {};
  const taken = new Set<number>();
  const take = (f: ImportField, idx: number) => { if (idx >= 0 && !taken.has(idx) && map[f] === undefined) { map[f] = idx; taken.add(idx); } };
  if (mikrotik) {
    take('pppoeUsername', norm.indexOf('name'));
    take('fullName', norm.indexOf('comment'));
  }
  for (const f of IMPORT_FIELDS) {
    // Exact heading from our own template first, then the aliases in order.
    take(f, norm.indexOf(normalizeHeader(IMPORT_COLUMNS[f].header)));
    for (const a of ALIASES[f]) take(f, norm.indexOf(a));
  }
  const ignored = headers.filter((h, i) => h.trim() && !taken.has(i));
  return { map, source: mikrotik ? 'mikrotik' : 'generic', ignored };
}

/** skip = leave the customer here alone; update = overwrite it from the file; rename = import with the prefix added */
export type ExistingUsernameMode = 'skip' | 'update' | 'rename';

export interface ImportOptions {
  /** What to do when a PPPoE username already exists here */
  existing: ExistingUsernameMode;
  /** Package name in the file (lower case) → plan id here, for names that didn't match */
  packageMap?: Record<string, string>;
  /** Branch for rows without one (admins only) */
  defaultBranchId?: string | null;
  /** Reseller for rows without one (admins only) */
  defaultResellerId?: string | null;
  /** Added in front of usernames, e.g. "a_" for customers coming from another portal */
  prefix?: string | null;
  /** clash = only usernames that already exist here (existing: 'rename'); all = every username in the file */
  prefixWhen?: 'clash' | 'all';
}

export type ImportRowAction = 'create' | 'update' | 'skip' | 'error';

export interface ImportRowResult {
  /** Line in the file (heading is line 1) */
  line: number;
  pppoeUsername: string;
  fullName: string;
  packageName: string;
  planName: string | null;
  expiresAt: string | null;
  action: ImportRowAction;
  errors: string[];
  warnings: string[];
  /** The customer here who already has this username */
  existingCustomer?: { name: string; code: string } | null;
  /** The username in the file, when it is imported under a different (prefixed) name */
  originalUsername?: string | null;
}

export interface ImportPreview {
  fileName: string;
  format: 'xlsx' | 'csv' | 'mikrotik';
  /** Which heading was read for each field */
  columns: Partial<Record<ImportField, string>>;
  ignoredColumns: string[];
  missingRequired: ImportField[];
  /** Package names in the file that matched no plan (and aren't mapped yet), with how many rows use each */
  unknownPackages: { name: string; rows: number }[];
  totals: { rows: number; create: number; update: number; skip: number; error: number };
  /** Rows whose username already exists here */
  clashes: number;
  rows: ImportRowResult[];
}

export interface ImportCommitResult {
  /** Rows whose username already existed here; admins get an alert when this is not 0 */
  clashes: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  rows: ImportRowResult[];
}

export const MAX_IMPORT_ROWS = 5000;

/** Customer list tabs. */
export const CUSTOMER_TABS = ['all', 'online', 'offline', 'ending', 'expired', 'suspended', 'unpaid'] as const;
export type CustomerTab = (typeof CUSTOMER_TABS)[number];
export type CustomerTabCounts = Record<CustomerTab, number>;
/** "Ending soon" means an active line whose package ends within this many days. */
export const ENDING_SOON_DAYS = 7;

export const BULK_ACTIONS = ['plan', 'branch', 'reseller', 'extend', 'suspend', 'activate'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];
export interface BulkResult {
  ok: number;
  failed: { id: string; name: string; error: string }[];
}
