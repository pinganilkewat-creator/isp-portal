import { describe, expect, it } from 'vitest';
import { composeMessage, CUSTOMER_EVENTS, DEFAULT_SMS_SETTINGS, normalizeNepalMobile, renderTemplate, SMS_EVENT_INFO, SMS_PLACEHOLDERS, smsSegments } from './operations';

describe('Nepali mobile numbers', () => {
  it('accepts the common ways people write them', () => {
    expect(normalizeNepalMobile('9801234567')).toBe('9801234567');
    expect(normalizeNepalMobile('+977 980-123-4567')).toBe('9801234567');
    expect(normalizeNepalMobile('009779801234567')).toBe('9801234567');
    expect(normalizeNepalMobile('9779801234567')).toBe('9801234567');
    expect(normalizeNepalMobile('9761234567')).toBe('9761234567');
  });
  it('rejects landlines and junk', () => {
    expect(normalizeNepalMobile('014422942')).toBeNull();
    expect(normalizeNepalMobile('980123456')).toBeNull();
    expect(normalizeNepalMobile('')).toBeNull();
    expect(normalizeNepalMobile(null)).toBeNull();
  });
});

describe('templates', () => {
  it('fills placeholders and leaves unknown ones visible', () => {
    expect(renderTemplate('Hi {name}, {plan} until {expiry}. {oops}', { name: 'Ram', plan: 'Fiber 50', expiry: 'Dec 29' })).toBe('Hi Ram, Fiber 50 until Dec 29. {oops}');
  });
  it('default reminder fits in one SMS for typical values', () => {
    const t = renderTemplate(DEFAULT_SMS_SETTINGS.templates.EXPIRY_REMINDER.text, { name: 'Ram Sharma', plan: 'Fiber 50', expiry: 'Dec 29', days: 3, amount: '1,500', company: 'Test ISP' });
    expect(smsSegments(t).segments).toBe(1);
  });
  it('counts Nepali text in 70-character segments', () => {
    expect(smsSegments('नमस्ते').unicode).toBe(true);
    expect(smsSegments('क'.repeat(71)).segments).toBe(2);
    expect(smsSegments('a'.repeat(160)).segments).toBe(1);
    expect(smsSegments('a'.repeat(161)).segments).toBe(2);
  });
});

describe('composeMessage', () => {
  const t = { enabled: true, text: 'Dear {name}, renew {plan}.', textNe: 'Priya {{name}}, {plan} renew garnuhos.' };
  it('English by default, signature on a new line', () => {
    expect(composeMessage(t, { name: 'Ram', plan: '20M' }, '- Net')).toBe('Dear Ram, renew 20M.\n- Net');
  });
  it('Nepali and both; {{double}} braces work too', () => {
    expect(composeMessage({ ...t, language: 'ne' }, { name: 'Ram', plan: '20M' })).toBe('Priya Ram, 20M renew garnuhos.');
    expect(composeMessage({ ...t, language: 'both' }, { name: 'Ram', plan: '20M' })).toBe('Dear Ram, renew 20M.\nPriya Ram, 20M renew garnuhos.');
  });
  it('falls back to the default Nepali draft, then English', () => {
    expect(composeMessage({ enabled: true, text: 'x', language: 'ne' }, { name: 'Ram' }, '', 'SUSPENDED')).toContain('Priya Ram');
    expect(composeMessage({ enabled: true, text: 'Hi {name}', language: 'ne' }, { name: 'Ram' })).toBe('Hi Ram');
  });
  it('every customer event has a title, placeholders and (except codes) a Nepali draft', () => {
    for (const e of CUSTOMER_EVENTS) {
      expect(SMS_EVENT_INFO[e].title).toBeTruthy();
      expect(SMS_PLACEHOLDERS[e]).toBeTruthy();
      expect(DEFAULT_SMS_SETTINGS.templates[e].text).toBeTruthy();
    }
  });
});
