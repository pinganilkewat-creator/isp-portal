import { OLT_ACTION_LABELS, OLT_MODELS, OLT_STATUS_LABELS, serialLabel, TAG_MODE_LABELS, type CustomerListItem, type OltActionDto, type OltAutofindDto, type OltDashboard, type OltDto, type OltModel, type OltOntDto, type OltStatus, type Paginated, type ProvisionAction, type ProvisionInput, type ProvisionPreview, type ProvisionResult, type RouterDto, type ScriptLine, type ServicePortDto, type TagMode } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, CheckCircle2, KeyRound, ListChecks, RefreshCw, Search, Server, Settings2, Tag, XCircle, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, downloadCsv, EmptyRow, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

const STATUS_TONE: Record<OltStatus, 'green' | 'red' | 'amber' | 'slate'> = { ONLINE: 'green', OFFLINE: 'red', AUTH_FAILED: 'red', HOSTKEY_MISMATCH: 'red', NO_CREDENTIALS: 'amber', UNKNOWN: 'slate' };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

function useOlts() {
  const { api } = useStaff();
  return useQuery({ queryKey: ['olts'], queryFn: () => api.get<OltDto[]>('/olts'), refetchInterval: 60_000 });
}

function OltSelect({ value, onChange, id, all }: { value: string; onChange(v: string): void; id: string; all?: string }) {
  const olts = useOlts();
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{all ?? '-- Select an OLT --'}</option>
      {olts.data?.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.host}{o.status !== 'ONLINE' ? ` (${OLT_STATUS_LABELS[o.status].toLowerCase()})` : ''}</option>)}
    </Select>
  );
}

function Script({ lines, warnings }: { lines: ScriptLine[]; warnings: string[] }) {
  return (
    <div className="space-y-3">
      {warnings.map((w, i) => <Alert key={i} tone="info">{w}</Alert>)}
      <ol className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-100">
        {lines.map((l, i) => (
          <li key={i} className="flex gap-3 py-0.5">
            <span className="w-6 shrink-0 text-right text-slate-500">{i + 1}</span>
            <span className="whitespace-pre">{l.cmd}</span>
            <span className="ml-auto shrink-0 pl-4 text-slate-500"># {l.note}</span>
          </li>
        ))}
      </ol>
      {lines.some((l) => l.cmd.includes('{ONT_ID}')) && <p className="text-xs text-slate-500">{'{ONT_ID}'} is replaced by the ONT ID the OLT gives on “ont add”.</p>}
    </div>
  );
}

function Result({ r }: { r: ProvisionResult }) {
  return (
    <div className="space-y-3">
      <Alert tone={r.ok ? 'success' : 'danger'}>
        {r.ok ? 'Done.' : `Stopped: ${r.error}`}
        {Object.keys(r.ontIds).length > 0 && <> ONT IDs: {Object.entries(r.ontIds).map(([sn, id]) => `${serialLabel(sn)} → ${id}`).join(', ')}</>}
      </Alert>
      <ol className="space-y-1 overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-100">
        {r.steps.map((s, i) => (
          <li key={i}>
            <span className={s.ok ? 'text-green-400' : 'text-red-400'}>{s.ok ? '✓' : '✗'}</span> <span className="whitespace-pre">{s.cmd}</span>
            {s.output && <pre className="ml-4 whitespace-pre-wrap text-slate-400">{s.output}</pre>}
          </li>
        ))}
      </ol>
    </div>
  );
}

// ───────────────────────── OLT Devices (list) ─────────────────────────

