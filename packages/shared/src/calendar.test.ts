import { describe, expect, it } from 'vitest';
import { adToBs, bsToAd, formatBs, monthOf, monthRange, nepalToday, parseMonthKey, shiftMonth } from './calendar';

describe('Nepali calendar', () => {
  it('converts both ways', () => {
    expect(adToBs('2026-11-29')).toEqual({ year: 2083, month: 8, day: 13 });
    expect(bsToAd(2083, 8, 1)).toBe('2026-11-17');
    expect(formatBs('2026-04-14')).toBe('2083-01-01');
  });
  it('gives inclusive month ranges', () => {
    expect(monthRange('BS:2083-08')).toEqual({ from: '2026-11-17', to: '2026-12-15', label: 'Mangsir 2083' });
    expect(monthRange('BS:2083-12').to).toBe(new Date(Date.parse(`${bsToAd(2084, 1, 1)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10));
    expect(monthRange('AD:2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28', label: 'February 2026' });
  });
  it('finds and shifts months', () => {
    expect(monthOf('BS', '2026-11-29')).toBe('BS:2083-08');
    expect(monthOf('AD', '2026-11-29')).toBe('AD:2026-11');
    expect(shiftMonth('BS:2083-01', -1)).toBe('BS:2082-12');
    expect(shiftMonth('AD:2026-12', 1)).toBe('AD:2027-01');
  });
  it('rejects bad keys', () => {
    expect(parseMonthKey('BS:2083-13')).toBeNull();
    expect(parseMonthKey('XX:2083-01')).toBeNull();
    expect(parseMonthKey('BS:1999-01')).toBeNull();
  });
  it('uses Nepal time for today', () => {
    expect(nepalToday(Date.parse('2026-11-28T18:20:00Z'))).toBe('2026-11-29');
  });
});
