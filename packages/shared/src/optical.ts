/**
 * Optical (fiber) Rx power classification.
 *
 * Bands, from strongest to weakest signal (dBm values are negative):
 *   overload     rx  >  overloadAbove              e.g. -6.5
 *   good         goodMin < rx <= overloadAbove      e.g. -18.2, -24.99
 *   maintenance  weakBelow < rx <= goodMin          e.g. -25.0, -26.99
 *   weak         rx  <=  weakBelow                 e.g. -27.0, -28.4
 *
 * Thresholds are admin-configurable; these are the defaults.
 */
export interface OpticalThresholds {
  /** Readings stronger (greater) than this are "too strong / overload". */
  overloadAbove: number;
  /** Readings above (stronger than) this, and not overloaded, are "good"; this value itself needs maintenance. */
  goodMin: number;
  /** Readings at or below this are "weak / critical". Between this and goodMin is "maintenance". */
  weakBelow: number;
}

export const DEFAULT_OPTICAL_THRESHOLDS: Readonly<OpticalThresholds> = Object.freeze({
  overloadAbove: -8,
  goodMin: -25,
  weakBelow: -27,
});

/** Defaults before November 2026 (weak was "below -26"); stored copies of these are read as the new defaults. */
export const OLD_DEFAULT_OPTICAL_THRESHOLDS: Readonly<OpticalThresholds> = Object.freeze({ overloadAbove: -8, goodMin: -24, weakBelow: -26 });

export type OpticalStatus = 'overload' | 'good' | 'maintenance' | 'weak' | 'unknown';

export interface OpticalStatusMeta {
  label: string;
  description: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
}

export const OPTICAL_STATUS_META: Record<OpticalStatus, OpticalStatusMeta> = {
  good: { label: 'Okay / Good', description: 'Signal is within the healthy range.', tone: 'success' },
  maintenance: {
    label: 'Needs Maintenance',
    description: 'Signal is getting weak. Check connectors and fiber bends.',
    tone: 'warning',
  },
  weak: {
    label: 'Low / Weak Power',
    description: 'Signal is too weak. The connection may drop. A technician visit is needed.',
    tone: 'danger',
  },
  overload: {
    label: 'Too Strong / Overload',
    description: 'Signal is stronger than the ONT expects. An attenuator may be needed.',
    tone: 'warning',
  },
  unknown: { label: 'No Reading', description: 'No optical power reading is available.', tone: 'neutral' },
};

/** Rounds to 2 decimals so device noise like -24.000001 is treated as -24. */
function normalize(rx: number): number {
  return Math.round(rx * 100) / 100;
}

export function getOpticalStatus(
  rx: number | null | undefined,
  thresholds: OpticalThresholds = DEFAULT_OPTICAL_THRESHOLDS,
): OpticalStatus {
  if (rx === null || rx === undefined || !Number.isFinite(rx)) return 'unknown';
  const value = normalize(rx);
  if (value > thresholds.overloadAbove) return 'overload';
  if (value > thresholds.goodMin) return 'good';
  if (value > thresholds.weakBelow) return 'maintenance';
  return 'weak';
}

/** Returns a list of problems; an empty list means the thresholds are valid. */
export function validateOpticalThresholds(t: Partial<OpticalThresholds>): string[] {
  const errors: string[] = [];
  const fields: (keyof OpticalThresholds)[] = ['overloadAbove', 'goodMin', 'weakBelow'];
  for (const f of fields) {
    const v = t[f];
    if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`${f} must be a number`);
    else if (v < -50 || v > 10) errors.push(`${f} must be between -50 and 10 dBm`);
  }
  if (errors.length) return errors;
  if (!(t.overloadAbove! > t.goodMin!)) errors.push('overloadAbove must be greater than goodMin');
  if (!(t.goodMin! > t.weakBelow!)) errors.push('goodMin must be greater than weakBelow');
  return errors;
}
