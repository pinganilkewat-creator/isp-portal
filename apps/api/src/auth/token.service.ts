import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { SubjectKind } from '@isp/shared';
import { randomToken, sha256 } from '../common/crypto';
import type { RequestMeta } from '../common/request-meta';
import { PrismaService } from '../prisma/prisma.service';
import type { AccessTokenClaims, MfaChallengeClaims } from './types';

const REFRESH_TTL_DAYS: Record<SubjectKind, number> = { staff: 7, customer: 30 };
const REUSE_GRACE_MS = 10_000;

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  signAccess(kind: SubjectKind, sub: string): Promise<string> {
    const claims: AccessTokenClaims = { sub, kind, typ: 'access' };
    return this.jwt.signAsync(claims, { expiresIn: '15m' });
  }

  signMfaChallenge(staffId: string): Promise<string> {
    const claims: MfaChallengeClaims = { sub: staffId, typ: 'mfa' };
    return this.jwt.signAsync(claims, { expiresIn: '5m' });
  }

  async verifyMfaChallenge(token: string): Promise<string> {
    try {
      const claims = await this.jwt.verifyAsync<MfaChallengeClaims>(token);
      if (claims.typ !== 'mfa') throw new Error('wrong type');
      return claims.sub;
    } catch {
      throw new UnauthorizedException('Your sign-in attempt expired. Start again.');
    }
  }

  /** Creates a refresh session and returns the raw token (only ever sent as a cookie). */
  async createRefresh(kind: SubjectKind, subjectId: string, meta: RequestMeta): Promise<{ token: string; expiresAt: Date }> {
    const token = randomToken();
    const expiresAt = new Date(Date.now() + REFRESH_TTL_DAYS[kind] * 86_400_000);
    await this.prisma.refreshSession.create({
      data: {
        subjectKind: kind,
        staffId: kind === 'staff' ? subjectId : null,
        customerId: kind === 'customer' ? subjectId : null,
        tokenHash: sha256(token),
        expiresAt,
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    return { token, expiresAt };
  }

  /**
   * Swaps a refresh token for a new one. If an already-used token is presented,
   * it was probably stolen, so every session for that account is revoked.
   */
  async rotate(kind: SubjectKind, rawToken: string, meta: RequestMeta) {
    const session = await this.prisma.refreshSession.findUnique({ where: { tokenHash: sha256(rawToken) } });
    if (!session || session.subjectKind !== kind) throw new UnauthorizedException('Sign in to continue');

    const subjectId = (kind === 'staff' ? session.staffId : session.customerId)!;
    if (session.revokedAt) {
      // Two tabs refreshing at the same moment both send the same cookie. A token
      // rotated in the last few seconds is that race, not theft: reject, don't revoke.
      if (Date.now() - session.revokedAt.getTime() < REUSE_GRACE_MS) {
        throw new UnauthorizedException('Session already refreshed');
      }
      await this.revokeAll(kind, subjectId);
      throw new UnauthorizedException('Your session was ended. Sign in again.');
    }
    if (session.expiresAt < new Date()) throw new UnauthorizedException('Your session expired');

    await this.prisma.refreshSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    const next = await this.createRefresh(kind, subjectId, meta);
    return { subjectId, ...next };
  }

  async revoke(rawToken: string) {
    await this.prisma.refreshSession.updateMany({
      where: { tokenHash: sha256(rawToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAll(kind: SubjectKind, subjectId: string) {
    await this.prisma.refreshSession.updateMany({
      where: kind === 'staff' ? { staffId: subjectId, revokedAt: null } : { customerId: subjectId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
