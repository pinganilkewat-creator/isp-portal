import { describe, expect, it } from 'vitest';
import { formatMoney, formatVoucherCode, normalizeVoucherCode, VOUCHER_ALPHABET } from './billing';
import { hasPermission } from './roles';

describe('money', () => {
  it('formats NPR with Indian grouping', () => {
    expect(formatMoney('1500')).toBe('NPR 1,500.00');
    expect(formatMoney(123456.5)).toBe('NPR 1,23,456.50');
    expect(formatMoney(null)).toBe('—');
  });
});

describe('voucher codes', () => {
  it('normalises what people type', () => {
    expect(normalizeVoucherCode('abcd-efgh-jkmn')).toBe('ABCDEFGHJKMN');
    expect(normalizeVoucherCode(' ABCD EFGH JKMN ')).toBe('ABCDEFGHJKMN');
  });
  it('rejects wrong length or characters', () => {
    expect(normalizeVoucherCode('ABCD-EFGH')).toBeNull();
    expect(normalizeVoucherCode('ABCD-EFGH-JKL!')).toBeNull();
    // O maps to 0 and I/L map to 1, which are never generated
    expect(normalizeVoucherCode('OBCD-EFGH-JKMN')).toBeNull();
  });
  it('accepts every character a generated code can contain', () => {
    // Regression: L used to be generated but was mapped to 1 on input, so such cards could never be redeemed.
    for (const ch of VOUCHER_ALPHABET) expect(normalizeVoucherCode(ch.repeat(12))).toBe(ch.repeat(12));
  });
  it('groups for printing', () => {
    expect(formatVoucherCode('ABCDEFGHJKMN')).toBe('ABCD-EFGH-JKMN');
  });
});

describe('reseller role', () => {
  it('can collect payments but not run ISP-wide billing or the network', () => {
    expect(hasPermission('RESELLER', 'billing.write')).toBe(true);
    expect(hasPermission('RESELLER', 'billing.admin')).toBe(false);
    expect(hasPermission('RESELLER', 'network.read')).toBe(false);
    expect(hasPermission('RESELLER', 'staff.manage')).toBe(false);
  });
});
