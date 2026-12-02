import { Prisma } from '@prisma/client';

export type Money = Prisma.Decimal;
export const money = (v: Prisma.Decimal.Value): Money => new Prisma.Decimal(v);
export const ZERO = money(0);

/** Rounds to paisa. */
export const round2 = (v: Money): Money => v.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
export const minMoney = (a: Money, b: Money): Money => (a.lessThan(b) ? a : b);
export const fmt = (v: Money | null | undefined): string => (v ? v.toFixed(2) : '0.00');

/** Rupees -> paisa (Khalti amounts). */
export const toPaisa = (v: Money): number => round2(v).times(100).toNumber();

/**
 * Midnight at the start of `date`'s day (or month) in a time zone, as a UTC Date.
 * Used so "collected today" means today in Nepal, not today in UTC.
 */
export function startOfPeriod(date: Date, timeZone: string, period: 'day' | 'month'): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offsetMs = asUtc - Math.floor(date.getTime() / 1000) * 1000;
  const localMidnight = Date.UTC(+parts.year, +parts.month - 1, period === 'day' ? +parts.day : 1);
  return new Date(localMidnight - offsetMs);
}
