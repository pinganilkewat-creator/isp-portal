import {
  formatDuration,
  RX_UNIT_LABELS,
  validateAcsTag,
  validatePppPassword,
  validatePppUsername,
  validateDnsList,
  validateVlan,
  WAN_CONNECTION_TYPES,
  WAN_SERVICES,
  WIFI_SECURITY_LABELS,
  type WebLoginAccount,
  type WifiClient,
  type ConnectedClient,
  type CustomerListItem,
  type DeviceDetail,
  type DeviceTaskDto,
  type DiagnosticKind,
  type DiagnosticResult,
  type OpticalPoint,
  type Paginated,
  type WifiBandState,
  type WifiSecurity,
} from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, OpticalChart, OpticalReading, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Power, RefreshCw, RotateCcw, X, Lock } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { Badge, Checkbox, KeyValue, OnlineDot, useStaff } from '../../components/ui';
import { ago, useThresholds } from './DevicesPage';
import { MoveToPortal, PortalStatus } from './MoveToPortal';

const TASK_TONE = { DONE: 'green', QUEUED: 'amber', FAULT: 'red', FAILED: 'red' } as const;
const TASK_LABEL: Record<string, string> = {
  reboot: 'Reboot',
  factoryReset: 'Factory reset',
  refresh: 'Summon / refresh',
  refreshHosts: 'Read connected devices',
  setParameter: 'Set parameter',
  getParameter: 'Get parameter',
  download: 'Firmware download',
  wifi: 'Wi-Fi change',
  wan: 'WAN / PPPoE change',
};

function TaskResult({ t }: { t: DeviceTaskDto | undefined }) {
  if (!t) return null;
  const text = { DONE: 'Done: the ONT applied it.', QUEUED: t.message ?? 'Queued for the next contact.', FAULT: `The ONT refused it. ${t.message ?? ''}`, FAILED: t.message ?? 'Could not reach GenieACS.' }[t.status];
  return <Alert tone={t.status === 'DONE' ? 'success' : t.status === 'QUEUED' ? 'info' : 'danger'}>{TASK_LABEL[t.type] ?? t.type}: {text}</Alert>;
}

function LinkCustomer({ d, onDone }: { d: DeviceDetail; onDone(): void }) {
  const { api } = useStaff();
  const [q, setQ] = useState('');
  const results = useQuery({ queryKey: ['customer-search', q], queryFn: () => api.get<Paginated<CustomerListItem>>('/customers', { q, pageSize: 6 }), enabled: q.trim().length >= 2 });
  const link = useMutation({ mutationFn: (customerId: string | null) => api.post(`/devices/${d.id}/link`, { customerId }), onSuccess: onDone });
  return (
    <div className="space-y-2">
      {link.error && <Alert>{errorMessage(link.error)}</Alert>}
      {d.customerId ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span>Linked to <Link to={`/customers/${d.customerId}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{d.customerName}</Link> ({d.customerCode})</span>
          <Button size="sm" variant="ghost" onClick={() => confirm('Unlink this ONT from the customer?') && link.mutate(null)}>Unlink</Button>
        </div>
      ) : (
        <>
          <Input aria-label="Find customer" placeholder="Find a customer to link…" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="text-sm">
            {results.data?.items.map((c) => (
              <li key={c.id} className="flex items-center justify-between py-1">
                <span>{c.fullName} <span className="text-xs text-slate-500">{c.code} · {c.pppoeUsername}</span></span>
                <Button size="sm" variant="secondary" onClick={() => link.mutate(c.id)}>Link</Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Both bands as the ONT last reported them, with name, password, security, channel and on/off. */
function Wifi({ d, onTask }: { d: DeviceDetail; onTask(t: DeviceTaskDto): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ['device-wifi', d.id], queryFn: () => api.get<WifiBandState[]>(`/devices/${d.id}/wifi`), retry: false });
  const [band, setBand] = useState<'2.4' | '5'>('2.4');
  const [f, setF] = useState({ ssid: '', password: '', security: '', channel: '', enabled: '', broadcast: '' });
  const cur = state.data?.find((b) => b.band === band);
  const tr181 = d.dataModel === 'TR181';
  const save = useMutation({
    mutationFn: () =>
      api.post<DeviceTaskDto>(`/devices/${d.id}/tasks`, {
        type: 'wifi',
        band,
        ...(f.ssid ? { ssid: f.ssid } : {}),
        ...(f.password ? { password: f.password } : {}),
        ...(f.security ? { security: f.security as WifiSecurity } : {}),
        ...(f.channel !== '' ? { channel: Number(f.channel) } : {}),
        ...(f.enabled ? { enabled: f.enabled === 'on' } : {}),
        ...(f.broadcast ? { broadcast: f.broadcast === 'visible' } : {}),
      }),
    onSuccess: (t) => {
      setF({ ssid: '', password: '', security: '', channel: '', enabled: '', broadcast: '' });
      onTask(t);
      void qc.invalidateQueries({ queryKey: ['device-wifi', d.id] });
    },
  });
  const changed = Object.values(f).some(Boolean);
  const channels = band === '2.4' ? Array.from({ length: 13 }, (_, i) => i + 1) : [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 149, 153, 157, 161, 165];
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (changed && (f.enabled !== 'off' || confirm('Switch this Wi-Fi radio off? Wireless devices will disconnect.'))) save.mutate(); }} className="space-y-3">
      <div className="flex gap-1" role="tablist">
        {(['2.4', '5'] as const).map((b) => (
          <button key={b} type="button" role="tab" aria-selected={band === b} onClick={() => setBand(b)} className={`rounded-lg px-3 py-1 text-sm ${band === b ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}>{b} GHz</button>
        ))}
      </div>
      {state.error && <Alert>{errorMessage(state.error)}</Alert>}
      {cur && !cur.available && <p className="text-sm text-slate-500">This ONT's profile has no {band} GHz Wi-Fi, or GenieACS has not read it yet.</p>}
      {cur?.available && (
        <KeyValue
          items={[
            ['Name (SSID)', <strong>{cur.ssid ?? '—'}</strong>],
            ['Radio', cur.enabled === null ? '—' : cur.enabled ? <Badge tone="green">On</Badge> : <Badge tone="red">Off</Badge>],
            ['Security', cur.security ? WIFI_SECURITY_LABELS[cur.security] : (cur.securityRaw ?? '—')],
            ['Channel', cur.autoChannel ? `Auto${cur.channel ? ` (now ${cur.channel})` : ''}` : (cur.channel ?? '—')],
            ['Network name', cur.broadcast === null ? '—' : cur.broadcast ? 'Visible' : <Badge tone="amber">Hidden</Badge>],
            ['Connected now', cur.associated ?? '—'],
            ['Read', cur.at ? ago(cur.at) : '—'],
          ]}
        />
      )}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="New name" htmlFor="wf-ssid"><Input id="wf-ssid" value={f.ssid} onChange={(e) => setF({ ...f, ssid: e.target.value })} placeholder="Keep" /></Field>
        <Field label="New password" htmlFor="wf-pw"><Input id="wf-pw" autoComplete="off" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="Keep" /></Field>
        <Field label="Security" htmlFor="wf-sec">
          <Select id="wf-sec" value={f.security} onChange={(e) => setF({ ...f, security: e.target.value })}>
            <option value="">Keep</option>
            {(Object.keys(WIFI_SECURITY_LABELS) as WifiSecurity[]).filter((k) => tr181 || (k !== 'wpa3' && k !== 'wpa2-wpa3')).map((k) => <option key={k} value={k}>{WIFI_SECURITY_LABELS[k]}</option>)}
          </Select>
        </Field>
        <Field label="Channel" htmlFor="wf-ch">
          <Select id="wf-ch" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>
            <option value="">Keep</option>
            <option value="0">Auto</option>
            {channels.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label="Radio" htmlFor="wf-en">
          <Select id="wf-en" value={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.value })}>
            <option value="">Keep</option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </Select>
        </Field>
        <Field label="Network name (SSID broadcast)" htmlFor="wf-bc">
          <Select id="wf-bc" value={f.broadcast} onChange={(e) => setF({ ...f, broadcast: e.target.value })}>
            <option value="">Keep</option>
            <option value="visible">Visible</option>
            <option value="hidden">Hidden</option>
          </Select>
        </Field>
      </div>
      <Button type="submit" size="sm" loading={save.isPending} disabled={!changed}>Apply to ONT</Button>
    </form>
  );
}

