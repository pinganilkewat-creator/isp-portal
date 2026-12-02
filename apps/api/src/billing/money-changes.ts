import type { MoneyChangeKind, Prisma, PrismaClient } from '@prisma/client';
import type { Money } from './money';

type Db = Prisma.TransactionClient | PrismaClient;

/**
 * Records a money or service-time change a person made by hand (credit given, voids, manual invoices,
 * wallet changes, expiry dates set directly). Feeds the "Manual money changes" report.
 * amount is signed from the ISP's side: negative when the ISP gives up or is owed money.
 */
export function logMoneyChange(
  db: Db,
  data: { kind: MoneyChangeKind; amount: Money | number; staffId?: string | null; customerId?: string | null; resellerId?: string | null; detail: string },
) {
  return db.moneyChange.create({
    data: {
      kind: data.kind,
      amount: typeof data.amount === 'number' ? data.amount : data.amount.toFixed(2),
      staffId: data.staffId ?? null,
      customerId: data.customerId ?? null,
      resellerId: data.resellerId ?? null,
      detail: data.detail.slice(0, 500),
    },
  });
}
