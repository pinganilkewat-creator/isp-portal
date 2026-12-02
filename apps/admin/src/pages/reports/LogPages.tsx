import { AUDIT_CATEGORIES, formatBytes, formatDuration, type AcctLogReport, type AuditEntry, type AuditStats, type AuthLogReport, type Paginated, type RouterDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Input, Select } from '@isp/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, downloadCsv, EmptyRow, Pagination, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');

function useRouters() {
  const { api } = useStaff();
  return useQuery({ queryKey: ['routers'], queryFn: () => api.get<RouterDto[]>('/routers') }).data ?? [];
}

function UserLink({ username, customerId }: { username: string; customerId: string | null }) {
  return customerId ? <Link to={`/customers/${customerId}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{username}</Link> : <span className="font-medium">{username || '—'}</span>;
}

export function RadiusAuthPage() {
  const { api } = useStaff();
  const routers = useRouters();
  const [f, setF] = useState(() => ({ hours: 24, q: new URLSearchParams(location.search).get('q') ?? '', result: '', nas: '', reason: '' }));
  const [page, setPage] = useState(1);
  const [live, setLive] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPage(1); };
  const r = useQuery({ queryKey: ['auth-log', f, page], queryFn: () => api.get<AuthLogReport>('/logs/auth', { ...f, page, pageSize: 25 }), placeholderData: keepPreviousData, refetchInterval: live ? 10_000 : false });
  const d = r.data;
  return (
    <>
      <PageHeader
        title="RADIUS logins"
        description="Every PPPoE login attempt: who, from which router, and why it was refused."
        actions={
          <div className="flex gap-2">
            <Button variant={live ? 'primary' : 'secondary'} onClick={() => setLive(!live)}>{live ? 'Live: on' : 'Live: off'}</Button>
            <Button variant="secondary" onClick={() => void r.refetch()} aria-label="Refresh"><RefreshCw size={14} className={r.isFetching ? 'animate-spin' : ''} /></Button>
            <Button variant="secondary" disabled={!d?.items.length} onClick={() => downloadCsv('radius-logins.csv', [['Time', 'Username', 'NAS', 'NAS IP', 'Result', 'Reason', 'Router MAC'], ...d!.items.map((x) => [x.at, x.username, x.nasName, x.nasIp, x.accepted ? 'Access-Accept' : 'Access-Reject', x.reason, x.mac])])}>Export page</Button>
          </div>
        }
      />
      {r.error && <div className="mb-4"><Alert>{errorMessage(r.error)}</Alert></div>}
      {d && (
        <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label={`Attempts (last ${d.hours} h)`} value={d.attempts.toLocaleString()} active={!f.result} onClick={() => set({ result: '' })} />
          <StatTile label="Accepted" value={d.accepted.toLocaleString()} tone="good" active={f.result === 'accept'} onClick={() => set({ result: 'accept' })} />
          <StatTile label="Rejected" value={d.rejected.toLocaleString()} tone={d.rejected ? 'bad' : undefined} active={f.result === 'reject'} onClick={() => set({ result: 'reject' })} />
          <StatTile label="Distinct users" value={d.distinctUsers.toLocaleString()} />
        </div>
      )}
      <Card className="mb-4">
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Search" placeholder="Username, NAS IP, router MAC" value={f.q} onChange={(e) => set({ q: e.target.value })} className="w-60" />
          <Select aria-label="Period" value={f.hours} onChange={(e) => set({ hours: Number(e.target.value) })} className="w-36"><option value={1}>Last hour</option><option value={6}>Last 6 hours</option><option value={24}>Last 24 hours</option><option value={72}>Last 3 days</option><option value={168}>Last 7 days</option></Select>
          <Select aria-label="NAS" value={f.nas} onChange={(e) => set({ nas: e.target.value })} className="w-40"><option value="">All routers</option>{routers.map((x) => <option key={x.id} value={x.nasIp}>{x.name}</option>)}</Select>
        </div>
        {d && d.reasons.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-500">By reason</span>
            <button type="button" onClick={() => set({ reason: '' })} className={`rounded-full px-3 py-0.5 ${!f.reason ? 'bg-indigo-600 text-white' : 'ring-1 ring-slate-200 dark:ring-slate-700'}`}>All {d.attempts}</button>
            {d.reasons.map((x) => (
              <button key={x.reason} type="button" onClick={() => set({ reason: x.reason })} className={`rounded-full px-3 py-0.5 ${f.reason === x.reason ? 'bg-indigo-600 text-white' : x.reason === 'Authentication successful' ? 'text-green-700 ring-1 ring-green-200 dark:text-green-400 dark:ring-green-900' : 'text-red-700 ring-1 ring-red-200 dark:text-red-400 dark:ring-red-900'}`}>
                {x.reason} {x.count}
              </button>
            ))}
          </div>
        )}
      </Card>
      <Card>
        <Table>
          <THead><Th>Time</Th><Th>Username</Th><Th>NAS</Th><Th>Result</Th><Th>Reason</Th><Th>Router MAC</Th><Th /></THead>
          <TBody>
            {d?.items.length === 0 && <EmptyRow cols={7}>No login attempts match.</EmptyRow>}
            {d?.items.map((x) => (
              <Fragment key={x.id}>
                <tr>
                  <Td className="whitespace-nowrap font-mono text-xs">{time(x.at)}</Td>
                  <Td><UserLink username={x.username} customerId={x.customerId} /></Td>
                  <Td className="text-xs">{x.nasName ?? '—'}<p className="font-mono text-slate-500">{x.nasIp}</p></Td>
                  <Td><Badge tone={x.accepted ? 'green' : 'red'}>{x.accepted ? 'Accepted' : 'Rejected'}</Badge></Td>
                  <Td className={`text-xs ${x.accepted ? 'text-slate-500' : 'text-red-600 dark:text-red-400'}`}>{x.reason}</Td>
                  <Td className="font-mono text-xs">{x.mac || '—'}</Td>
                  <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? 'Hide' : 'View'}</Button></Td>
                </tr>
                {open === x.id && (
                  <tr>
                    <td colSpan={7} className="bg-slate-50 px-5 py-3 text-xs dark:bg-slate-950">
                      <p><strong>{x.username}</strong> tried to log in through {x.nasName ?? 'an unknown router'} ({x.nasIp}) from router MAC {x.mac || 'unknown'} at {new Date(x.at).toLocaleString()}.</p>
                      <p className="mt-1">{x.accepted ? 'The login was accepted.' : `It was refused: ${x.reason}.`} {!x.customerId && 'No customer has this username.'}</p>
                      {x.reason === 'Router not allowed (MAC lock)' && <p className="mt-1 text-slate-500">The customer is locked to another router MAC. Clear or update “Lock to router MAC” on their page if they changed routers.</p>}
                      {x.reason === 'Unknown username' && <p className="mt-1 text-slate-500">Fix the PPPoE username on this router (ONT devices → WAN: VLAN and PPPoE), or disable it.</p>}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </TBody>
        </Table>
        {d && <Pagination page={page} pageSize={d.pageSize} total={d.total} onPage={setPage} />}
      </Card>
    </>
  );
}

export function SessionLogPage() {
  const { api } = useStaff();
  const routers = useRouters();
  const [f, setF] = useState(() => ({ days: 7, q: new URLSearchParams(location.search).get('q') ?? '', status: '', nas: '' }));
  const [page, setPage] = useState(1);
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPage(1); };
  const r = useQuery({ queryKey: ['acct-log', f, page], queryFn: () => api.get<AcctLogReport>('/logs/sessions', { ...f, page, pageSize: 25 }), placeholderData: keepPreviousData });
  const d = r.data;
  return (
    <>
      <PageHeader
        title="Session log"
        description="PPPoE sessions from RADIUS accounting: when each started and stopped, the address it had and how much it used."
        actions={<Button variant="secondary" disabled={!d?.items.length} onClick={() => downloadCsv('sessions.csv', [['Session', 'Username', 'IP', 'MAC', 'NAS', 'Status', 'Started', 'Stopped', 'Duration (s)', 'Upload bytes', 'Download bytes', 'Stop cause'], ...d!.items.map((x) => [x.sessionId, x.username, x.ip, x.mac, x.nasName ?? x.nasIp, x.active ? 'Active' : 'Stopped', x.startedAt, x.stoppedAt, x.durationSec, x.uploadBytes, x.downloadBytes, x.terminateCause])])}>Export page</Button>}
      />
      {r.error && <div className="mb-4"><Alert>{errorMessage(r.error)}</Alert></div>}
      {d && (
        <div className="mb-4 grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <StatTile label="All sessions" value={d.sessions.toLocaleString()} active={!f.status} onClick={() => set({ status: '' })} />
          <StatTile label="Active now" value={d.active.toLocaleString()} tone="good" active={f.status === 'active'} onClick={() => set({ status: 'active' })} />
          <StatTile label="Stopped" value={d.stopped.toLocaleString()} active={f.status === 'stopped'} onClick={() => set({ status: 'stopped' })} />
          <StatTile label="Uploaded" value={formatBytes(d.uploadBytes)} />
          <StatTile label="Downloaded" value={formatBytes(d.downloadBytes)} />
        </div>
      )}
      <Card
        actions={
          <div className="flex flex-wrap gap-2">
            <Input aria-label="Search" placeholder="Username, IP, MAC, session" value={f.q} onChange={(e) => set({ q: e.target.value })} className="w-56" />
            <Select aria-label="NAS" value={f.nas} onChange={(e) => set({ nas: e.target.value })} className="w-36"><option value="">All routers</option>{routers.map((x) => <option key={x.id} value={x.nasIp}>{x.name}</option>)}</Select>
            <Select aria-label="Period" value={f.days} onChange={(e) => set({ days: Number(e.target.value) })} className="w-32"><option value={1}>Last day</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></Select>
          </div>
        }
      >
        <Table>
          <THead><Th>Session</Th><Th>Username</Th><Th>IP address</Th><Th>NAS</Th><Th>Status</Th><Th>Duration</Th><Th>Up / down</Th><Th>Stop cause</Th></THead>
          <TBody>
            {d?.items.length === 0 && <EmptyRow cols={8}>No sessions match.</EmptyRow>}
            {d?.items.map((x) => (
              <tr key={x.id}>
                <Td className="font-mono text-xs">#{x.id}<p className="text-slate-500">{x.sessionId}</p></Td>
                <Td><UserLink username={x.username} customerId={x.customerId} /><p className="text-xs text-slate-500">{time(x.startedAt)}</p></Td>
                <Td className="font-mono text-xs">{x.ip || '—'}<p className="text-slate-500">{x.mac}</p></Td>
                <Td className="text-xs">{x.nasName ?? '—'}<p className="font-mono text-slate-500">{x.nasIp}</p></Td>
                <Td><Badge tone={x.active ? 'green' : 'slate'}>{x.active ? 'Active' : 'Stopped'}</Badge></Td>
                <Td className="whitespace-nowrap text-xs">{formatDuration(x.durationSec)}</Td>
                <Td className="whitespace-nowrap font-mono text-xs">↑ {formatBytes(x.uploadBytes)}<p>↓ {formatBytes(x.downloadBytes)}</p></Td>
                <Td className="font-mono text-xs">{x.active ? 'In progress' : x.terminateCause || '—'}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        {d && <Pagination page={page} pageSize={d.pageSize} total={d.total} onPage={setPage} />}
        <p className="mt-3 text-xs text-slate-500">Open sessions of any age, plus closed ones that started in the period. Upload and download are from the customer's side.</p>
      </Card>
    </>
  );
}

export function AuditPage() {
  const { api } = useStaff();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const stats = useQuery({ queryKey: ['audit-stats'], queryFn: () => api.get<AuditStats>('/audit-stats', { days: 30 }) });
  const audit = useQuery({ queryKey: ['audit', page, q, category], queryFn: () => api.get<Paginated<AuditEntry>>('/audit', { page, pageSize: 50, q, category }), placeholderData: keepPreviousData });
  const summary = (a: AuditEntry) => {
    const m = a.meta ?? {};
    if (typeof m.summary === 'string') return m.summary;
    return [a.entityType && `${a.entityType} ${a.entityId ?? ''}`, Object.keys(m).length ? JSON.stringify(m) : ''].filter(Boolean).join(' · ');
  };
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every sign-in and change, newest first. Counts are for the last 30 days."
        actions={<Button variant="secondary" disabled={!audit.data?.items.length} onClick={() => downloadCsv('audit-log.csv', [['ID', 'When', 'Who', 'Kind', 'Action', 'Details', 'IP'], ...audit.data!.items.map((a) => [a.id, a.createdAt, a.actorLabel, a.actorKind, a.action, summary(a), a.ip])])}>Export page</Button>}
      />
      {stats.data && (
        <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <StatTile label="All events" value={stats.data.total.toLocaleString()} active={!category} onClick={() => { setCategory(''); setPage(1); }} />
          {stats.data.categories.map((c) => <StatTile key={c.key} label={c.label} value={c.count.toLocaleString()} active={category === c.key} onClick={() => { setCategory(c.key); setPage(1); }} />)}
        </div>
      )}
      <Card title={audit.data ? `${audit.data.total.toLocaleString()} entries` : 'Entries'} actions={<Input aria-label="Search" placeholder="Search who, action or IP" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-56" />}>
        {audit.isError ? (
          <Alert>{errorMessage(audit.error)}</Alert>
        ) : (
          <Table>
            <THead><Th>ID</Th><Th>When</Th><Th>Who</Th><Th>Action</Th><Th>Details</Th><Th>IP</Th></THead>
            <TBody>
              {audit.data?.items.length === 0 && <EmptyRow cols={6}>No entries match.</EmptyRow>}
              {audit.data?.items.map((a) => (
                <tr key={a.id} className="align-top">
                  <Td className="font-mono text-xs text-slate-500">#{a.id}</Td>
                  <Td className="whitespace-nowrap text-xs">{new Date(a.createdAt).toLocaleString()}</Td>
                  <Td>{a.actorLabel ?? '—'}<p className="text-xs text-slate-400">{a.actorKind}</p></Td>
                  <Td><span className={`rounded px-1.5 py-0.5 font-mono text-xs ${a.action.includes('failed') || a.action.includes('reject') ? 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300' : 'bg-slate-100 dark:bg-slate-800'}`}>{a.action}</span></Td>
                  <Td className="max-w-md break-all text-xs text-slate-600 dark:text-slate-400">{summary(a)}</Td>
                  <Td className="font-mono text-xs text-slate-500">{a.ip ?? '—'}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
        {audit.data && <Pagination page={page} pageSize={audit.data.pageSize} total={audit.data.total} onPage={setPage} />}
      </Card>
      <p className="mt-3 text-xs text-slate-500">Categories: {AUDIT_CATEGORIES.map((c) => c.label).join(', ')}.</p>
    </>
  );
}
