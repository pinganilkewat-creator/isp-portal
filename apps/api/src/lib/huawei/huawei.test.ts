import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeOntSerial, serialLabel } from '@isp/shared';
import { CommandError, createProfilesScript, createVlanScript, deregisterScript, registerScript, safeDescription, serials, servicePortCmd, updateScript } from './commands';
import { failureOf, parseAutofind, parseOntAdd, parseOntBySn, parseOntList, parseServicePorts, parseVlans } from './parse';
import { fetchHostKey, OltError, OltSession } from './session';
import { defaultState, startSimulator } from './simulator';

describe('serials', () => {
  it('accepts hex and vendor+hex forms', () => {
    expect(normalizeOntSerial('48575443b5a1aeb3')).toBe('48575443B5A1AEB3');
    expect(normalizeOntSerial('HWTC-B5A1AEB3')).toBe('48575443B5A1AEB3');
    expect(normalizeOntSerial('nope')).toBeNull();
    expect(serialLabel('48575443B5A1AEB3')).toBe('HWTC-B5A1AEB3');
  });
  it('splits lists and refuses junk', () => {
    expect(serials(['485754432D33EFA4\n48575443B5A1AEB3, 485754432D33EFA4'])).toEqual(['485754432D33EFA4', '48575443B5A1AEB3']);
    expect(() => serials(['485754432D33EFA4; rm -rf'])).toThrow(CommandError);
  });
});

describe('command builders', () => {
  const base = { action: 'register' as const, frame: 0, slot: 1, port: 3, lineProfileId: 10, srvProfileId: 10, gemport: 1, vlans: [100, 200], tagMode: 'translate' as const, description: 'ram thapa"; reboot' };
  it('register with the OLT choosing the ONT ID, VLANs tagged after quit', () => {
    const l = registerScript(base, '485754432D33EFA4').map((x) => x.cmd);
    expect(l).toEqual([
      'interface gpon 0/1',
      'ont add 3 sn-auth 485754432D33EFA4 omci ont-lineprofile-id 10 ont-srvprofile-id 10 desc ram_thapa_reboot',
      'quit',
      'service-port vlan 100 gpon 0/1/3 ont {ONT_ID} gemport 1 multi-service user-vlan 100 tag-transform translate',
      'service-port vlan 200 gpon 0/1/3 ont {ONT_ID} gemport 1 multi-service user-vlan 200 tag-transform translate',
    ]);
  });
  it('fixed ONT ID, native VLAN, no gemport, untagged mode', () => {
    const l = registerScript({ ...base, ontId: 5, gemport: 0, tagMode: 'untagged', vlans: [100], nativeVlan: 100 }, '485754432D33EFA4').map((x) => x.cmd);
    expect(l).toContain('ont port native-vlan 3 5 eth 1 vlan 100 priority 0');
    expect(l).toContain('service-port vlan 100 gpon 0/1/3 ont 5 multi-service user-vlan untagged tag-transform default');
  });
  it('rejects bad numbers', () => {
    expect(() => registerScript({ ...base, vlans: [5000] }, '485754432D33EFA4')).toThrow(/VLAN/);
    expect(() => registerScript({ ...base, port: 99 }, '485754432D33EFA4')).toThrow(/PON port/);
    expect(() => registerScript({ ...base, lineProfileId: undefined }, '485754432D33EFA4')).toThrow(/Line profile/);
    expect(() => servicePortCmd({ frame: 0, slot: 1, port: 3 }, 1, 1, 1, 'translate')).not.toThrow();
  });
  it('update skips VLANs already on the ONT; deregister removes ports first', () => {
    expect(updateScript({ ...base, vlans: [100, 300] }, 4, [100]).map((x) => x.cmd)).toEqual(['service-port vlan 300 gpon 0/1/3 ont 4 gemport 1 multi-service user-vlan 300 tag-transform translate']);
    expect(deregisterScript(base, 4, [{ index: 12, vlan: 100 }]).map((x) => x.cmd)).toEqual(['undo service-port 12', 'interface gpon 0/1', 'ont delete 3 4', 'quit']);
  });
  it('VLAN and profiles', () => {
    expect(createVlanScript(520, 'smart', '0/9 0').map((x) => x.cmd)).toEqual(['vlan 520 smart', 'port vlan 520 0/9 0']);
    expect(() => createVlanScript(520, 'smart', '0/9; x')).toThrow(/Uplink/);
    const p = createProfilesScript({ lineProfileId: 100, lineProfileName: 'FTTH 100M', srvProfileId: 100, gemport: 1, vlan: 310, dbaProfileId: 1, tcontId: 1 }).map((x) => x.cmd);
    expect(p[0]).toBe('ont-lineprofile gpon profile-id 100 profile-name FTTH_100M');
    expect(p).toContain('gem mapping 1 0 vlan 310');
    expect(safeDescription('a b\nc')).toBe('a_b_c');
  });
});

