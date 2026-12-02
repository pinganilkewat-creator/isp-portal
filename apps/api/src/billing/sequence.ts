import type { Prisma } from '@prisma/client';

/**
 * Next value of a named counter, atomically, on the transaction's connection.
 * Uses MySQL's LAST_INSERT_ID(expr) so two parallel payments never get the same number.
 */
export async function nextSequence(tx: Prisma.TransactionClient, name: string): Promise<number> {
  await tx.$executeRaw`INSERT INTO sequences (name, value) VALUES (${name}, LAST_INSERT_ID(1))
                       ON DUPLICATE KEY UPDATE value = LAST_INSERT_ID(value + 1)`;
  const [row] = await tx.$queryRaw<{ id: bigint | number }[]>`SELECT LAST_INSERT_ID() AS id`;
  return Number(row.id);
}

/** e.g. INV-2026-000042 (numbering restarts each year). */
export async function nextDocumentNumber(tx: Prisma.TransactionClient, prefix: string, date = new Date()): Promise<string> {
  const year = date.getUTCFullYear();
  const n = await nextSequence(tx, `${prefix}-${year}`);
  return `${prefix}-${year}-${String(n).padStart(6, '0')}`;
}
