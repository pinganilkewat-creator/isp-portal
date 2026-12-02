/** Equipment a customer holds (ONT / router by serial, drop wire by metres) and its recovery. */
export const EQUIPMENT_KINDS = { ONT: 'ONT', ROUTER: 'Router', DROP_WIRE: 'Drop wire', OTHER: 'Other' } as const;
export type EquipmentKind = keyof typeof EQUIPMENT_KINDS;
export const EQUIPMENT_STATUS = {
  WITH_CUSTOMER: 'With customer',
  PICKED_UP: 'Picked up (not yet in office)',
  REPLACED: 'Replaced (left with customer)',
  COLLECTED: 'Collected (good)',
  FAULTY: 'Collected (faulty)',
  LOST: 'Lost / not found',
  CHARGED: 'Customer kept (charged)',
  WIRE_LEFT: 'Wire left on pole',
  WIRE_REMOVED: 'Wire removed',
} as const;
export type EquipmentStatus = keyof typeof EQUIPMENT_STATUS;
/** What can be recorded when closing an item: wire has its own two. */
export const CLOSE_STATUSES: Record<'device' | 'wire', EquipmentStatus[]> = {
  device: ['PICKED_UP', 'LOST', 'CHARGED'],
  wire: ['WIRE_REMOVED', 'WIRE_LEFT', 'CHARGED'],
};
export const EQUIPMENT_ACTIONS = {
  ISSUED: 'Given to customer',
  REPLACED: 'Replaced',
  PICKED_UP: 'Picked up by staff',
  RECEIVED: 'Received in office',
  COLLECTED: 'Collected (good)',
  FAULTY: 'Collected (faulty)',
  LOST: 'Lost / not found',
  CHARGED: 'Charged to customer',
  WIRE_LEFT: 'Wire left on pole',
  WIRE_REMOVED: 'Wire removed',
  PICKUP: 'Pickup job created',
  NOTE: 'Note',
} as const;

export interface EquipmentEventDto {
  id: string;
  action: keyof typeof EQUIPMENT_ACTIONS;
  remark: string | null;
  staff: string | null;
  at: string;
  lat: number | null;
  lng: number | null;
}
export interface EquipmentDto {
  id: string;
  customerId: string;
  kind: EquipmentKind;
  itemName: string | null;
  serial: string | null;
  /** Metres for drop wire */
  quantity: number;
  status: EquipmentStatus;
  outsideStock: boolean;
  issuedAt: string;
  issuedBy: string | null;
  closedAt: string | null;
  closedBy: string | null;
  remark: string | null;
  replacedById: string | null;
  invoiceId: string | null;
  ticketId: string | null;
  /** Price used for charging: item cost × quantity, when known */
  valueNpr: number | null;
  events: EquipmentEventDto[];
}
export interface RecoveryRow {
  customer: { id: string; code: string; name: string; username: string; phone: string | null; address: string | null; status: string; expiresAt: string | null; lat: number | null; lng: number | null };
  daysSinceEnd: number | null;
  items: EquipmentDto[];
  valueNpr: number;
  openJob: { id: string; number: string; assignedTo: string | null; workStatus: string } | null;
}
/** Picked up by staff, not yet received in the office. */
export interface AwaitingReceipt {
  item: EquipmentDto;
  customer: { id: string; code: string; name: string; username: string };
  pickedUpBy: string | null;
  pickedUpAt: string | null;
  remark: string | null;
}
export interface RecoveryReport {
  days: number;
  summary: { customers: number; devices: number; wireMetres: number; valueNpr: number; recoveredThisMonth: number; lostOrChargedThisMonth: number; awaitingReceipt: number };
  rows: RecoveryRow[];
  awaiting: AwaitingReceipt[];
}
