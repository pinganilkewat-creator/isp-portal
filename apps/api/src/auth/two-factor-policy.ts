import type { PrismaService } from '../prisma/prisma.service';

/** "Staff must use two-factor from this date." `who` is ALL, a built-in role, or custom:<roleId>. */
export interface TwoFactorRule {
  id: string;
  who: string;
  from: string;
  setBy: string | null;
  createdAt: string;
}

export const RULES_KEY = 'security.2fa_rules';
let cache: { at: number; rules: TwoFactorRule[] } | null = null;

export async function loadRules(prisma: PrismaService, fresh = false): Promise<TwoFactorRule[]> {
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.rules;
  const row = await prisma.setting.findUnique({ where: { key: RULES_KEY } });
  const rules = Array.isArray(row?.value) ? (row!.value as unknown as TwoFactorRule[]) : [];
  cache = { at: Date.now(), rules };
  return rules;
}

export function clearRulesCache() {
  cache = null;
}

/** Earliest date two-factor applies to this person (if several rules cover them, the earliest wins). */
export function requiredFrom(staff: { role: string; customRoleId: string | null }, rules: TwoFactorRule[]): Date | null {
  const dates = rules
    .filter((r) => r.who === 'ALL' || r.who === staff.role || (staff.customRoleId && r.who === `custom:${staff.customRoleId}`))
    .map((r) => new Date(r.from).getTime());
  return dates.length ? new Date(Math.min(...dates)) : null;
}
