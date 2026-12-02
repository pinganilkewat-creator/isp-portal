import NepaliDateModule from 'nepali-date-converter';

// The package ships CJS and ESM builds; normalise the default export for both.
const NepaliDate = ((NepaliDateModule as unknown as { default?: typeof NepaliDateModule }).default ?? NepaliDateModule) as typeof NepaliDateModule;

/** Month keys: "BS:2083-08" (Nepali calendar, Mangsir 2083) or "AD:2026-11". Months are 1-based. */
export type CalendarKind = 'BS' | 'AD';
export type MonthKey = `${CalendarKind}:${number}-${string}`;

export const BS_MONTHS = ['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'] as const;
const AD_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

const pad = (n: number) => String(n).padStart(2, '0');
const isoDate = (y: number, m1: number, d: number) => `${y}-${pad(m1)}-${pad(d)}`;

export function parseMonthKey(key: string): { kind: CalendarKind; year: number; month: number } | null {
  const m = /^(BS|AD):(\d{4})-(\d{2})$/.exec(key);
  if (!m) return null;
  const month = Number(m[3]);
  if (month < 1 || month > 12) return null;
  const year = Number(m[2]);
  if (m[1] === 'BS' && (year < 2000 || year > 2099)) return null;
  return { kind: m[1] as CalendarKind, year, month };
}

export const monthKey = (kind: CalendarKind, year: number, month: number) => `${kind}:${year}-${pad(month)}` as MonthKey;

/** Gregorian date (YYYY-MM-DD) to Nepali {year, month 1-12, day}. Time-zone independent. */
export function adToBs(ad: string): { year: number; month: number; day: number } {
  const [y, m, d] = ad.split('-').map(Number);
  // fromAD reads the Date's local parts, so build it from local parts (noon) to keep the calendar day in any zone.
  const nd = NepaliDate.fromAD(new Date(y, m - 1, d, 12));
  return { year: nd.getYear(), month: nd.getMonth() + 1, day: nd.getDate() };
}

/** Nepali date to Gregorian YYYY-MM-DD. */
export function bsToAd(year: number, month: number, day: number): string {
  const ad = new NepaliDate(year, month - 1, day).getAD();
  return isoDate(ad.year, ad.month + 1, ad.date);
}

/** Inclusive Gregorian date range of a month key, plus a display label. */
export function monthRange(key: string): { from: string; to: string; label: string } {
  const p = parseMonthKey(key);
  if (!p) throw new Error(`Bad month: ${key}`);
  if (p.kind === 'AD') {
    const last = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
    return { from: isoDate(p.year, p.month, 1), to: isoDate(p.year, p.month, last), label: `${AD_MONTHS[p.month - 1]} ${p.year}` };
  }
  const from = bsToAd(p.year, p.month, 1);
  const next = p.month === 12 ? bsToAd(p.year + 1, 1, 1) : bsToAd(p.year, p.month + 1, 1);
  const to = new Date(Date.parse(`${next}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { from, to, label: `${BS_MONTHS[p.month - 1]} ${p.year}` };
}

/** The month (in that calendar) containing a Gregorian date. */
export function monthOf(kind: CalendarKind, ad: string): MonthKey {
  if (kind === 'AD') return monthKey('AD', Number(ad.slice(0, 4)), Number(ad.slice(5, 7)));
  const bs = adToBs(ad);
  return monthKey('BS', bs.year, bs.month);
}

export function shiftMonth(key: string, delta: number): MonthKey {
  const p = parseMonthKey(key);
  if (!p) throw new Error(`Bad month: ${key}`);
  const idx = p.year * 12 + (p.month - 1) + delta;
  return monthKey(p.kind, Math.floor(idx / 12), (idx % 12) + 1);
}

/** "2083-08-13" style Nepali date for a Gregorian date. */
export function formatBs(ad: string): string {
  const b = adToBs(ad);
  return isoDate(b.year, b.month, b.day);
}

/** Today's date in Nepal (UTC+5:45) as YYYY-MM-DD. */
export function nepalToday(now = Date.now()): string {
  return new Date(now + 345 * 60_000).toISOString().slice(0, 10);
}
