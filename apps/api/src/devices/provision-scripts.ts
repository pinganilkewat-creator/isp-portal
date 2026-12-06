import type { DeviceProfile } from '@prisma/client';
import type { TemplateParam } from '@isp/shared';

export const REFRESH_PROVISION = 'isp-portal-refresh';
export const templateName = (name: string) => `isp-portal-tpl-${name.replace(/[^\w-]/g, '-').toLowerCase()}`;

/** Paths a profile needs kept fresh in GenieACS. The hosts table is fetched on demand instead. */
export function profilePaths(p: DeviceProfile): string[] {
  return [
    p.rxPowerPath,
    p.txPowerPath,
    p.wifi24SsidPath,
    p.wifi5SsidPath,
    p.pppUsernamePath,
    p.wanIpPath,
    p.wanVlanPath,
    p.uptimePath,
    p.temperaturePath,
    p.dataModel === 'TR098' ? 'InternetGatewayDevice.DeviceInfo.SoftwareVersion' : 'Device.DeviceInfo.SoftwareVersion',
    // TR-181 stacks PPP on a VLAN termination; LowerLayers says which one, so the VLAN can be found.
    p.dataModel === 'TR181' && p.wanVlanPath ? 'Device.PPP.Interface.*.LowerLayers' : null,
    // Every WAN connection in full (name, enable, type, service list, NAT, DNS…), including the TR-069 one: the
    // WAN card shows them, and the TR-069 lock recognises the management connection by its name and services.
    ...(p.dataModel === 'TR181'
      ? ['Device.PPP.Interface.*.*']
      : ['InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.*', 'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.*']),
    // Wi-Fi state the Wi-Fi card shows next to the name: on/off, channel, security, broadcast, clients.
    ...(p.dataModel === 'TR181'
      ? ['Device.WiFi.SSID.*.Enable', 'Device.WiFi.SSID.*.LowerLayers', 'Device.WiFi.Radio.*.Channel', 'Device.WiFi.Radio.*.AutoChannelEnable', 'Device.WiFi.AccessPoint.*.SSIDReference', 'Device.WiFi.AccessPoint.*.Security.ModeEnabled', 'Device.WiFi.AccessPoint.*.SSIDAdvertisementEnabled', 'Device.WiFi.AccessPoint.*.AssociatedDeviceNumberOfEntries']
      : ['Enable', 'Channel', 'AutoChannelEnable', 'BeaconType', 'SSIDAdvertisementEnabled', 'TotalAssociations'].map((k) => `InternetGatewayDevice.LANDevice.1.WLANConfiguration.*.${k}`)),
  ].filter((x): x is string => Boolean(x));
}

/**
 * GenieACS provision that, on every session, re-reads the matching profile's paths when GenieACS's copy is
 * more than an hour old. It picks the profile inside the script (by data model and manufacturer) so that
 * no ONT is asked for paths it doesn't have. Checked against GenieACS 1.2.16.
 */
export function refreshProvisionScript(profiles: DeviceProfile[]): string {
  const list = [...profiles]
    .sort((a, b) => b.priority - a.priority)
    .map((p) => ({ m: p.manufacturerPattern, pc: p.productClassPattern ?? '', tr181: p.dataModel === 'TR181', paths: profilePaths(p) }));
  return `// Managed by the ISP portal (Devices > Vendor profiles). Changes here are overwritten.
const profiles = ${JSON.stringify(list)};
const hourAgo = Date.now() - 3600 * 1000;
const man = String((declare("DeviceID.Manufacturer", {value: 1}).value || [""])[0]);
const pc = String((declare("DeviceID.ProductClass", {value: 1}).value || [""])[0]);
const igd = declare("InternetGatewayDevice.ManagementServer.ConnectionRequestURL", {}).size > 0;
function matches(pattern, value) { try { return new RegExp(pattern, "i").test(value); } catch (e) { return false; } }
for (const p of profiles) {
  if (p.tr181 === !igd && matches(p.m, man) && (!p.pc || matches(p.pc, pc))) {
    for (const path of p.paths) declare(path, {path: hourAgo, value: hourAgo});
    break;
  }
}
`;
}

/** Provision that sets a template's parameter values on matching ONTs. */
export function templateProvisionScript(t: { manufacturerPattern: string | null; productClassPattern: string | null; parameters: TemplateParam[] }): string {
  const values = t.parameters.map((p) => [p.path, coerce(p), p.type]);
  return `// Managed by the ISP portal (Devices > Provisioning). Changes here are overwritten.
const m = ${JSON.stringify(t.manufacturerPattern ?? '')};
const pcPattern = ${JSON.stringify(t.productClassPattern ?? '')};
const man = String((declare("DeviceID.Manufacturer", {value: 1}).value || [""])[0]);
const pc = String((declare("DeviceID.ProductClass", {value: 1}).value || [""])[0]);
function matches(pattern, value) { try { return !pattern || new RegExp(pattern, "i").test(value); } catch (e) { return false; } }
if (matches(m, man) && matches(pcPattern, pc)) {
  const now = Date.now();
  for (const [path, value, type] of ${JSON.stringify(values)}) declare(path, {value: now}, {value: [value, type]});
}
`;
}

function coerce(p: TemplateParam): string | number | boolean {
  if (p.type === 'xsd:boolean') return p.value === 'true' || p.value === '1';
  if (p.type === 'xsd:unsignedInt' || p.type === 'xsd:int') return Number(p.value);
  return p.value;
}
