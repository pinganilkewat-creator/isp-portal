/** Technician field app. */
export interface FieldJob {
  kind: 'ticket' | 'install';
  id: string;
  /** active = mine to do; offered = given to me, waiting for me to accept; pool = anyone can take */
  group: 'active' | 'offered' | 'pool';
  number: string;
  title: string;
  category: string;
  priority: string;
  /** Ticket work status, or installation status */
  workStatus: string;
  customerId: string | null;
  customerName: string | null;
  username: string | null;
  phone: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  scheduledFor: string | null;
  files: number;
}
export interface FieldJobs {
  jobs: FieldJob[];
  doneLast30: number;
}
export interface FieldFile {
  id: string;
  kind: 'PHOTO' | 'SIGNATURE';
  caption: string | null;
  mime: string;
  size: number;
  lat: number | null;
  lng: number | null;
  staffId: string | null;
  createdAt: string;
  /** Needs the staff token: fetch it, don't put it in <img src> directly */
  url: string;
}
export interface OntLookup {
  serial: string;
  stock: { id: string; serial: string; item: string; itemId: string; status: string; customerId: string | null } | null;
  device: { id: string; model: string; lastInformAt: string | null; rxPowerDbm: number | null; customerId: string | null } | null;
}
/** Google Maps directions to a point (opens the Maps app on Android). */
export const directionsUrl = (lat: number, lng: number) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
