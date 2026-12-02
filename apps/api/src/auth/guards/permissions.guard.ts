import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Permission } from '@isp/shared';
import { PERMISSIONS_KEY } from '../decorators';
import type { AuthUser } from '../types';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!required?.length) return true;

    const user: AuthUser | undefined = ctx.switchToHttp().getRequest().user;
    if (!user || user.kind !== 'staff') throw new ForbiddenException('Staff access only');
    const granted = user.permissions ?? [];
    const missing = required.filter((p) => !granted.includes(p));
    if (missing.length) throw new ForbiddenException(`Your role isn't allowed to do this (needs ${missing.join(', ')})`);
    return true;
  }
}
