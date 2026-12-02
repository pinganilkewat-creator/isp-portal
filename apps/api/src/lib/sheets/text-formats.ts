/** CSV reading/writing and MikroTik "/ppp secret" export parsing. */

/** Values that start like a formula get a leading apostrophe in CSV, so Excel shows them instead of running them. */
const FORMULA_START = /^[=+\-@\t\r]/;

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (typeof v === 'string' && FORMULA_START.test(s) && !/^\+?\d[\d\s-]*$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // BOM so Excel opens UTF-8 (Nepali names) correctly
  return '\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Undoes the apostrophe `toCsv` adds before formula-like values. */
export const unprotectCell = (s: string) => (s.length > 1 && s[0] === "'" && FORMULA_START.test(s[1]) ? s.slice(1) : s);

/** RFC 4180 CSV with "," ";" or tab, detected from the first line. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\ufeff/, '');
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => unprotectCell(c.trim())));
}

/** Splits `key=value key="quoted value"` pairs from a RouterOS command line. */
function routerosPairs(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-z0-9-]+)=("(?:[^"\\]|\\.)*"|\S*)/gi;
  for (const m of line.matchAll(re)) {
    let v = m[2];
    if (v.startsWith('"')) {
      // RouterOS escapes: \" \\ \$ \? \_ (space) and \XX hex bytes for non-ASCII (UTF-8) text.
      const bytes: number[] = [];
      const body = v.slice(1, -1);
      for (let i = 0; i < body.length; i++) {
        if (body[i] === '\\' && /^[0-9A-F]{2}$/i.test(body.slice(i + 1, i + 3))) { bytes.push(parseInt(body.slice(i + 1, i + 3), 16)); i += 2; }
        else if (body[i] === '\\' && i + 1 < body.length) { i++; bytes.push(...Buffer.from(body[i] === '_' ? ' ' : body[i], 'utf8')); }
        else bytes.push(...Buffer.from(body[i], 'utf8'));
      }
      v = Buffer.from(bytes).toString('utf8');
    }
    out[m[1].toLowerCase()] = v;
  }
  return out;
}

/** True when the text looks like a RouterOS export with PPP secrets. */
export const looksLikeMikrotik = (text: string) => /\/ppp\s+secret/i.test(text) || /^\s*add\s+[^\n]*\bname=[^\n]*\bpassword=/im.test(text);

/**
 * Turns a RouterOS export (`/ppp secret export`, or a whole `/export`) into rows with MikroTik column names,
 * which the importer already understands (Name = login, Comment = customer name, Profile = package).
 */
export function parseMikrotikSecrets(text: string): string[][] {
  const lines = text.replace(/\\\r?\n\s*/g, '').split(/\r?\n/);
  const header = ['Name', 'Password', 'Profile', 'Comment', 'Remote address', 'Caller ID', 'Status'];
  const rows: string[][] = [header];
  let section = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = /^(\/[a-z0-9 /-]+?)(?:\s+(add|set)\b(.*))?$/i.exec(line);
    let body: string | null = null;
    if (sec && line.startsWith('/')) {
      section = sec[1].trim().toLowerCase().replace(/\s+/g, ' ');
      if (sec[2]?.toLowerCase() === 'add') body = sec[3] ?? '';
    } else if (/^add\b/i.test(line)) body = line.slice(3);
    if (body === null || section !== '/ppp secret') continue;
    const p = routerosPairs(body);
    if (!p.name) continue;
    rows.push([p.name, p.password ?? '', p.profile ?? '', p.comment ?? '', p['remote-address'] ?? '', p['caller-id'] ?? '', p.disabled === 'yes' ? 'Suspended' : 'Active']);
  }
  return rows;
}

/** RouterOS commands that recreate the given PPP secrets on a MikroTik. */
export function toMikrotikScript(rows: { name: string; password: string | null; profile: string; comment: string; remoteAddress?: string | null; callerId?: string | null; disabled: boolean }[]): string {
  const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\?/g, '\\?')}"`;
  const lines = [`# PPPoE users exported from the ISP portal on ${new Date().toISOString().slice(0, 10)}`, '/ppp secret'];
  for (const r of rows) {
    const parts = [`add name=${q(r.name)}`, `password=${q(r.password ?? '')}`, `profile=${q(r.profile || 'default')}`, 'service=pppoe'];
    if (r.remoteAddress) parts.push(`remote-address=${r.remoteAddress}`);
    if (r.callerId) parts.push(`caller-id=${q(r.callerId)}`);
    if (r.comment) parts.push(`comment=${q(r.comment)}`);
    if (r.disabled) parts.push('disabled=yes');
    lines.push(parts.join(' '));
  }
  return lines.join('\n') + '\n';
}
