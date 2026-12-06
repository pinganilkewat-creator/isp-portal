import {
  INFORM_BUCKETS,
  validateAcsTag,
  type AcsBulkAction,
  type AcsBulkResult,
  type AcsFaultDto,
  type AcsOverview,
  type AcsSettingsDto,
  type DeviceListItem,
  type FirmwareFile,
  type OpticalThresholds,
  type Paginated,
} from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, OpticalBadge, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, EmptyRow, OnlineDot, Pagination, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';
import { FirmwareTab } from './FirmwareTab';
import { AcsScriptsCard } from './AcsScripts';
import { ProfilesTab } from './ProfilesTab';
import { TemplatesTab } from './TemplatesTab';

export const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
};

export function useThresholds() {
  const { api } = useStaff();
  return useQuery({ queryKey: ['optical-thresholds'], queryFn: () => api.get<OpticalThresholds>('/settings/optical-thresholds') }).data;
}

/** Filters for the ONTs tab live in the URL so overview cards can link to them. */
function useFilters() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const set = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) v ? p.set(k, v) : p.delete(k);
    setParams(p, { replace: true });
  };
  return { tab: get('tab') || 'overview', seen: get('seen'), signal: get('signal'), status: get('status'), model: get('model'), tag: get('tag'), q: get('q'), set };
}

function SyncButton() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const sync = useMutation({
    mutationFn: () => api.post<{ devices: number; linked: number; missing: number; weakDropped: number; newFaults: number }>('/acs/sync'),
    onSuccess: () => void qc.invalidateQueries(),
  });
  if (!can('devices.write')) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant="secondary" loading={sync.isPending} onClick={() => sync.mutate()}><RefreshCw size={15} aria-hidden /> Sync now</Button>
      {sync.data && <span className="text-xs text-green-700 dark:text-green-400">{sync.data.devices} ONTs · {sync.data.linked} newly linked · {sync.data.weakDropped} newly weak · {sync.data.newFaults} new faults</span>}
      {sync.error && <span className="max-w-80 text-right text-xs text-red-600">{errorMessage(sync.error)}</span>}
    </div>
  );
}

// ───────────────────────── Overview ─────────────────────────

