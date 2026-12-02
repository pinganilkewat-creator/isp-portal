/**
 * Keeps the customer's equipment records in step with inventory: every serial or wire length
 * issued to a customer opens a record, and every return closes it. Called from inside the
 * inventory transactions, so stock and records never disagree.
 */
import { Prisma } from '@prisma/client';
import type { EquipmentKind, EquipmentStatus } from '@isp/shared';

type Tx = Prisma.TransactionClient;

export function kindFor(category: string | null | undefined, unit?: string | null): EquipmentKind {
  if (category === 'ONT') return 'ONT';
  if (category === 'ROUTER') return 'ROUTER';
  if (category === 'CABLE' || unit === 'm') return 'DROP_WIRE';
  return 'OTHER';
}

/** One line for an item in a Telegram message, e.g. "Router HWTC1234" or "Drop wire 120 m". */
export function itemLine(e: { kind: string; itemName: string | null; serial: string | null; quantity: Prisma.Decimal | number }) {
  if (e.kind === 'DROP_WIRE') return `${e.itemName ?? 'Drop wire'} ${Number(e.quantity)} m`;
  return `${e.itemName ?? (e.kind === 'ONT' ? 'ONT' : 'Router')}${e.serial ? ` SN ${e.serial}` : ''}`;
}

/** "Name (username) · phone · address" for alerts. */
export async function customerLine(db: { customer: Prisma.TransactionClient['customer'] }, customerId: string) {
  const c = await db.customer.findUnique({ where: { id: customerId }, select: { fullName: true, pppoeUsername: true, phone: true, address: true } });
  if (!c) return 'Unknown customer';
  return [`${c.fullName} (${c.pppoeUsername})`, c.phone, c.address].filter(Boolean).join(' · ');
}

/** Opens a record for something just given to a customer. */
export async function openEquipment(
  tx: Tx,
  d: { customerId: string; kind: EquipmentKind; itemId?: string | null; itemName?: string | null; serial?: string | null; quantity?: number; staffId?: string | null; remark?: string | null; outsideStock?: boolean },
) {
  const eq = await tx.customerEquipment.create({
    data: {
      customerId: d.customerId,
      kind: d.kind,
      itemId: d.itemId ?? null,
      itemName: d.itemName ?? null,
      serial: d.serial ?? null,
      quantity: new Prisma.Decimal(d.quantity ?? 1),
      outsideStock: d.outsideStock ?? false,
      issuedById: d.staffId ?? null,
      remark: d.remark ?? null,
    },
  });
  await tx.customerEquipmentEvent.create({ data: { equipmentId: eq.id, customerId: d.customerId, action: 'ISSUED', remark: d.remark ?? null, staffId: d.staffId ?? null } });
  return eq;
}

/** Closes the open record for a serial (returned to stock, or faulty). */
export async function closeEquipmentBySerial(tx: Tx, serial: string, status: EquipmentStatus, d: { staffId?: string | null; remark?: string | null; lat?: number | null; lng?: number | null }) {
  const eq = await tx.customerEquipment.findFirst({ where: { serial, status: { in: ['WITH_CUSTOMER', 'PICKED_UP'] } }, orderBy: { issuedAt: 'desc' } });
  if (!eq) return null;
  await tx.customerEquipment.update({ where: { id: eq.id }, data: { status, closedAt: new Date(), closedById: d.staffId ?? null, ...(d.remark ? { remark: d.remark } : {}) } });
  await tx.customerEquipmentEvent.create({ data: { equipmentId: eq.id, customerId: eq.customerId, action: status, remark: d.remark ?? null, staffId: d.staffId ?? null, lat: d.lat ?? null, lng: d.lng ?? null } });
  return eq;
}
