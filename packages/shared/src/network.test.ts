import { describe, expect, it } from 'vitest';
import {
  buildTr069Option43,
  formatBytes,
  formatDuration,
  formatRouterRate,
  humanSpeed,
  intToIp,
  ipInRange,
  ipToInt,
  isValidIPv4,
  mikrotikOption43Script,
  mikrotikRateLimit,
  rangeSize,
  validateOption43,
  validateRateSpec,
} from './network';

describe('MikroTik rate limits', () => {
  it('formats router units', () => {
    expect(formatRouterRate(50000)).toBe('50M');
    expect(formatRouterRate(1500)).toBe('1500k');
    expect(formatRouterRate(512)).toBe('512k');
  });

  it('puts upload first (router rx) and download second (router tx)', () => {
    expect(mikrotikRateLimit({ downloadKbps: 50000, uploadKbps: 20000 })).toBe('20M/50M');
  });

  it('adds burst fields when all are set', () => {
    expect(
      mikrotikRateLimit({
        downloadKbps: 50000,
        uploadKbps: 20000,
        burstDownloadKbps: 80000,
        burstUploadKbps: 30000,
        burstThresholdDownloadKbps: 40000,
        burstThresholdUploadKbps: 15000,
        burstTimeSec: 16,
      }),
    ).toBe('20M/50M 30M/80M 15M/40M 16/16');
  });

  it('validates plans', () => {
    expect(validateRateSpec({ downloadKbps: 50000, uploadKbps: 20000 })).toEqual([]);
    expect(validateRateSpec({ downloadKbps: 0, uploadKbps: 20000 })).toHaveLength(1);
    expect(validateRateSpec({ downloadKbps: 50000, uploadKbps: 20000, burstDownloadKbps: 80000 })).toContain(
      'Fill in all burst fields, or leave them all empty',
    );
    expect(
      validateRateSpec({
        downloadKbps: 50000,
        uploadKbps: 20000,
        burstDownloadKbps: 40000,
        burstUploadKbps: 30000,
        burstThresholdDownloadKbps: 30000,
        burstThresholdUploadKbps: 15000,
        burstTimeSec: 16,
      }),
    ).toContain('Burst download must be faster than the normal download speed');
  });

  it('formats for people', () => {
    expect(humanSpeed(50000)).toBe('50 Mbps');
    expect(humanSpeed(1500)).toBe('1.5 Mbps');
    expect(humanSpeed(512)).toBe('512 kbps');
    expect(formatBytes(1_500_000_000)).toBe('1.5 GB');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatDuration(93784)).toBe('1d 2h 3m');
    expect(formatDuration(59)).toBe('0m');
  });
});

describe('IPv4 helpers', () => {
  it('validates addresses', () => {
    expect(isValidIPv4('10.0.0.1')).toBe(true);
    expect(isValidIPv4('256.0.0.1')).toBe(false);
    expect(isValidIPv4('10.0.0')).toBe(false);
    expect(isValidIPv4('01.2.3.4')).toBe(false);
  });
  it('converts and checks ranges', () => {
    expect(ipToInt('192.168.1.10')).toBe(3232235786);
    expect(intToIp(3232235786)).toBe('192.168.1.10');
    expect(intToIp(ipToInt('255.255.255.255'))).toBe('255.255.255.255');
    expect(ipInRange('10.0.1.5', '10.0.0.0', '10.0.3.255')).toBe(true);
    expect(ipInRange('10.0.4.0', '10.0.0.0', '10.0.3.255')).toBe(false);
    expect(rangeSize('10.0.0.0', '10.0.3.255')).toBe(1024);
  });
});

describe('DHCP option 43', () => {
  it('encodes sub-option 1 (ACS URL)', () => {
    // 0x01, length 0x13 (19 bytes), then "http://acs.isp:7547"
    expect(buildTr069Option43({ acsUrl: 'http://acs.isp:7547' })).toBe(
      '0x0113' + Buffer.from('http://acs.isp:7547').toString('hex'),
    );
  });
  it('adds sub-option 2 (provisioning code)', () => {
    const hex = buildTr069Option43({ acsUrl: 'http://a.b', provisioningCode: 'ISP1' });
    expect(hex).toBe('0x010a' + Buffer.from('http://a.b').toString('hex') + '0204' + Buffer.from('ISP1').toString('hex'));
  });
  it('rejects bad URLs', () => {
    expect(validateOption43({ acsUrl: 'acs.isp:7547' }).length).toBeGreaterThan(0);
    expect(validateOption43({ acsUrl: 'ftp://acs.isp' })).toContain('The ACS URL must start with http:// or https://');
  });
  it('builds a RouterOS script', () => {
    const script = mikrotikOption43Script({ acsUrl: 'http://acs.isp:7547', network: '10.10.0.0/16' });
    expect(script).toContain('/ip dhcp-server option add name=tr069-acs code=43 value=0x0113');
    expect(script).toContain('/ip dhcp-server network set [find address="10.10.0.0/16"] dhcp-option-set=tr069');
  });
});
