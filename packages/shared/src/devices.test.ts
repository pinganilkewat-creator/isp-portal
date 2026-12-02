import { describe, expect, it } from 'vitest';
import { BUILT_IN_PROFILES, flattenParams, matchProfile, projectionRoot, readParam, readParams, toDbm, validateSsid, validateWifiPassword, resolveIndexedPath, validateVlan, validatePppUsername, validatePppPassword } from './devices';

describe('toDbm', () => {
  it('reads dBm strings as vendors send them', () => {
    expect(toDbm('-18.52', 'dbm')).toBe(-18.52);
    expect(toDbm('-21.3 dBm', 'dbm')).toBe(-21.3);
    expect(toDbm(-26.1, 'dbm')).toBe(-26.1);
  });
  it('converts TR-181 0.001 dBm', () => {
    expect(toDbm(-19250, 'mdbm')).toBe(-19.25);
  });
  it('converts microwatts', () => {
    expect(toDbm(10, 'uw')).toBe(-20); // 10 µW = 0.01 mW = -20 dBm
    expect(toDbm(1, 'uw')).toBe(-30);
    expect(toDbm(100, 'dw')).toBe(-20); // 100 x 0.1 µW = 10 µW
  });
  it('rejects sentinels and missing values', () => {
    expect(toDbm('', 'dbm')).toBeNull();
    expect(toDbm(null, 'dbm')).toBeNull();
    expect(toDbm('-99', 'dbm')).toBeNull();
    expect(toDbm(0, 'uw')).toBeNull();
    expect(toDbm('n/a', 'dbm')).toBeNull();
  });
});

const doc = {
  InternetGatewayDevice: {
    WANDevice: {
      '1': {
        WANConnectionDevice: {
          '1': { WANIPConnection: { '1': { ExternalIPAddress: { _value: '10.0.0.2' } } } },
          '2': {
            WANPPPConnection: {
              '1': { Username: { _value: '' } },
              '2': { Username: { _value: 'ram.sharma', _writable: true }, ExternalIPAddress: { _value: '100.64.0.23' } },
            },
          },
        },
        X_GponInterafceConfig: { RXPower: { _value: '-18.52', _type: 'xsd:string' } },
      },
    },
  },
};

describe('GenieACS documents', () => {
  it('reads wildcard paths and skips empty values', () => {
    const path = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*.Username';
    expect(readParams(doc, path)).toHaveLength(2);
    expect(readParam(doc, path)).toBe('ram.sharma');
    expect(readParam(doc, 'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.RXPower')).toBe('-18.52');
    expect(readParam(doc, 'InternetGatewayDevice.Nope.Value')).toBeUndefined();
  });
  it('projects up to the first wildcard', () => {
    expect(projectionRoot('A.B.*.C')).toBe('A.B');
    expect(projectionRoot('A.B.C')).toBe('A.B.C');
  });
  it('flattens for the parameter browser', () => {
    const flat = flattenParams(doc.InternetGatewayDevice.WANDevice['1'].X_GponInterafceConfig, 'X');
    expect(flat).toEqual([{ path: 'X.RXPower', value: '-18.52', writable: false }]);
  });
});

describe('profiles', () => {
  it('matches vendors and prefers specific profiles over the generic one', () => {
    const pick = (manufacturer: string, dataModel: 'TR098' | 'TR181') => matchProfile(BUILT_IN_PROFILES, { manufacturer, productClass: 'X', dataModel })?.name;
    expect(pick('Huawei Technologies Co., Ltd.', 'TR098')).toBe('Huawei (TR-098)');
    expect(pick('ZTE', 'TR098')).toBe('ZTE (TR-098)');
    expect(pick('ALCL', 'TR098')).toBe('Nokia / Alcatel-Lucent (TR-098)');
    expect(pick('TP-Link', 'TR181')).toBe('Generic TR-181 (TP-Link, Tenda and others)');
    expect(pick('Unknown Vendor', 'TR098')).toBeUndefined();
  });
  it('survives a broken pattern', () => {
    expect(matchProfile([{ manufacturerPattern: '([', productClassPattern: null, dataModel: 'TR098', priority: 1 }], { manufacturer: 'x', productClass: 'y', dataModel: 'TR098' })).toBeNull();
  });
});

