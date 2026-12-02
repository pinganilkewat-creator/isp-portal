import {
  CONTACT_OUTCOME_LABELS,
  formatBs,
  nepalToday,
  type BranchDto,
  type ContactDto,
  type ContactOutcome,
  type CustomerRef,
  type DidNotRenewReport,
  type ForecastReport,
  type Likelihood,
  type OutstandingReport,
  type RenewalRequestDto,
  type ResellerDto,
} from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, Checkbox, downloadCsv, EmptyRow, npr, Pills, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

const day = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 345 * 60_000).toISOString().slice(0, 10) : '—');
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function CustomerCell({ c }: { c: CustomerRef }) {
  return (
    <>
      <Link to={`/customers/${c.id}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{c.fullName}</Link>
      <p className="text-xs text-slate-500">{c.code} · {c.pppoeUsername}</p>
    </>
  );
}

const scopeText = (c: CustomerRef) => [c.branchName, c.resellerName].filter(Boolean).join(' · ') || '—';

/** The latest follow-up on a customer, with promise state. */
export function ContactCell({ c }: { c: ContactDto | null }) {
  if (!c) return <span className="text-slate-400">None yet</span>;
  const tone = c.promiseState === 'broken' ? 'text-red-600 dark:text-red-400' : c.promiseState === 'kept' ? 'text-green-700 dark:text-green-400' : 'text-slate-700 dark:text-slate-300';
  return (
    <div className="text-xs">
      <p className={`font-medium ${tone}`}>
        {CONTACT_OUTCOME_LABELS[c.outcome]}
        {c.promiseDate && ` by ${c.promiseDate}`}
        {c.promiseState === 'broken' && ' · broken'}
        {c.promiseState === 'kept' && ' · kept'}
      </p>
      <p className="text-slate-500">{when(c.createdAt)}{c.staffName && ` · ${c.staffName}`}</p>
      {c.note && <p className="text-slate-500">{c.note}</p>}
    </div>
  );
}

/** Log a call/SMS/visit and, optionally, a promise to pay. */
export function LogContact({ customerId, invoiceId, onDone }: { customerId: string; invoiceId?: string; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ channel: 'CALL', outcome: 'PROMISED' as ContactOutcome, promiseDate: '', note: '' });
  const save = useMutation({
    mutationFn: () => api.post(`/customers/${customerId}/contacts`, { ...f, promiseDate: f.outcome === 'PROMISED' ? f.promiseDate : null, note: f.note || null, invoiceId: invoiceId ?? null }),
    onSuccess: () => {
      for (const k of ['dnr', 'outstanding', 'contacts', 'forecast']) void qc.invalidateQueries({ queryKey: [k] });
      onDone();
    },
  });
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="space-y-3 rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-700 dark:bg-slate-900">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="How" htmlFor={`lc-ch-${customerId}`}>
          <Select id={`lc-ch-${customerId}`} value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>
            <option value="CALL">Phone call</option><option value="SMS">SMS</option><option value="VISIT">Visit</option><option value="OTHER">Other</option>
          </Select>
        </Field>
        <Field label="What happened" htmlFor={`lc-out-${customerId}`}>
          <Select id={`lc-out-${customerId}`} value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value as ContactOutcome })}>
            {Object.entries(CONTACT_OUTCOME_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        {f.outcome === 'PROMISED' && (
          <Field label="Will pay by" htmlFor={`lc-d-${customerId}`} hint={f.promiseDate ? `${formatBs(f.promiseDate)} BS` : undefined}>
            <Input id={`lc-d-${customerId}`} type="date" min={nepalToday()} value={f.promiseDate} onChange={(e) => setF({ ...f, promiseDate: e.target.value })} />
          </Field>
        )}
      </div>
      <Input aria-label="Note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Note (optional)" />
      <div className="flex gap-2">
        <Button size="sm" type="submit" loading={save.isPending} disabled={f.outcome === 'PROMISED' && !f.promiseDate}>Save</Button>
        <Button size="sm" type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function useScopes() {
  const { api, can } = useStaff();
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches'), enabled: can('customers.read') });
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers'), enabled: can('billing.admin') });
  return { branches: branches.data ?? [], resellers: resellers.data ?? [] };
}

function Refresh({ onClick, busy }: { onClick(): void; busy: boolean }) {
  return <Button variant="secondary" onClick={onClick} disabled={busy}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} aria-hidden /> Refresh</Button>;
}

// ───────────────────────── Did not renew ─────────────────────────

export function DidNotRenewPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const { branches, resellers } = useScopes();
  const [days, setDays] = useState(30);
  const [q, setQ] = useState('');
  const [branchId, setBranchId] = useState('');
  const [resellerId, setResellerId] = useState('');
  const [broken, setBroken] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [logging, setLogging] = useState<string | null>(null);
  const r = useQuery({ queryKey: ['dnr', days, q, branchId, resellerId, broken], queryFn: () => api.get<DidNotRenewReport>('/followup/did-not-renew', { days, q, branchId, resellerId, broken: broken ? '1' : undefined }), placeholderData: keepPreviousData });
  const settings = useQuery({ queryKey: ['followup-settings'], queryFn: () => api.get<{ promiseReminderSms: boolean }>('/followup/settings') });
  const setReminder = useMutation({ mutationFn: (v: boolean) => api.put('/followup/settings', { promiseReminderSms: v }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['followup-settings'] }) });
  const remind = useMutation({ mutationFn: () => api.post<{ results: Record<string, number> }>('/followup/remind', { customerIds: [...picked] }), onSuccess: () => setPicked(new Set()) });
  const d = r.data;
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <>
      <PageHeader title="Did not renew" description="Customers whose package ended and who haven't renewed since. Call or text them before they leave." actions={<Refresh onClick={() => void r.refetch()} busy={r.isFetching} />} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Pills value={days} onChange={(v) => setDays(v)} options={[[7, 'Last 7 days'], [14, 'Last 14 days'], [30, 'Last 30 days'], [60, 'Last 60 days'], [90, 'Last 90 days']]} />
        <div className="flex flex-wrap items-center gap-3">
          {can('followup.write') && settings.data && <Checkbox id="prom-sms" label="SMS reminder the day before a promised date" checked={settings.data.promiseReminderSms} onChange={(v) => setReminder.mutate(v)} />}
          <Button size="sm" variant={broken ? 'primary' : 'secondary'} onClick={() => setBroken(!broken)}>Broken promises{d ? ` (${d.brokenPromises})` : ''}</Button>
        </div>
      </div>
      {d && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Lines not renewed" value={d.lines} />
          <StatTile label="Monthly value lost" value={npr(d.monthlyValueLost)} hint="Their plans' price per 30 days" />
          <StatTile label="Ended this week" value={d.endedThisWeek} />
          <StatTile label="Ended 8–30 days ago" value={d.ended8to30} />
        </div>
      )}
      {remind.data && <div className="mb-4"><Alert tone="success">Reminders: {Object.entries(remind.data.results).map(([k, v]) => `${v} ${k.replace('_', ' ')}`).join(', ')}.</Alert></div>}
      {(r.error || remind.error) && <div className="mb-4"><Alert>{errorMessage(r.error ?? remind.error)}</Alert></div>}
      <Card
        actions={
          <div className="flex flex-wrap gap-2">
            <Input aria-label="Search" placeholder="Name, ID, username or phone" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
            {branches.length > 0 && (
              <Select aria-label="Branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="w-36">
                <option value="">All branches</option><option value="none">No branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            )}
            {resellers.length > 0 && (
              <Select aria-label="Reseller" value={resellerId} onChange={(e) => setResellerId(e.target.value)} className="w-36">
                <option value="">All resellers</option><option value="none">ISP direct</option>
                {resellers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            )}
            <Button size="sm" variant="secondary" disabled={!d?.rows.length} onClick={() => downloadCsv(`did-not-renew-${days}d.csv`, [['Customer', 'ID', 'Username', 'Phone', 'Plan', 'Price', 'Ended', 'Days ago', 'Last paid', 'Branch / reseller', 'Last contact', 'Promise date'], ...d!.rows.map((x) => [x.customer.fullName, x.customer.code, x.customer.pppoeUsername, x.customer.phone, x.planName, x.planPrice, day(x.endedAt), x.daysAgo, day(x.lastPaidAt), scopeText(x.customer), x.lastContact ? CONTACT_OUTCOME_LABELS[x.lastContact.outcome] : '', x.lastContact?.promiseDate ?? ''])])}>Export CSV</Button>
            {can('followup.write') && <Button size="sm" disabled={!picked.size} loading={remind.isPending} onClick={() => remind.mutate()}>Send reminder{picked.size ? ` (${picked.size})` : ''}</Button>}
          </div>
        }
      >
        <Table>
          <THead>
            {can('followup.write') && <Th className="w-8"><input type="checkbox" aria-label="Select all" checked={Boolean(d?.rows.length) && picked.size === d?.rows.length} onChange={(e) => setPicked(e.target.checked ? new Set(d!.rows.map((x) => x.customer.id)) : new Set())} /></Th>}
            <Th>Customer</Th><Th>Plan</Th><Th>Ended</Th><Th>Last paid</Th><Th>Branch / reseller</Th><Th>Phone</Th><Th>Last contact</Th>
          </THead>
          <TBody>
            {d?.rows.length === 0 && <EmptyRow cols={8}>Everyone whose package ended in this period has renewed.</EmptyRow>}
            {d?.rows.map((x) => [
              <tr key={x.customer.id}>
                {can('followup.write') && <Td><input type="checkbox" aria-label={`Select ${x.customer.fullName}`} checked={picked.has(x.customer.id)} onChange={() => toggle(x.customer.id)} /></Td>}
                <Td><CustomerCell c={x.customer} /></Td>
                <Td>{x.planName ?? '—'}<p className="text-xs text-slate-500">{x.planPrice ? npr(x.planPrice) : ''}</p></Td>
                <Td className="whitespace-nowrap">{day(x.endedAt)}<p><Badge tone={x.daysAgo > 7 ? 'red' : 'amber'}>{x.daysAgo} day{x.daysAgo === 1 ? '' : 's'} ago</Badge></p></Td>
                <Td className="whitespace-nowrap text-xs">{day(x.lastPaidAt)}</Td>
                <Td className="text-xs">{scopeText(x.customer)}</Td>
                <Td className="font-mono text-xs">{x.customer.phone ?? '—'}</Td>
                <Td><ContactCell c={x.lastContact} />{can('followup.write') && <button type="button" className="mt-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setLogging(logging === x.customer.id ? null : x.customer.id)}>Log contact</button>}</Td>
              </tr>,
              logging === x.customer.id && <tr key={`${x.customer.id}-l`}><td colSpan={8} className="bg-slate-50 px-4 py-3 dark:bg-slate-950"><LogContact customerId={x.customer.id} onDone={() => setLogging(null)} /></td></tr>,
            ])}
          </TBody>
        </Table>
        {d && <p className="mt-3 text-xs text-slate-500">{d.lines} line{d.lines === 1 ? '' : 's'}</p>}
      </Card>
    </>
  );
}

// ───────────────────────── Renewal requests ─────────────────────────

export function RenewalRequestsPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [status, setStatus] = useState<'OPEN' | 'SCHEDULED' | 'RENEWED' | 'CLOSED' | 'ALL'>('OPEN');
  const [editing, setEditing] = useState<string | null>(null);
  const [f, setF] = useState({ when: '', note: '' });
  const r = useQuery({ queryKey: ['renewal-requests', status], queryFn: () => api.get<{ counts: Record<string, number>; items: RenewalRequestDto[] }>('/renewal-requests', { status }), refetchInterval: 30_000 });
  const update = useMutation({
    mutationFn: (b: { id: string; status: string; scheduledFor?: string | null; staffNote?: string | null }) => api.patch(`/renewal-requests/${b.id}`, b),
    onSuccess: () => { setEditing(null); void qc.invalidateQueries({ queryKey: ['renewal-requests'] }); },
  });
  const counts = r.data?.counts ?? {};
  const label = (k: string, t: string) => `${t}${counts[k] ? ` (${counts[k]})` : ''}`;
  return (
    <>
      <PageHeader title="Renewal requests" description="Customers who tapped “Ask to renew” in the portal. A request closes by itself once the line is renewed." actions={<Refresh onClick={() => void r.refetch()} busy={r.isFetching} />} />
      <div className="mb-4"><Pills value={status} onChange={setStatus} options={[['OPEN', label('OPEN', 'Open')], ['SCHEDULED', label('SCHEDULED', 'Scheduled')], ['RENEWED', label('RENEWED', 'Renewed')], ['CLOSED', label('CLOSED', 'Closed')], ['ALL', 'All']]} /></div>
      {(r.error || update.error) && <div className="mb-4"><Alert>{errorMessage(r.error ?? update.error)}</Alert></div>}
      <Card>
        {r.data?.items.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500"><p className="font-medium text-slate-700 dark:text-slate-300">No {status === 'ALL' ? '' : status.toLowerCase()} requests</p><p>When a customer taps “Ask to renew” in the portal, it shows here.</p></div>
        ) : (
          <Table>
            <THead><Th>Customer</Th><Th>Plan</Th><Th>Asked</Th><Th>Status</Th><Th /></THead>
            <TBody>
              {r.data?.items.map((x) => [
                <tr key={x.id}>
                  <Td><CustomerCell c={x.customer} /><p className="font-mono text-xs text-slate-500">{x.customer.phone}</p></Td>
                  <Td>{x.planName ?? '—'}<p className="text-xs text-slate-500">ends {day(x.expiresAt)}</p></Td>
                  <Td className="text-xs">{when(x.createdAt)}{x.note && <p className="mt-1 text-slate-600 dark:text-slate-400">“{x.note}”</p>}</Td>
                  <Td className="text-xs">
                    <Badge tone={x.status === 'RENEWED' ? 'green' : x.status === 'CLOSED' ? 'slate' : x.status === 'SCHEDULED' ? 'indigo' : 'amber'}>{x.status.toLowerCase()}</Badge>
                    {x.scheduledFor && <p className="mt-1">for {when(x.scheduledFor)}</p>}
                    {x.handledByName && <p className="text-slate-500">{x.handledByName}</p>}
                    {x.staffNote && <p className="text-slate-500">{x.staffNote}</p>}
                  </Td>
                  <Td className="text-right">
                    {can('followup.write') && (x.status === 'OPEN' || x.status === 'SCHEDULED') && (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="secondary" onClick={() => { setEditing(x.id); setF({ when: '', note: x.staffNote ?? '' }); }}>Schedule</Button>
                        <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: x.id, status: 'CLOSED' })}>Close</Button>
                      </div>
                    )}
                  </Td>
                </tr>,
                editing === x.id && (
                  <tr key={`${x.id}-e`}>
                    <td colSpan={5} className="bg-slate-50 px-4 py-3 dark:bg-slate-950">
                      <form onSubmit={(e) => { e.preventDefault(); if (f.when) update.mutate({ id: x.id, status: 'SCHEDULED', scheduledFor: new Date(f.when).toISOString(), staffNote: f.note || null }); }} className="flex flex-wrap items-end gap-2">
                        <Field label="Call or visit on" htmlFor={`rq-w-${x.id}`}><Input id={`rq-w-${x.id}`} type="datetime-local" value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })} /></Field>
                        <Field label="Note" htmlFor={`rq-n-${x.id}`}><Input id={`rq-n-${x.id}`} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} className="w-64" /></Field>
                        <Button size="sm" type="submit" disabled={!f.when}>Save</Button>
                        <Button size="sm" type="button" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
                      </form>
                    </td>
                  </tr>
                ),
              ])}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}

// ───────────────────────── Outstanding by age ─────────────────────────

export function OutstandingPage() {
  const { api, can } = useStaff();
  const [bucket, setBucket] = useState('all');
  const [q, setQ] = useState('');
  const [logging, setLogging] = useState<string | null>(null);
  const r = useQuery({ queryKey: ['outstanding', bucket, q], queryFn: () => api.get<OutstandingReport>('/followup/outstanding', { bucket, q }), placeholderData: keepPreviousData });
  const d = r.data;
  const GroupTable = ({ title, rows }: { title: string; rows: OutstandingReport['byBranch'] }) => (
    <Card title={title}>
      <Table>
        <THead><Th>{title.replace('By ', '')}</Th><Th className="text-right">Invoices</Th><Th className="text-right">Owed</Th><Th className="text-right">Over 30 days</Th></THead>
        <TBody>
          {rows.length === 0 && <EmptyRow cols={4}>Nothing owed.</EmptyRow>}
          {rows.map((g) => <tr key={g.name}><Td>{g.name}</Td><Td className="text-right tabular-nums">{g.invoices}</Td><Td className="text-right tabular-nums">{npr(g.owed)}</Td><Td className="text-right tabular-nums">{g.over30}</Td></tr>)}
        </TBody>
      </Table>
    </Card>
  );
  return (
    <>
      <PageHeader title="Outstanding by age" description="Unpaid invoices by how long they are past due, so the oldest debts are followed up first." actions={<Refresh onClick={() => void r.refetch()} busy={r.isFetching} />} />
      {r.error && <div className="mb-4"><Alert>{errorMessage(r.error)}</Alert></div>}
      {d && (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {d.buckets.map((b) => <StatTile key={b.key} label={b.label} value={npr(b.amount)} hint={`${b.invoices} invoice${b.invoices === 1 ? '' : 's'}`} active={bucket === b.key} onClick={() => setBucket(b.key)} tone={b.key === 'd31_60' || b.key === 'd60' ? (Number(b.amount) > 0 ? 'bad' : undefined) : undefined} />)}
          </div>
          <div className="mb-6 grid gap-6 lg:grid-cols-2"><GroupTable title="By branch" rows={d.byBranch} /><GroupTable title="By reseller" rows={d.byReseller} /></div>
          <Card
            title={`${d.buckets.find((b) => b.key === bucket)?.label ?? ''} · ${d.rows.length} invoice${d.rows.length === 1 ? '' : 's'}`}
            actions={
              <div className="flex gap-2">
                <Input aria-label="Search" placeholder="Name, ID, phone, invoice" value={q} onChange={(e) => setQ(e.target.value)} className="w-52" />
                <Button size="sm" variant="secondary" disabled={!d.rows.length} onClick={() => downloadCsv(`outstanding-${bucket}.csv`, [['Invoice', 'Customer', 'ID', 'Phone', 'Amount due', 'Due', 'Days past due', 'Branch / reseller', 'Credit recharge', 'Last contact'], ...d.rows.map((x) => [x.number, x.customer.fullName, x.customer.code, x.customer.phone, x.amountDue, day(x.dueDate), x.pastDueDays, scopeText(x.customer), x.creditGiven ? 'yes' : '', x.lastContact ? CONTACT_OUTCOME_LABELS[x.lastContact.outcome] : ''])])}>Export CSV</Button>
              </div>
            }
          >
            <Table>
              <THead><Th>Invoice</Th><Th>Customer</Th><Th className="text-right">Amount</Th><Th>Due</Th><Th>Past due</Th><Th>Branch / reseller</Th><Th>Last contact</Th></THead>
              <TBody>
                {d.rows.length === 0 && <EmptyRow cols={7}>No unpaid invoices here.</EmptyRow>}
                {d.rows.map((x) => [
                  <tr key={x.invoiceId}>
                    <Td className="font-mono text-xs">{x.number}{x.creditGiven && <p><Badge tone="amber">credit</Badge></p>}</Td>
                    <Td><CustomerCell c={x.customer} /></Td>
                    <Td className="text-right tabular-nums">{npr(x.amountDue)}</Td>
                    <Td className="whitespace-nowrap text-xs">{day(x.dueDate)}</Td>
                    <Td className={`text-xs ${x.pastDueDays > 30 ? 'font-medium text-red-600' : ''}`}>{x.pastDueDays ? `${x.pastDueDays} d` : '—'}</Td>
                    <Td className="text-xs">{scopeText(x.customer)}</Td>
                    <Td><ContactCell c={x.lastContact} />{can('followup.write') && <button type="button" className="mt-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setLogging(logging === x.invoiceId ? null : x.invoiceId)}>Log contact</button>}</Td>
                  </tr>,
                  logging === x.invoiceId && <tr key={`${x.invoiceId}-l`}><td colSpan={7} className="bg-slate-50 px-4 py-3 dark:bg-slate-950"><LogContact customerId={x.customer.id} invoiceId={x.invoiceId} onDone={() => setLogging(null)} /></td></tr>,
                ])}
              </TBody>
            </Table>
          </Card>
          <p className="mt-3 text-xs text-slate-500">Unpaid and part-paid invoices. Days are counted from the due date in Nepal days. A contact logged here also shows on Did not renew.</p>
        </>
      )}
    </>
  );
}

// ───────────────────────── Collections forecast ─────────────────────────

const LIKELY: Record<Likelihood, { label: string; bar: string; text: string }> = {
  likely: { label: 'Likely to renew', bar: 'bg-green-600 dark:bg-green-500', text: 'text-green-700 dark:text-green-400' },
  uncertain: { label: 'Uncertain', bar: 'bg-amber-500 dark:bg-amber-400', text: 'text-amber-700 dark:text-amber-400' },
  at_risk: { label: 'At risk', bar: 'bg-red-500 dark:bg-red-400', text: 'text-red-600 dark:text-red-400' },
};

/** Stacked bars per week: green likely, amber uncertain, red at risk; legend and per-bar hover. */
function WeekBars({ weeks }: { weeks: ForecastReport['byWeek'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = (w: ForecastReport['byWeek'][number]) => Number(w.likely) + Number(w.uncertain) + Number(w.atRisk);
  const max = Math.max(...weeks.map(total), 1);
  const segs = (w: ForecastReport['byWeek'][number]): [Likelihood, number][] => [['likely', Number(w.likely)], ['uncertain', Number(w.uncertain)], ['at_risk', Number(w.atRisk)]];
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-400">
        {(Object.keys(LIKELY) as Likelihood[]).map((k) => <span key={k} className="flex items-center gap-1.5"><span className={`inline-block h-2.5 w-2.5 rounded-sm ${LIKELY[k].bar}`} />{LIKELY[k].label}</span>)}
      </div>
      <div className="space-y-2">
        {weeks.map((w) => (
          <div key={w.week} className="relative grid grid-cols-[4rem_1fr_7rem] items-center gap-3 text-sm" onMouseEnter={() => setHover(w.week)} onMouseLeave={() => setHover(null)}>
            <span className="text-slate-500">Week {w.week}</span>
            <div className="flex h-3 gap-[2px] rounded bg-slate-100 dark:bg-slate-800" style={{ width: `${(total(w) / max) * 100}%`, minWidth: 4 }}>
              {segs(w).filter(([, v]) => v > 0).map(([k, v]) => <div key={k} className={`h-3 first:rounded-l last:rounded-r ${LIKELY[k].bar}`} style={{ flexGrow: v }} aria-label={`${LIKELY[k].label}: ${npr(v)}`} />)}
            </div>
            <span className="text-right tabular-nums">{npr(total(w))}</span>
            {hover === w.week && (
              <div className="pointer-events-none absolute left-20 top-5 z-10 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-900">
                {segs(w).map(([k, v]) => <p key={k} className="tabular-nums text-slate-700 dark:text-slate-300">{LIKELY[k].label}: {npr(v)}</p>)}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ForecastPage() {
  const { api } = useStaff();
  const [days, setDays] = useState(30);
  const r = useQuery({ queryKey: ['forecast', days], queryFn: () => api.get<ForecastReport>('/followup/forecast', { days }), placeholderData: keepPreviousData });
  const d = r.data;
  const tile = (label: string, v: { amount: string; lines: number }, tone?: 'good' | 'warn' | 'bad'): ReactNode => <StatTile label={label} value={npr(v.amount)} hint={`${v.lines} line${v.lines === 1 ? '' : 's'}`} tone={tone} />;
  return (
    <>
      <PageHeader title="Collections forecast" description="Money due from packages ending soon, and how much of it is likely to come in." actions={<Refresh onClick={() => void r.refetch()} busy={r.isFetching} />} />
      <div className="mb-4"><Pills value={days} onChange={setDays} options={[[7, 'Next 7 days'], [14, 'Next 14 days'], [30, 'Next 30 days'], [60, 'Next 60 days']]} /></div>
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {d && (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {tile(`Due in ${days} days`, d.due)}
            {tile('Likely to renew', d.likely, 'good')}
            {tile('Uncertain', d.uncertain, 'warn')}
            {tile('At risk', d.atRisk, 'bad')}
            <StatTile label="Expected" value={d.expected ? npr(d.expected.amount) : '—'} hint={d.expected ? `${Math.round(d.expected.keepRate * 100)}% of recent customers kept going` : 'Not enough history to estimate'} />
          </div>
          {d.byWeek.length > 0 && <Card title="By week" className="mb-6"><WeekBars weeks={d.byWeek} /></Card>}
          <Card title={`Every line · ${d.rows.length}`} actions={<Button size="sm" variant="secondary" disabled={!d.rows.length} onClick={() => downloadCsv(`forecast-${days}d.csv`, [['Ends', 'Customer', 'ID', 'Plan', 'Amount', 'Likelihood', 'Why'], ...d.rows.map((x) => [day(x.endsAt), x.customer.fullName, x.customer.code, x.planName, x.amount, LIKELY[x.likelihood].label, x.why])])}>Export CSV</Button>}>
            <Table>
              <THead><Th>Ends</Th><Th>Customer</Th><Th>Renews to</Th><Th className="text-right">Amount</Th><Th>Likelihood</Th></THead>
              <TBody>
                {d.rows.length === 0 && <EmptyRow cols={5}>No packages end in this period.</EmptyRow>}
                {d.rows.map((x) => (
                  <tr key={x.customer.id}>
                    <Td className="whitespace-nowrap text-xs">{day(x.endsAt)}</Td>
                    <Td><CustomerCell c={x.customer} /></Td>
                    <Td>{x.planName}</Td>
                    <Td className="text-right tabular-nums">{npr(x.amount)}</Td>
                    <Td className="text-xs"><p className={`font-medium ${LIKELY[x.likelihood].text}`}>{LIKELY[x.likelihood].label}</p><p className="text-slate-500">{x.why}</p></Td>
                  </tr>
                ))}
              </TBody>
            </Table>
          </Card>
          <p className="mt-3 text-xs text-slate-500">Each line is priced at its current plan. At risk = an overdue bill, a broken promise to pay, or a suspended line. Likely = renewed at least twice before. Expected uses the share of customers who renewed 1 to 5 months ago and are still running (shown once there are at least 10).</p>
        </>
      )}
    </>
  );
}
