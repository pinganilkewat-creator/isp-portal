/**
 * TEST ONLY: a simulated Huawei GPON OLT reached over SSH, for automated tests and local trials.
 * Behaves like the MA5600T/MA5800 command line for the commands the portal uses: modes and prompts,
 * the "---- More ----" pager, "{ <cr>|... }:" parameter prompts, (y/n) confirmations, and the failure texts.
 * Never used by the running portal.
 */
import { connect as netConnect } from 'node:net';
import { Server, utils, type Connection } from 'ssh2';

interface Ont { frame: number; slot: number; port: number; ontId: number; sn: string; desc: string; run: 'online' | 'offline'; lineProfile: number; srvProfile: number; nativeVlan: number | null }
interface Sp { index: number; vlan: number; frame: number; slot: number; port: number; ontId: number; gemport: number; userVlan: string; transform: string }

export interface SimState {
  hostname: string;
  vlans: Map<number, string>;
  lineProfiles: Map<number, string>;
  srvProfiles: Map<number, string>;
  onts: Ont[];
  autofind: { frame: number; slot: number; port: number; sn: string; equipment: string }[];
  servicePorts: Sp[];
  nextSpIndex: number;
  /** Every command received, for assertions */
  log: string[];
}

export function defaultState(): SimState {
  return {
    hostname: 'MA5683T',
    vlans: new Map([[1, 'standard'], [100, 'smart'], [200, 'smart']]),
    lineProfiles: new Map([[10, 'FTTH']]),
    srvProfiles: new Map([[10, 'HG8245']]),
    onts: [{ frame: 0, slot: 1, port: 0, ontId: 0, sn: '48575443A1B2C3D4', desc: 'existing.customer', run: 'online', lineProfile: 10, srvProfile: 10, nativeVlan: null }],
    autofind: [
      { frame: 0, slot: 1, port: 3, sn: '485754432D33EFA4', equipment: 'HG8245H5' },
      { frame: 0, slot: 1, port: 3, sn: '48575443B5A1AEB3', equipment: 'EG8145V5' },
    ],
    servicePorts: [{ index: 7, vlan: 100, frame: 0, slot: 1, port: 0, ontId: 0, gemport: 1, userVlan: '100', transform: 'translate' }],
    nextSpIndex: 8,
    log: [],
  };
}

const hexLabel = (sn: string) => `${Buffer.from(sn.slice(0, 8), 'hex').toString('ascii')}-${sn.slice(8)}`;
const DASH = '  ' + '-'.repeat(77);