describe('parsers', () => {
  it('ont add result and failures', () => {
    expect(parseOntAdd('  Number of ONTs that can be added: 1, success: 1\n  PortID :3, ONTID :5')).toEqual({ ontId: 5, failure: null });
    expect(parseOntAdd('  Failure: SN already exists').failure).toBe('SN already exists');
    expect(failureOf("  % Unknown command, the error locates at '^'")).toMatch(/Unknown command/);
    expect(failureOf('ok')).toBeNull();
  });
});

describe('SSH session against the simulated OLT', () => {
  let sim: Awaited<ReturnType<typeof startSimulator>>;
  beforeAll(async () => { sim = await startSimulator({ state: defaultState(), linesPerPage: 8 }); });
  afterAll(async () => { await sim.close(); });
  const target = () => ({ host: '127.0.0.1', port: sim.port, username: sim.username, password: sim.password, hostKeySha256: sim.fingerprint });

  it('reads the host key without logging in', async () => {
    expect(await fetchHostKey({ host: '127.0.0.1', port: sim.port })).toBe(sim.fingerprint);
  });
  it('refuses a changed host key, a missing one, and a wrong password', async () => {
    await expect(OltSession.open({ olt: { ...target(), hostKeySha256: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } })).rejects.toMatchObject({ code: 'HOSTKEY' });
    await expect(OltSession.open({ olt: { ...target(), hostKeySha256: null } })).rejects.toMatchObject({ code: 'NO_KEY' });
    await expect(OltSession.open({ olt: { ...target(), password: 'wrong' } })).rejects.toBeInstanceOf(OltError);
  });
  it('runs commands through the pager and parameter prompts, and parses the answers', async () => {
    const s = await OltSession.open({ olt: target() });
    try {
      const af = await s.run('display ont autofind all');
      expect(parseAutofind(af.output).map((a) => a.sn)).toEqual(['485754432D33EFA4', '48575443B5A1AEB3']);
      expect(af.output).not.toMatch(/More/);
      const onts = parseOntList((await s.run('display ont info 0 all')).output);
      expect(onts).toEqual([expect.objectContaining({ slot: 1, port: 0, ontId: 0, sn: '48575443A1B2C3D4', runState: 'online', description: 'existing.customer' })]);
      expect((await s.run('interface gpon 0/1')).ok).toBe(true);
      const add = await s.run('ont add 3 sn-auth 485754432D33EFA4 omci ont-lineprofile-id 10 ont-srvprofile-id 10 desc ram.thapa');
      expect(parseOntAdd(add.output).ontId).toBe(0);
      const again = await s.run('ont add 3 sn-auth 485754432D33EFA4 omci ont-lineprofile-id 10 ont-srvprofile-id 10 desc x');
      expect(again.ok).toBe(false);
      expect(again.failure).toMatch(/SN already exists/);
      await s.run('quit');
      expect((await s.run('service-port vlan 100 gpon 0/1/3 ont 0 gemport 1 multi-service user-vlan 100 tag-transform translate')).ok).toBe(true);
      expect((await s.run('service-port vlan 999 gpon 0/1/3 ont 0 gemport 1 multi-service user-vlan 999 tag-transform translate')).failure).toMatch(/VLAN does not exist/);
      const sps = parseServicePorts((await s.run('display service-port port 0/1/3 ont 0')).output);
      expect(sps).toEqual([expect.objectContaining({ vlan: 100, port: 3, ontId: 0, gemport: 1, flowPara: '100', state: 'up' })]);
      const by = parseOntBySn((await s.run('display ont info by-sn 485754432D33EFA4')).output);
      expect(by).toMatchObject({ slot: 1, port: 3, ontId: 0, runState: 'online', description: 'ram.thapa' });
      expect(parseOntBySn((await s.run('display ont info by-sn 0000000000000000')).output)).toBeNull();
      // Confirmation: refused unless allowed
      await s.run(`undo service-port ${sps[0].index}`);
      expect(parseServicePorts((await s.run('display service-port port 0/1/3 ont 0')).output)).toHaveLength(1);
      await s.run(`undo service-port ${sps[0].index}`, { allowConfirm: true });
      expect(parseServicePorts((await s.run('display service-port port 0/1/3 ont 0')).output)).toHaveLength(0);
      expect(parseVlans((await s.run('display vlan all')).output).map((v) => v.vlan)).toContain(200);
      expect((await s.run('frobnicate')).failure).toMatch(/Unknown command/);
    } finally {
      s.close();
    }
  });
});