describe('Wi-Fi validation', () => {
  it('checks names and passwords', () => {
    expect(validateSsid('Sharma Home')).toBeNull();
    expect(validateSsid('')).not.toBeNull();
    expect(validateSsid('x'.repeat(33))).not.toBeNull();
    expect(validateSsid(' padded')).not.toBeNull();
    expect(validateWifiPassword('short')).not.toBeNull();
    expect(validateWifiPassword('long enough pw')).toBeNull();
    expect(validateWifiPassword('नमस्ते12345')).not.toBeNull();
  });
});

describe('resolveIndexedPath', () => {
  const base = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1';
  it('fills wildcards from the same object names', () => {
    expect(resolveIndexedPath('InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.WANPPPConnection.*.X_HW_VLAN', base)).toBe(`${base}.X_HW_VLAN`);
    expect(resolveIndexedPath('InternetGatewayDevice.WANDevice.1.WANConnectionDevice.*.X_ZTE-COM_WANPONLinkConfig.VLANID', base)).toBe(
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.X_ZTE-COM_WANPONLinkConfig.VLANID',
    );
  });
  it('uses LowerLayers references for TR-181 VLAN terminations', () => {
    expect(resolveIndexedPath('Device.Ethernet.VLANTermination.*.VLANID', 'Device.PPP.Interface.1', ['Device.Ethernet.VLANTermination.3'])).toBe('Device.Ethernet.VLANTermination.3.VLANID');
    expect(resolveIndexedPath('Device.Ethernet.VLANTermination.*.VLANID', 'Device.PPP.Interface.1')).toBeNull();
  });
  it('validates WAN values', () => {
    expect(validateVlan(101)).toBeNull();
    expect(validateVlan(0)).not.toBeNull();
    expect(validateVlan(4095)).not.toBeNull();
    expect(validatePppUsername('ram.sharma@isp')).toBeNull();
    expect(validatePppUsername('has space')).not.toBeNull();
    expect(validatePppPassword('Secr3t!')).toBeNull();
    expect(validatePppPassword('with space')).not.toBeNull();
  });
});

import { informBucket, parseWifiSecurity, wifiPaths, wifiSecurityValues, validateWifiChannel, diagnosticPaths } from './devices';
describe('ACS helpers', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it('inform buckets', () => {
    expect(informBucket(ago(60_000), 5, now)).toBe('online');
    expect(informBucket(ago(5 * 60_000), 5, now)).toBe('lt6h');
    expect(informBucket(ago(7 * 3_600_000), 5, now)).toBe('lt24h');
    expect(informBucket(ago(3 * 86_400_000), 5, now)).toBe('d1to7');
    expect(informBucket(ago(20 * 86_400_000), 5, now)).toBe('d15to30');
    expect(informBucket(ago(200 * 86_400_000), 5, now)).toBe('gt90');
    expect(informBucket(null, 5, now)).toBe('never');
  });
  it('wifi paths TR-098 and TR-181', () => {
    expect(wifiPaths('InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID').security).toBe('InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.BeaconType');
    const t = wifiPaths('Device.WiFi.SSID.2.SSID', 'Device.WiFi.Radio.2.');
    expect(t.channel).toBe('Device.WiFi.Radio.2.Channel');
    expect(t.security).toBe('Device.WiFi.AccessPoint.2.Security.ModeEnabled');
  });
  it('security modes', () => {
    expect(parseWifiSecurity('11i')).toBe('wpa2');
    expect(parseWifiSecurity('WPA-WPA2-Personal')).toBe('wpa-wpa2');
    expect(parseWifiSecurity('Basic')).toBe('open');
    expect(wifiSecurityValues('InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID', 'wpa2')[0]).toEqual(['InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.BeaconType', '11i', 'xsd:string']);
    expect(wifiSecurityValues('InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID', 'wpa3')).toEqual([]);
  });
  it('channels and diagnostics', () => {
    expect(validateWifiChannel('2.4', 0)).toBeNull();
    expect(validateWifiChannel('2.4', 14)).not.toBeNull();
    expect(validateWifiChannel('5', 36)).toBeNull();
    expect(diagnosticPaths(false, 'ping').state).toBe('InternetGatewayDevice.IPPingDiagnostics.DiagnosticsState');
    expect(diagnosticPaths(true, 'traceroute').hopHost).toBe('Host');
  });
});
