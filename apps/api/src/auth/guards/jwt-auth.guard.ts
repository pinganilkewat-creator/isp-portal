import { effectivePermissions } from '@isp/shared';
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { AUDIENCE, Audience, IS_PUBLIC } from '../decorators';
import { loadRules, requiredFrom } from '../two-factor-policy';
import type { AccessTokenClaims, AuthUser } from '../types';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new UnauthorizedException('Sign in to continue');

    let claims: AccessTokenClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessTokenClaims>(token);
    } catch {
      throw new UnauthorizedException('Your session expired');
    }
    if (claims.typ !== 'access') throw new UnauthorizedException('Invalid token');

    const audience = this.reflector.getAllAndOverride<Audience>(AUDIENCE, targets) ?? 'staff';
    if (audience !== 'any' && audience !== claims.kind) {
      throw new ForbiddenException('This area is not available for your account');
    }

    // Re-check the account on each request so deactivation and role changes apply immediately.
    if (claims.kind === 'staff') {
      const staff = await this.prisma.staff.findUnique({
        where: { id: claims.sub },
        select: {
          id: true,
          role: true,
          isActive: true,
          email: true,
          resellerId: true,
          branchId: true,
          totpEnabled: true,
          customRoleId: true,
          reseller: { select: { isActive: true } },
          customRole: { select: { permissions: true } },
        },
      });
      if (!staff || !staff.isActive) throw new UnauthorizedException('Your account is disabled');
      if (staff.role === 'RESELLER' && (!staff.resellerId || !staff.reseller?.isActive)) {
        throw new UnauthorizedException('Your reseller account is disabled');
      }
      // A two-factor rule in force: until they set it up, they may only reach their own account routes.
      if (!staff.totpEnabled) {
        const from = requiredFrom(staff, await loadRules(this.prisma));
        if (from && from <= new Date() && !req.path.startsWith('/api/auth/staff/')) {
          throw new ForbiddenException('Two-factor authentication is required for your account. Set it up on My security first.');
        }
      }
      const custom = Array.isArray(staff.customRole?.permissions) ? (staff.customRole!.permissions as string[]) : null;
      req.user = {
        id: staff.id,
        kind: 'staff',
        role: staff.role,
        label: staff.email,
        resellerId: staff.resellerId,
        // Reseller logins are scoped by reseller; everyone else with a branch is scoped to it.
        branchId: staff.role === 'RESELLER' ? null : staff.branchId,
        permissions: effectivePermissions(staff.role, custom),
      };
    } else {
      const customer = await this.prisma.customer.findUnique({
        where: { id: claims.sub },
        select: { id: true, portalEnabled: true, pppoeUsername: true, status: true },
      });
      if (!customer || !customer.portalEnabled || customer.status === 'TERMINATED') {
        throw new UnauthorizedException('Portal access is disabled for this account');
      }
      req.user = { id: customer.id, kind: 'customer', label: customer.pppoeUsername };
    }
    return true;
  }
}
