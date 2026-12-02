import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@isp/shared';
import type { AuthUser } from './types';

export const IS_PUBLIC = 'isPublic';
export const AUDIENCE = 'audience';
export const PERMISSIONS_KEY = 'permissions';

export type Audience = 'staff' | 'customer' | 'any';

/** Skips authentication for this route. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Who may call the route. Routes are staff-only unless marked otherwise,
 * so a forgotten decorator never exposes admin data to customers.
 */
export const Audience = (audience: Audience) => SetMetadata(AUDIENCE, audience);

/** Staff must hold every listed permission. Implies staff audience. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(PERMISSIONS_KEY, permissions);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
