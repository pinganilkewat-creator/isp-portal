import { describe, expect, it } from 'vitest';
import { money, round2, startOfPeriod, toPaisa } from './money';

describe('money helpers', () => {
  it('rounds to paisa and converts for Khalti', () => {
    expect(round2(money('10.005')).toFixed(2)).toBe('10.01');
    expect(toPaisa(money('1500.50'))).toBe(150050);
    expect(money('0.1').plus('0.2').equals(money('0.3'))).toBe(true);
  });

  it('finds the start of the day and month in Nepal time (UTC+05:45)', () => {
    // 2026-11-28 20:00 UTC is 2026-11-29 01:45 in Kathmandu
    const t = new Date('2026-11-28T20:00:00Z');
    expect(startOfPeriod(t, 'Asia/Kathmandu', 'day').toISOString()).toBe('2026-11-28T18:15:00.000Z');
    expect(startOfPeriod(t, 'Asia/Kathmandu', 'month').toISOString()).toBe('2026-10-31T18:15:00.000Z');
    expect(startOfPeriod(t, 'UTC', 'day').toISOString()).toBe('2026-11-28T00:00:00.000Z');
  });
});
