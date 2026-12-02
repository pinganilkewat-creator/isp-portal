import { describe, expect, it } from 'vitest';
import { getOpticalStatus, validateOpticalThresholds, DEFAULT_OPTICAL_THRESHOLDS } from './optical';

describe('getOpticalStatus with default thresholds', () => {
  const cases: [number | null | undefined, string][] = [
    [-6.5, 'overload'],
    [-7.99, 'overload'],
    [-8, 'good'],
    [-18.2, 'good'],
    [-24, 'good'],
    [-24.99, 'good'],
    [-25.000001, 'maintenance'],
    [-25, 'maintenance'],
    [-25.6, 'maintenance'],
    [-26.99, 'maintenance'],
    [-27, 'weak'],
    [-27.000001, 'weak'],
    [-28.4, 'weak'],
    [-40, 'weak'],
    [null, 'unknown'],
    [undefined, 'unknown'],
    [Number.NaN, 'unknown'],
  ];
  for (const [rx, expected] of cases) {
    it(`${rx} dBm -> ${expected}`, () => {
      expect(getOpticalStatus(rx)).toBe(expected);
    });
  }
});

describe('custom thresholds', () => {
  it('uses the supplied bands', () => {
    const t = { overloadAbove: -7, goodMin: -23, weakBelow: -27 };
    expect(getOpticalStatus(-7.5, t)).toBe('good');
    expect(getOpticalStatus(-23, t)).toBe('maintenance');
    expect(getOpticalStatus(-23.5, t)).toBe('maintenance');
    expect(getOpticalStatus(-26.5, t)).toBe('maintenance');
    expect(getOpticalStatus(-27, t)).toBe('weak');
  });
});

describe('validateOpticalThresholds', () => {
  it('accepts the defaults', () => {
    expect(validateOpticalThresholds(DEFAULT_OPTICAL_THRESHOLDS)).toEqual([]);
  });
  it('rejects out-of-order bands', () => {
    expect(validateOpticalThresholds({ overloadAbove: -8, goodMin: -27, weakBelow: -26 })).toContain(
      'goodMin must be greater than weakBelow',
    );
  });
  it('rejects missing values', () => {
    expect(validateOpticalThresholds({ goodMin: -24 }).length).toBeGreaterThan(0);
  });
});
