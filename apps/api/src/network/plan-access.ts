import { BadRequestException } from '@nestjs/common';
import type { Plan, Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/types';

/** Staff with no branch and no reseller work for the whole ISP. */
export function isIspLevel(actor: AuthUser | undefined): boolean {
  return !actor || actor.kind !== 'staff' || (!actor.resellerId && !actor.branchId && actor.role !== 'RESELLER');
}

/** Plans this actor may sell. ISP-level staff may sell every plan. */
export function planScope(actor: AuthUser | undefined): Prisma.PlanWhereInput {
  if (isIspLevel(actor)) return {};
  const selected: Prisma.PlanWhereInput[] = [];
  if (actor!.resellerId) selected.push({ resellers: { some: { id: actor!.resellerId } } });
  if (actor!.branchId) selected.push({ branches: { some: { id: actor!.branchId } } });
  return { OR: [{ availability: 'ALL' }, ...(selected.length ? [{ availability: 'SELECTED' as const, OR: selected }] : [])] };
}

/** Throws unless the actor may put a customer on this plan. */
export async function assertPlanAvailable(db: { plan: { count(args: { where: Prisma.PlanWhereInput }): Promise<number> } }, actor: AuthUser | undefined, plan: Pick<Plan, 'id' | 'name'>) {
  if (isIspLevel(actor)) return;
  const ok = await db.plan.count({ where: { AND: [{ id: plan.id }, planScope(actor)] } });
  if (!ok) throw new BadRequestException(`${plan.name} isn't available to you`);
}