/** VLAN, PPPoE login and NAT of one WAN connection, sent to the ONT over TR-069. */
function Wan({ d, onTask }: { d: DeviceDetail; onTask(t: DeviceTaskDto): void }) {
  const { api } = useStaff();
  const conns = d.wanConnections;
  const [path, setPath] = useState(conns.find((c) => c.kind === 'ppp' && !c.management)?.path ?? conns.find((c) => !c.management)?.path ?? conns[0]?.path ?? '');
  const blank = { vlan: '', username: '', password: '', useCustomer: false, nat: '', enabled: '', connectionType: '', services: '', dns: '', name: '' };
  const [f, setF] = useState(blank);
  const [adding, setAdding] = useState(false);
  const qc = useQueryClient();
  const remove = useMutation({ mutationFn: () => api.post<{ removed: string }>(`/devices/${d.id}/wan/delete`, { path }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['device', d.id] }) });
  const [err, setErr] = useState<string | null>(null);
  const c = conns.find((x) => x.path === path);
  const save = useMutation({
    mutationFn: () =>
      api.post<DeviceTaskDto>(`/devices/${d.id}/tasks`, {
        type: 'wan',
        connection: path,
        ...(f.vlan ? { vlan: Number(f.vlan) } : {}),
        ...(f.nat ? { nat: f.nat === 'on' } : {}),
        ...(f.enabled ? { enabled: f.enabled === 'on' } : {}),
        ...(f.connectionType ? { connectionType: f.connectionType } : {}),
        ...(f.services ? { services: f.services } : {}),
        ...(f.dns ? { dns: f.dns === '-' ? '' : f.dns } : {}),
        ...(f.name ? { name: f.name } : {}),
        ...(f.useCustomer ? { useCustomerLogin: true } : { ...(f.username ? { username: f.username } : {}), ...(f.password ? { password: f.password } : {}) }),
      }),
    onSuccess: (t) => {
      setF(blank);
      onTask(t);
    },
  });
  if (!c)
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-500">GenieACS hasn't reported any WAN connections for this ONT yet. Summon it or wait for its next contact.</p>
        {d.dataModel !== 'TR181' && (adding ? <AddWan d={d} onDone={() => setAdding(false)} /> : <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>Add WAN connection</Button>)}
      </div>
    );
  const lk = Boolean(c.management);
  const lkLogin = lk && !c.managementSharesInternet;
  const changes = Boolean(f.vlan || f.useCustomer || f.username || f.password || f.nat || f.enabled || f.connectionType || f.services || f.dns || f.name);
  function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const problem = (f.vlan && validateVlan(Number(f.vlan))) || (f.dns && f.dns !== '-' && validateDnsList(f.dns)) || (!f.useCustomer && ((f.username && validatePppUsername(f.username)) || (f.password && validatePppPassword(f.password))));
    if (problem) return setErr(problem);
    if (!changes) return setErr('Enter a VLAN, username, password or NAT setting to change');
    const what = [f.enabled && `connection ${f.enabled}`, f.connectionType && `type ${f.connectionType}`, f.services && `services ${f.services}`, f.dns && (f.dns === '-' ? 'automatic DNS' : `DNS ${f.dns}`), f.name && `name ${f.name}`, f.vlan && `VLAN ${f.vlan}`, f.nat && `NAT ${f.nat}`, f.useCustomer ? "the customer's PPPoE login" : [f.username && `username ${f.username}`, f.password && 'a new password'].filter(Boolean).join(' and ')].filter(Boolean).join(', ');
    if (confirm(`Send ${what} to this ONT? Its internet connection will drop and reconnect, and a wrong value can leave the customer offline.`)) save.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      {conns.length > 1 && (
        <Field label="Connection" htmlFor="wan-conn">
          <Select id="wan-conn" value={path} onChange={(e) => setPath(e.target.value)}>
            {conns.map((w) => <option key={w.path} value={w.path}>{w.management ? '🔒 TR-069 · ' : ''}{w.name ? `${w.name} · ` : ''}{w.kind === 'ppp' ? `PPPoE ${w.username ?? ''}` : 'IP (DHCP/static)'}{w.vlan !== null ? ` · VLAN ${w.vlan}` : ''} · {w.ip ?? 'no IP'}</option>)}
          </Select>
        </Field>
      )}
      <KeyValue
        items={[
          ['Name', c.name ?? '—'],
          ['State', <>{c.enabled === false ? <Badge tone="red">Disabled</Badge> : c.enabled ? <Badge tone="green">Enabled</Badge> : '—'} {c.status && <span className="text-xs text-slate-500">{c.status}</span>}</>],
          ['Type / services', `${c.connectionType ?? '—'} · ${c.services ?? '—'}`],
          [c.kind === 'ppp' ? 'PPPoE user' : 'IP connection', <strong>{c.username ?? '—'}</strong>],
          ['VLAN / NAT', <>VLAN <strong>{c.vlan ?? (c.vlanPath ? 'not read yet' : 'unknown')}</strong> · NAT <strong>{c.nat === null ? '—' : c.nat ? 'on' : 'off'}</strong></>],
          ['IP / DNS', <span className="font-mono text-xs">{c.ip ?? 'no IP'} · {c.dns ?? 'automatic DNS'}</span>],
        ]}
      />
      <span className="block break-all font-mono text-xs text-slate-400">{c.path}</span>
      {c.management && (
        <Alert tone="info">
          <Lock size={14} className="mr-1 inline" aria-hidden />
          This is the ONT's TR-069 management connection ({c.management}). GenieACS reaches the ONT through it, so the
          portal won't change or remove it{c.managementSharesInternet ? ', except the PPPoE login it shares with internet' : ''}. Change it in the OLT's ONT profile.
        </Alert>
      )}
      {(err || save.error) && <Alert>{err ?? errorMessage(save.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="New VLAN ID" htmlFor="wan-vlan" hint={c.vlanPath ? undefined : 'No VLAN path in the vendor profile'}>
          <Input id="wan-vlan" type="number" min="1" max="4094" disabled={!c.vlanPath || lk} value={f.vlan} onChange={(e) => setF({ ...f, vlan: e.target.value })} placeholder="Keep" />
        </Field>
        <Field label="Connection" htmlFor="wan-en">
          <Select id="wan-en" disabled={lk} value={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.value })}>
            <option value="">Keep</option>
            <option value="on">Enabled</option>
            <option value="off">Disabled</option>
          </Select>
        </Field>
        <Field label="Connection type" htmlFor="wan-type">
          <Select id="wan-type" disabled={lk} value={f.connectionType} onChange={(e) => setF({ ...f, connectionType: e.target.value })}>
            <option value="">Keep</option>
            {WAN_CONNECTION_TYPES[c.kind].map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
        </Field>
        <Field label="Services" htmlFor="wan-svc" hint={c.servicesPath ? undefined : 'Not on this ONT'}>
          <Select id="wan-svc" value={f.services} disabled={!c.servicesPath || lk} onChange={(e) => setF({ ...f, services: e.target.value })}>
            <option value="">Keep</option>
            {WAN_SERVICES.map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
        </Field>
        <Field label="DNS servers" htmlFor="wan-dns" hint="Comma separated; - for automatic">
          <Input id="wan-dns" disabled={lk} value={f.dns} onChange={(e) => setF({ ...f, dns: e.target.value.replace(/\s/g, '') })} placeholder="Keep" />
        </Field>
        <Field label="Name" htmlFor="wan-name"><Input id="wan-name" disabled={lk} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.trim() })} placeholder="Keep" /></Field>
        <Field label="NAT" htmlFor="wan-nat" hint={d.dataModel === 'TR181' ? 'TR-181: use the parameter tree' : undefined}>
          <Select id="wan-nat" value={f.nat} disabled={d.dataModel === 'TR181' || lk} onChange={(e) => setF({ ...f, nat: e.target.value })}>
            <option value="">Keep</option>
            <option value="on">On</option>
            <option value="off">Off (bridge/public IP)</option>
          </Select>
        </Field>
        {c.kind === 'ppp' && (
          <>
            <Field label="New PPPoE username" htmlFor="wan-user">
              <Input id="wan-user" autoCapitalize="none" spellCheck={false} disabled={f.useCustomer || lkLogin} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.trim() })} placeholder="Keep" />
            </Field>
            <Field label="New PPPoE password" htmlFor="wan-pw" hint={c.canSetLogin ? undefined : 'No password path in the vendor profile'}>
              <Input id="wan-pw" autoComplete="off" disabled={f.useCustomer || !c.canSetLogin || lkLogin} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="Keep" />
            </Field>
          </>
        )}
      </div>
      {c.kind === 'ppp' && c.canSetLogin && d.customerId && !lkLogin && (
        <Checkbox id="wan-cust" label={`Use ${d.customerName ?? 'the customer'}'s PPPoE username and password from their account`} checked={f.useCustomer} onChange={(v) => setF({ ...f, useCustomer: v, username: '', password: '' })} />
      )}
      {c.kind === 'ppp' && <p className="text-xs text-slate-500">The username and password must match the customer's account in RADIUS, or the ONT won't get online.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={save.isPending} disabled={!changes}>Apply to ONT</Button>
        {d.dataModel !== 'TR181' && (
          <>
            <Button type="button" size="sm" variant="secondary" onClick={() => setAdding(!adding)}>Add WAN connection</Button>
            <Button
              type="button"
              size="sm"
              variant="danger"
              loading={remove.isPending}
              disabled={lk}
              title={lk ? 'TR-069 management connection: removing it would cut the ONT off from GenieACS' : undefined}
              onClick={() => confirm(`Remove ${c.name ?? c.path}? The customer loses this connection right away.`) && remove.mutate()}
            >
              Remove this connection
            </Button>
          </>
        )}
      </div>
      {remove.error && <Alert>{errorMessage(remove.error)}</Alert>}
      {remove.data && <Alert tone="success">Removed {remove.data.removed}</Alert>}
      {adding && <AddWan d={d} onDone={() => setAdding(false)} />}
    </form>
  );
}

