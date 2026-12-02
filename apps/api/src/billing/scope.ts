import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/types';

/** True for reseller staff, whose access is limited to their own customers. */
export function isReseller(actor: AuthUser | undefined): boolean {
  return actor?.kind === 'staff' && actor.role === 'RESELLER';
}

/** Prisma filter for the customers this actor may see. */
export function customerScope(actor: AuthUser | undefined): Prisma.CustomerWhereInput {
  if (actor?.kind === 'staff' && actor.branchId && !isReseller(actor)) return { branchId: actor.branchId };
  if (!isReseller(actor)) return {};
  if (!actor!.resellerId) throw new ForbiddenException('Your account is not linked to a reseller');
  return { resellerId: actor!.resellerId };
}

/** Throws unless the actor may act on this customer. */
export function assertCustomerInScope(actor: AuthUser | undefined, customer: { resellerId: string | null; branchId?: string | null }) {
  if (actor?.kind === 'staff' && actor.branchId && !isReseller(actor) && customer.branchId !== actor.branchId) {
    throw new ForbiddenException("This customer isn't in your branch");
  }
  if (isReseller(actor) && customer.resellerId !== actor!.resellerId) {
    throw new ForbiddenException("This customer isn't one of yours");
  }
}
