import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, downloadCsv, EmptyRow, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

interface Target { id: string; kind: 'ROUTER' | 'OLT' | 'CUSTOM'; deviceType: string | null; name: string; host: string; enabled: boolean; state: 'UP' | 'DOWN' | 'UNKNOWN' | 'OFF'; since: string; lastCheckAt: string | null; rttMs: number | null; failures: number; note: string | null }
interface Status { counts: { all: number; up: number; down: number; unknown: number; off: number }; items: Target[] }
interface Ev { id: string; name: string; host: string; kind: string; state: 'UP' | 'DOWN'; at: string; detail: string | null }

const ago = (iso: string | null) => {
  if (!iso) return '—';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
};
const span = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
};
const STATE_TONE = { UP: 'green', DOWN: 'red', UNKNOWN: 'slate', OFF: 'slate' } as const;
const KIND = { ROUTER: 'Router', OLT: 'OLT', CUSTOM: 'Device' } as const;

export function NetworkStatusPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'devices' | 'history'>('devices');
  const [kind, setKind] = useState<'all' | 'ROUTER' | 'OLT' | 'CUSTOM'>('all');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [d, setD] = useState({ name: '', host: '', deviceType: 'SWITCH', note: '' });
  const s = useQuery({ queryKey: ['net-status'], queryFn: () => api.get<Status>('/network-status'), refetchInterval: 30_000, placeholderData: keepPreviousData });
  const h = useQuery({ queryKey: ['net-history'], queryFn: () => api.get<Ev[]>('/network-status/history', { days: 30 }), enabled: tab === 'history' });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['net-status'] }); void qc.invalidateQueries({ queryKey: ['net-history'] }); };
  const checkNow = useMutation({ mutationFn: () => api.post<Status>('/network-status/check'), onSuccess: (x) => qc.setQueryData(['net-status'], x) });
  const add = useMutation({ mutationFn: () => api.post('/network-status/devices', d), onSuccess: () => { setAdding(false); setD({ name: '', host: '', deviceType: 'SWITCH', note: '' }); refresh(); } });
  const toggle = useMutation({ mutationFn: (t: Target) => api.patch(`/network-status/${t.id}`, { enabled: !t.enabled }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => api.request(`/network-status/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const data = s.data;
  const items = (data?.items ?? []).filter((t) => (kind === 'all' || t.kind === kind) && (!q || `${t.name} ${t.host}`.toLowerCase().includes(q.toLowerCase())));
  const count = (k: Target['kind']) => data?.items.filter((t) => t.kind === k).length ?? 0;
  return (
    <>
      <PageHeader title="Network status" description="Checked by ping every minute; a device is called down after 3 failed checks in a row (staff are alerted)." actions={<div className="flex gap-2"><Button variant="secondary" loading={checkNow.isPending} onClick={() => checkNow.mutate()}><RefreshCw size={15} aria-hidden /> Check now</Button>{can('network.write') && <Button onClick={() => setAdding(!adding)}><Plus size={15} aria-hidden /> Add device</Button>}</div>} />
      {data && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="All devices" value={data.counts.all} hint={data.counts.off ? `${data.counts.off} not monitored` : undefined} />
          <StatTile label="Up" value={data.counts.up} tone="good" />
          <StatTile label="Down" value={data.counts.down} tone={data.counts.down ? 'bad' : undefined} />
          <StatTile label="Unknown" value={data.counts.unknown} hint="Not checked yet" />
        </div>
      )}
      {adding && (
        <Card title="Monitor another device" className="mb-6">
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Name" htmlFor="ns-n"><Input id="ns-n" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Core switch" /></Field>
            <Field label="IP / host name" htmlFor="ns-h"><Input id="ns-h" value={d.host} onChange={(e) => setD({ ...d, host: e.target.value })} placeholder="10.0.0.2" /></Field>
            <Field label="Type" htmlFor="ns-t"><Select id="ns-t" value={d.deviceType} onChange={(e) => setD({ ...d, deviceType: e.target.value })}><option value="SWITCH">Switch</option><option value="SERVER">Server</option><option value="AP">Access point / tower</option><option value="OTHER">Other</option></Select></Field>
            <Field label="Note" htmlFor="ns-no"><Input id="ns-no" value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} placeholder="optional" /></Field>
          </div>
          {add.error && <div className="mt-3"><Alert>{errorMessage(add.error)}</Alert></div>}
          <div className="mt-3 flex gap-2"><Button disabled={!d.name || !d.host} loading={add.isPending} onClick={() => add.mutate()}>Add</Button><Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button></div>
          <p className="mt-2 text-xs text-slate-500">Routers and OLTs are monitored by themselves once added on their own pages.</p>
        </Card>
      )}
      <div className="mb-4 flex gap-1 border-b border-slate-200 dark:border-slate-800" role="tablist">
        {(['devices', 'history'] as const).map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? 'border-indigo-600 font-medium text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-600 dark:text-slate-400'}`}>{t === 'devices' ? 'Devices' : 'History'}</button>)}
      </div>
      {tab === 'devices' ? (
        <Card actions={
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Search" placeholder="Search devices…" value={q} onChange={(e) => setQ(e.target.value)} className="w-52" />
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 text-sm dark:border-slate-700">
              {([['all', `All (${data?.counts.all ?? 0})`], ['ROUTER', `Routers (${count('ROUTER')})`], ['OLT', `OLTs (${count('OLT')})`], ['CUSTOM', `Other (${count('CUSTOM')})`]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`px-3 py-1.5 ${kind === k ? 'bg-indigo-600 text-white' : 'hover:bg-slate-50 dark:hover:bg-slate-800'}`}>{l}</button>)}
            </div>
            <Button size="sm" variant="secondary" disabled={!items.length} onClick={() => downloadCsv('network-status.csv', [['Device', 'Type', 'Address', 'State', 'Since', 'Last check', 'Ping ms', 'Note'], ...items.map((t) => [t.name, KIND[t.kind], t.host, t.state, t.since, t.lastCheckAt, t.rttMs, t.note])])}>CSV</Button>
          </div>
        }>
          {(toggle.error || remove.error) && <div className="mb-3"><Alert>{errorMessage(toggle.error ?? remove.error)}</Alert></div>}
          <Table>
            <THead><Th>Device</Th><Th>Type</Th><Th>Probe address</Th><Th>State</Th><Th>Since</Th><Th>Last check</Th><Th className="text-right">Ping</Th><Th>Running for</Th><Th>Note</Th><Th>Monitoring</Th></THead>
            <TBody>
              {items.length === 0 && <EmptyRow cols={10}>{s.isLoading ? 'Loading…' : 'Nothing to monitor yet.'}</EmptyRow>}
              {items.map((t) => (
                <tr key={t.id} className={t.state === 'DOWN' ? 'bg-red-50/60 dark:bg-red-950/20' : ''}>
                  <Td className="font-medium">{t.name}</Td>
                  <Td className="text-xs">{t.kind === 'CUSTOM' ? (t.deviceType ?? 'Device').toLowerCase() : KIND[t.kind]}</Td>
                  <Td className="font-mono text-xs">{t.host}</Td>
                  <Td><Badge tone={STATE_TONE[t.state]}>{t.state === 'OFF' ? 'Off' : t.state[0] + t.state.slice(1).toLowerCase()}</Badge>{t.state !== 'DOWN' && t.failures > 0 && t.enabled && <span className="ml-1 text-xs text-amber-700">{t.failures} missed</span>}</Td>
                  <Td className="text-xs">{ago(t.since)}</Td>
                  <Td className="text-xs">{ago(t.lastCheckAt)}</Td>
                  <Td className="text-right text-xs tabular-nums">{t.rttMs === null ? '—' : `${Math.round(t.rttMs)} ms`}</Td>
                  <Td className="text-xs">{t.state === 'UP' ? span(t.since) : '—'}</Td>
                  <Td className="max-w-48 text-xs text-slate-600 dark:text-slate-400">{t.note}</Td>
                  <Td className="whitespace-nowrap">
                    {can('network.write') && <Button size="sm" variant="ghost" onClick={() => toggle.mutate(t)}>{t.enabled ? 'Switch off' : 'Switch on'}</Button>}
                    {can('network.write') && t.kind === 'CUSTOM' && <Button size="sm" variant="ghost" onClick={() => confirm(`Stop monitoring ${t.name}?`) && remove.mutate(t.id)}>Remove</Button>}
                  </Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      ) : (
        <Card title="Down and back up (last 30 days)">
          <Table>
            <THead><Th>When</Th><Th>Device</Th><Th>Event</Th><Th>Details</Th></THead>
            <TBody>
              {h.data?.length === 0 && <EmptyRow cols={4}>No outage recorded.</EmptyRow>}
              {h.data?.map((e) => <tr key={e.id}><Td className="whitespace-nowrap text-xs">{new Date(e.at).toLocaleString()}</Td><Td>{e.name}<p className="font-mono text-xs text-slate-500">{e.host}</p></Td><Td><Badge tone={e.state === 'UP' ? 'green' : 'red'}>{e.state === 'UP' ? 'Back up' : 'Down'}</Badge></Td><Td className="text-xs">{e.detail}</Td></tr>)}
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}

// ───────────────────────── IP address management ─────────────────────────

interface Net { id: string; cidr: string; role: string; gateway: string | null; vlan: number | null; description: string | null; isActive: boolean; size: number; used: number; pct: number; firstHost: string; lastHost: string }
interface NetDetail { network: Net; used: { address: string; label: string; kind: string; link: string | null; reservationId?: string }[]; nextFree: string[]; conflicts: string[] }
const ROLES: Record<string, string> = { CUSTOMER: 'Customer static IPs', MANAGEMENT: 'Management', INFRASTRUCTURE: 'Infrastructure', P2P: 'Point-to-point', PUBLIC: 'Public block', OTHER: 'Other' };

function NetworkDetail({ id, onClose }: { id: string; onClose(): void }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [r, setR] = useState({ address: '', label: '', note: '' });
  const d = useQuery({ queryKey: ['ipam', id], queryFn: () => api.get<NetDetail>(`/ipam/${id}`) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['ipam'] }); };
  const reserve = useMutation({ mutationFn: () => api.post(`/ipam/${id}/reservations`, r), onSuccess: () => { setR({ address: '', label: '', note: '' }); refresh(); } });
  const unreserve = useMutation({ mutationFn: (rid: string) => api.request(`/ipam/reservations/${rid}`, { method: 'DELETE' }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => api.request(`/ipam/${id}`, { method: 'DELETE' }), onSuccess: () => { refresh(); onClose(); } });
  if (!d.data) return <Card>{d.error ? <Alert>{errorMessage(d.error)}</Alert> : 'Loading…'}</Card>;
  const n = d.data.network;
  return (
    <Card title={`${n.cidr} · ${ROLES[n.role] ?? n.role}`} className="mb-6" actions={<div className="flex gap-2">{can('network.write') && <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${n.cidr}? Reservations in it are removed too.`) && remove.mutate()}>Remove network</Button>}<Button size="sm" variant="secondary" onClick={onClose}>Close</Button></div>}>
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">{n.firstHost} – {n.lastHost} · {n.used} of {n.size} used{n.gateway && ` · gateway ${n.gateway}`}{n.vlan && ` · VLAN ${n.vlan}`}{n.description && ` · ${n.description}`}</p>
      {d.data.conflicts.length > 0 && <div className="mb-4"><Alert>Used twice: {d.data.conflicts.join(', ')}</Alert></div>}
      <p className="mb-4 text-sm">Next free: {d.data.nextFree.length ? d.data.nextFree.map((a) => <button key={a} type="button" className="mr-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs hover:bg-slate-200 dark:bg-slate-800" onClick={() => setR({ ...r, address: a })}>{a}</button>) : <span className="text-red-600">none — the network is full</span>}</p>
      {can('network.write') && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Field label="Reserve address" htmlFor="ip-a"><Input id="ip-a" value={r.address} onChange={(e) => setR({ ...r, address: e.target.value })} className="w-40 font-mono" /></Field>
          <Field label="For" htmlFor="ip-l"><Input id="ip-l" value={r.label} onChange={(e) => setR({ ...r, label: e.target.value })} placeholder="Core switch" /></Field>
          <Field label="Note" htmlFor="ip-n"><Input id="ip-n" value={r.note} onChange={(e) => setR({ ...r, note: e.target.value })} placeholder="optional" /></Field>
          <Button disabled={!r.address || !r.label} loading={reserve.isPending} onClick={() => reserve.mutate()}>Reserve</Button>
        </div>
      )}
      {(reserve.error || unreserve.error) && <div className="mb-3"><Alert>{errorMessage(reserve.error ?? unreserve.error)}</Alert></div>}
      <Table>
        <THead><Th>Address</Th><Th>Used by</Th><Th>What</Th><Th /></THead>
        <TBody>
          {d.data.used.length === 0 && <EmptyRow cols={4}>No address in use.</EmptyRow>}
          {d.data.used.map((u, i) => (
            <tr key={`${u.address}${i}`}>
              <Td className="font-mono text-xs">{u.address}</Td>
              <Td>{u.link ? <Link to={u.link} className="text-indigo-600 hover:underline dark:text-indigo-400">{u.label}</Link> : u.label}</Td>
              <Td className="text-xs">{u.kind}</Td>
              <Td className="text-right">{u.reservationId && can('network.write') && <Button size="sm" variant="ghost" onClick={() => unreserve.mutate(u.reservationId!)}>Free it</Button>}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

export function IpamPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ cidr: '', role: 'CUSTOMER', gateway: '', vlan: '', description: '' });
  const nets = useQuery({ queryKey: ['ipam'], queryFn: () => api.get<Net[]>('/ipam') });
  const add = useMutation({ mutationFn: () => api.post<Net>('/ipam', { cidr: f.cidr, role: f.role, gateway: f.gateway || undefined, vlan: f.vlan ? Number(f.vlan) : null, description: f.description || undefined }), onSuccess: (n) => { setAdding(false); setF({ cidr: '', role: 'CUSTOMER', gateway: '', vlan: '', description: '' }); void qc.invalidateQueries({ queryKey: ['ipam'] }); setOpen(n.id); } });
  const all = nets.data ?? [];
  const list = all.filter((n) => (!role || n.role === role) && (!q || `${n.cidr} ${n.gateway ?? ''} ${n.vlan ?? ''} ${n.description ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  const totalSize = all.reduce((s, n) => s + n.size, 0);
  const totalUsed = all.reduce((s, n) => s + n.used, 0);
  return (
    <>
      <PageHeader title="IP address management" description="Your networks and what uses each address: customer static IPs, routers, OLTs, gateways and reservations" actions={<div className="flex gap-2"><Button variant="secondary" onClick={() => void nets.refetch()}><RefreshCw size={15} aria-hidden /> Refresh</Button>{can('network.write') && <Button onClick={() => setAdding(!adding)}><Plus size={15} aria-hidden /> Add network</Button>}</div>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="All networks" value={all.length} hint={`${totalUsed} of ${totalSize} addresses used (${totalSize ? Math.round((totalUsed / totalSize) * 100) : 0}%)`} />
        <StatTile label="Active" value={all.filter((n) => n.isActive).length} tone="good" hint="In use for allocation" />
        <StatTile label="Nearly full (80 %+)" value={all.filter((n) => n.pct >= 80).length} tone={all.some((n) => n.pct >= 80) ? 'warn' : undefined} hint="Add a network before they run out" />
        <StatTile label="Inactive" value={all.filter((n) => !n.isActive).length} hint="Switched off" />
      </div>
      {adding && (
        <Card title="Add a network" className="mb-6">
          <div className="grid gap-3 sm:grid-cols-5">
            <Field label="Network (CIDR)" htmlFor="ia-c"><Input id="ia-c" value={f.cidr} onChange={(e) => setF({ ...f, cidr: e.target.value })} placeholder="10.20.0.0/24" className="font-mono" /></Field>
            <Field label="Role" htmlFor="ia-r"><Select id="ia-r" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <Field label="Gateway" htmlFor="ia-g"><Input id="ia-g" value={f.gateway} onChange={(e) => setF({ ...f, gateway: e.target.value })} placeholder="10.20.0.1" className="font-mono" /></Field>
            <Field label="VLAN" htmlFor="ia-v"><Input id="ia-v" type="number" value={f.vlan} onChange={(e) => setF({ ...f, vlan: e.target.value })} placeholder="optional" /></Field>
            <Field label="Description" htmlFor="ia-d"><Input id="ia-d" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="optional" /></Field>
          </div>
          {add.error && <div className="mt-3"><Alert>{errorMessage(add.error)}</Alert></div>}
          <div className="mt-3 flex gap-2"><Button disabled={!f.cidr} loading={add.isPending} onClick={() => add.mutate()}>Add</Button><Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button></div>
        </Card>
      )}
      {open && <NetworkDetail id={open} onClose={() => setOpen(null)} />}
      <Card actions={
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Search" placeholder="Search CIDR, gateway, VLAN…" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
          <Select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)} className="w-44"><option value="">All roles</option>{Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
          <Button size="sm" variant="secondary" disabled={!list.length} onClick={() => downloadCsv('networks.csv', [['CIDR', 'Role', 'Gateway', 'VLAN', 'Used', 'Size', 'Percent', 'Active', 'Description'], ...list.map((n) => [n.cidr, ROLES[n.role], n.gateway, n.vlan, n.used, n.size, n.pct, n.isActive ? 'yes' : 'no', n.description])])}>CSV</Button>
        </div>
      }>
        <Table>
          <THead><Th>CIDR</Th><Th>Role</Th><Th>Gateway</Th><Th>VLAN</Th><Th>Utilisation</Th><Th>Status</Th><Th /></THead>
          <TBody>
            {list.length === 0 && <EmptyRow cols={7}>{nets.isLoading ? 'Loading…' : 'No networks yet. Add one to start managing static IPs.'}</EmptyRow>}
            {list.map((n) => (
              <tr key={n.id}>
                <Td className="font-mono text-sm font-medium">{n.cidr}{n.description && <p className="font-sans text-xs font-normal text-slate-500">{n.description}</p>}</Td>
                <Td className="text-xs">{ROLES[n.role] ?? n.role}</Td>
                <Td className="font-mono text-xs">{n.gateway ?? '—'}</Td>
                <Td>{n.vlan ?? '—'}</Td>
                <Td className="w-56">
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="progressbar" aria-valuenow={n.pct} aria-valuemin={0} aria-valuemax={100}><div className={`h-full rounded-full ${n.pct >= 90 ? 'bg-red-500' : n.pct >= 80 ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${Math.max(n.pct, n.used ? 2 : 0)}%` }} /></div>
                  <p className="mt-1 text-xs text-slate-500">{n.used} of {n.size} ({n.pct}%)</p>
                </Td>
                <Td><Badge tone={n.isActive ? 'green' : 'slate'}>{n.isActive ? 'Active' : 'Inactive'}</Badge></Td>
                <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setOpen(n.id)}>Open</Button></Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