function AddWan({ d, onDone }: { d: DeviceDetail; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ kind: 'ppp' as 'ppp' | 'ip', connectionType: 'IP_Routed', vlan: '', username: '', password: '', useCustomer: Boolean(d.customerId), services: 'INTERNET', nat: true, name: '' });
  const add = useMutation({
    mutationFn: () =>
      api.post<{ path: string }>(`/devices/${d.id}/wan`, {
        kind: f.kind,
        connectionType: f.connectionType,
        ...(f.vlan ? { vlan: Number(f.vlan) } : {}),
        ...(f.kind === 'ppp' ? (f.useCustomer ? { useCustomerLogin: true } : { ...(f.username ? { username: f.username } : {}), ...(f.password ? { password: f.password } : {}) }) : {}),
        services: f.services,
        nat: f.nat,
        ...(f.name ? { name: f.name } : {}),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['device', d.id] }),
  });
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <p className="font-medium">New WAN connection</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Kind" htmlFor="nw-k">
          <Select id="nw-k" value={f.kind} onChange={(e) => { const kind = e.target.value as 'ppp' | 'ip'; setF({ ...f, kind, connectionType: 'IP_Routed' }); }}>
            <option value="ppp">PPPoE</option>
            <option value="ip">IP (DHCP / static)</option>
          </Select>
        </Field>
        <Field label="Type" htmlFor="nw-t"><Select id="nw-t" value={f.connectionType} onChange={(e) => setF({ ...f, connectionType: e.target.value })}>{WAN_CONNECTION_TYPES[f.kind].map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
        <Field label="VLAN ID" htmlFor="nw-v"><Input id="nw-v" type="number" min="1" max="4094" value={f.vlan} onChange={(e) => setF({ ...f, vlan: e.target.value })} placeholder="321" /></Field>
        <Field label="Services" htmlFor="nw-s"><Select id="nw-s" value={f.services} onChange={(e) => setF({ ...f, services: e.target.value })}>{WAN_SERVICES.filter((s) => !s.includes('TR069')).map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
        <Field label="Name (optional)" htmlFor="nw-n"><Input id="nw-n" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.trim() })} placeholder="2_INTERNET_R_VID_321" /></Field>
        <Field label="NAT" htmlFor="nw-nat"><Select id="nw-nat" value={f.nat ? 'on' : 'off'} onChange={(e) => setF({ ...f, nat: e.target.value === 'on' })}><option value="on">On</option><option value="off">Off</option></Select></Field>
        {f.kind === 'ppp' && !f.useCustomer && (
          <>
            <Field label="PPPoE username" htmlFor="nw-u"><Input id="nw-u" autoCapitalize="none" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.trim() })} /></Field>
            <Field label="PPPoE password" htmlFor="nw-p"><Input id="nw-p" autoComplete="off" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          </>
        )}
      </div>
      {f.kind === 'ppp' && d.customerId && <Checkbox id="nw-c" label={`Use ${d.customerName ?? 'the customer'}'s PPPoE login from their account`} checked={f.useCustomer} onChange={(v) => setF({ ...f, useCustomer: v })} />}
      <p className="text-xs text-slate-500">The ONT must be online: the portal creates the connection, reads its number back, then applies the settings. Each step waits for the ONT.</p>
      {add.error && <Alert>{errorMessage(add.error)}</Alert>}
      {add.data && <Alert tone="success">Created {add.data.path}</Alert>}
      <div className="flex gap-2">
        <Button type="button" size="sm" loading={add.isPending} disabled={Boolean(f.vlan && validateVlan(Number(f.vlan)))} onClick={() => confirm('Create this WAN connection on the ONT?') && add.mutate()}>Create on ONT</Button>
        <Button type="button" size="sm" variant="secondary" onClick={onDone}>Close</Button>
      </div>
    </div>
  );
}

