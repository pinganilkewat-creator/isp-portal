import type { Permission, StaffRole } from './roles';

export type SubjectKind = 'staff' | 'customer';

export interface StaffProfile {
  id: string;
  email: string;
  name: string;
  role: StaffRole;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  /** What this person may do (custom role, else the built-in role) */
  permissions: Permission[];
  customRoleId: string | null;
  customRoleName: string | null;
  resellerId: string | null;
  branchId: string | null;
  /** When two-factor became or becomes required for this person; null if no rule covers them */
  twoFactorRequiredFrom?: string | null;
}

export interface CustomerProfile {
  id: string;
  code: string;
  fullName: string;
  pppoeUsername: string;
  phone: string | null;
  email: string | null;
  status: CustomerStatus;
}

export type CustomerStatus = 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'TERMINATED';

export interface SessionResponse<TUser> {
  accessToken: string;
  user: TUser;
}

/** Returned by staff login when the account has 2FA enabled. */
export interface MfaChallengeResponse {
  requires2fa: true;
  challengeToken: string;
}

export type StaffLoginResponse = SessionResponse<StaffProfile> | MfaChallengeResponse;

export function isMfaChallenge(r: StaffLoginResponse): r is MfaChallengeResponse {
  return (r as MfaChallengeResponse).requires2fa === true;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AuditEntry {
  id: string;
  actorKind: 'staff' | 'customer' | 'system';
  actorId: string | null;
  actorLabel: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  meta: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}
