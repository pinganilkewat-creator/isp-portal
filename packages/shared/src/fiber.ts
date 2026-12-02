/** Fibre plant on the map. */
export const FIBER_KINDS = ['POP', 'OLT', 'POLE', 'CLOSURE', 'SPLITTER', 'FDB'] as const;
export type FiberKind = (typeof FIBER_KINDS)[number];
export const FIBER_KIND_LABELS: Record<FiberKind, string> = {
  POP: 'POP / exchange',
  OLT: 'OLT',
  POLE: 'Pole',
  CLOSURE: 'Joint closure',
  SPLITTER: 'Splitter',
  FDB: 'Distribution box (FDB/FAT)',
};
export const FIBER_RATIOS = [2, 4, 8, 16, 32, 64];

export interface FiberNodeDto {
  id: string;
  kind: FiberKind;
  name: string;
  lat: number;
  lng: number;
  parentId: string | null;
  parentPort: number | null;
  oltId: string | null;
  ponPort: string | null;
  ratio: number | null;
  note: string | null;
}
export interface FiberLinkDto {
  id: string;
  fromId: string;
  toId: string;
  cores: number;
  path: [number, number][];
  lengthM: number | null;
  label: string | null;
}
export interface FiberCustomerPin {
  id: string;
  code: string;
  name: string;
  username: string;
  phone: string | null;
  lat: number;
  lng: number;
  status: string;
  nodeId: string | null;
  port: number | null;
  address: string | null;
}
export interface FiberMap {
  nodes: FiberNodeDto[];
  links: FiberLinkDto[];
  customers: FiberCustomerPin[];
  olts: { id: string; name: string; status: string }[];
}
export interface FiberNodeDetail {
  node: FiberNodeDto;
  oltName: string | null;
  /** From the direct parent up to the root */
  upstream: FiberNodeDto[];
  children: FiberNodeDto[];
  ports: { port: number; node: { id: string; name: string; kind: FiberKind } | null; customer: { id: string; name: string; code: string } | null }[];
  downstreamNodes: number;
  /** Customers who lose service if this node fails (everything downstream, and ONTs on its OLT/PON) */
  affected: { id: string; code: string; name: string; phone: string | null; status: string; nodeId: string | null; port: number | null }[];
}

/** Great-circle distance in metres. */
export function haversineM(a: [number, number], b: [number, number]): number {
  const R = 6_371_000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface FiberSearchCustomer {
  id: string;
  code: string;
  name: string;
  username: string;
  phone: string | null;
  lat: number | null;
  lng: number | null;
  address: string | null;
  status: string;
  nodeId: string | null;
  port: number | null;
}
