import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Customer, CustomRole, Staff } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { effectivePermissions, type CustomerProfile, type StaffProfile, type SubjectKind } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { decrypt, encrypt } from '../common/crypto';
import type { RequestMeta } from '../common/request-meta';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { randomInt } from 'node:crypto';
import type { ChangePasswordDto, CustomerLoginDto, StaffLoginDto } from './dto';
import { TokenService } from './token.service';
import { loadRules, requiredFrom } from './two-factor-policy';
import { TotpService } from './totp.service';
import type { AuthUser } from './types';

// Compared against when the account doesn't exist, so response time doesn't reveal valid emails.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

export interface IssuedSession<TUser> {
  accessToken: string;
  user: TUser;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export function toStaffProfile(s: Staff & { customRole?: CustomRole | null }): StaffProfile {
  const custom = s.customRole && Array.isArray(s.customRole.permissions) ? (s.customRole.permissions as string[]) : null;
  return {
    id: s.id,
    email: s.email,
    name: s.name,
    role: s.role,
    totpEnabled: s.totpEnabled,
    lastLoginAt: s.lastLoginAt?.toISOString() ?? null,
    permissions: effectivePermissions(s.role, custom),
    customRoleId: s.customRoleId,
    customRoleName: s.customRole?.name ?? null,
    resellerId: s.resellerId,
    branchId: s.branchId,
  };
}

export function toCustomerProfile(c: Customer): CustomerProfile {
  return {
    id: c.id,
    code: c.code,
    fullName: c.fullName,
    pppoeUsername: c.pppoeUsername,
    phone: c.phone,
    email: c.email,
    status: c.status,
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly totp: TotpService,
    private readonly audit: AuditService,
    private readonly notify: NotificationsService,
  ) {}

  /** Staff profile plus the date two-factor becomes (or became) required for them. */
  async profile(s: Staff & { customRole?: CustomRole | null }): Promise<StaffProfile> {
    const from = requiredFrom(s, await loadRules(this.prisma));
    return { ...toStaffProfile(s), twoFactorRequiredFrom: from?.toISOString() ?? null };
  }

  // ───────────── Staff ─────────────

  async staffLogin(dto: StaffLoginDto, meta: RequestMeta) {
    const email = dto.email.trim().toLowerCase();
    const staff = await this.prisma.staff.findUnique({ include: { customRole: true }, where: { email } });
    const ok = await bcrypt.compare(dto.password, staff?.passwordHash ?? DUMMY_HASH);

    if (!staff || !ok || !staff.isActive) {
      await this.audit.log({
        actor: { kind: 'staff', id: staff?.id ?? null, label: email },
        action: 'auth.login_failed',
        meta: { reason: !staff || !ok ? 'bad_credentials' : 'inactive' },
        ip: meta.ip,
      });
      throw new UnauthorizedException('Email or password is incorrect');
    }

    if (staff.totpEnabled) {
      return { requires2fa: true as const, challengeToken: await this.tokens.signMfaChallenge(staff.id) };
    }
    return this.completeStaffLogin(staff, meta, false);
  }

  async verifyStaffMfa(challengeToken: string, code: string, meta: RequestMeta) {
    const staffId = await this.tokens.verifyMfaChallenge(challengeToken);
    const staff = await this.prisma.staff.findUnique({ include: { customRole: true }, where: { id: staffId } });
    if (!staff || !staff.isActive || !staff.totpEnabled || !staff.totpSecretEnc) {
      throw new UnauthorizedException('Sign in again');
    }
    if (!this.totp.verify(code, decrypt(staff.totpSecretEnc))) {
      await this.audit.log({
        actor: { kind: 'staff', id: staff.id, label: staff.email },
        action: 'auth.2fa_failed',
        ip: meta.ip,
      });
      throw new UnauthorizedException("That code didn't work. Try the newest code.");
    }
    return this.completeStaffLogin(staff, meta, true);
  }

  private async completeStaffLogin(staff: Staff, meta: RequestMeta, usedMfa: boolean): Promise<IssuedSession<StaffProfile>> {
    const updated = await this.prisma.staff.update({ include: { customRole: true }, where: { id: staff.id }, data: { lastLoginAt: new Date() } });
    const session = await this.issue('staff', staff.id, meta);
    await this.audit.log({
      actor: { kind: 'staff', id: staff.id, label: staff.email },
      action: 'auth.login',
      meta: { mfa: usedMfa },
      ip: meta.ip,
    });
    return { ...session, user: await this.profile(updated) };
  }

  async refreshStaff(rawToken: string, meta: RequestMeta): Promise<IssuedSession<StaffProfile>> {
    const { subjectId, token, expiresAt } = await this.tokens.rotate('staff', rawToken, meta);
    const staff = await this.prisma.staff.findUnique({ include: { customRole: true }, where: { id: subjectId } });
    if (!staff || !staff.isActive) throw new UnauthorizedException('Your account is disabled');
    return {
      accessToken: await this.tokens.signAccess('staff', staff.id),
      refreshToken: token,
      refreshExpiresAt: expiresAt,
      user: await this.profile(staff),
    };
  }

  async staffProfile(id: string): Promise<StaffProfile> {
    return this.profile(await this.prisma.staff.findUniqueOrThrow({ include: { customRole: true }, where: { id } }));
  }

  async beginTotpSetup(user: AuthUser) {
    const staff = await this.prisma.staff.findUniqueOrThrow({ include: { customRole: true }, where: { id: user.id } });
    if (staff.totpEnabled) throw new BadRequestException('Two-factor authentication is already on');
    const secret = this.totp.generateSecret();
    await this.prisma.staff.update({ include: { customRole: true }, where: { id: staff.id }, data: { totpSecretEnc: encrypt(secret) } });
    return { ...(await this.totp.qrFor(staff.email, secret)), secret };
  }

  async enableTotp(user: AuthUser, code: string, meta: RequestMeta) {
    const staff = await this.prisma.staff.findUniqueOrThrow({ include: { customRole: true }, where: { id: user.id } });
    if (staff.totpEnabled) throw new BadRequestException('Two-factor authentication is already on');
    if (!staff.totpSecretEnc) throw new BadRequestException('Start the setup first');
    if (!this.totp.verify(code, decrypt(staff.totpSecretEnc))) {
      throw new BadRequestException("That code didn't work. Check your phone's clock and try again.");
    }
    await this.prisma.staff.update({ include: { customRole: true }, where: { id: staff.id }, data: { totpEnabled: true } });
    await this.audit.log({ actor: user, action: 'auth.2fa_enabled', entityType: 'staff', entityId: staff.id, ip: meta.ip });
    return this.staffProfile(staff.id);
  }

  async disableTotp(user: AuthUser, code: string, meta: RequestMeta) {
    const staff = await this.prisma.staff.findUniqueOrThrow({ include: { customRole: true }, where: { id: user.id } });
    const requiredSince = requiredFrom(staff, await loadRules(this.prisma));
    if (requiredSince && requiredSince <= new Date()) {
      throw new BadRequestException('Two-factor is required for your account, so it can’t be turned off');
    }
    if (!staff.totpEnabled || !staff.totpSecretEnc) throw new BadRequestException('Two-factor authentication is off');
    if (!this.totp.verify(code, decrypt(staff.totpSecretEnc))) {
      throw new BadRequestException("That code didn't work");
    }
    await this.prisma.staff.update({ include: { customRole: true }, where: { id: staff.id }, data: { totpEnabled: false, totpSecretEnc: null } });
    await this.audit.log({ actor: user, action: 'auth.2fa_disabled', entityType: 'staff', entityId: staff.id, ip: meta.ip });
    return this.staffProfile(staff.id);
  }

  /** Changes the password, signs out every other device, and returns a fresh session. */
  async changeStaffPassword(user: AuthUser, dto: ChangePasswordDto, meta: RequestMeta) {
    const staff = await this.prisma.staff.findUniqueOrThrow({ include: { customRole: true }, where: { id: user.id } });
    if (!(await bcrypt.compare(dto.currentPassword, staff.passwordHash))) {
      throw new BadRequestException('Your current password is incorrect');
    }
    await this.prisma.staff.update({ include: { customRole: true }, 
      where: { id: staff.id },
      data: { passwordHash: await bcrypt.hash(dto.newPassword, 12) },
    });
    await this.tokens.revokeAll('staff', staff.id);
    await this.audit.log({ actor: user, action: 'auth.password_changed', entityType: 'staff', entityId: staff.id, ip: meta.ip });
    return { ...(await this.issue('staff', staff.id, meta)), user: await this.profile(staff) };
  }

  // ───────────── Customers ─────────────

  async customerLogin(dto: CustomerLoginDto, meta: RequestMeta): Promise<IssuedSession<CustomerProfile>> {
    const username = dto.username.trim();
    const customer = await this.prisma.customer.findUnique({ where: { pppoeUsername: username } });
    const ok = await bcrypt.compare(dto.password, customer?.portalPasswordHash ?? DUMMY_HASH);
    const allowed = customer && ok && customer.portalEnabled && customer.status !== 'TERMINATED';

    if (!allowed) {
      await this.audit.log({
        actor: { kind: 'customer', id: customer?.id ?? null, label: username },
        action: 'auth.customer_login_failed',
        ip: meta.ip,
      });
      throw new UnauthorizedException('Username or password is incorrect');
    }

    const session = await this.issue('customer', customer.id, meta);
    await this.audit.log({
      actor: { kind: 'customer', id: customer.id, label: customer.pppoeUsername },
      action: 'auth.customer_login',
      ip: meta.ip,
    });
    return { ...session, user: toCustomerProfile(customer) };
  }

  /**
   * First sign-in or forgotten password: text a 6-digit code to the customer's phone. The answer is the same
   * whether or not the account exists, so it can't be used to find usernames.
   */
  async requestCustomerCode(usernameRaw: string, meta: RequestMeta): Promise<{ message: string }> {
    const message = "If that account has a mobile number, we've sent it a code. It works for 10 minutes.";
    const customer = await this.prisma.customer.findUnique({ where: { pppoeUsername: usernameRaw.trim() } });
    if (!customer || !customer.portalEnabled || customer.status === 'TERMINATED' || !customer.phone) return { message };
    const recent = await this.prisma.customerOtp.count({ where: { customerId: customer.id, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
    if (recent >= 3) return { message };
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const otp = await this.prisma.customerOtp.create({ data: { customerId: customer.id, codeHash: await bcrypt.hash(code, 10), expiresAt: new Date(Date.now() + 10 * 60_000) } });
    await this.notify.toCustomer('PORTAL_CODE', customer.id, { code }, { dedupeKey: `OTP:${otp.id}` });
    await this.audit.log({ actor: { kind: 'customer', id: customer.id, label: customer.pppoeUsername }, action: 'auth.customer_code_sent', ip: meta.ip });
    return { message };
  }

  /** Checks the SMS code, sets the new portal password and signs the customer in. */
  async setCustomerPassword(input: { username: string; code: string; password: string }, meta: RequestMeta): Promise<IssuedSession<CustomerProfile>> {
    const fail = () => new BadRequestException('That code is wrong or has expired. Ask for a new one.');
    const customer = await this.prisma.customer.findUnique({ where: { pppoeUsername: input.username.trim() } });
    if (!customer || !customer.portalEnabled || customer.status === 'TERMINATED') throw fail();
    const otp = await this.prisma.customerOtp.findFirst({ where: { customerId: customer.id, usedAt: null }, orderBy: { createdAt: 'desc' } });
    if (!otp || otp.expiresAt < new Date() || otp.attempts >= 5) throw fail();
    if (!(await bcrypt.compare(input.code.trim(), otp.codeHash))) {
      await this.prisma.customerOtp.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      await this.audit.log({ actor: { kind: 'customer', id: customer.id, label: customer.pppoeUsername }, action: 'auth.customer_code_failed', ip: meta.ip });
      throw fail();
    }
    await this.prisma.$transaction([
      this.prisma.customerOtp.update({ where: { id: otp.id }, data: { usedAt: new Date() } }),
      this.prisma.customer.update({ where: { id: customer.id }, data: { portalPasswordHash: await bcrypt.hash(input.password, 12) } }),
    ]);
    // A new password signs out every other device.
    await this.tokens.revokeAll('customer', customer.id);
    const session = await this.issue('customer', customer.id, meta);
    await this.audit.log({ actor: { kind: 'customer', id: customer.id, label: customer.pppoeUsername }, action: 'auth.customer_password_set', ip: meta.ip });
    return { ...session, user: toCustomerProfile(customer) };
  }

  async refreshCustomer(rawToken: string, meta: RequestMeta): Promise<IssuedSession<CustomerProfile>> {
    const { subjectId, token, expiresAt } = await this.tokens.rotate('customer', rawToken, meta);
    const customer = await this.prisma.customer.findUnique({ where: { id: subjectId } });
    if (!customer || !customer.portalEnabled || customer.status === 'TERMINATED') {
      throw new UnauthorizedException('Portal access is disabled for this account');
    }
    return {
      accessToken: await this.tokens.signAccess('customer', customer.id),
      refreshToken: token,
      refreshExpiresAt: expiresAt,
      user: toCustomerProfile(customer),
    };
  }

  async customerProfile(id: string): Promise<CustomerProfile> {
    return toCustomerProfile(await this.prisma.customer.findUniqueOrThrow({ where: { id } }));
  }

  // ───────────── Shared ─────────────

  async logout(rawToken: string | undefined) {
    if (rawToken) await this.tokens.revoke(rawToken);
  }

  private async issue(kind: SubjectKind, id: string, meta: RequestMeta) {
    const { token, expiresAt } = await this.tokens.createRefresh(kind, id, meta);
    return { accessToken: await this.tokens.signAccess(kind, id), refreshToken: token, refreshExpiresAt: expiresAt };
  }
}