export function OltDevicesPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const olts = useOlts();
  const [q, setQ] = useState('');
  const poll = useMutation({ mutationFn: (id: string) => api.post<OltDto>(`/olts/${id}/poll`), onSettled: () => qc.invalidateQueries({ queryKey: ['olts'] }) });
  const list = (olts.data ?? []).filter((o) => !q || `${o.name} ${o.host} ${o.model}`.toLowerCase().includes(q.toLowerCase()));
  const d = olts.data ?? [];
  return (
    <>
      <PageHeader title="OLT Devices" description="Huawei OLTs: ONTs online, PON ports in use and whether the portal can log in. Register and provision ONTs under OLT provisioning." actions={<Link to="/olts/provisioning"><Button variant="secondary"><Zap size={15} aria-hidden /> OLT provisioning</Button></Link>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="All OLTs" value={d.length} hint={`${d.reduce((s, o) => s + o.ontsOnline, 0)} of ${d.reduce((s, o) => s + o.onts, 0)} ONTs online · ${d.reduce((s, o) => s + o.portsActive, 0)} of ${d.reduce((s, o) => s + o.gponPorts, 0)} ports active`} />
        <StatTile label="Online" value={d.filter((o) => o.status === 'ONLINE').length} tone="good" />
        <StatTile label="Offline / refused" value={d.filter((o) => ['OFFLINE', 'AUTH_FAILED', 'HOSTKEY_MISMATCH'].includes(o.status)).length} tone={d.some((o) => ['OFFLINE', 'AUTH_FAILED', 'HOSTKEY_MISMATCH'].includes(o.status)) ? 'bad' : undefined} />
        <StatTile label="Not reporting yet" value={d.filter((o) => o.status === 'UNKNOWN' || o.status === 'NO_CREDENTIALS').length} />
      </div>
      <Card
        title="OLT devices"
        actions={
          <div className="flex gap-2">
            <Input aria-label="Search" placeholder="Search by name, IP or model…" value={q} onChange={(e) => setQ(e.target.value)} className="w-60" />
            <Button variant="secondary" disabled={!list.length} onClick={() => downloadCsv('olts.csv', [['Name', 'IP', 'Model', 'Reached through', 'GPON ports', 'ONTs', 'Online', 'Status', 'Last poll'], ...list.map((o) => [o.name, o.host, o.model, o.viaRouterName ?? 'Direct', o.gponPorts, o.onts, o.ontsOnline, OLT_STATUS_LABELS[o.status], o.lastPollAt])])}>CSV</Button>
            {can('olt.provision') && <Link to="/olts/provisioning?tab=devices"><Button>Add OLT</Button></Link>}
          </div>
        }
      >
        {poll.error && <div className="mb-3"><Alert>{errorMessage(poll.error)}</Alert></div>}
        <Table>
          <THead><Th>Name</Th><Th>IP address</Th><Th>Model</Th><Th>Reached through</Th><Th className="text-right">Ports</Th><Th className="text-right">ONTs online</Th><Th>Status</Th><Th>Last poll</Th><Th /></THead>
          <TBody>
            {list.length === 0 && <EmptyRow cols={9}>{olts.isLoading ? 'Loading…' : 'No OLT registered yet. Use Add OLT to register one.'}</EmptyRow>}
            {list.map((o) => (
              <tr key={o.id}>
                <Td className="font-medium">{o.name}{o.version && <p className="text-xs font-normal text-slate-500">{o.version}</p>}</Td>
                <Td className="font-mono text-xs">{o.host}:{o.sshPort}</Td>
                <Td className="text-xs">{o.model}</Td>
                <Td className="text-xs">{o.viaRouterName ? `Router ${o.viaRouterName}` : 'Direct'}</Td>
                <Td className="text-right tabular-nums">{o.portsActive} / {o.gponPorts}</Td>
                <Td className="text-right tabular-nums">{o.ontsOnline} / {o.onts}{o.unregistered > 0 && <p className="text-xs text-amber-700">{o.unregistered} waiting</p>}</Td>
                <Td><Badge tone={STATUS_TONE[o.status]}>{OLT_STATUS_LABELS[o.status]}</Badge>{o.lastError && o.status !== 'ONLINE' && <p className="mt-1 max-w-56 text-xs text-red-600">{o.lastError}</p>}</Td>
                <Td className="whitespace-nowrap text-xs">{when(o.lastPollAt)}</Td>
                <Td className="whitespace-nowrap text-right">
                  <Button size="sm" variant="ghost" disabled={!o.hasCredentials} loading={poll.isPending && poll.variables === o.id} onClick={() => poll.mutate(o.id)}><RefreshCw size={14} aria-hidden /> Poll</Button>
                </Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}

// ───────────────────────── Provisioning tabs ─────────────────────────

function DashboardTab() {
  const { api } = useStaff();
  const d = useQuery({ queryKey: ['olt-dash'], queryFn: () => api.get<OltDashboard>('/olts/dashboard'), refetchInterval: 60_000 }).data;
  const af = useQuery({ queryKey: ['olt-autofind'], queryFn: () => api.get<OltAutofindDto[]>('/olts/autofind') });
  return (
    <div className="space-y-6">
      {d && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Managed OLTs" value={d.olts} hint={`${d.online} online · ${d.notReporting} not reporting`} />
          <StatTile label="ONTs online" value={`${d.ontsOnline} / ${d.onts}`} hint="From the last OLT poll" tone="good" />
          <StatTile label="PON ports active" value={`${d.portsActive} / ${d.portsTotal}`} hint="Across every OLT" />
          <StatTile label="Unregistered ONTs" value={d.unregistered} hint={d.unregistered ? 'Waiting to be registered' : 'None detected'} tone={d.unregistered ? 'warn' : undefined} />
        </div>
      )}
      <Card title={`Waiting to be registered (${af.data?.length ?? 0})`}>
        <Table>
          <THead><Th>Serial</Th><Th>OLT</Th><Th>Board/port</Th><Th>Model</Th><Th>Found</Th><Th /></THead>
          <TBody>
            {af.data?.length === 0 && <EmptyRow cols={6}>No unregistered ONT found on any OLT.</EmptyRow>}
            {af.data?.map((a) => (
              <tr key={`${a.oltId}${a.sn}`}>
                <Td className="font-mono text-xs">{serialLabel(a.sn)}<p className="text-slate-500">{a.sn}</p></Td>
                <Td>{a.oltName}</Td>
                <Td className="font-mono text-xs">{a.fsp}</Td>
                <Td className="text-xs">{a.equipmentId ?? '—'}</Td>
                <Td className="text-xs">{a.foundAt ?? '—'}</Td>
                <Td><Link to={`/olts/provisioning?tab=provision&olt=${a.oltId}&fsp=${a.fsp}&sn=${a.sn}`} className="text-sm text-indigo-600 hover:underline dark:text-indigo-400">Register →</Link></Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}

const MODES: [ProvisionAction, string, string][] = [
  ['register', 'New ONT', 'Register the ONT and tag its VLANs'],
  ['update', 'Existing ONT (add VLANs)', 'Add VLANs to an ONT already registered'],
  ['remove-vlans', 'Remove VLAN(s) only', 'Take VLANs off an ONT, keep it registered'],
  ['deregister', 'Fully deregister ONT', 'Remove all its VLANs and delete it from the OLT'],
];

function ProvisionTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [mode, setMode] = useState<ProvisionAction>('register');
  const [oltId, setOltId] = useState(params.get('olt') ?? '');
  const initFsp = (params.get('fsp') ?? '0/1/0').split('/').map(Number);
  const [f, setF] = useState({ frame: String(initFsp[0] ?? 0), slot: String(initFsp[1] ?? 1), port: String(initFsp[2] ?? 0), ontId: '', serials: params.get('sn') ?? '', lineProfileId: '', srvProfileId: '', gemport: '1', vlans: '', tagMode: 'translate' as TagMode, nativeVlan: '', description: '' });
  const [customer, setCustomer] = useState<CustomerListItem | null>(null);
  const [cq, setCq] = useState('');
  const found = useQuery({ queryKey: ['prov-cust', cq], queryFn: () => api.get<Paginated<CustomerListItem>>('/customers', { q: cq, pageSize: 5 }), enabled: cq.trim().length >= 2 && !customer });
  const autofind = useMutation({ mutationFn: () => api.post<OltAutofindDto[]>(`/olts/${oltId}/autofind`) });
  const body = (): ProvisionInput => ({
    action: mode,
    frame: Number(f.frame),
    slot: Number(f.slot),
    port: Number(f.port),
    ontId: f.ontId === '' ? null : Number(f.ontId),
    serials: f.serials.trim() ? [f.serials] : [],
    lineProfileId: f.lineProfileId === '' ? undefined : Number(f.lineProfileId),
    srvProfileId: f.srvProfileId === '' ? undefined : Number(f.srvProfileId),
    gemport: Number(f.gemport || 0),
    vlans: f.vlans.split(/[\s,]+/).filter(Boolean).map(Number),
    tagMode: f.tagMode,
    nativeVlan: f.nativeVlan ? Number(f.nativeVlan) : null,
    description: f.description || undefined,
    customerId: customer?.id ?? null,
  });
  const preview = useMutation({ mutationFn: () => api.post<ProvisionPreview>(`/olts/${oltId}/provision/preview`, body()), onSuccess: () => setStep(3) });
  const run = useMutation({ mutationFn: () => api.post<ProvisionResult>(`/olts/${oltId}/provision/run`, body()), onSuccess: () => { for (const k of ['olts', 'olt-dash', 'olt-autofind', 'olt-actions']) void qc.invalidateQueries({ queryKey: [k] }); } });
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); preview.reset(); run.reset(); };
  const needsProfiles = mode === 'register';
  const needsVlans = mode !== 'deregister';
  const ready = oltId && (mode === 'register' ? f.serials.trim() && f.lineProfileId !== '' && f.srvProfileId !== '' : f.ontId !== '' || f.serials.trim()) && (mode !== 'remove-vlans' || f.vlans.trim());
  if (!can('olt.provision')) return <Alert tone="info">You can look at OLTs, but registering ONTs needs the “Provision ONTs on OLTs” permission.</Alert>;

  return (
    <Card title="GPON provisioning & tagged VLAN setup">
      <div className="mb-5 flex flex-wrap gap-2 text-sm">
        {(['Locate & configure', 'Check', 'Review & confirm'] as const).map((t, i) => (
          <span key={t} className={`rounded-full px-3 py-1 ${step === i + 1 ? 'bg-indigo-600 text-white' : 'ring-1 ring-slate-200 dark:ring-slate-700'}`}>{i + 1} {t}</span>
        ))}
      </div>
      <div className="mb-6 grid gap-3 md:grid-cols-2">
        {[MODES.slice(0, 2), MODES.slice(2)].map((group, gi) => (
          <div key={gi} className={`rounded-xl border p-3 ${gi === 1 ? 'border-red-200 dark:border-red-900' : 'border-indigo-200 dark:border-indigo-900'}`}>
            <p className="mb-2 text-sm font-medium">{gi === 0 ? 'Register / update ONT & VLANs' : 'Undo / delete'}</p>
            <div className="grid grid-cols-2 gap-2">
              {group.map(([k, label, hint]) => (
                <button key={k} type="button" title={hint} aria-pressed={mode === k} onClick={() => { setMode(k); setStep(1); preview.reset(); run.reset(); }} className={`rounded-lg px-3 py-2 text-sm ${mode === k ? (gi === 1 ? 'bg-red-600 text-white' : 'bg-indigo-600 text-white') : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800'}`}>{label}</button>
              ))}
            </div>
          </div>
        ))}
      </div>

      {step !== 3 && (
        <div className="space-y-5">
          <p className="text-sm font-semibold">1. Locate</p>
          <Field label="Target Huawei OLT" htmlFor="pv-olt"><OltSelect id="pv-olt" value={oltId} onChange={(v) => { setOltId(v); preview.reset(); }} /></Field>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Frame" htmlFor="pv-f"><Input id="pv-f" type="number" min="0" value={f.frame} onChange={(e) => set({ frame: e.target.value })} /></Field>
            <Field label="Slot" htmlFor="pv-s"><Input id="pv-s" type="number" min="0" value={f.slot} onChange={(e) => set({ slot: e.target.value })} /></Field>
            <Field label="PON port" htmlFor="pv-p"><Input id="pv-p" type="number" min="0" value={f.port} onChange={(e) => set({ port: e.target.value })} /></Field>
            <Field label={`ONT ID ${mode === 'register' ? '(optional)' : ''}`} htmlFor="pv-id" hint={mode === 'register' ? 'Empty = the OLT picks' : 'Or give the serial below'}><Input id="pv-id" type="number" min="0" value={f.ontId} placeholder="Auto" onChange={(e) => set({ ontId: e.target.value })} /></Field>
          </div>
          <Field label={mode === 'register' ? 'ONT serials (one per line or comma-separated)' : 'ONT serial (to find it, instead of the ONT ID)'} htmlFor="pv-sn">
            <textarea id="pv-sn" rows={mode === 'register' ? 3 : 1} value={f.serials} onChange={(e) => set({ serials: e.target.value })} placeholder="485754432D33EFA4&#10;HWTC-B5A1AEB3" className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-600 dark:bg-slate-900" />
          </Field>
          {mode === 'register' && (
            <div>
              <Button size="sm" variant="secondary" disabled={!oltId} loading={autofind.isPending} onClick={() => autofind.mutate()}><RefreshCw size={14} aria-hidden /> Read autofind from the OLT</Button>
              {autofind.error && <div className="mt-2"><Alert>{errorMessage(autofind.error)}</Alert></div>}
              {autofind.data && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {autofind.data.length === 0 && <span className="text-sm text-slate-500">No unregistered ONT on this OLT.</span>}
                  {autofind.data.map((a) => (
                    <button key={a.sn} type="button" onClick={() => set({ frame: String(a.frame), slot: String(a.slot), port: String(a.port), serials: f.serials.includes(a.sn) ? f.serials : [f.serials.trim(), a.sn].filter(Boolean).join('\n') })} className="rounded-lg px-3 py-1.5 text-left text-xs ring-1 ring-slate-200 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800">
                      <span className="font-mono">{serialLabel(a.sn)}</span> · {a.fsp} · {a.equipmentId ?? '?'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {mode === 'register' && (
            <Field label="Customer (optional)" htmlFor="pv-cust" hint="Their PPPoE username becomes the ONT description, so the ONT is linked to them">
              {customer ? (
                <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"><span>{customer.fullName} <span className="font-mono text-slate-500">{customer.pppoeUsername}</span></span><Button size="sm" variant="ghost" onClick={() => setCustomer(null)}>Change</Button></div>
              ) : (
                <>
                  <Input id="pv-cust" value={cq} onChange={(e) => setCq(e.target.value)} placeholder="Name, username or phone" />
                  <ul className="mt-1 text-sm">{found.data?.items.map((c) => <li key={c.id}><button type="button" className="w-full rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => setCustomer(c)}>{c.fullName} <span className="font-mono text-slate-500">{c.pppoeUsername}</span></button></li>)}</ul>
                </>
              )}
            </Field>
          )}

          {needsVlans && <p className="pt-2 text-sm font-semibold">2. Configure</p>}
          {needsProfiles && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Line profile ID" htmlFor="pv-lp"><Input id="pv-lp" type="number" min="0" value={f.lineProfileId} onChange={(e) => set({ lineProfileId: e.target.value })} placeholder="Profile ID" /></Field>
              <Field label="Service profile ID" htmlFor="pv-sp"><Input id="pv-sp" type="number" min="0" value={f.srvProfileId} onChange={(e) => set({ srvProfileId: e.target.value })} placeholder="Profile ID" /></Field>
              <Field label="GEM port" htmlFor="pv-gem" hint="0 = let the service profile's VLAN mapping decide (use if the OLT says the GEM index does not exist)"><Input id="pv-gem" type="number" min="0" value={f.gemport} onChange={(e) => set({ gemport: e.target.value })} /></Field>
            </div>
          )}
          {needsVlans && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={mode === 'remove-vlans' ? 'VLANs to remove (comma-separated)' : 'Service VLANs (comma-separated)'} htmlFor="pv-vl"><Input id="pv-vl" value={f.vlans} onChange={(e) => set({ vlans: e.target.value })} placeholder="e.g. 100, 200" /></Field>
              {mode !== 'remove-vlans' && (
                <>
                  <Field label="VLAN tag mode" htmlFor="pv-tm"><Select id="pv-tm" value={f.tagMode} onChange={(e) => set({ tagMode: e.target.value as TagMode })}>{Object.entries(TAG_MODE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                  <Field label="Native VLAN (PVID, optional)" htmlFor="pv-nv" hint="Untagged VLAN on the ONT's LAN port 1"><Input id="pv-nv" type="number" value={f.nativeVlan} onChange={(e) => set({ nativeVlan: e.target.value })} placeholder="Optional" /></Field>
                </>
              )}
              {mode === 'update' && <Field label="GEM port" htmlFor="pv-gem2"><Input id="pv-gem2" type="number" min="0" value={f.gemport} onChange={(e) => set({ gemport: e.target.value })} /></Field>}
            </div>
          )}
          {mode === 'register' && !customer && <Field label="Description on the ONT (optional)" htmlFor="pv-desc" hint="Letters, numbers, . _ - @ (spaces become _)"><Input id="pv-desc" value={f.description} onChange={(e) => set({ description: e.target.value })} placeholder="e.g. ram.thapa" /></Field>}
          {preview.error && <Alert>{errorMessage(preview.error)}</Alert>}
          <Button disabled={!ready} loading={preview.isPending} onClick={() => { setStep(2); preview.mutate(); }}><Search size={15} aria-hidden /> {mode === 'register' ? 'Check and preview the script' : 'Read the ONT and preview the script'}</Button>
          <p className="text-xs text-slate-500">Nothing is changed on the OLT until you confirm the script on the next step.{mode !== 'register' && ' The preview reads the ONT’s current VLANs from the OLT.'}</p>
        </div>
      )}

      {step === 3 && preview.data && (
        <div className="space-y-4">
          <p className="text-sm">These commands will run on <strong>{preview.data.oltName}</strong>:</p>
          <Script lines={preview.data.lines} warnings={preview.data.warnings} />
          {run.data ? (
            <>
              <Result r={run.data} />
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => { setStep(1); preview.reset(); run.reset(); }}>Start another</Button>
                <Link to="/olts/provisioning?tab=registrations"><Button variant="ghost">See registrations</Button></Link>
              </div>
            </>
          ) : (
            <>
              {run.error && <Alert>{errorMessage(run.error)}</Alert>}
              <div className="flex gap-2">
                <Button variant={mode === 'deregister' || mode === 'remove-vlans' ? 'danger' : 'primary'} disabled={!preview.data.lines.length} loading={run.isPending} onClick={() => (mode !== 'deregister' || confirm('Delete this ONT from the OLT? The customer loses service until it is registered again.')) && run.mutate()}>
                  <CheckCircle2 size={15} aria-hidden /> Confirm and run on the OLT
                </Button>
                <Button variant="secondary" onClick={() => setStep(1)}>Back</Button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function RegistrationsTab() {
  const { api, can } = useStaff();
  const [q, setQ] = useState('');
  const [oltId, setOltId] = useState('');
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const r = useQuery({ queryKey: ['olt-actions', q, oltId, all], queryFn: () => api.get<OltActionDto[]>('/olts/actions', { q, oltId, all: all ? '1' : undefined }), placeholderData: keepPreviousData });
  const t = useQuery({ queryKey: ['olt-transcript', open], queryFn: () => api.get<{ transcript: string }>(`/olts/actions/${open}/transcript`), enabled: Boolean(open) && can('olt.provision') });
  const d = r.data ?? [];
  const serialCount = new Set(d.map((a) => a.sn).filter(Boolean)).size;
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-4">
        <StatTile label="ONT serials" value={serialCount} />
        <StatTile label="Registrations" value={d.filter((a) => a.kind === 'REGISTER').length} />
        <StatTile label="VLAN changes" value={d.filter((a) => a.kind === 'UPDATE_VLANS' || a.kind === 'REMOVE_VLANS').length} />
        <StatTile label="Removed" value={d.filter((a) => a.kind === 'DEREGISTER').length} />
      </div>
      <Card
        title="ONT registrations"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Search" placeholder="Serial, customer, PPPoE username or OLT" value={q} onChange={(e) => setQ(e.target.value)} className="w-64" />
            <div className="w-48"><OltSelect id="rg-olt" value={oltId} onChange={setOltId} all="All OLTs" /></div>
            <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="h-4 w-4 rounded" /> Every action (history)</label>
            <Button variant="secondary" disabled={!d.length} onClick={() => downloadCsv('ont-registrations.csv', [['When', 'Action', 'OK', 'Serial', 'Customer', 'PPPoE', 'MAC', 'VLANs', 'OLT', 'Port', 'ONT ID', 'By', 'Error'], ...d.map((a) => [a.createdAt, OLT_ACTION_LABELS[a.kind], a.ok ? 'yes' : 'no', a.sn, a.customerName, a.pppoeUsername, a.mac, a.vlans.join(' '), a.oltName, a.fsp, a.ontId, a.byName, a.error])])}>Export CSV</Button>
          </div>
        }
      >
        <Table>
          <THead><Th>ONT serial</Th><Th>Customer</Th><Th>PPPoE username</Th><Th>Device MAC</Th><Th>VLANs</Th><Th>OLT / port</Th><Th>When / by</Th></THead>
          <TBody>
            {d.length === 0 && <EmptyRow cols={7}>No ONT has been registered here yet. An ONT shows here once it is registered, re-tagged or removed from ONT Provisioning & VLANs.</EmptyRow>}
            {d.map((a) => (
              <tr key={a.id} className={a.ok ? '' : 'bg-red-50/60 dark:bg-red-950/20'}>
                <Td className="font-mono text-xs">{a.sn ? serialLabel(a.sn) : '—'}<p><Badge tone={a.ok ? (a.kind === 'DEREGISTER' ? 'slate' : 'green') : 'red'}>{OLT_ACTION_LABELS[a.kind]}{a.ok ? '' : ' — failed'}</Badge></p>{a.error && <p className="mt-0.5 text-red-600">{a.error}</p>}</Td>
                <Td>{a.customerId ? <Link to={`/customers/${a.customerId}`} className="text-indigo-600 hover:underline dark:text-indigo-400">{a.customerName}</Link> : '—'}</Td>
                <Td className="font-mono text-xs">{a.pppoeUsername ?? '—'}</Td>
                <Td className="font-mono text-xs">{a.mac ?? '—'}</Td>
                <Td className="text-xs">{a.vlans.join(', ') || '—'}</Td>
                <Td className="text-xs">{a.oltName}<p className="font-mono text-slate-500">{a.fsp ?? ''}{a.ontId !== null && ` · ONT ${a.ontId}`}</p></Td>
                <Td className="whitespace-nowrap text-xs">{when(a.createdAt)}<p className="text-slate-500">{a.byName}</p>{can('olt.provision') && <button type="button" className="text-indigo-600 hover:underline" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Hide' : 'Commands'}</button>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        {open && t.data && <pre className="mt-4 max-h-96 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-100">{t.data.transcript || '(no commands)'}</pre>}
      </Card>
    </div>
  );
}

function SearchTab() {
  const { api } = useStaff();
  const [sn, setSn] = useState('');
  const [oltId, setOltId] = useState('');
  type R = { sn: string; live: boolean; registered: { oltName: string; fsp: string; ontId: number; runState: string; description: string | null; lastUpTime: string | null; lastDownCause: string | null; customerName?: string | null; lastSeenAt?: string }[]; unregistered: OltAutofindDto[] };
  const search = useMutation({ mutationFn: (live: boolean) => api.get<R>('/olts/search', { sn, oltId: live ? oltId : undefined }) });
  const d = search.data;
  return (
    <Card title="Search ONT by serial number">
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">Search reads what the poller saved (refreshed about every 5 minutes) — use “Refresh live” only when you need a fresh read of one OLT right now.</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Serial number" htmlFor="sr-sn"><Input id="sr-sn" value={sn} onChange={(e) => setSn(e.target.value)} placeholder="e.g. HWTC2D33EFA4 or 485754432D33EFA4" className="w-80 font-mono" /></Field>
        <Button disabled={sn.trim().length < 8} loading={search.isPending && search.variables === false} onClick={() => search.mutate(false)}><Search size={15} aria-hidden /> Search (saved)</Button>
        <div className="w-60"><Field label="OLT (for live refresh)" htmlFor="sr-olt"><OltSelect id="sr-olt" value={oltId} onChange={setOltId} /></Field></div>
        <Button variant="secondary" disabled={!oltId || sn.trim().length < 8} loading={search.isPending && search.variables === true} onClick={() => search.mutate(true)}><RefreshCw size={15} aria-hidden /> Refresh live</Button>
      </div>
      {search.error && <div className="mt-4"><Alert>{errorMessage(search.error)}</Alert></div>}
      {d && (
        <div className="mt-5 space-y-3 text-sm">
          <p className="font-mono">{serialLabel(d.sn)} <span className="text-slate-500">({d.sn}) · {d.live ? 'read live' : 'saved data'}</span></p>
          {d.registered.length === 0 && d.unregistered.length === 0 && <Alert tone="info">Not found{d.live ? ' on this OLT' : ' in the saved data — try “Refresh live”'}.</Alert>}
          {d.registered.map((x, i) => (
            <div key={i} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
              <p className="font-medium">Registered on {x.oltName} {x.fsp}, ONT {x.ontId} <Badge tone={x.runState === 'online' ? 'green' : 'red'}>{x.runState}</Badge></p>
              <p className="text-slate-600 dark:text-slate-400">{x.description && `Description: ${x.description}`}{x.customerName && ` · Customer: ${x.customerName}`}{x.lastUpTime && ` · Last up ${x.lastUpTime}`}{x.lastDownCause && ` · Last down: ${x.lastDownCause}`}{x.lastSeenAt && ` · Seen ${when(x.lastSeenAt)}`}</p>
            </div>
          ))}
          {d.unregistered.map((a) => (
            <div key={a.oltId} className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
              <p className="font-medium">Not registered — found by {a.oltName} on {a.fsp} ({a.equipmentId ?? 'unknown model'})</p>
              <Link to={`/olts/provisioning?tab=provision&olt=${a.oltId}&fsp=${a.fsp}&sn=${a.sn}`} className="text-indigo-600 hover:underline dark:text-indigo-400">Register it →</Link>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function VlansTab() {
  const { api } = useStaff();
  const [oltId, setOltId] = useState('');
  const [vlan, setVlan] = useState('');
  const [port, setPort] = useState('');
  const [live, setLive] = useState(0);
  const r = useQuery({ queryKey: ['olt-sp', oltId, live], queryFn: () => api.get<ServicePortDto[]>(`/olts/${oltId}/service-ports`, { live: live ? '1' : undefined }), enabled: Boolean(oltId) });
  const list = (r.data ?? []).filter((p) => (!vlan || String(p.vlan) === vlan.trim()) && (!port || p.fsp === port.trim()));
  const byVlan = list.reduce<Record<number, number>>((m, p) => ({ ...m, [p.vlan]: (m[p.vlan] ?? 0) + 1 }), {});
  return (
    <Card title="Live tagged VLAN service ports" actions={<Button disabled={!oltId} loading={r.isFetching && live > 0} onClick={() => setLive(live + 1)}><RefreshCw size={14} aria-hidden /> Query OLT VLANs</Button>}>
      <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">The VLAN bindings (service ports) per ONT. Shows what the poller saved; “Query OLT VLANs” reads them live.</p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-72"><Field label="OLT" htmlFor="vl-olt"><OltSelect id="vl-olt" value={oltId} onChange={(v) => { setOltId(v); setLive(0); }} /></Field></div>
        <Field label="VLAN" htmlFor="vl-v"><Input id="vl-v" value={vlan} onChange={(e) => setVlan(e.target.value)} placeholder="Any" className="w-28" /></Field>
        <Field label="Board/port" htmlFor="vl-p"><Input id="vl-p" value={port} onChange={(e) => setPort(e.target.value)} placeholder="e.g. 0/1/3" className="w-28" /></Field>
      </div>
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {list.length > 0 && <p className="mb-3 flex flex-wrap gap-1.5 text-xs">{Object.entries(byVlan).map(([v, n]) => <Badge key={v} tone="indigo">VLAN {v}: {n}</Badge>)}</p>}
      {oltId && (
        <Table>
          <THead><Th>Index</Th><Th>VLAN</Th><Th>Board/port</Th><Th>ONT</Th><Th>GEM</Th><Th>User VLAN</Th><Th>State</Th></THead>
          <TBody>
            {list.length === 0 && <EmptyRow cols={7}>{r.isLoading ? 'Loading…' : 'No service port.'}</EmptyRow>}
            {list.map((p) => (
              <tr key={p.index}><Td className="font-mono text-xs">{p.index}</Td><Td className="font-medium">{p.vlan}</Td><Td className="font-mono text-xs">{p.fsp}</Td><Td>{p.ontId}</Td><Td>{p.gemport}</Td><Td className="font-mono text-xs">{p.userVlan}</Td><Td><Badge tone={p.state === 'up' ? 'green' : 'red'}>{p.state}</Badge></Td></tr>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}

function ConfigTab() {
  const { api, can } = useStaff();
  const [oltId, setOltId] = useState('');
  const [v, setV] = useState({ vlan: '', type: 'smart' as 'smart' | 'mux' | 'standard', uplink: true });
  const [p, setP] = useState({ lineProfileId: '', lineProfileName: '', srvProfileId: '', srvProfileName: '', gemport: '1', vlan: '', dbaProfileId: '1', tcontId: '1' });
  const vlans = useMutation({ mutationFn: () => api.get<{ vlan: number; type: string }[]>(`/olts/${oltId}/vlans`) });
  const vPrev = useMutation({ mutationFn: () => api.post<ProvisionPreview>(`/olts/${oltId}/vlans/preview`, { vlan: Number(v.vlan), type: v.type, uplink: v.uplink }) });
  const vRun = useMutation({ mutationFn: () => api.post<ProvisionResult>(`/olts/${oltId}/vlans`, { vlan: Number(v.vlan), type: v.type, uplink: v.uplink }) });
  const pBody = () => ({ ...p, lineProfileId: Number(p.lineProfileId), srvProfileId: Number(p.srvProfileId), gemport: Number(p.gemport), vlan: Number(p.vlan), dbaProfileId: Number(p.dbaProfileId), tcontId: Number(p.tcontId), lineProfileName: p.lineProfileName || undefined, srvProfileName: p.srvProfileName || undefined });
  const pPrev = useMutation({ mutationFn: () => api.post<ProvisionPreview>(`/olts/${oltId}/profiles/preview`, pBody()) });
  const pRun = useMutation({ mutationFn: () => api.post<ProvisionResult>(`/olts/${oltId}/profiles`, pBody()) });
  if (!can('olt.provision')) return <Alert tone="info">Creating VLANs and profiles needs the “Provision ONTs on OLTs” permission.</Alert>;
  return (
    <div className="space-y-6">
      <Card><Field label="Target OLT" htmlFor="cf-olt"><OltSelect id="cf-olt" value={oltId} onChange={(x) => { setOltId(x); vPrev.reset(); pPrev.reset(); vlans.reset(); }} /></Field></Card>
      <Card title="Configure a new VLAN on the OLT" actions={<Button size="sm" variant="secondary" disabled={!oltId} loading={vlans.isPending} onClick={() => vlans.mutate()}><RefreshCw size={14} aria-hidden /> List VLANs on OLT</Button>}>
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">Creates a VLAN in the OLT's VLAN table (<code>vlan &lt;id&gt; smart</code>) and, if the OLT has an uplink port set, allows it on the uplink. Safe to re-run: an existing VLAN is reported, not duplicated.</p>
        {vlans.data && <p className="mb-3 flex flex-wrap gap-1.5 text-xs">{vlans.data.map((x) => <Badge key={x.vlan} tone="slate">{x.vlan} {x.type}</Badge>)}</p>}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="VLAN ID" htmlFor="cf-v"><Input id="cf-v" type="number" value={v.vlan} onChange={(e) => { setV({ ...v, vlan: e.target.value }); vPrev.reset(); vRun.reset(); }} placeholder="e.g. 520" className="w-32" /></Field>
          <Field label="Type" htmlFor="cf-t"><Select id="cf-t" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value as typeof v.type })} className="w-36"><option value="smart">Smart</option><option value="mux">MUX</option><option value="standard">Standard</option></Select></Field>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={v.uplink} onChange={(e) => setV({ ...v, uplink: e.target.checked })} className="h-4 w-4 rounded" /> Add to the uplink</label>
          <Button disabled={!oltId || !v.vlan} loading={vPrev.isPending} onClick={() => vPrev.mutate()}>Preview</Button>
        </div>
        {(vPrev.error || vRun.error) && <div className="mt-3"><Alert>{errorMessage(vPrev.error ?? vRun.error)}</Alert></div>}
        {vPrev.data && <div className="mt-4 space-y-3"><Script lines={vPrev.data.lines} warnings={vPrev.data.warnings} />{vRun.data ? <Result r={vRun.data} /> : <Button loading={vRun.isPending} onClick={() => vRun.mutate()}>Confirm and run</Button>}</div>}
      </Card>
      <Card title="Configure a new line profile, service profile & GEM port">
        <Alert tone="info">Profile commands use standard Huawei GPON syntax that has not been checked against every firmware revision. Read the exact commands in the preview before confirming. DBA profile 1 exists on every Huawei OLT by default — change it only if you made your own.</Alert>
        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <Field label="Line profile ID" htmlFor="cf-lp"><Input id="cf-lp" type="number" value={p.lineProfileId} onChange={(e) => setP({ ...p, lineProfileId: e.target.value })} placeholder="e.g. 100" /></Field>
          <Field label="Line profile name" htmlFor="cf-lpn"><Input id="cf-lpn" value={p.lineProfileName} onChange={(e) => setP({ ...p, lineProfileName: e.target.value })} placeholder="optional" /></Field>
          <Field label="Service profile ID" htmlFor="cf-sp"><Input id="cf-sp" type="number" value={p.srvProfileId} onChange={(e) => setP({ ...p, srvProfileId: e.target.value })} placeholder="e.g. 100" /></Field>
          <Field label="Service profile name" htmlFor="cf-spn"><Input id="cf-spn" value={p.srvProfileName} onChange={(e) => setP({ ...p, srvProfileName: e.target.value })} placeholder="optional" /></Field>
          <Field label="GEM port" htmlFor="cf-gem"><Input id="cf-gem" type="number" value={p.gemport} onChange={(e) => setP({ ...p, gemport: e.target.value })} /></Field>
          <Field label="VLAN ID" htmlFor="cf-pv"><Input id="cf-pv" type="number" value={p.vlan} onChange={(e) => setP({ ...p, vlan: e.target.value })} placeholder="e.g. 310" /></Field>
          <Field label="DBA profile ID" htmlFor="cf-dba"><Input id="cf-dba" type="number" value={p.dbaProfileId} onChange={(e) => setP({ ...p, dbaProfileId: e.target.value })} /></Field>
          <Field label="T-CONT ID" htmlFor="cf-tc"><Input id="cf-tc" type="number" value={p.tcontId} onChange={(e) => setP({ ...p, tcontId: e.target.value })} /></Field>
        </div>
        <Button className="mt-4" disabled={!oltId || !p.lineProfileId || !p.srvProfileId || !p.vlan} loading={pPrev.isPending} onClick={() => { pRun.reset(); pPrev.mutate(); }}>Preview</Button>
        {(pPrev.error || pRun.error) && <div className="mt-3"><Alert>{errorMessage(pPrev.error ?? pRun.error)}</Alert></div>}
        {pPrev.data && <div className="mt-4 space-y-3"><Script lines={pPrev.data.lines} warnings={pPrev.data.warnings} />{pRun.data ? <Result r={pRun.data} /> : <Button loading={pRun.isPending} onClick={() => pRun.mutate()}>Confirm and run</Button>}</div>}
      </Card>
    </div>
  );
}

function DevicesTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const olts = useOlts();
  const routers = useQuery({ queryKey: ['routers'], queryFn: () => api.get<RouterDto[]>('/routers'), enabled: can('olt.provision') });
  const [n, setN] = useState({ name: '', host: '', model: 'MA5683T' as OltModel, gponPorts: '16', sshPort: '22', uplinkPort: '', viaRouterId: '' });
  const [sel, setSel] = useState('');
  const [c, setC] = useState({ username: '', password: '', hostKeySha256: '', jumpHost: '', jumpPort: '22', jumpUsername: '', jumpPassword: '', jumpHostKeySha256: '' });
  const [q, setQ] = useState('');
  const refresh = () => { for (const k of ['olts', 'olt-dash']) void qc.invalidateQueries({ queryKey: [k] }); };
  const create = useMutation({ mutationFn: () => api.post<OltDto>('/olts', { name: n.name, host: n.host, model: n.model, gponPorts: Number(n.gponPorts), sshPort: Number(n.sshPort), uplinkPort: n.uplinkPort || undefined, viaRouterId: n.viaRouterId || null }), onSuccess: (o) => { refresh(); setSel(o.id); setN({ ...n, name: '', host: '' }); } });
  const save = useMutation({
    mutationFn: () => api.post<OltDto>(`/olts/${sel}/credentials`, { ...(c.username ? { username: c.username } : {}), ...(c.password ? { password: c.password } : {}), ...(c.hostKeySha256 ? { hostKeySha256: c.hostKeySha256 } : {}), ...(olt?.viaRouterId ? { jumpHost: c.jumpHost || null, jumpPort: Number(c.jumpPort) || 22, ...(c.jumpUsername ? { jumpUsername: c.jumpUsername } : {}), ...(c.jumpPassword ? { jumpPassword: c.jumpPassword } : {}), ...(c.jumpHostKeySha256 ? { jumpHostKeySha256: c.jumpHostKeySha256 } : {}) } : {}) }),
    onSuccess: () => { refresh(); setC({ ...c, password: '', jumpPassword: '' }); },
  });
  const readKey = useMutation({ mutationFn: (which: 'olt' | 'router') => api.get<{ fingerprint: string }>(`/olts/${sel}/host-key`, { which }), onSuccess: (r, which) => setC((x) => (which === 'olt' ? { ...x, hostKeySha256: r.fingerprint } : { ...x, jumpHostKeySha256: r.fingerprint })) });
  const poll = useMutation({ mutationFn: (id: string) => api.post<OltDto>(`/olts/${id}/poll`), onSettled: refresh });
  const remove = useMutation({ mutationFn: (id: string) => api.request(`/olts/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const olt = olts.data?.find((o) => o.id === sel);
  useEffect(() => { if (olt) setC((x) => ({ ...x, username: olt.username ?? '', hostKeySha256: olt.hostKeySha256 ?? '' })); }, [olt?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = (olts.data ?? []).filter((o) => !q || `${o.name} ${o.host} ${o.model}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-6">
      {can('olt.provision') && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Register a new Huawei OLT">
            <div className="space-y-3">
              <Field label="OLT name" htmlFor="dv-n"><Input id="dv-n" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} placeholder="MA5683T-North" /></Field>
              <Field label="Management IP / host name" htmlFor="dv-h"><Input id="dv-h" value={n.host} onChange={(e) => setN({ ...n, host: e.target.value })} placeholder="172.26.1.49" /></Field>
              <Field label="Huawei model" htmlFor="dv-m"><Select id="dv-m" value={n.model} onChange={(e) => setN({ ...n, model: e.target.value as OltModel })}>{Object.entries(OLT_MODELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
              <div className="grid grid-cols-3 gap-3">
                <Field label="GPON ports" htmlFor="dv-g"><Input id="dv-g" type="number" value={n.gponPorts} onChange={(e) => setN({ ...n, gponPorts: e.target.value })} /></Field>
                <Field label="SSH port" htmlFor="dv-sp"><Input id="dv-sp" type="number" value={n.sshPort} onChange={(e) => setN({ ...n, sshPort: e.target.value })} /></Field>
                <Field label="Uplink port" htmlFor="dv-u" hint="For new VLANs, e.g. 0/9 0"><Input id="dv-u" value={n.uplinkPort} onChange={(e) => setN({ ...n, uplinkPort: e.target.value })} placeholder="0/9 0" /></Field>
              </div>
              <Field label="Reached through" htmlFor="dv-via" hint="Through a router: the portal logs in to the MikroTik by SSH and is forwarded to the OLT (/ip ssh set forwarding-enabled=both)">
                <Select id="dv-via" value={n.viaRouterId} onChange={(e) => setN({ ...n, viaRouterId: e.target.value })}><option value="">Direct (the portal server reaches the OLT)</option>{routers.data?.map((r) => <option key={r.id} value={r.id}>Through router {r.name} ({r.nasIp})</option>)}</Select>
              </Field>
              {create.error && <Alert>{errorMessage(create.error)}</Alert>}
              <Button className="w-full" disabled={!n.name || !n.host} loading={create.isPending} onClick={() => create.mutate()}><Server size={15} aria-hidden /> Register OLT device</Button>
            </div>
          </Card>
          <Card title="Configure SSH credentials">
            <div className="space-y-3">
              <Field label="Select OLT" htmlFor="cr-olt"><OltSelect id="cr-olt" value={sel} onChange={setSel} /></Field>
              {olt?.viaRouterId && (
                <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <p className="text-sm font-medium">Router {olt.viaRouterName} (SSH jump)</p>
                  <div className="grid grid-cols-[1fr_6rem] gap-3">
                    <Field label="Router SSH address" htmlFor="cr-jh" hint="Empty = the router's API address / NAS IP"><Input id="cr-jh" value={c.jumpHost} onChange={(e) => setC({ ...c, jumpHost: e.target.value })} /></Field>
                    <Field label="Port" htmlFor="cr-jp"><Input id="cr-jp" type="number" value={c.jumpPort} onChange={(e) => setC({ ...c, jumpPort: e.target.value })} /></Field>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Router SSH username" htmlFor="cr-ju"><Input id="cr-ju" value={c.jumpUsername} onChange={(e) => setC({ ...c, jumpUsername: e.target.value })} autoComplete="off" /></Field>
                    <Field label="Router SSH password" htmlFor="cr-jw"><Input id="cr-jw" type="password" autoComplete="new-password" value={c.jumpPassword} onChange={(e) => setC({ ...c, jumpPassword: e.target.value })} placeholder="type to set / replace" /></Field>
                  </div>
                  <Field label="Router host key SHA-256 fingerprint" htmlFor="cr-jk"><div className="flex gap-2"><Input id="cr-jk" value={c.jumpHostKeySha256} onChange={(e) => setC({ ...c, jumpHostKeySha256: e.target.value })} placeholder="SHA256:…" className="font-mono" /><Button variant="secondary" loading={readKey.isPending && readKey.variables === 'router'} onClick={() => readKey.mutate('router')}>Read</Button></div></Field>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field label="OLT SSH username" htmlFor="cr-u"><Input id="cr-u" value={c.username} onChange={(e) => setC({ ...c, username: e.target.value })} autoComplete="off" /></Field>
                <Field label="OLT SSH password" htmlFor="cr-p"><Input id="cr-p" type="password" autoComplete="new-password" value={c.password} onChange={(e) => setC({ ...c, password: e.target.value })} placeholder={olt?.hasCredentials ? '•••••• saved — type to replace' : ''} /></Field>
              </div>
              <Field label="OLT host key SHA-256 fingerprint" htmlFor="cr-k" hint="“Read” fetches it from the OLT. Compare it with the OLT (display ssh server-key / your records) before saving — it protects the password from a fake device.">
                <div className="flex gap-2"><Input id="cr-k" value={c.hostKeySha256} onChange={(e) => setC({ ...c, hostKeySha256: e.target.value })} placeholder="SHA256:…" className="font-mono" /><Button variant="secondary" disabled={!sel} loading={readKey.isPending && readKey.variables === 'olt'} onClick={() => readKey.mutate('olt')}>Read</Button></div>
              </Field>
              {(save.error || readKey.error) && <Alert>{errorMessage(save.error ?? readKey.error)}</Alert>}
              {save.isSuccess && <Alert tone="success">Saved (encrypted). Press Poll in the list below to test the login.</Alert>}
              <Button className="w-full" disabled={!sel} loading={save.isPending} onClick={() => save.mutate()}><KeyRound size={15} aria-hidden /> Save encrypted credentials</Button>
            </div>
          </Card>
        </div>
      )}
      <Card title={`Managed OLT inventory (${olts.data?.length ?? 0})`} actions={<Input aria-label="Search" placeholder="Search OLT name, IP or model" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />}>
        {(poll.error || remove.error) && <div className="mb-3"><Alert>{errorMessage(poll.error ?? remove.error)}</Alert></div>}
        <Table>
          <THead><Th>OLT</Th><Th>IP address</Th><Th>Model</Th><Th>Status</Th><Th className="text-right">Ports</Th><Th>Last poll</Th><Th /></THead>
          <TBody>
            {list.length === 0 && <EmptyRow cols={7}>No Huawei OLT registered yet. Register one with the form above.</EmptyRow>}
            {list.map((o) => (
              <tr key={o.id}>
                <Td className="font-medium">{o.name}<p className="text-xs font-normal text-slate-500">{o.viaRouterName ? `via ${o.viaRouterName}` : 'direct'}{o.hasCredentials ? ' · login saved' : ''}</p></Td>
                <Td className="font-mono text-xs">{o.host}:{o.sshPort}</Td>
                <Td className="text-xs">{o.model}</Td>
                <Td><Badge tone={STATUS_TONE[o.status]}>{OLT_STATUS_LABELS[o.status]}</Badge>{o.lastError && o.status !== 'ONLINE' && <p className="mt-1 max-w-64 text-xs text-red-600">{o.lastError}</p>}</Td>
                <Td className="text-right tabular-nums">{o.portsActive}/{o.gponPorts}</Td>
                <Td className="whitespace-nowrap text-xs">{when(o.lastPollAt)}</Td>
                <Td className="whitespace-nowrap text-right">
                  <Button size="sm" variant="ghost" disabled={!o.hasCredentials} loading={poll.isPending && poll.variables === o.id} onClick={() => poll.mutate(o.id)}>Poll</Button>
                  {can('olt.provision') && <Button size="sm" variant="ghost" onClick={() => setSel(o.id)}>Login</Button>}
                  {can('olt.provision') && <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${o.name} from the portal? (Nothing changes on the OLT itself.)`) && remove.mutate(o.id)}>Remove</Button>}
                </Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}

function OntsTab() {
  const { api } = useStaff();
  const [oltId, setOltId] = useState('');
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const r = useQuery({ queryKey: ['olt-onts', oltId, q, state], queryFn: () => api.get<OltOntDto[]>('/olts/onts', { oltId, q, state }), placeholderData: keepPreviousData });
  return (
    <Card title={`ONTs (${r.data?.length ?? 0})`} actions={
      <div className="flex flex-wrap gap-2">
        <div className="w-48"><OltSelect id="on-olt" value={oltId} onChange={setOltId} all="All OLTs" /></div>
        <Select aria-label="State" value={state} onChange={(e) => setState(e.target.value)} className="w-32"><option value="">Any state</option><option value="online">Online</option><option value="offline">Offline</option></Select>
        <Input aria-label="Search" placeholder="Serial or description" value={q} onChange={(e) => setQ(e.target.value)} className="w-48" />
      </div>
    }>
      <Table>
        <THead><Th>Serial</Th><Th>OLT</Th><Th>Board/port · ONT</Th><Th>Description</Th><Th>Customer</Th><Th>State</Th></THead>
        <TBody>
          {r.data?.length === 0 && <EmptyRow cols={6}>No ONT. The list fills after an OLT poll.</EmptyRow>}
          {r.data?.map((o) => (
            <tr key={o.id}>
              <Td className="font-mono text-xs">{serialLabel(o.sn)}</Td>
              <Td className="text-xs">{o.oltName}</Td>
              <Td className="font-mono text-xs">{o.fsp} · {o.ontId}</Td>
              <Td className="font-mono text-xs">{o.description ?? '—'}</Td>
              <Td>{o.customerId ? <Link to={`/customers/${o.customerId}`} className="text-indigo-600 hover:underline dark:text-indigo-400">{o.customerName}</Link> : '—'}</Td>
              <Td><Badge tone={o.runState === 'online' ? 'green' : 'red'}>{o.runState}</Badge></Td>
            </tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

const TABS = [
  ['dashboard', 'OLT dashboard', Activity],
  ['provision', 'ONT provisioning & VLANs', Zap],
  ['registrations', 'ONT registrations', ListChecks],
  ['onts', 'ONT list', Server],
  ['search', 'Search ONT by serial', Search],
  ['vlans', 'Tagged VLAN inspection', Tag],
  ['config', 'OLT VLAN & profile config', Settings2],
  ['devices', 'OLT devices & credentials', KeyRound],
] as const;

export function OltProvisioningPage() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'dashboard';
  const olts = useOlts();
  const pollAll = useMutation({
    mutationFn: async () => {
      const list = (olts.data ?? []).filter((o) => o.hasCredentials);
      const out = await Promise.allSettled(list.map((o) => api.post(`/olts/${o.id}/poll`)));
      return out.filter((x) => x.status === 'rejected').length;
    },
    onSettled: () => { for (const k of ['olts', 'olt-dash', 'olt-autofind', 'olt-onts']) void qc.invalidateQueries({ queryKey: [k] }); },
  });
  return (
    <>
      <PageHeader title="OLT provisioning" description="Register Huawei ONTs, tag their VLANs and keep a record of every change" actions={<Button variant="secondary" loading={pollAll.isPending} onClick={() => pollAll.mutate()}><RefreshCw size={15} aria-hidden /> Refresh OLTs</Button>} />
      {pollAll.data ? <div className="mb-4"><Alert>{pollAll.data} OLT(s) could not be read — see OLT devices & credentials.</Alert></div> : null}
      <div className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800" role="tablist" aria-label="OLT provisioning">
        {TABS.map(([k, label, Icon]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams({ tab: k }, { replace: true })} className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm ${tab === k ? 'border-indigo-600 font-medium text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}>
            <Icon size={15} aria-hidden /> {label}
          </button>
        ))}
      </div>
      {tab === 'dashboard' && <DashboardTab />}
      {tab === 'provision' && <ProvisionTab />}
      {tab === 'registrations' && <RegistrationsTab />}
      {tab === 'onts' && <OntsTab />}
      {tab === 'search' && <SearchTab />}
      {tab === 'vlans' && <VlansTab />}
      {tab === 'config' && <ConfigTab />}
      {tab === 'devices' && <DevicesTab />}
      <p className="mt-6 flex items-center gap-1 text-xs text-slate-500"><XCircle size={12} aria-hidden /> Every change on an OLT is shown as a script first and recorded with the OLT's answers. Logins are stored encrypted; the OLT's host key is checked on every connection.</p>
    </>
  );
}