function WifiClients({ d }: { d: DeviceDetail }) {
  const { api } = useStaff();
  const [refresh, setRefresh] = useState(0);
  const c = useQuery({ queryKey: ['device-wifi-clients', d.id, refresh], queryFn: () => api.get<{ clients: WifiClient[]; at: string | null }>(`/devices/${d.id}/wifi-clients`, { refresh: refresh ? '1' : undefined }), retry: false });
  const tone = (rssi: number | null) => (rssi === null ? 'slate' : rssi >= -65 ? 'green' : rssi >= -75 ? 'amber' : 'red');
  return (
    <div className="space-y-2">
      {c.error && <Alert>{errorMessage(c.error)}</Alert>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-slate-500"><tr><th className="py-1 font-medium">Band</th><th className="font-medium">Device</th><th className="font-medium">IP / MAC</th><th className="font-medium">RSSI</th><th className="font-medium">SNR</th><th className="font-medium">Rx / Tx</th><th className="font-medium">Mode</th><th className="font-medium">Connected</th></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {c.data?.clients.length === 0 && <tr><td colSpan={8} className="py-2 text-slate-500">Nobody on Wi-Fi</td></tr>}
            {c.data?.clients.map((x, i) => (
              <tr key={`${x.mac}${i}`}>
                <td className="py-1.5">{x.band} GHz</td>
                <td>{x.hostName ?? 'Unknown'}</td>
                <td className="font-mono text-xs">{x.ip ?? '—'}<br />{x.mac}</td>
                <td>{x.rssi === null ? '—' : <Badge tone={tone(x.rssi)}>{x.rssi} dBm</Badge>}</td>
                <td className="tabular-nums">{x.snr ?? '—'}</td>
                <td className="whitespace-nowrap tabular-nums text-xs">{x.rxRate ?? '—'} / {x.txRate ?? '—'}</td>
                <td className="text-xs">{x.mode ?? '—'}</td>
                <td className="text-xs">{x.uptimeSec === null ? '—' : formatDuration(x.uptimeSec)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{c.data?.at ? `Read ${ago(c.data.at)}` : ''} · RSSI: green ≥ -65, amber ≥ -75, red weaker</span>
        <Button size="sm" variant="ghost" loading={c.isFetching} onClick={() => setRefresh(refresh + 1)}>Ask the ONT now</Button>
      </div>
    </div>
  );
}

function WebLogin({ d }: { d: DeviceDetail }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const a = useQuery({ queryKey: ['device-web-login', d.id], queryFn: () => api.get<WebLoginAccount[]>(`/devices/${d.id}/web-login`), retry: false });
  const [f, setF] = useState<Record<string, { user: string; password: string }>>({});
  const save = useMutation({
    mutationFn: (acc: WebLoginAccount) => api.post<DeviceTaskDto[]>(`/devices/${d.id}/web-login`, { key: acc.key, ...(f[acc.key]?.user ? { user: f[acc.key].user } : {}), ...(f[acc.key]?.password ? { password: f[acc.key].password } : {}) }),
    onSuccess: (_, acc) => { setF({ ...f, [acc.key]: { user: '', password: '' } }); void qc.invalidateQueries({ queryKey: ['device-web-login', d.id] }); },
  });
  return (
    <div className="space-y-3 text-sm">
      {a.error && <Alert>{errorMessage(a.error)}</Alert>}
      {a.data?.length === 0 && <p className="text-slate-500">No web login accounts found. They come from GenieACS virtual parameters (AdminUser, SuperAdminUser…) or the vendor's own parameters (Huawei X_HW_WebUserInfo, ZTE X_ZTE-COM_WebUserInfo).</p>}
      {a.data?.map((acc) => (
        <div key={acc.key} className="flex flex-wrap items-end gap-2">
          <div className="w-40"><p className="font-medium">{acc.label}</p><p className="text-xs text-slate-500">{acc.user ?? '—'} · {acc.source === 'virtual' ? 'virtual parameter' : 'vendor'}</p></div>
          <Input aria-label={`${acc.label} new user name`} value={f[acc.key]?.user ?? ''} onChange={(e) => setF({ ...f, [acc.key]: { user: e.target.value.trim(), password: f[acc.key]?.password ?? '' } })} placeholder="New user name" className="w-40" />
          <Input aria-label={`${acc.label} new password`} autoComplete="off" disabled={!acc.passwordPath} value={f[acc.key]?.password ?? ''} onChange={(e) => setF({ ...f, [acc.key]: { user: f[acc.key]?.user ?? '', password: e.target.value } })} placeholder="New password" className="w-40" />
          <Button size="sm" variant="secondary" loading={save.isPending && save.variables?.key === acc.key} disabled={!f[acc.key]?.user && !f[acc.key]?.password} onClick={() => save.mutate(acc)}>Apply</Button>
        </div>
      ))}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      {save.data && <Alert tone={save.data.every((t) => t.status === 'DONE') ? 'success' : 'info'}>{save.data.map((t) => `${t.status.toLowerCase()}${t.message ? `: ${t.message}` : ''}`).join(' · ')}</Alert>}
      <p className="text-xs text-slate-500">Passwords are never shown or written to task logs. Set a strong admin password on every ONT so customers can't change WAN or VLAN settings themselves.</p>
    </div>
  );
}

function Clients({ d }: { d: DeviceDetail }) {
  const { api } = useStaff();
  const [refresh, setRefresh] = useState(0);
  const c = useQuery({
    queryKey: ['device-clients', d.id, refresh],
    queryFn: () => api.get<{ clients: ConnectedClient[]; at: string | null }>(`/devices/${d.id}/clients`, { refresh: refresh ? '1' : undefined }),
    retry: false,
  });
  return (
    <div className="space-y-2">
      {c.error && <Alert>{errorMessage(c.error)}</Alert>}
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="py-1 font-medium">Host name</th><th className="font-medium">IP</th><th className="font-medium">MAC</th><th className="font-medium">Link</th></tr></thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {c.data?.clients.length === 0 && <tr><td colSpan={4} className="py-2 text-slate-500">No devices connected</td></tr>}
          {c.data?.clients.map((x) => (
            <tr key={`${x.mac}${x.ip}`}>
              <td className="py-1.5">{x.hostName ?? 'Unknown device'}</td>
              <td className="font-mono text-xs">{x.ip}</td>
              <td className="font-mono text-xs">{x.mac}</td>
              <td><Badge tone={x.interface === 'wifi' ? 'indigo' : 'slate'}>{x.interface === 'wifi' ? 'Wi-Fi' : 'Wired'}</Badge></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{c.data?.at ? `Read ${ago(c.data.at)}` : ''}</span>
        <Button size="sm" variant="ghost" loading={c.isFetching} onClick={() => setRefresh(refresh + 1)}>Ask the ONT now</Button>
      </div>
    </div>
  );
}

function Tags({ d, onDone }: { d: DeviceDetail; onDone(): void }) {
  const { api } = useStaff();
  const [tag, setTag] = useState('');
  const add = useMutation({ mutationFn: (t: string) => api.post(`/devices/${d.id}/tags`, { tag: t }), onSuccess: () => { setTag(''); onDone(); } });
  const remove = useMutation({ mutationFn: (t: string) => api.request(`/devices/${d.id}/tags/${encodeURIComponent(t)}`, { method: 'DELETE' }), onSuccess: onDone });
  const err = (tag && validateAcsTag(tag)) || null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {d.tags.length === 0 && <span className="text-sm text-slate-500">No tags</span>}
        {d.tags.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
            {t}
            <button type="button" aria-label={`Remove tag ${t}`} onClick={() => remove.mutate(t)} className="rounded-full hover:bg-indigo-200 dark:hover:bg-indigo-900"><X size={12} /></button>
          </span>
        ))}
      </div>
      {(add.error || remove.error) && <Alert>{errorMessage(add.error ?? remove.error)}</Alert>}
      <form onSubmit={(e) => { e.preventDefault(); if (tag && !err) add.mutate(tag); }} className="flex flex-wrap gap-2">
        <Input aria-label="New tag" value={tag} onChange={(e) => setTag(e.target.value.trim())} placeholder="Configured" className="w-44" />
        {['Configured', 'Provisioned'].filter((t) => !d.tags.includes(t)).map((t) => <Button key={t} type="button" size="sm" variant="ghost" onClick={() => add.mutate(t)}>+ {t}</Button>)}
        <Button type="submit" size="sm" variant="secondary" disabled={!tag || Boolean(err)} loading={add.isPending}>Add tag</Button>
      </form>
      {err && <p className="text-xs text-red-600">{err}</p>}
    </div>
  );
}

function Diagnostics({ d }: { d: DeviceDetail }) {
  const { api } = useStaff();
  const [f, setF] = useState<{ kind: DiagnosticKind; host: string; count: string }>({ kind: 'ping', host: '8.8.8.8', count: '4' });
  const run = useMutation({ mutationFn: () => api.post<{ status: string; message: string }>(`/devices/${d.id}/diagnostics`, { kind: f.kind, host: f.host, count: Number(f.count) }) });
  const result = useMutation({ mutationFn: () => api.get<DiagnosticResult>(`/devices/${d.id}/diagnostics`, { kind: f.kind, refresh: '1' }) });
  const r = result.data;
  return (
    <div className="space-y-3 text-sm">
      <form onSubmit={(e) => { e.preventDefault(); run.mutate(); }} className="flex flex-wrap items-end gap-2">
        <Field label="Test" htmlFor="dg-k"><Select id="dg-k" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as DiagnosticKind })} className="w-32"><option value="ping">Ping</option><option value="traceroute">Traceroute</option></Select></Field>
        <Field label="Host / IP" htmlFor="dg-h"><Input id="dg-h" value={f.host} onChange={(e) => setF({ ...f, host: e.target.value.trim() })} className="w-44 font-mono" /></Field>
        <Field label={f.kind === 'ping' ? 'Count' : 'Tries'} htmlFor="dg-c"><Input id="dg-c" type="number" min="1" max={f.kind === 'ping' ? 20 : 5} value={f.count} onChange={(e) => setF({ ...f, count: e.target.value })} className="w-20" /></Field>
        <Button type="submit" size="sm" loading={run.isPending} disabled={!f.host}>Run on ONT</Button>
        <Button type="button" size="sm" variant="secondary" loading={result.isPending} onClick={() => result.mutate()}>Read result</Button>
      </form>
      {run.data && <Alert tone="info">{run.data.message}</Alert>}
      {(run.error || result.error) && <Alert>{errorMessage(run.error ?? result.error)}</Alert>}
      {r && (
        <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <p className="mb-2">
            <Badge tone={r.state === 'Complete' ? 'green' : r.state === 'Requested' ? 'amber' : r.state?.startsWith('Error') ? 'red' : 'slate'}>{r.state ?? 'no result'}</Badge>{' '}
            {r.host && <span className="font-mono text-xs">{r.host}</span>} {r.at && <span className="text-xs text-slate-500">· {ago(r.at)}</span>}
          </p>
          {r.kind === 'ping' ? (
            <p>Replies {r.success ?? '—'} / lost {r.failure ?? '—'} · avg {r.avgMs ?? '—'} ms (min {r.minMs ?? '—'}, max {r.maxMs ?? '—'})</p>
          ) : (
            <ol className="list-decimal space-y-0.5 pl-5 font-mono text-xs">
              {r.hops.length === 0 && <li className="list-none font-sans text-slate-500">No hops reported yet</li>}
              {r.hops.map((h, i) => <li key={i}>{h.host ?? '*'} {h.address && `(${h.address})`} {h.rtt && `· ${h.rtt} ms`}</li>)}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

function ParamBrowser({ d, onTask }: { d: DeviceDetail; onTask(t: DeviceTaskDto): void }) {
  const { api, can } = useStaff();
  const [path, setPath] = useState('');
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ path: string; value: string; valueType: string } | null>(null);
  const r = useQuery({ queryKey: ['device-params', d.id, query], queryFn: () => api.get<{ path: string; params: { path: string; value: unknown; writable: boolean }[] }>(`/devices/${d.id}/parameters`, { path: query ?? '' }), enabled: query !== null });
  const task = useMutation({ mutationFn: (body: object) => api.post<DeviceTaskDto>(`/devices/${d.id}/tasks`, body), onSuccess: (t) => { onTask(t); setEdit(null); void r.refetch(); } });
  const rows = (r.data?.params ?? []).filter((x) => !filter || x.path.toLowerCase().includes(filter.toLowerCase()) || String(x.value).toLowerCase().includes(filter.toLowerCase()));
  const writable = can('devices.write');
  return (
    <div className="space-y-3">
      <form onSubmit={(e) => { e.preventDefault(); setQuery(path); }} className="flex flex-wrap gap-2">
        <Input aria-label="Path" className="min-w-72 flex-1 font-mono text-xs" value={path} onChange={(e) => setPath(e.target.value.trim())} placeholder={`Path, e.g. ${d.dataModel === 'TR181' ? 'Device.WiFi' : 'InternetGatewayDevice.WANDevice'} (empty = everything)`} />
        <Button type="submit" size="sm" variant="secondary">Show</Button>
        {writable && <Button type="button" size="sm" variant="secondary" loading={task.isPending && (task.variables as { type: string })?.type === 'getParameter'} disabled={!path} onClick={() => task.mutate({ type: 'getParameter', path: /\.$/.test(path) || !/\.[A-Z]\w*$/.test(path) ? `${path.replace(/\.$/, '')}.` : path })}>Get from ONT</Button>}
      </form>
      {r.data && <Input aria-label="Filter parameters" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search in these parameters…" className="text-xs" />}
      <p className="text-xs text-slate-500">GenieACS's stored copy. "Get from ONT" reads the path (or the whole object) from the ONT now. Writable values (rw) can be set inline.</p>
      {(r.error || task.error) && <Alert>{errorMessage(r.error ?? task.error)}</Alert>}
      {r.data && (
        <div className="max-h-96 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left font-mono text-xs">
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.length === 0 && <tr><td className="px-3 py-2 font-sans text-slate-500">Nothing stored under this path</td></tr>}
              {rows.slice(0, 1000).map((x) => (
                <tr key={x.path} className="align-top">
                  <td className="break-all px-3 py-1">{x.path}</td>
                  <td className="px-3 py-1 text-slate-600 dark:text-slate-400">
                    {edit?.path === x.path ? (
                      <form onSubmit={(e) => { e.preventDefault(); if (confirm(`Set ${x.path} to "${edit.value}"?`)) task.mutate({ type: 'setParameter', ...edit }); }} className="flex gap-1 font-sans">
                        <Input aria-label="New value" value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} className="w-40 text-xs" autoFocus />
                        <Select aria-label="Type" value={edit.valueType} onChange={(e) => setEdit({ ...edit, valueType: e.target.value })} className="w-28 text-xs">
                          {['xsd:string', 'xsd:unsignedInt', 'xsd:int', 'xsd:boolean'].map((t) => <option key={t} value={t}>{t.replace('xsd:', '')}</option>)}
                        </Select>
                        <Button type="submit" size="sm" loading={task.isPending}>Set</Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
                      </form>
                    ) : (
                      String(x.value)
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-1 text-slate-400">
                    {x.writable ? 'rw' : ''}{' '}
                    {writable && x.writable && edit?.path !== x.path && (
                      <button type="button" className="ml-1 font-sans text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setEdit({ path: x.path, value: String(x.value ?? ''), valueType: typeof x.value === 'boolean' ? 'xsd:boolean' : typeof x.value === 'number' ? 'xsd:unsignedInt' : 'xsd:string' })}>Set</button>
                    )}
                    {writable && <button type="button" className="ml-2 font-sans text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => task.mutate({ type: 'getParameter', path: x.path })}>Get</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function DeviceDetailPage() {
  const { id = '' } = useParams();
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const thresholds = useThresholds();
  const [last, setLast] = useState<DeviceTaskDto | undefined>();
  const d = useQuery({ queryKey: ['device', id], queryFn: () => api.get<DeviceDetail>(`/devices/${id}`) });
  const history = useQuery({ queryKey: ['device-history', id], queryFn: () => api.get<OpticalPoint[]>(`/devices/${id}/history`, { days: 30 }) });
  const onTask = (t: DeviceTaskDto) => {
    setLast(t);
    void qc.invalidateQueries({ queryKey: ['device', id] });
    void qc.invalidateQueries({ queryKey: ['device-history', id] });
  };
  const run = useMutation({ mutationFn: (body: object) => api.post<DeviceTaskDto>(`/devices/${id}/tasks`, body), onSuccess: onTask });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['device', id] });

  if (d.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (d.isError || !d.data) return <Alert>{errorMessage(d.error)}</Alert>;
  const x = d.data;
  const writable = can('devices.write');
  const busy = (t: string) => run.isPending && (run.variables as { type: string })?.type === t;

  return (
    <>
      <Link to="/devices" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"><ArrowLeft size={14} /> ONT devices</Link>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold"><OnlineDot online={x.online} /> {x.manufacturer.replace(/ Technologies Co\., Ltd\.?$/, '')} {x.productClass}</h1>
          <p className="mt-1 text-sm text-slate-500">
            <span className="font-mono">{x.serialNumber}</span> · last contact {ago(x.lastInformAt)} {x.missing && <Badge tone="red">No longer in GenieACS</Badge>}
            {!x.profileName && <Badge tone="amber">No vendor profile matches</Badge>} {x.tags.map((t) => <Badge key={t} tone="indigo">{t}</Badge>)}
          </p>
        </div>
        {writable && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" loading={busy('refresh')} onClick={() => run.mutate({ type: 'refresh' })}><RefreshCw size={14} aria-hidden /> Summon (refresh now)</Button>
            <Button size="sm" variant="secondary" loading={busy('reboot')} onClick={() => confirm('Reboot this ONT? The customer loses internet for about 2 minutes.') && run.mutate({ type: 'reboot' })}><Power size={14} aria-hidden /> Reboot</Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                const c = prompt('Factory reset erases the customer’s Wi-Fi and all settings. Type FACTORY RESET to continue.');
                if (c) run.mutate({ type: 'factoryReset', confirm: c });
              }}
            >
              <RotateCcw size={14} aria-hidden /> Factory reset
            </Button>
          </div>
        )}
      </div>
      <div className="mb-4 space-y-2">
        <TaskResult t={last} />
        {run.error && <Alert>{errorMessage(run.error)}</Alert>}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Fiber signal">
          <OpticalReading rx={x.rxPowerDbm} thresholds={thresholds} />
          <p className="mt-2 text-xs text-slate-500">
            {x.opticalAt ? `Read ${ago(x.opticalAt)}` : 'Not read yet'}
            {x.rxRaw !== null && x.rxUnit && ` · ONT reported "${x.rxRaw}" in ${RX_UNIT_LABELS[x.rxUnit]}`}
            {x.txPowerDbm !== null && ` · Tx ${x.txPowerDbm.toFixed(2)} dBm`}
            {x.temperatureC !== null && ` · ${x.temperatureC} °C`}
          </p>
          <div className="mt-4"><OpticalChart points={history.data ?? []} thresholds={thresholds} /></div>
        </Card>
        <Card title="Details">
          <KeyValue
            items={[
              ['Firmware', x.softwareVersion],
              ['Hardware', x.hardwareVersion],
              ['Uptime', formatDuration(x.uptimeSec)],
              ['Data model', x.dataModel === 'TR181' ? 'TR-181 (Device.*)' : x.dataModel === 'TR098' ? 'TR-098 (InternetGatewayDevice.*)' : '—'],
              ['Vendor profile', x.profileName ?? 'None'],
              ['WAN IP', <span className="font-mono">{x.wanIp ?? '—'}</span>],
              ['PPPoE user', <span className="font-mono">{x.pppoeUsername ?? '—'}</span>],
              ['GenieACS ID', <span className="break-all font-mono text-xs">{x.acsId}</span>],
            ]}
          />
        </Card>
        <Card title="Customer">
          <div className="space-y-4">
            <PortalStatus d={x} />
            {writable && !x.customerId && (
              <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                <MoveToPortal key={x.id} d={x} onDone={refresh} />
              </div>
            )}
            {writable ? (
              x.customerId ? <LinkCustomer d={x} onDone={refresh} /> : (
                <details className="text-sm">
                  <summary className="cursor-pointer text-slate-600 dark:text-slate-400">Only link to a customer (don't change the ONT's login)</summary>
                  <div className="mt-2"><LinkCustomer d={x} onDone={refresh} /></div>
                </details>
              )
            ) : (x.customerName ?? 'Not linked')}
          </div>
        </Card>
        <Card title="Tags">{writable ? <Tags d={x} onDone={refresh} /> : x.tags.join(', ') || 'No tags'}</Card>
        {writable && <Card title="Wi-Fi"><Wifi d={x} onTask={onTask} /></Card>}
        {writable && <Card title="WAN connections"><Wan key={x.wanConnections.map((w) => w.path).join()} d={x} onTask={onTask} /></Card>}
        <Card title="Connected LAN / Wi-Fi clients"><Clients d={x} /></Card>
        <Card title="Wi-Fi associated clients (signal)"><WifiClients d={x} /></Card>
        {writable && <Card title="ONT web login"><WebLogin d={x} /></Card>}
        {writable && <Card title="Ping / traceroute from the ONT"><Diagnostics d={x} /></Card>}
        <Card title="Recent tasks" className="lg:col-span-2">
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {x.tasks.length === 0 && <li className="py-2 text-slate-500">None yet</li>}
            {x.tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 py-2">
                <Badge tone={TASK_TONE[t.status]}>{t.status.toLowerCase()}</Badge>
                <span>{TASK_LABEL[t.type] ?? t.type}</span>
                <span className="text-xs text-slate-500">{t.actorLabel} · {new Date(t.createdAt).toLocaleString()}</span>
                {t.message && <span className="text-xs text-slate-500">{t.message}</span>}
              </li>
            ))}
          </ul>
          {x.faults.length > 0 && (
            <div className="mt-4">
              <p className="mb-1 text-sm font-medium text-red-600">GenieACS faults <Link to="/devices?tab=faults" className="ml-2 text-xs font-normal text-indigo-600 hover:underline">Retry or clear in Faults</Link></p>
              {x.faults.map((f) => <p key={f.timestamp} className="text-xs text-red-600">{f.code}: {f.message} ({new Date(f.timestamp).toLocaleString()})</p>)}
            </div>
          )}
        </Card>
        <Card title="TR-069 parameter tree" className="lg:col-span-2"><ParamBrowser d={x} onTask={onTask} /></Card>
      </div>
    </>
  );
}
