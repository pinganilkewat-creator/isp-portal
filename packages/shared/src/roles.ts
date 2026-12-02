export const STAFF_ROLES = ['SUPER_ADMIN', 'BILLING', 'TECHNICIAN', 'SUPPORT', 'RESELLER'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  SUPER_ADMIN: 'Super admin',
  BILLING: 'Billing',
  TECHNICIAN: 'Technician',
  SUPPORT: 'Support',
  RESELLER: 'Reseller',
};

export const PERMISSIONS = [
  'staff.manage',
  'settings.manage',
  'audit.read',
  'customers.read',
  'customers.write',
  'network.read',
  'network.write',
  'billing.read',
  'billing.write',
  /** ISP-wide billing: recharge cards, resellers, voiding, billing settings */
  'billing.admin',
  'devices.read',
  'devices.write',
  'tickets.read',
  'tickets.write',
  'inventory.read',
  'inventory.write',
  'equipment.receive',
  'reports.read',
  /** Give a customer whose package ended a few days of service before they pay */
  'billing.credit',
  /** Log follow-up calls and promises, send reminders, handle renewal requests */
  'followup.write',
  /** Set monthly collection targets */
  'targets.manage',
  /** RADIUS login and session logs */
  'logs.read',
  /** Import customers from a file, export them with PPPoE passwords, change many at once */
  'customers.bulk',
  /** Send SMS by hand and bulk messages, post announcements */
  'messages.send',
  /** Give jobs to staff, take them back and reopen completed ones; see the work report */
  'jobs.assign',
  /** Register / remove ONTs, change VLANs and profiles on Huawei OLTs, manage OLT logins */
  'olt.provision',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  SUPER_ADMIN: PERMISSIONS,
  BILLING: [
    'customers.read',
    'customers.write',
    'billing.read',
    'billing.write',
    'billing.admin',
    'billing.credit',
    'followup.write',
    'targets.manage',
    'reports.read',
    'tickets.read',
  ],
  TECHNICIAN: [
    'customers.read',
    'network.read',
    'network.write',
    'devices.read',
    'devices.write',
    'tickets.read',
    'tickets.write',
    'inventory.read',
    'inventory.write',
    'logs.read',
  ],
  SUPPORT: ['customers.read', 'network.read', 'devices.read', 'tickets.read', 'tickets.write', 'followup.write', 'logs.read'],
  /** Scoped to the reseller's own customers by the API, not just by these permissions. */
  RESELLER: ['customers.read', 'customers.write', 'billing.read', 'billing.write', 'billing.credit', 'followup.write'],
};

export function hasPermission(role: StaffRole | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

/** Plain-language labels and groups for the roles editor. */
export const PERMISSION_INFO: Record<Permission, { group: string; label: string; detail: string }> = {
  'customers.read': { group: 'Customers', label: 'See customers', detail: 'Customer list and details, plans' },
  'customers.write': { group: 'Customers', label: 'Add and edit customers', detail: 'Create accounts, change plans and expiry, activate new connections' },
  'olt.provision': { group: 'ONTs (TR-069)', label: 'Provision ONTs on OLTs', detail: 'Register and remove ONTs, add and remove VLANs, create VLANs and profiles on Huawei OLTs, save OLT logins' },
  'equipment.receive': { group: 'Network', label: 'Accept returned equipment', detail: 'Receive routers/ONTs in the office that staff picked up or customers brought back, and put them back in stock' },
  'jobs.assign': { group: 'Support', label: 'Assign jobs', detail: 'Give tickets and jobs to staff, take them back, reopen; see the staff work report' },
  'messages.send': { group: 'Customers', label: 'Send messages', detail: 'SMS to one customer or many, in-app messages and portal announcements' },
  'customers.bulk': { group: 'Customers', label: 'Bulk import and export', detail: 'Import PPPoE users from Excel/CSV/MikroTik, export with passwords, change many customers at once' },
  'network.read': { group: 'Network', label: 'See network', detail: 'Active sessions, routers, IP pools, incidents' },
  'network.write': { group: 'Network', label: 'Change network', detail: 'Disconnect sessions, edit routers, plans and pools, report outages' },
  'logs.read': { group: 'Network', label: 'RADIUS logs', detail: 'Login attempts and session history' },
  'devices.read': { group: 'ONTs (TR-069)', label: 'See ONTs', detail: 'Device list, signal, parameters' },
  'devices.write': { group: 'ONTs (TR-069)', label: 'Control ONTs', detail: 'Reboot, Wi-Fi, WAN/PPPoE, firmware, profiles' },
  'billing.read': { group: 'Billing', label: 'See billing', detail: 'Invoices, payments, customer balances' },
  'billing.write': { group: 'Billing', label: 'Take payments', detail: 'Record payments, create renewal invoices, redeem cards' },
  'billing.credit': { group: 'Billing', label: 'Credit recharge', detail: 'Give an ended line a few days before payment' },
  'billing.admin': { group: 'Billing', label: 'Billing admin', detail: 'Voids, recharge cards, resellers, branches, billing settings' },
  'followup.write': { group: 'Billing', label: 'Payment follow-up', detail: 'Log calls and promises, send reminders, handle renewal requests' },
  'reports.read': { group: 'Reports', label: 'Reports', detail: 'Collections, follow-up, forecasts, staff activity, money changes' },
  'targets.manage': { group: 'Reports', label: 'Set targets', detail: 'Monthly collection targets for the ISP, branches, resellers and staff' },
  'tickets.read': { group: 'Support', label: 'See tickets', detail: 'Tickets and new connection jobs' },
  'tickets.write': { group: 'Support', label: 'Work tickets', detail: 'Reply, assign, close; manage new connection jobs' },
  'inventory.read': { group: 'Inventory', label: 'See stock', detail: 'Items, serials, stock history' },
  'inventory.write': { group: 'Inventory', label: 'Move stock', detail: 'Receive, issue, return, correct' },
  'staff.manage': { group: 'Administration', label: 'Staff and roles', detail: 'Add staff, set roles and scope' },
  'audit.read': { group: 'Administration', label: 'Audit log', detail: 'Who did what' },
  'settings.manage': { group: 'Administration', label: 'Settings', detail: 'System settings, SMS, optical thresholds' },
};

/** Permissions for a staff member: their custom role's when set, else the built-in role's. */
export function effectivePermissions(role: StaffRole | undefined | null, custom?: readonly string[] | null): Permission[] {
  if (custom) return custom.filter((p): p is Permission => (PERMISSIONS as readonly string[]).includes(p));
  return role ? [...(ROLE_PERMISSIONS[role] ?? [])] : [];
}

export interface CustomRoleDto {
  /** A built-in role's key (e.g. BILLING) or a custom role id */
  id: string;
  name: string;
  permissions: Permission[];
  staffCount: number;
  builtIn: boolean;
  updatedAt: string | null;
}
