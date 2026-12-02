/**
 * Huawei GPON OLT (MA5600T series and MA5800 / EA5800) CLI command builders.
 * Every value that reaches a command is checked here first: numbers are range-checked, serials are 16 hex
 * characters and descriptions are reduced to safe characters, so nothing typed in the portal can change the
 * command (no quotes, spaces or line breaks get through).
 */
import { normalizeOntSerial, type ProvisionInput, type ScriptLine, type TagMode } from '@isp/shared';

export class CommandError extends Error {}

const int = (v: unknown, name: string, min: number, max: number): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw new CommandError(`${name} must be a whole number from ${min} to ${max}`);
  return n;
};

export const vlanId = (v: unknown) => int(v, 'VLAN', 2, 4094);
const profileId = (v: unknown, name: string) => int(v, name, 0, 8191);

/** Letters, numbers, . _ - @ only; at most 64 characters (Huawei's ONT description limit). */
export function safeDescription(s: string | undefined | null): string {
  return String(s ?? '').replace(/[^A-Za-z0-9._@-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 64);
}

export interface Location {
  frame: number;
  slot: number;
  port: number;
}

export function location(i: Pick<ProvisionInput, 'frame' | 'slot' | 'port'>): Location {
  return { frame: int(i.frame, 'Frame', 0, 7), slot: int(i.slot, 'Slot', 0, 21), port: int(i.port, 'PON port', 0, 47) };
}

export const fsp = (l: Location) => `${l.frame}/${l.slot}/${l.port}`;

export function serials(list: string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of list ?? []) {
    for (const part of raw.split(/[\s,;]+/).filter(Boolean)) {
      const sn = normalizeOntSerial(part);
      if (!sn) throw new CommandError(`“${part}” is not an ONT serial (16 hex characters like 485754432D33EFA4, or HWTC2D33EFA4)`);
      if (!out.includes(sn)) out.push(sn);
    }
  }
  if (out.length > 64) throw new CommandError('At most 64 ONTs at a time');
  return out;
}

export function vlanList(list: number[] | undefined): number[] {
  const out = [...new Set((list ?? []).map(vlanId))];
  if (out.length > 16) throw new CommandError('At most 16 VLANs per ONT');
  return out;
}

/** Marker replaced by the ONT ID the OLT gives on "ont add". */
export const ONT_ID = '{ONT_ID}';

export function servicePortCmd(l: Location, ontId: number | string, vlan: number, gemport: number, mode: TagMode): string {
  const gem = gemport > 0 ? ` gemport ${gemport}` : '';
  const user = mode === 'untagged' ? 'user-vlan untagged tag-transform default' : `user-vlan ${vlan} tag-transform ${mode}`;
  return `service-port vlan ${vlan} gpon ${fsp(l)} ont ${ontId}${gem} multi-service ${user}`;
}

/** Register one ONT (by serial) and tag its VLANs. ONT ID: given, or the {ONT_ID} the OLT returns. */
export function registerScript(i: ProvisionInput, sn: string): ScriptLine[] {
  const l = location(i);
  const lp = profileId(i.lineProfileId, 'Line profile ID');
  const sp = profileId(i.srvProfileId, 'Service profile ID');
  const gem = int(i.gemport ?? 1, 'GEM port', 0, 1023);
  const mode: TagMode = i.tagMode ?? 'translate';
  const vlans = vlanList(i.vlans);
  const id = i.ontId === null || i.ontId === undefined ? null : int(i.ontId, 'ONT ID', 0, 255);
  const desc = safeDescription(i.description) || sn;
  const ref = id ?? ONT_ID;
  const lines: ScriptLine[] = [
    { note: `Open PON board ${l.frame}/${l.slot}`, cmd: `interface gpon ${l.frame}/${l.slot}` },
    { note: `Register ${sn}${id === null ? ' (the OLT picks the ONT ID)' : ` as ONT ${id}`}`, cmd: `ont add ${l.port}${id === null ? '' : ` ${id}`} sn-auth ${sn} omci ont-lineprofile-id ${lp} ont-srvprofile-id ${sp} desc ${desc}` },
  ];
  if (i.nativeVlan) lines.push({ note: `Untagged VLAN ${vlanId(i.nativeVlan)} on LAN port 1 (PVID)`, cmd: `ont port native-vlan ${l.port} ${ref} eth 1 vlan ${vlanId(i.nativeVlan)} priority 0` });
  lines.push({ note: 'Back to config mode', cmd: 'quit' });
  for (const v of vlans) lines.push({ note: `Tag VLAN ${v}`, cmd: servicePortCmd(l, ref, v, gem, mode) });
  return lines;
}

