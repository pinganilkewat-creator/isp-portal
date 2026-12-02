import type { Permission, StaffRole, SubjectKind } from '@isp/shared';

/** Claims inside an access token. */
export interface AccessTokenClaims {
  sub: string;
  kind: SubjectKind;
  typ: 'access';
}

/** Claims inside the short-lived token issued between password and 2FA code. */
export interface MfaChallengeClaims {
  sub: string;
  typ: 'mfa';
}

/** What guards attach to `req.user`. Role is read fresh from the database on each request. */
export interface AuthUser {
  id: string;
  kind: SubjectKind;
  role?: StaffRole;
  label: string;
  /** Set for RESELLER staff: every customer and billing query is limited to this reseller. */
  resellerId?: string | null;
  /** Set for branch staff: customer queries are limited to this branch. */
  branchId?: string | null;
  /** Effective permissions (custom role, else the built-in role's). Staff only. */
  permissions?: readonly Permission[];
}