export async function startSimulator(opts: { port?: number; username?: string; password?: string; state?: SimState; linesPerPage?: number; allowForwarding?: boolean } = {}) {
  const state = opts.state ?? defaultState();
  const user = opts.username ?? 'admin';
  const pass = opts.password ?? 'admin123';
  const pageLines = opts.linesPerPage ?? 20;
  const key = utils.generateKeyPairSync('ed25519');
  const server = new Server({ hostKeys: [key.private] }, (client: Connection) => {
    // Clients that reject our host key or disconnect early are expected in tests.
    client.on('error', () => undefined);
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === user && ctx.password === pass) ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => {
      // Acts like a MikroTik with "/ip ssh set forwarding-enabled=both": forwards to another host:port.
      client.on('tcpip', (accept, reject, info) => {
        if (!opts.allowForwarding) return reject?.();
        const sock = netConnect(info.destPort, info.destIP, () => {
          const ch = accept();
          sock.pipe(ch).pipe(sock);
        });
        sock.on('error', () => reject?.());
      });
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (a) => a?.());
        session.on('shell', (acceptShell) => {
          const sh = acceptShell();
          let mode: 'user' | 'enable' | 'config' | 'if' | 'lp' | 'sp' = 'user';
          let ifBoard = { frame: 0, slot: 0 };
          let profileId = 0;
          let line = '';
          let pending: { lines: string[]; at: number } | null = null;
          let waiting: ((answer: string) => void) | null = null;
          const prompt = () => {
            const h = state.hostname;
            const p = { user: `${h}>`, enable: `${h}#`, config: `${h}(config)#`, if: `${h}(config-if-gpon-${ifBoard.frame}/${ifBoard.slot})#`, lp: `${h}(config-gpon-lineprofile-${profileId})#`, sp: `${h}(config-gpon-srvprofile-${profileId})#` }[mode];
            sh.write(`\r\n${p}`);
          };
          // Writes output, pausing on "---- More ----" every page.
          const out = (text: string) => {
            const lines = text.split('\n');
            if (lines.length <= pageLines) { sh.write(`\r\n${lines.join('\r\n')}`); prompt(); return; }
            pending = { lines, at: 0 };
            page();
          };
          const page = () => {
            if (!pending) return;
            const chunk = pending.lines.slice(pending.at, pending.at + pageLines);
            pending.at += pageLines;
            sh.write(`\r\n${chunk.join('\r\n')}`);
            if (pending.at < pending.lines.length) sh.write("\r\n  ---- More ( Press 'Q' to break ) ----");
            else { pending = null; prompt(); }
          };
          const ask = (question: string, then: (answer: string) => void) => { sh.write(`\r\n${question}`); waiting = then; };
          const handle = (cmdLine: string) => {
            const cmd = cmdLine.trim().replace(/\s+/g, ' ');
            if (!cmd) return prompt();
            state.log.push(cmd);
            const words = cmd.split(' ');
            const fail = (t: string) => out(`  Failure: ${t}`);
            if (cmd === 'enable') { mode = 'enable'; return prompt(); }
            if (cmd === 'config') { mode = 'config'; return prompt(); }
            if (cmd === 'undo smart' || cmd.startsWith('scroll')) return prompt();
            if (cmd === 'quit') { mode = mode === 'if' || mode === 'lp' || mode === 'sp' ? 'config' : mode === 'config' ? 'enable' : 'user'; return prompt(); }
            if (cmd === 'display version') return out(`  VERSION : MA5600V800R018C10\n  PATCH   : SPC100\n  PRODUCT : ${state.hostname}`);
            if (cmd === 'display ont autofind all') {
              return ask('{ <cr>||<K> }:', () => {
                const blocks = state.autofind.map((a, i) => [DASH, `   Number              : ${i + 1}`, `   F/S/P               : ${a.frame}/${a.slot}/${a.port}`, `   Ont SN              : ${a.sn} (${hexLabel(a.sn)})`, '   Password            : 0x00000000000000000000', '   VendorID            : HWTC', '   Ont Version         : 159D.A', '   Ont SoftwareVersion : V5R019C10S125', `   Ont EquipmentID     : ${a.equipment}`, '   Ont autofind time   : 2026-11-30 13:20:11+05:45'].join('\n'));
                out(state.autofind.length ? `${blocks.join('\n')}\n${DASH}\n   The number of GPON autofind ONT is ${state.autofind.length}` : '  Failure: The automatically found ONTs do not exist');
              });
            }
            let m: RegExpExecArray | null;
            if ((m = /^display ont info (\d+) all$/.exec(cmd)) && mode !== 'if') {
              const onts = state.onts.filter((o) => o.frame === Number(m![1]));
              if (!onts.length) return fail('There is no ONT available');
              const rows = onts.map((o) => `  ${o.frame}/ ${o.slot}/${o.port}    ${String(o.ontId).padStart(2)}  ${o.sn}  active      ${o.run.padEnd(8)} ${o.run === 'online' ? 'normal ' : 'initial'}  ${o.run === 'online' ? 'match  ' : 'initial'}  no`);
              const desc = onts.map((o) => `  ${o.frame}/ ${o.slot}/${o.port}    ${String(o.ontId).padStart(4)}   ${o.desc}`);
              return out([DASH, '  F/S/P   ONT         SN         Control     Run      Config   Match    Protect', '          ID                     flag        state    state    state    side', DASH, ...rows, DASH, '  F/S/P   ONT-ID   Description', DASH, ...desc, DASH, `  In port 0/ 1/x , the total of ONTs are: ${onts.length}, online: ${onts.filter((o) => o.run === 'online').length}`].join('\n'));
            }
            if ((m = /^display ont info by-sn ([0-9A-F]{16})$/i.exec(cmd))) {
              const o = state.onts.find((x) => x.sn === m![1].toUpperCase());
              if (!o) return fail('The ONT does not exist');
              return out([DASH, `  F/S/P                   : ${o.frame}/${o.slot}/${o.port}`, `  ONT-ID                  : ${o.ontId}`, '  Control flag            : active', `  Run state               : ${o.run}`, '  Config state            : normal', '  Match state             : match', `  SN                      : ${o.sn} (${hexLabel(o.sn)})`, `  Description             : ${o.desc}`, '  Last up time            : 2026-11-30 10:00:00+05:45', DASH].join('\n'));
            }
            if ((m = /^interface gpon (\d+)\/(\d+)$/.exec(cmd)) && mode === 'config') { ifBoard = { frame: Number(m[1]), slot: Number(m[2]) }; mode = 'if'; return prompt(); }
            if ((m = /^ont add (\d+)(?: (\d+))? sn-auth ([0-9A-F]{16}) omci ont-lineprofile-id (\d+) ont-srvprofile-id (\d+)(?: desc (\S+))?$/i.exec(cmd)) && mode === 'if') {
              const [port, id, sn, lp, sp, desc] = [Number(m[1]), m[2] === undefined ? null : Number(m[2]), m[3].toUpperCase(), Number(m[4]), Number(m[5]), m[6] ?? ''];
              if (state.onts.some((o) => o.sn === sn)) return fail('SN already exists');
              if (!state.lineProfiles.has(lp)) return fail('The line profile does not exist');
              if (!state.srvProfiles.has(sp)) return fail('The service profile does not exist');
              const used = state.onts.filter((o) => o.frame === ifBoard.frame && o.slot === ifBoard.slot && o.port === port).map((o) => o.ontId);
              const ontId = id ?? [...Array(128).keys()].find((i) => !used.includes(i))!;
              if (used.includes(ontId)) return fail('The ONT ID has already existed');
              state.onts.push({ frame: ifBoard.frame, slot: ifBoard.slot, port, ontId, sn, desc, run: 'online', lineProfile: lp, srvProfile: sp, nativeVlan: null });
              state.autofind = state.autofind.filter((a) => a.sn !== sn);
              return out(`  Number of ONTs that can be added: 1, success: 1\n  PortID :${port}, ONTID :${ontId}`);
            }
            if ((m = /^ont port native-vlan (\d+) (\d+) eth 1 vlan (\d+) priority 0$/.exec(cmd)) && mode === 'if') {
              const o = state.onts.find((x) => x.frame === ifBoard.frame && x.slot === ifBoard.slot && x.port === Number(m![1]) && x.ontId === Number(m![2]));
              if (!o) return fail('The ONT does not exist');
              if (!state.vlans.has(Number(m[3]))) return fail('The VLAN does not exist');
              o.nativeVlan = Number(m[3]);
              return prompt();
            }
            if ((m = /^ont delete (\d+) (\d+)$/.exec(cmd)) && mode === 'if') {
              const o = state.onts.find((x) => x.frame === ifBoard.frame && x.slot === ifBoard.slot && x.port === Number(m![1]) && x.ontId === Number(m![2]));
              if (!o) return fail('The ONT does not exist');
              if (state.servicePorts.some((p) => p.frame === o.frame && p.slot === o.slot && p.port === o.port && p.ontId === o.ontId)) return fail('This configured object has some service virtual ports');
              return ask('  Are you sure to release the ONT? (y/n)[n]:', (a) => {
                if (a.trim().toLowerCase() !== 'y') return prompt();
                state.onts = state.onts.filter((x) => x !== o);
                out('  Number of ONTs that can be deleted: 1, success: 1');
              });
            }
            if ((m = /^service-port vlan (\d+) gpon (\d+)\/(\d+)\/(\d+) ont (\d+)(?: gemport (\d+))? multi-service user-vlan (\d+|untagged) tag-transform (translate|transparent|default)$/.exec(cmd)) && mode === 'config') {
              const [vlan, f, s, p, ont, gem] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), m[6] === undefined ? 1 : Number(m[6])];
              if (!state.vlans.has(vlan)) return fail('The VLAN does not exist');
              if (!state.onts.some((o) => o.frame === f && o.slot === s && o.port === p && o.ontId === ont)) return fail('The ONT does not exist');
              if (state.servicePorts.some((x) => x.vlan === vlan && x.frame === f && x.slot === s && x.port === p && x.ontId === ont)) return fail('The service virtual port has existed already');
              state.servicePorts.push({ index: state.nextSpIndex++, vlan, frame: f, slot: s, port: p, ontId: ont, gemport: gem, userVlan: m[7], transform: m[8] });
              return prompt();
            }
            if ((m = /^display service-port (?:port (\d+)\/(\d+)\/(\d+) ont (\d+)|all|vlan (\d+))$/.exec(cmd))) {
              const list = state.servicePorts.filter((x) => (m![1] !== undefined ? x.frame === Number(m![1]) && x.slot === Number(m![2]) && x.port === Number(m![3]) && x.ontId === Number(m![4]) : m![5] !== undefined ? x.vlan === Number(m![5]) : true));
              if (!list.length) return fail('No service virtual port can be operated');
              return out(['  Switch-Oriented Flow List', DASH, '   INDEX VLAN VLAN     PORT F/ S/ P VPI  VCI   FLOW  FLOW       RX   TX   STATE', '         ID   ATTR     TYPE                    TYPE  PARA', DASH, ...list.map((x) => `   ${String(x.index).padStart(5)} ${String(x.vlan).padStart(4)} common   gpon ${x.frame}/${x.slot} /${x.port}  ${String(x.ontId).padEnd(4)} ${String(x.gemport).padEnd(5)} vlan  ${x.userVlan.padEnd(10)} -    -    up`), DASH, `   Total : ${list.length}  (Up/Down :    ${list.length}/0)`].join('\n'));
            }
            if ((m = /^undo service-port (\d+)$/.exec(cmd)) && mode === 'config') {
              const sp = state.servicePorts.find((x) => x.index === Number(m![1]));
              if (!sp) return fail('The service virtual port does not exist');
              return ask('  Are you sure to delete the service virtual port? (y/n)[n]:', (a) => {
                if (a.trim().toLowerCase() === 'y') state.servicePorts = state.servicePorts.filter((x) => x !== sp);
                prompt();
              });
            }
            if ((m = /^vlan (\d+) (smart|mux|standard)$/.exec(cmd)) && mode === 'config') {
              if (state.vlans.has(Number(m[1]))) return fail('The VLAN already exists');
              state.vlans.set(Number(m[1]), m[2]);
              return prompt();
            }
            if (/^port vlan \d+ \d+\/\d+ \d+$/.test(cmd) && mode === 'config') return prompt();
            if (cmd === 'display vlan all') return out([DASH, '  VLAN  Type         Attribute  STND-Port NUM  SERV-Port NUM  VLAN-Con NUM', DASH, ...[...state.vlans].map(([v, t]) => `  ${String(v).padStart(4)}  ${t.padEnd(12)} common     1              ${state.servicePorts.filter((x) => x.vlan === v).length}              -`), DASH, `  Total: ${state.vlans.size}`].join('\n'));
            if ((m = /^ont-lineprofile gpon profile-id (\d+)(?: profile-name (\S+))?$/.exec(cmd)) && mode === 'config') { profileId = Number(m[1]); state.lineProfiles.set(profileId, m[2] ?? `line-profile_${profileId}`); mode = 'lp'; return prompt(); }
            if ((m = /^ont-srvprofile gpon profile-id (\d+)(?: profile-name (\S+))?$/.exec(cmd)) && mode === 'config') { profileId = Number(m[1]); state.srvProfiles.set(profileId, m[2] ?? `srv-profile_${profileId}`); mode = 'sp'; return prompt(); }
            if (mode === 'lp' && /^(tcont \d+ dba-profile-id \d+|gem add \d+ eth tcont \d+|gem mapping \d+ 0 vlan \d+|commit)$/.test(cmd)) return prompt();
            if (mode === 'sp' && /^(ont-port pots adaptive eth adaptive|port vlan eth 1 \d+|commit)$/.test(cmd)) return prompt();
            void words;
            out("                         ^\n  % Unknown command, the error locates at '^'");
          };
          sh.on('data', (d: Buffer) => {
            const s = d.toString('latin1');
            if (pending) { if (s === 'q' || s === 'Q') pending = null; page(); if (!pending) return; return; }
            for (const ch of s) {
              if (ch === '\r') continue;
              if (ch === '\n') {
                const l = line;
                line = '';
                if (waiting) { const w = waiting; waiting = null; w(l); } else handle(l);
              } else {
                line += ch;
                sh.write(ch); // echo like the real CLI
              }
            }
          });
          sh.write(`\r\n  >>User name:${user}\r\n  >>User password:\r\n\r\n  Huawei Integrated Access Software (${state.hostname}).\r\n  Copyright(C) Huawei Technologies Co., Ltd. 2002-2019. All rights reserved.\r\n`);
          prompt();
        });
      });
    });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const hostKey = utils.parseKey(key.public);
  const pub = Array.isArray(hostKey) ? hostKey[0] : hostKey;
  if (pub instanceof Error) throw pub;
  const { createHash } = await import('node:crypto');
  const fp = `SHA256:${createHash('sha256').update(pub.getPublicSSH()).digest('base64').replace(/=+$/, '')}`;
  return { port, state, fingerprint: fp, username: user, password: pass, close: () => new Promise<void>((r) => server.close(() => r())) };
}