/** Add VLANs to an ONT that is already registered. */
export function updateScript(i: ProvisionInput, ontId: number, existingVlans: number[] = []): ScriptLine[] {
  const l = location(i);
  const gem = int(i.gemport ?? 1, 'GEM port', 0, 1023);
  const mode: TagMode = i.tagMode ?? 'translate';
  const lines: ScriptLine[] = [];
  for (const v of vlanList(i.vlans)) {
    if (existingVlans.includes(v)) continue;
    lines.push({ note: `Tag VLAN ${v}`, cmd: servicePortCmd(l, ontId, v, gem, mode) });
  }
  if (i.nativeVlan) {
    lines.push({ note: `Open PON board ${l.frame}/${l.slot}`, cmd: `interface gpon ${l.frame}/${l.slot}` });
    lines.push({ note: `Untagged VLAN ${vlanId(i.nativeVlan)} on LAN port 1 (PVID)`, cmd: `ont port native-vlan ${l.port} ${ontId} eth 1 vlan ${vlanId(i.nativeVlan)} priority 0` });
    lines.push({ note: 'Back to config mode', cmd: 'quit' });
  }
  return lines;
}

/** Remove service ports (by their index on the OLT). */
export function removeServicePortsScript(ports: { index: number; vlan: number }[]): ScriptLine[] {
  return ports.map((p) => ({ note: `Remove VLAN ${p.vlan} (service port ${p.index})`, cmd: `undo service-port ${int(p.index, 'Service port', 0, 65535)}` }));
}

/** Remove every service port of the ONT, then the ONT itself. */
export function deregisterScript(i: ProvisionInput, ontId: number, ports: { index: number; vlan: number }[]): ScriptLine[] {
  const l = location(i);
  return [
    ...removeServicePortsScript(ports),
    { note: `Open PON board ${l.frame}/${l.slot}`, cmd: `interface gpon ${l.frame}/${l.slot}` },
    { note: `Delete ONT ${ontId} on port ${fsp(l)}`, cmd: `ont delete ${l.port} ${int(ontId, 'ONT ID', 0, 255)}` },
    { note: 'Back to config mode', cmd: 'quit' },
  ];
}

export function createVlanScript(vlan: number, type: 'smart' | 'mux' | 'standard', uplinkPort: string | null): ScriptLine[] {
  const v = vlanId(vlan);
  if (!['smart', 'mux', 'standard'].includes(type)) throw new CommandError('VLAN type is smart, mux or standard');
  const lines: ScriptLine[] = [{ note: `Create VLAN ${v} (${type})`, cmd: `vlan ${v} ${type}` }];
  if (uplinkPort) {
    const m = /^(\d{1,2})\/(\d{1,2}) (\d{1,2})$/.exec(uplinkPort.trim());
    if (!m) throw new CommandError('Uplink port looks like “0/9 0” (frame/slot port)');
    lines.push({ note: `Allow VLAN ${v} on uplink ${uplinkPort}`, cmd: `port vlan ${v} ${m[1]}/${m[2]} ${m[3]}` });
  }
  return lines;
}

export interface ProfileInput {
  lineProfileId: number;
  lineProfileName?: string;
  srvProfileId: number;
  srvProfileName?: string;
  gemport: number;
  vlan: number;
  dbaProfileId: number;
  tcontId: number;
}

/** Line profile (T-CONT + GEM + VLAN mapping) and service profile (adaptive ports, VLAN on ETH 1). */
export function createProfilesScript(p: ProfileInput): ScriptLine[] {
  const lp = profileId(p.lineProfileId, 'Line profile ID');
  const sp = profileId(p.srvProfileId, 'Service profile ID');
  const gem = int(p.gemport, 'GEM port', 0, 1023);
  const v = vlanId(p.vlan);
  const dba = int(p.dbaProfileId, 'DBA profile ID', 0, 512);
  const tc = int(p.tcontId, 'T-CONT', 0, 31);
  const ln = safeDescription(p.lineProfileName);
  const sn = safeDescription(p.srvProfileName);
  return [
    { note: `Line profile ${lp}`, cmd: `ont-lineprofile gpon profile-id ${lp}${ln ? ` profile-name ${ln}` : ''}` },
    { note: `T-CONT ${tc} with DBA profile ${dba}`, cmd: `tcont ${tc} dba-profile-id ${dba}` },
    { note: `GEM port ${gem} on T-CONT ${tc}`, cmd: `gem add ${gem} eth tcont ${tc}` },
    { note: `GEM ${gem} carries VLAN ${v}`, cmd: `gem mapping ${gem} 0 vlan ${v}` },
    { note: 'Save the line profile', cmd: 'commit' },
    { note: 'Back to config mode', cmd: 'quit' },
    { note: `Service profile ${sp}`, cmd: `ont-srvprofile gpon profile-id ${sp}${sn ? ` profile-name ${sn}` : ''}` },
    { note: 'Detect the ONT ports by itself', cmd: 'ont-port pots adaptive eth adaptive' },
    { note: `VLAN ${v} on LAN port 1`, cmd: `port vlan eth 1 ${v}` },
    { note: 'Save the service profile', cmd: 'commit' },
    { note: 'Back to config mode', cmd: 'quit' },
  ];
}
