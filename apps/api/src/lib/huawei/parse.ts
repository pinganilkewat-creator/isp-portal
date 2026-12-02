/** Parsers for Huawei OLT CLI output (MA5600T series and MA5800). Tolerant of spacing differences. */

export interface ParsedAutofind {
  frame: number;
  slot: number;
  port: number;
  sn: string;
  vendorId: string | null;
  version: string | null;
  softwareVersion: string | null;
  equipmentId: string | null;
  foundAt: string | null;
}

export interface ParsedOnt {
  frame: number;
  slot: number;
  port: number;
  ontId: number;
  sn: string;
  controlFlag: string;
  runState: string;
  configState: string;
  matchState: string;
  description: string | null;
}

export interface ParsedServicePort {
  index: number;
  vlan: number;
  frame: number;
  slot: number;
  port: number;
  ontId: number;
  gemport: number;
  flowType: string;
  flowPara: string;
  state: string;
}

const FSP = /(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)/;

/** "Key : value" blocks separated by dashed lines. */
function kvBlocks(text: string): Record<string, string>[] {
  const blocks: Record<string, string>[] = [];
  let cur: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*-{10,}\s*$/.test(line)) {
      if (Object.keys(cur).length) blocks.push(cur);
      cur = {};
      continue;
    }
    const m = /^\s*([A-Za-z][A-Za-z0-9 /()-]*?)\s*:\s?(.*)$/.exec(line);
    if (m) cur[m[1].trim().toLowerCase()] = m[2].trim();
  }
  if (Object.keys(cur).length) blocks.push(cur);
  return blocks;
}

const sn16 = (s: string | undefined) => /([0-9A-F]{16})/i.exec(s ?? '')?.[1]?.toUpperCase() ?? null;

/** display ont autofind all */
export function parseAutofind(text: string): ParsedAutofind[] {
  const out: ParsedAutofind[] = [];
  for (const b of kvBlocks(text)) {
    const f = FSP.exec(b['f/s/p'] ?? '');
    const sn = sn16(b['ont sn']);
    if (!f || !sn) continue;
    out.push({
      frame: Number(f[1]),
      slot: Number(f[2]),
      port: Number(f[3]),
      sn,
      vendorId: b['vendorid'] || null,
      version: b['ont version'] || null,
      softwareVersion: b['ont softwareversion'] || null,
      equipmentId: b['ont equipmentid'] || null,
      foundAt: b['ont autofind time'] || null,
    });
  }
  return out;
}

/** display ont info <frame> all  (or "display ont info <port> all" inside "interface gpon") */
export function parseOntList(text: string): ParsedOnt[] {
  const onts = new Map<string, ParsedOnt>();
  let inDesc = false;
  for (const line of text.split(/\r?\n/)) {
    if (/ONT-ID\s+Description/i.test(line)) { inDesc = true; continue; }
    if (/^\s*F\/S\/P\s+ONT\b/i.test(line) && !/Description/i.test(line)) { inDesc = false; continue; }
    const m = /^\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const key = `${m[1]}/${m[2]}/${m[3]}:${m[4]}`;
    if (inDesc) {
      const o = onts.get(key);
      if (o) o.description = m[5].trim() || null;
      continue;
    }
    const r = /^([0-9A-F]{16})\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/i.exec(m[5].trim());
    if (!r) continue;
    onts.set(key, { frame: Number(m[1]), slot: Number(m[2]), port: Number(m[3]), ontId: Number(m[4]), sn: r[1].toUpperCase(), controlFlag: r[2], runState: r[3], configState: r[4], matchState: r[5], description: null });
  }
  return [...onts.values()];
}

/** display ont info by-sn <SN>  → location and state, or null when the OLT doesn't know it */
export function parseOntBySn(text: string): (ParsedOnt & { lastUpTime: string | null; lastDownCause: string | null }) | null {
  const b = kvBlocks(text).find((x) => x['f/s/p'] && x['ont-id'] !== undefined);
  if (!b) return null;
  const f = FSP.exec(b['f/s/p']);
  if (!f) return null;
  return {
    frame: Number(f[1]),
    slot: Number(f[2]),
    port: Number(f[3]),
    ontId: Number(b['ont-id']),
    sn: sn16(b['sn']) ?? '',
    controlFlag: b['control flag'] ?? '',
    runState: b['run state'] ?? '',
    configState: b['config state'] ?? '',
    matchState: b['match state'] ?? '',
    description: b['description'] || null,
    lastUpTime: b['last up time'] || null,
    lastDownCause: b['last down cause'] || null,
  };
}

/** display service-port ... */
export function parseServicePorts(text: string): ParsedServicePort[] {
  const out: ParsedServicePort[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(x?gpon|epon|xg-?pon\S*)\s+(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/i.exec(line);
    if (!m) continue;
    out.push({ index: Number(m[1]), vlan: Number(m[2]), frame: Number(m[5]), slot: Number(m[6]), port: Number(m[7]), ontId: Number(m[8]), gemport: Number(m[9]), flowType: m[10], flowPara: m[11], state: m[14] });
  }
  return out;
}

/** "ont add" result: the ONT ID the OLT used. */
export function parseOntAdd(text: string): { ontId: number | null; failure: string | null } {
  const id = /ONTID\s*:\s*(\d+)/i.exec(text);
  const fail = /Failure:\s*(.+)/i.exec(text);
  return { ontId: id ? Number(id[1]) : null, failure: fail ? fail[1].trim() : null };
}

/** display vlan all → VLAN IDs */
export function parseVlans(text: string): { vlan: number; type: string }[] {
  const out: { vlan: number; type: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d{1,4})\s+(smart|mux|standard|super)\b/i.exec(line);
    if (m) out.push({ vlan: Number(m[1]), type: m[2].toLowerCase() });
  }
  return out;
}

/** display version → "MA5683T V800R018C10" */
export function parseVersion(text: string): string | null {
  const prod = /PRODUCT\s*:?\s*(\S+)/i.exec(text)?.[1];
  const ver = /VERSION\s*:\s*(\S+)/i.exec(text)?.[1];
  return prod || ver ? [prod, ver].filter(Boolean).join(' ') : null;
}

/** Text Huawei prints when a command did not work. */
export function failureOf(text: string): string | null {
  const m = /(Failure:.*|% ?Unknown command.*|% ?Parameter error.*|% ?Incomplete command.*|% ?Too many parameters.*|Error:.*|% ?Ambiguous command.*)/i.exec(text);
  return m ? m[1].trim().slice(0, 300) : null;
}