function OverviewTab() {
  const { api } = useStaff();
  const f = useFilters();
  const o = useQuery({ queryKey: ['acs-overview'], queryFn: () => api.get<AcsOverview>('/acs/overview'), refetchInterval: 60_000 });
  if (!o.data) return <Card>{o.error ? <Alert>{errorMessage(o.error)}</Alert> : 'Loading…'}</Card>;
  const d = o.data;
  const offline = d.total - d.buckets.online;
  const max = Math.max(1, ...INFORM_BUCKETS.map((b) => d.buckets[b.key]));
  const open = (filters: Record<string, string>) => f.set({ tab: 'onts', seen: '', signal: '', status: '', model: '', tag: '', q: '', ...filters });
  return (
    <div className="space-y-6">
      {!d.acsEnabled && <Alert tone="info">GenieACS is not connected yet. Set the NBI URL under Settings.</Alert>}
      {d.lastSyncError && <Alert>Last sync failed: {d.lastSyncError}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Total devices" value={d.total.toLocaleString()} hint={`${d.unlinked} not linked to a customer${d.missing ? ` · ${d.missing} gone from GenieACS` : ''}`} onClick={() => open({})} />
        <StatTile label={`Online now (< ${d.onlineMinutes} min)`} value={d.buckets.online.toLocaleString()} tone="good" hint={d.total ? `${Math.round((d.buckets.online / d.total) * 100)}% of the fleet` : undefined} onClick={() => open({ seen: 'online' })} />
        <StatTile label="Offline" value={offline.toLocaleString()} tone={offline ? 'warn' : undefined} hint="Not heard from inside the online window" onClick={() => open({ status: 'offline' })} />
        <StatTile label="Active faults" value={d.faults} tone={d.faults ? 'bad' : undefined} hint="Unresolved TR-069 faults" onClick={() => f.set({ tab: 'faults' })} />
      </div>

      <Card title="Last contact" actions={<span className="text-xs text-slate-500">{d.lastSyncAt ? `Synced ${ago(d.lastSyncAt)}` : 'Not synced yet'}</span>}>
        <p className="mb-4 text-sm text-slate-500">Click a row to see those ONTs.</p>
        <ul className="space-y-1.5" aria-label="ONTs by time since last contact">
          {INFORM_BUCKETS.map((b) => {
            const n = d.buckets[b.key];
            return (
              <li key={b.key}>
                <button type="button" onClick={() => open({ seen: b.key })} className="group grid w-full grid-cols-[8.5rem_1fr_4rem] items-center gap-3 rounded-md px-1 py-0.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50" title={`${b.label}: ${n} ONTs`}>
                  <span className="text-slate-600 dark:text-slate-300">{b.label}</span>
                  <span className="h-4 overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800">
                    <span className={`block h-full rounded-r-[4px] ${b.key === 'online' ? 'bg-emerald-500' : 'bg-indigo-500/80'} group-hover:opacity-80`} style={{ width: `${n ? Math.max((n / max) * 100, 1.5) : 0}%` }} />
                  </span>
                  <span className="text-right tabular-nums text-slate-700 dark:text-slate-200">{n.toLocaleString()}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </Card>

      <div>
        <h2 className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-200">Optical signal health</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Good (> -25 dBm)" value={d.signal.good} tone="good" onClick={() => open({ signal: 'good' })} />
          <StatTile label="Needs maintenance (-25 to -26.99)" value={d.signal.maintenance} tone={d.signal.maintenance ? 'warn' : undefined} onClick={() => open({ signal: 'maintenance' })} />
          <StatTile label="Low / weak power (≤ -27 dBm)" value={d.signal.weak} tone={d.signal.weak ? 'bad' : undefined} onClick={() => open({ signal: 'weak' })} />
          <StatTile label="No reading" value={d.signal.unknown} hint={d.signal.overload ? `${d.signal.overload} too strong (overload)` : 'No profile or not read yet'} onClick={() => open({ signal: 'unknown' })} />
        </div>
        <p className="mt-2 text-xs text-slate-500">Bands follow Settings → Optical thresholds.</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Models">
          <Table>
            <THead><Th>Model</Th><Th className="text-right">ONTs</Th></THead>
            <TBody>
              {d.models.length === 0 && <EmptyRow cols={2}>None yet</EmptyRow>}
              {d.models.map((m) => <tr key={m.model}><Td><button type="button" className="text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => open({ model: m.model })}>{m.model}</button></Td><Td className="text-right tabular-nums">{m.count}</Td></tr>)}
            </TBody>
          </Table>
        </Card>
        <Card title="Tags">
          <div className="flex flex-wrap gap-2">
            {d.tags.length === 0 && <span className="text-sm text-slate-500">No tags yet</span>}
            {d.tags.map((t) => <button key={t.tag} type="button" onClick={() => open({ tag: t.tag })} className="rounded-full bg-indigo-50 px-3 py-1 text-sm text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950 dark:text-indigo-300">{t.tag} <span className="tabular-nums opacity-70">{t.count}</span></button>)}
          </div>
        </Card>
      </div>
    </div>
  );
}

// ───────────────────────── ONTs ─────────────────────────

function BulkLink({ onDone }: { onDone(): void }) {
  const { api } = useStaff();
  const [text, setText] = useState('');
  const run = useMutation({ mutationFn: () => api.post<{ line: number; input: string; ok: boolean; message: string }[]>('/devices/bulk-link', { text }), onSuccess: onDone });
  return (
    <Card title="Link ONTs to customers in bulk" className="mb-6">
      <p className="mb-2 text-sm text-slate-600 dark:text-slate-400">
        One per line: <code className="font-mono text-xs">ONT serial,customer</code>. The customer can be an account number (C000123) or a PPPoE username. ONTs are linked automatically by the PPPoE username they report, or by the serial the OLT registered for a customer, so you only need this for the rest.
      </p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} placeholder={'serial,customer\n48575443A1B2C3D4,C000123\nZTEGC0FFEE12,ram.sharma'} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-600 dark:bg-slate-900" />
      <div className="mt-3 flex gap-2"><Button onClick={() => run.mutate()} loading={run.isPending} disabled={!text.trim()}>Link</Button></div>
      {run.error && <div className="mt-3"><Alert>{errorMessage(run.error)}</Alert></div>}
      {run.data && (
        <ul className="mt-4 max-h-60 space-y-1 overflow-auto text-xs">
          {run.data.map((r) => <li key={r.line} className={r.ok ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>Line {r.line} <span className="font-mono">{r.input}</span>: {r.message}</li>)}
        </ul>
      )}
    </Card>
  );
}

function BulkBar({ ids, onDone }: { ids: string[]; onDone(): void }) {
  const { api } = useStaff();
  const [tag, setTag] = useState('');
  const [fileId, setFileId] = useState('');
  const files = useQuery({ queryKey: ['firmware-files'], queryFn: () => api.get<FirmwareFile[]>('/firmware/files'), retry: false });
  const run = useMutation({ mutationFn: (body: { action: AcsBulkAction; tag?: string; fileId?: string; confirm?: boolean }) => api.post<AcsBulkResult>('/acs/bulk', { ids, ...body }), onSuccess: onDone });
  const n = ids.length;
  const tagErr = tag ? validateAcsTag(tag) : null;
  return (
    <div className="mb-3 rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 dark:border-indigo-900 dark:bg-indigo-950/30">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <strong>{n} selected</strong>
        <Button size="sm" variant="secondary" loading={run.isPending && run.variables?.action === 'summon'} onClick={() => run.mutate({ action: 'summon' })}>Summon / refresh</Button>
        <Button size="sm" variant="secondary" loading={run.isPending && run.variables?.action === 'reboot'} onClick={() => confirm(`Reboot ${n} ONTs? Their customers lose internet for about 2 minutes.`) && run.mutate({ action: 'reboot', confirm: true })}>Reboot</Button>
        <span className="mx-1 h-5 w-px bg-slate-300 dark:bg-slate-700" />
        <Input aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value.trim())} placeholder="Tag" className="w-32" />
        <Button size="sm" variant="secondary" disabled={!tag || Boolean(tagErr)} onClick={() => run.mutate({ action: 'tag', tag })}>Push tag</Button>
        <Button size="sm" variant="secondary" disabled={!tag || Boolean(tagErr)} onClick={() => run.mutate({ action: 'untag', tag })}>Remove tag</Button>
        <span className="mx-1 h-5 w-px bg-slate-300 dark:bg-slate-700" />
        <Select aria-label="Firmware file" value={fileId} onChange={(e) => setFileId(e.target.value)} className="w-48">
          <option value="">Firmware file…</option>
          {files.data?.map((f) => <option key={f.id} value={f.id}>{f.id}{f.productClass ? ` (${f.productClass})` : ''}</option>)}
        </Select>
        <Button size="sm" variant="secondary" disabled={!fileId} onClick={() => confirm(`Send ${fileId} to ${n} ONTs? They reboot when the upgrade finishes.`) && run.mutate({ action: 'firmware', fileId, confirm: true })}>Upgrade</Button>
        <span className="mx-1 h-5 w-px bg-slate-300 dark:bg-slate-700" />
        <Button size="sm" variant="danger" onClick={() => confirm(`Delete ${n} ONTs from GenieACS? They reappear (unconfigured) if they contact GenieACS again.`) && run.mutate({ action: 'delete', confirm: true })}>Delete</Button>
      </div>
      {tagErr && <p className="mt-1 text-xs text-red-600">{tagErr}</p>}
      {run.error && <div className="mt-2"><Alert>{errorMessage(run.error)}</Alert></div>}
      {run.data && (
        <div className="mt-2 text-sm">
          <p className={run.data.failed ? 'text-amber-700 dark:text-amber-400' : 'text-green-700 dark:text-green-400'}>{run.data.ok} done{run.data.failed ? `, ${run.data.failed} failed` : ''}.</p>
          {run.data.failed > 0 && <ul className="mt-1 max-h-32 overflow-auto text-xs text-red-600">{run.data.results.filter((r) => !r.ok).map((r) => <li key={r.id}><span className="font-mono">{r.serial}</span>: {r.message}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}

function OntsTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const thresholds = useThresholds();
  const f = useFilters();
  const [page, setPage] = useState(1);
  const [bulk, setBulk] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const o = useQuery({ queryKey: ['acs-overview'], queryFn: () => api.get<AcsOverview>('/acs/overview') });
  const filters = { q: f.q, status: f.status, seen: f.seen, signal: f.signal, model: f.model, tag: f.tag };
  const list = useQuery({
    queryKey: ['devices', filters, page],
    queryFn: () => api.get<Paginated<DeviceListItem>>('/devices', { ...filters, page }),
    placeholderData: keepPreviousData,
  });
  const setFilter = (k: string, v: string) => { f.set({ [k]: v }); setPage(1); setSelected(new Set()); };
  const items = list.data?.items ?? [];
  const allOnPage = items.length > 0 && items.every((d) => selected.has(d.id));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const writable = can('devices.write');
  const active = Object.values(filters).some(Boolean);

  return (
    <>
      {bulk && <BulkLink onDone={() => void qc.invalidateQueries({ queryKey: ['devices'] })} />}
      <Card
        title={list.data ? `${list.data.total.toLocaleString()} ONTs` : 'ONTs'}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Search" placeholder="Serial, customer, PPPoE user" value={f.q} onChange={(e) => setFilter('q', e.target.value)} className="w-52" />
            {writable && <Button size="sm" variant="secondary" onClick={() => setBulk(!bulk)}>Bulk link</Button>}
          </div>
        }
      >
        <div className="mb-3 flex flex-wrap gap-2">
          <Select aria-label="Status" value={f.seen || f.status} onChange={(e) => { const v = e.target.value; f.set({ seen: INFORM_BUCKETS.some((b) => b.key === v) ? v : '', status: INFORM_BUCKETS.some((b) => b.key === v) ? '' : v }); setPage(1); setSelected(new Set()); }} className="w-44">
            <option value="">Any status</option>
            <option value="offline">Offline (any)</option>
            {INFORM_BUCKETS.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
            <option value="unlinked">Other portal (not linked)</option>
            <option value="missing">Gone from GenieACS</option>
          </Select>
          <Select aria-label="Signal health" value={f.signal} onChange={(e) => setFilter('signal', e.target.value)} className="w-48">
            <option value="">Any signal</option>
            <option value="good">Good</option>
            <option value="maintenance">Needs maintenance</option>
            <option value="weak">Low / weak power</option>
            <option value="overload">Too strong</option>
            <option value="unknown">No reading</option>
          </Select>
          <Select aria-label="Model" value={f.model} onChange={(e) => setFilter('model', e.target.value)} className="w-44">
            <option value="">Any model</option>
            {o.data?.models.map((m) => <option key={m.model} value={m.model}>{m.model} ({m.count})</option>)}
          </Select>
          <Select aria-label="Tag" value={f.tag} onChange={(e) => setFilter('tag', e.target.value)} className="w-40">
            <option value="">Any tag</option>
            {o.data?.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>)}
          </Select>
          {active && <Button size="sm" variant="ghost" onClick={() => { f.set({ q: '', status: '', seen: '', signal: '', model: '', tag: '' }); setPage(1); setSelected(new Set()); }}>Clear filters</Button>}
        </div>
        {writable && selected.size > 0 && <BulkBar ids={[...selected]} onDone={() => { void qc.invalidateQueries({ queryKey: ['devices'] }); void qc.invalidateQueries({ queryKey: ['acs-overview'] }); }} />}
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : (
          <Table>
            <THead>
              {writable && <Th className="w-8"><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={() => setSelected((s) => { const n = new Set(s); items.forEach((d) => (allOnPage ? n.delete(d.id) : n.add(d.id))); return n; })} className="h-4 w-4 rounded" /></Th>}
              <Th>ONT</Th>
              <Th>Customer</Th>
              <Th>Fiber signal</Th>
              <Th>Tags</Th>
              <Th>Last contact</Th>
            </THead>
            <TBody>
              {list.isLoading && <EmptyRow cols={6}>Loading…</EmptyRow>}
              {items.length === 0 && !list.isLoading && <EmptyRow cols={6}>No ONTs match. They appear after they contact GenieACS and a sync runs.</EmptyRow>}
              {items.map((d) => (
                <tr key={d.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${selected.has(d.id) ? 'bg-indigo-50/50 dark:bg-indigo-950/20' : ''}`}>
                  {writable && <Td><input type="checkbox" aria-label={`Select ${d.serialNumber}`} checked={selected.has(d.id)} onChange={() => toggle(d.id)} className="h-4 w-4 rounded" /></Td>}
                  <Td>
                    <Link to={`/devices/${d.id}`} className="flex items-center gap-2 font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                      <OnlineDot online={d.online} /> {d.manufacturer.replace(/ Technologies Co\., Ltd\.?$/, '')} {d.productClass}
                    </Link>
                    <p className="font-mono text-xs text-slate-500">
                      {d.serialNumber} {d.missing && <Badge tone="red">Gone</Badge>} {!d.profileName && <Badge tone="amber">No profile</Badge>}
                    </p>
                  </Td>
                  <Td>
                    {d.customerId ? (
                      <Link to={`/customers/${d.customerId}`} className="hover:underline">{d.customerName}</Link>
                    ) : d.portal === 'clash' ? (
                      <span title={`A customer here, ${d.clashCustomer?.name} (${d.clashCustomer?.code}), has the same username. This ONT logs in elsewhere, so it is probably a different person.`}>
                        <Badge tone="amber">Same username here</Badge>
                      </span>
                    ) : (
                      <Badge>Other portal</Badge>
                    )}
                    <p className="font-mono text-xs text-slate-500">{d.pppoeUsername ?? ''}</p>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {d.rxPowerDbm !== null && <span className="mr-2 tabular-nums">{d.rxPowerDbm.toFixed(2)} dBm</span>}
                    <OpticalBadge rx={d.rxPowerDbm} thresholds={thresholds} />
                  </Td>
                  <Td>{d.tags.map((t) => <Badge key={t} tone="indigo">{t}</Badge>)}</Td>
                  <Td className="whitespace-nowrap text-slate-600 dark:text-slate-400">{ago(d.lastInformAt)}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
        {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}

// ───────────────────────── Faults ─────────────────────────

function FaultsTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const r = useQuery({ queryKey: ['acs-faults'], queryFn: () => api.get<{ items: AcsFaultDto[]; live: boolean; error: string | null }>('/acs/faults') });
  const act = useMutation({
    mutationFn: ({ mode, ids }: { mode: 'retry' | 'clear'; ids: string[] }) => api.post<{ ok: number; failed: number }>(`/acs/faults/${mode}`, { ids }),
    onSuccess: () => { setSelected(new Set()); void qc.invalidateQueries({ queryKey: ['acs-faults'] }); void qc.invalidateQueries({ queryKey: ['acs-overview'] }); },
  });
  const items = r.data?.items ?? [];
  const writable = can('devices.write');
  const all = items.length > 0 && items.every((f) => selected.has(f.id));
  return (
    <Card
      title={`${items.length} active faults`}
      actions={
        <div className="flex flex-wrap gap-2">
          {writable && selected.size > 0 && (
            <>
              <Button size="sm" variant="secondary" loading={act.isPending && act.variables?.mode === 'retry'} onClick={() => act.mutate({ mode: 'retry', ids: [...selected] })}>Retry {selected.size}</Button>
              <Button size="sm" variant="danger" loading={act.isPending && act.variables?.mode === 'clear'} onClick={() => confirm(`Clear ${selected.size} faults? Their tasks are deleted and will not run again.`) && act.mutate({ mode: 'clear', ids: [...selected] })}>Clear {selected.size}</Button>
            </>
          )}
          <Button size="sm" variant="secondary" loading={r.isFetching} onClick={() => void r.refetch()}><RefreshCw size={14} aria-hidden /></Button>
        </div>
      }
    >
      {r.data && !r.data.live && <div className="mb-3"><Alert tone="info">Showing the last copy: {r.data.error}</Alert></div>}
      {act.error && <div className="mb-3"><Alert>{errorMessage(act.error)}</Alert></div>}
      {act.data && <div className="mb-3"><Alert tone={act.data.failed ? 'info' : 'success'}>{act.data.ok} done{act.data.failed ? `, ${act.data.failed} failed` : ''}.</Alert></div>}
      <p className="mb-3 text-xs text-slate-500">Retry deletes the fault so GenieACS tries again and pokes the ONT. Clear also deletes the failing task, so it will not run again.</p>
      <Table>
        <THead>
          {writable && <Th className="w-8"><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSelected(all ? new Set() : new Set(items.map((f) => f.id)))} className="h-4 w-4 rounded" /></Th>}
          <Th>Device</Th><Th>Customer</Th><Th>Code</Th><Th>Message</Th><Th>When</Th><Th className="text-right">Retries</Th><Th />
        </THead>
        <TBody>
          {items.length === 0 && <EmptyRow cols={8}>{r.isLoading ? 'Loading…' : 'No faults. 🎉'}</EmptyRow>}
          {items.map((f) => (
            <tr key={f.id} className="align-top">
              {writable && <Td><input type="checkbox" aria-label={`Select fault ${f.code}`} checked={selected.has(f.id)} onChange={() => setSelected((s) => { const n = new Set(s); n.has(f.id) ? n.delete(f.id) : n.add(f.id); return n; })} className="h-4 w-4 rounded" /></Td>}
              <Td>{f.deviceId ? <Link to={`/devices/${f.deviceId}`} className="font-mono text-xs text-indigo-600 hover:underline dark:text-indigo-400">{f.serial}</Link> : <span className="break-all font-mono text-xs">{f.acsDeviceId}</span>}<p className="text-xs text-slate-500">{f.model} · {f.channel}</p></Td>
              <Td>{f.customerId ? <Link to={`/customers/${f.customerId}`} className="hover:underline">{f.customerName}</Link> : <span className="text-slate-400">—</span>}</Td>
              <Td><Badge tone="red">{f.code}</Badge></Td>
              <Td className="max-w-md text-sm">
                {f.message}
                {f.detail && <button type="button" className="ml-2 text-xs text-indigo-600 hover:underline" onClick={() => setOpen(open === f.id ? null : f.id)}>{open === f.id ? 'Hide' : 'Detail'}</button>}
                {open === f.id && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs dark:bg-slate-900">{f.detail}</pre>}
              </Td>
              <Td className="whitespace-nowrap text-xs">{new Date(f.timestamp).toLocaleString()}</Td>
              <Td className="text-right tabular-nums">{f.retries}</Td>
              <Td className="whitespace-nowrap">
                {writable && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ mode: 'retry', ids: [f.id] })}>Retry</Button>
                    <Button size="sm" variant="ghost" onClick={() => act.mutate({ mode: 'clear', ids: [f.id] })}>Clear</Button>
                  </>
                )}
              </Td>
            </tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

// ───────────────────────── Settings ─────────────────────────

function SettingsTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ['acs-settings'], queryFn: () => api.get<AcsSettingsDto>('/acs/settings') });
  const [f, setF] = useState<{ url: string; username: string; password: string; syncMinutes: string; onlineMinutes: string; offlineAfterHours: string; managementVlan: string } | null>(null);
  const v = f ?? (s.data ? { url: s.data.url, username: s.data.username, password: '', syncMinutes: String(s.data.syncMinutes), onlineMinutes: String(s.data.onlineMinutes), offlineAfterHours: String(s.data.offlineAfterHours), managementVlan: s.data.managementVlan === null ? '' : String(s.data.managementVlan) } : null);
  const save = useMutation({
    mutationFn: () => api.put<AcsSettingsDto>('/acs/settings', { url: v!.url.trim(), username: v!.username, ...(v!.password ? { password: v!.password } : {}), syncMinutes: Number(v!.syncMinutes), onlineMinutes: Number(v!.onlineMinutes), offlineAfterHours: Number(v!.offlineAfterHours), managementVlan: v!.managementVlan.trim() ? Number(v!.managementVlan) : null }),
    onSuccess: () => { setF(null); void qc.invalidateQueries(); },
  });
  const test = useMutation({ mutationFn: () => api.post<{ ok: boolean; error: string | null }>('/acs/settings/test', { url: v!.url.trim(), username: v!.username, ...(v!.password ? { password: v!.password } : {}) }) });
  if (!v || !s.data) return <Card>{s.error ? <Alert>{errorMessage(s.error)}</Alert> : 'Loading…'}</Card>;
  const admin = can('settings.manage');
  const set = (k: keyof typeof v, val: string) => setF({ ...v, [k]: val });
  return (
    <div className="space-y-6">
      <Card title="GenieACS connection (NBI)">
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">The northbound API, normally port 7557 on the GenieACS server. {s.data.fromEnv && 'Now taken from GENIEACS_NBI_URL in .env; saving here overrides it.'}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="NBI URL" htmlFor="acs-url"><Input id="acs-url" disabled={!admin} value={v.url} onChange={(e) => set('url', e.target.value)} placeholder="http://10.0.0.5:7557" className="font-mono" /></Field>
          <Field label="Username (if NBI auth is on)" htmlFor="acs-user"><Input id="acs-user" disabled={!admin} value={v.username} onChange={(e) => set('username', e.target.value)} /></Field>
          <Field label="Password" htmlFor="acs-pw"><Input id="acs-pw" type="password" autoComplete="new-password" disabled={!admin} value={v.password} onChange={(e) => set('password', e.target.value)} placeholder={s.data.passwordSet ? '•••••••• saved — type to replace' : ''} /></Field>
        </div>
        {test.data && <div className="mt-3"><Alert tone={test.data.ok ? 'success' : 'danger'}>{test.data.ok ? 'GenieACS answered.' : test.data.error}</Alert></div>}
        {admin && <div className="mt-3"><Button variant="secondary" size="sm" loading={test.isPending} onClick={() => test.mutate()}>Test connection</Button></div>}
      </Card>
      <Card title="Sync and status">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Auto-sync every (minutes)" htmlFor="acs-sync" hint={s.data.lastSyncAt ? `Last sync ${ago(s.data.lastSyncAt)}${s.data.lastSyncError ? ` — failed: ${s.data.lastSyncError}` : ''}` : 'Not synced yet'}>
            <Input id="acs-sync" type="number" min="1" max="1440" disabled={!admin} value={v.syncMinutes} onChange={(e) => set('syncMinutes', e.target.value)} />
          </Field>
          <Field label="Online if informed within (minutes)" htmlFor="acs-on" hint="Match or exceed your ONTs' periodic inform interval">
            <Input id="acs-on" type="number" min="1" max="1440" disabled={!admin} value={v.onlineMinutes} onChange={(e) => set('onlineMinutes', e.target.value)} />
          </Field>
          <Field label="Offline alert after (hours)" htmlFor="acs-off" hint="Customer 'router offline' notices and staff alerts">
            <Input id="acs-off" type="number" min="0.25" step="0.25" disabled={!admin} value={v.offlineAfterHours} onChange={(e) => set('offlineAfterHours', e.target.value)} />
          </Field>
          <Field label="TR-069 management VLAN" htmlFor="acs-mvlan" hint="e.g. 881. WANs on it are locked, and no other WAN can be moved onto it. Empty: recognised by the TR069 service list or name only">
            <Input id="acs-mvlan" type="number" min="1" max="4094" disabled={!admin} value={v.managementVlan} onChange={(e) => set('managementVlan', e.target.value)} placeholder="Not set" />
          </Field>
        </div>
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
          Optical RX thresholds (Good &gt; -25 dBm, Needs maintenance -25 to -26.99, Critical ≤ -27) are under <Link to="/settings" className="text-indigo-600 hover:underline">Settings → Optical thresholds</Link>. The Telegram weak-signal alert uses the threshold on its task under <Link to="/notifications?tab=telegram" className="text-indigo-600 hover:underline">Notifications → Telegram bots</Link>.
        </p>
        {save.error && <div className="mt-3"><Alert>{errorMessage(save.error)}</Alert></div>}
        {save.isSuccess && !f && <div className="mt-3"><Alert tone="success">Saved</Alert></div>}
        {admin && <div className="mt-3"><Button loading={save.isPending} disabled={!f} onClick={() => save.mutate()}>Save</Button></div>}
      </Card>
    </div>
  );
}

const TABS = [
  ['overview', 'Overview'],
  ['onts', 'ONTs'],
  ['faults', 'Faults'],
  ['profiles', 'Vendor profiles'],
  ['templates', 'Provisioning'],
  ['firmware', 'Firmware'],
  ['settings', 'Settings'],
] as const;

export function DevicesPage() {
  const { api } = useStaff();
  const f = useFilters();
  const o = useQuery({ queryKey: ['acs-overview'], queryFn: () => api.get<AcsOverview>('/acs/overview'), refetchInterval: 60_000 });
  const tab = TABS.some(([k]) => k === f.tab) ? f.tab : 'overview';
  return (
    <>
      <PageHeader title="ONT devices (ACS)" description="Customer ONTs managed through GenieACS (TR-069)" actions={<SyncButton />} />
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800" role="tablist">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => f.set({ tab: key })}
            className={`-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2 text-sm ${tab === key ? 'border-indigo-600 font-medium text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
          >
            {label}
            {key === 'faults' && (o.data?.faults ?? 0) > 0 && <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white">{o.data!.faults}</span>}
          </button>
        ))}
      </div>
      {tab === 'overview' && <OverviewTab />}
      {tab === 'onts' && <OntsTab />}
      {tab === 'faults' && <FaultsTab />}
      {tab === 'profiles' && <ProfilesTab />}
      {tab === 'templates' && (
        <div className="space-y-6">
          <TemplatesTab />
          <AcsScriptsCard />
        </div>
      )}
      {tab === 'firmware' && <FirmwareTab />}
      {tab === 'settings' && <SettingsTab />}
    </>
  );
}
