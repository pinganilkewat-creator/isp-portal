import { humanSpeed, MONEY_CHANGE_LABELS, nepalToday, type MoneyChangeKind, type MoneyChangesReport, type RevenueReport, type RevenueRow, type StaffActivityReport, type UpgradeReport } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { downloadCsv, EmptyRow, MonthPicker, npr, StatTile, Table, TBody, Td, Th, THead, useMonth, useStaff } from '../../components/ui';
import { CustomerCell } from './FollowupPages';

const GB = 1024 ** 3;

/** Shows a monthly target with progress, and lets permitted staff set it inline. */
function TargetCell({ scope, refId, period, target, done }: { scope: 'ISP' | 'BRANCH' | 'RESELLER' | 'STAFF'; refId?: string | null; period: string; target: string | null; done: string }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(target ?? '');
  const save = useMutation({
    mutationFn: () => api.put('/targets', { scope, refId: refId ?? null, period, amount: v === '' ? null : Number(v) }),
    onSuccess: () => { setEditing(false); for (const k of ['revenue', 'staff-activity']) void qc.invalidateQueries({ queryKey: [k] }); },
  });
  if (editing)
    return (
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="flex items-center justify-end gap-1">
        <Input aria-label="Target amount" type="number" min="0" step="1" value={v} onChange={(e) => setV(e.target.value)} className="h-8 w-28 text-right" placeholder="None" autoFocus />
        <Button size="sm" type="submit" loading={save.isPending}>Save</Button>
        <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(false)}>×</Button>
      </form>
    );
  const pct = target && Number(target) > 0 ? Math.min(100, Math.round((Number(done) / Number(target)) * 100)) : null;
  return (
    <div className="text-right text-xs">
      {target ? (
        <>
          <p className="tabular-nums">{npr(target)} · {pct}%</p>
          <div className="ml-auto mt-1 h-1.5 w-24 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${pct}%` }} /></div>
        </>
      ) : (
        <p className="text-slate-400">No target</p>
      )}
      {can('targets.manage') && <button type="button" className="font-medium text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => { setV(target ?? ''); setEditing(true); }}>{target ? 'Change' : 'Set target'}</button>}
    </div>
  );
}

function RevenueTable({ title, rows, scope, month, reseller }: { title: string; rows: RevenueRow[]; scope: 'BRANCH' | 'RESELLER'; month: string; reseller?: boolean }) {
  return (
    <Card
      title={title}
      className="mb-6"
      actions={
        <Button size="sm" variant="secondary" disabled={!rows.length} onClick={() => downloadCsv(`${scope.toLowerCase()}-revenue-${month.replace(':', '-')}.csv`, [[title.replace('By ', ''), 'Collected', 'Payments', 'Renewals', 'New customers', 'Lost', ...(reseller ? ['Commission'] : []), 'Target'], ...rows.map((r) => [r.name, r.collected, r.payments, r.renewals, r.newCustomers, r.lost, ...(reseller ? [r.commission ?? ''] : []), r.target ?? ''])])}>Export CSV</Button>
      }
    >
      <Table>
        <THead><Th>{title.replace('By ', '')}</Th><Th className="text-right">Collected</Th><Th className="text-right">Payments</Th><Th className="text-right">Renewals</Th><Th className="text-right">New</Th><Th className="text-right">Lost</Th>{reseller && <Th className="text-right">Commission</Th>}<Th className="text-right">Target</Th></THead>
        <TBody>
          {rows.length === 0 && <EmptyRow cols={8}>Nothing this month.</EmptyRow>}
          {rows.map((r) => (
            <tr key={r.id ?? 'none'}>
              <Td className={r.id ? 'font-medium' : 'italic text-slate-500'}>{r.name}</Td>
              <Td className="text-right tabular-nums">{npr(r.collected)}</Td>
              <Td className="text-right tabular-nums">{r.payments}</Td>
              <Td className="text-right tabular-nums">{r.renewals}</Td>
              <Td className="text-right tabular-nums">{r.newCustomers}</Td>
              <Td className="text-right tabular-nums">{r.lost}</Td>
              {reseller && <Td className="text-right tabular-nums">{npr(r.commission ?? 0)}</Td>}
              <Td>{r.id ? <TargetCell scope={scope} refId={r.id} period={month} target={r.target} done={r.collected} /> : <span className="block text-right text-slate-400">—</span>}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

export function RevenuePage() {
  const { api } = useStaff();
  const m = useMonth();
  const r = useQuery({ queryKey: ['revenue', m.month], queryFn: () => api.get<RevenueReport>('/insights/revenue', { month: m.month }), placeholderData: keepPreviousData });
  const d = r.data;
  return (
    <>
      <PageHeader title="Branch & reseller revenue" description="What each branch and reseller brought in this month: money collected, renewals, new customers and customers lost." />
      <Card className="mb-6"><MonthPicker m={m} /></Card>
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {d && (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <StatTile label="Collected" value={npr(d.totals.collected)} />
            <StatTile label="Payments" value={d.totals.payments} />
            <StatTile label="Renewals" value={d.totals.renewals} />
            <StatTile label="New customers" value={d.totals.newCustomers} />
            <StatTile label="Lost" value={d.totals.lost} tone={d.totals.lost ? 'warn' : undefined} />
            <StatTile label="Reseller commission" value={npr(d.totals.commission)} />
          </div>
          <Card className="mb-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><p className="text-sm text-slate-500">ISP target for {d.label}</p><p className="font-medium">{d.ispTarget ? npr(d.ispTarget) : 'No target set'}</p></div>
              <div className="w-56"><TargetCell scope="ISP" period={d.month} target={d.ispTarget} done={d.totals.collected} /></div>
            </div>
          </Card>
          <RevenueTable title="By branch" rows={d.byBranch} scope="BRANCH" month={d.month} />
          <RevenueTable title="By reseller" rows={d.byReseller} scope="RESELLER" month={d.month} reseller />
          <p className="text-xs text-slate-500">A target is what the branch, reseller or whole ISP should collect in the month; clear it to remove it. Renewals are periods applied by paid renewal invoices. Lost = lines whose package ended in the month and haven't been renewed since. Commission = what resellers collected minus what came out of their wallets. A customer can be in a branch and under a reseller, so each table adds up to the month's total on its own.</p>
        </>
      )}
    </>
  );
}

export function StaffActivityPage() {
  const { api } = useStaff();
  const m = useMonth();
  const r = useQuery({ queryKey: ['staff-activity', m.month], queryFn: () => api.get<StaffActivityReport>('/insights/staff', { month: m.month }), placeholderData: keepPreviousData });
  const d = r.data;
  return (
    <>
      <PageHeader title="Staff activity" description="What each staff member did this month: payments taken, follow-up calls, promises kept or broken, credit given and requests handled." />
      <Card className="mb-6"><MonthPicker m={m} /></Card>
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {d && (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <StatTile label="Payments taken" value={d.totals.recharges} />
            <StatTile label="Amount taken" value={npr(d.totals.recharged)} />
            <StatTile label="Contacts" value={d.totals.contacts} />
            <StatTile label="Promises kept" value={`${d.totals.kept} of ${d.totals.promises}`} />
            <StatTile label="Credit recharges" value={d.totals.credits} />
            <StatTile label="Requests handled" value={d.totals.requests} />
          </div>
          <Card title="By staff member" actions={<Button size="sm" variant="secondary" disabled={!d.rows.length} onClick={() => downloadCsv(`staff-activity-${d.month.replace(':', '-')}.csv`, [['Staff', 'Role', 'Scope', 'Payments', 'Amount', 'Credit recharges', 'Contacts', 'Promises', 'Kept', 'Broken', 'Requests', 'Target'], ...d.rows.map((x) => [x.name, x.roleName, x.scope, x.recharges, x.recharged, x.credits, x.contacts, x.promises, x.kept, x.broken, x.requests, x.target])])}>Export CSV</Button>}>
            <Table>
              <THead><Th>Staff</Th><Th className="text-right">Payments</Th><Th className="text-right">Amount</Th><Th className="text-right">Credit</Th><Th className="text-right">Contacts</Th><Th className="text-right">Promises</Th><Th className="text-right">Kept</Th><Th className="text-right">Broken</Th><Th className="text-right">Requests</Th><Th className="text-right">Target</Th></THead>
              <TBody>
                {d.rows.length === 0 && <EmptyRow cols={10}>No staff activity this month.</EmptyRow>}
                {d.rows.map((x) => (
                  <tr key={x.staffId}>
                    <Td><p className="font-medium">{x.name}</p><p className="text-xs text-slate-500">{x.roleName}{x.scope && ` · ${x.scope}`}</p></Td>
                    <Td className="text-right tabular-nums">{x.recharges}</Td>
                    <Td className="text-right tabular-nums">{npr(x.recharged)}</Td>
                    <Td className="text-right tabular-nums">{x.credits}</Td>
                    <Td className="text-right tabular-nums">{x.contacts}</Td>
                    <Td className="text-right tabular-nums">{x.promises}</Td>
                    <Td className="text-right tabular-nums text-green-700 dark:text-green-400">{x.kept}</Td>
                    <Td className={`text-right tabular-nums ${x.broken ? 'text-red-600' : ''}`}>{x.broken}</Td>
                    <Td className="text-right tabular-nums">{x.requests}</Td>
                    <Td><TargetCell scope="STAFF" refId={x.staffId} period={d.month} target={x.target} done={x.recharged} /></Td>
                  </tr>
                ))}
              </TBody>
            </Table>
          </Card>
          <p className="mt-3 text-xs text-slate-500">Payments count completed payments the person recorded, not voided ones. A promise is kept when the customer paid after promising, and broken when its date passed without a payment. Staff with nothing this month are hidden unless they have a target.</p>
        </>
      )}
    </>
  );
}

export function MoneyChangesPage() {
  const { api } = useStaff();
  const today = nepalToday();
  const [f, setF] = useState({ from: new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10), to: today, kind: '', staffId: '' });
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.get<{ id: string; name: string }[]>('/staff') });
  const r = useQuery({ queryKey: ['money-changes', f], queryFn: () => api.get<MoneyChangesReport>('/insights/money-changes', f), placeholderData: keepPreviousData });
  const d = r.data;
  const maxMoved = Math.max(1, ...(d?.perDay.map((x) => Number(x.moved)) ?? [1]));
  return (
    <>
      <PageHeader title="Manual money changes" description="Every money change a person made by hand, and how much each person moved per day." />
      <Card className="mb-6">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From" htmlFor="mc-from"><Input id="mc-from" type="date" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="To" htmlFor="mc-to"><Input id="mc-to" type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          <Field label="Kind" htmlFor="mc-kind">
            <Select id="mc-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} className="w-44">
              <option value="">Every kind</option>
              {Object.entries(MONEY_CHANGE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="By" htmlFor="mc-by">
            <Select id="mc-by" value={f.staffId} onChange={(e) => setF({ ...f, staffId: e.target.value })} className="w-40">
              <option value="">Everyone</option>
              {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
      </Card>
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {d && (
        <>
          <Card title="Per person per day" className="mb-6">
            <Table>
              <THead><Th>Day</Th><Th>By</Th><Th className="text-right">Changes</Th><Th>Money moved</Th><Th className="text-right">Net</Th></THead>
              <TBody>
                {d.perDay.length === 0 && <EmptyRow cols={5}>No manual changes in this period.</EmptyRow>}
                {d.perDay.map((x) => (
                  <tr key={`${x.day}${x.staffName}`}>
                    <Td className="whitespace-nowrap">{x.day}</Td>
                    <Td>{x.staffName}</Td>
                    <Td className="text-right tabular-nums">{x.changes}</Td>
                    <Td><div className="flex items-center gap-2"><div className="h-1.5 w-28 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${(Number(x.moved) / maxMoved) * 100}%` }} /></div><span className="tabular-nums">{npr(x.moved)}</span></div></Td>
                    <Td className={`text-right tabular-nums ${Number(x.net) < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{npr(x.net)}</Td>
                  </tr>
                ))}
              </TBody>
            </Table>
          </Card>
          <Card title={`Every change · ${d.rows.length}`} actions={<Button size="sm" variant="secondary" disabled={!d.rows.length} onClick={() => downloadCsv(`money-changes-${f.from}-${f.to}.csv`, [['When', 'Kind', 'By', 'Amount', 'Detail'], ...d.rows.map((x) => [new Date(x.createdAt).toLocaleString(), MONEY_CHANGE_LABELS[x.kind as MoneyChangeKind], x.staffName ?? 'System', x.amount, x.detail])])}>Export CSV</Button>}>
            <Table>
              <THead><Th>When</Th><Th>Kind</Th><Th>By</Th><Th className="text-right">Amount</Th><Th>Detail</Th></THead>
              <TBody>
                {d.rows.length === 0 && <EmptyRow cols={5}>Nothing.</EmptyRow>}
                {d.rows.map((x) => (
                  <tr key={x.id}>
                    <Td className="whitespace-nowrap text-xs">{new Date(x.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</Td>
                    <Td className="whitespace-nowrap">{MONEY_CHANGE_LABELS[x.kind as MoneyChangeKind]}</Td>
                    <Td>{x.staffName ?? 'System'}</Td>
                    <Td className={`text-right tabular-nums ${Number(x.amount) < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{Number(x.amount) ? npr(x.amount) : '—'}</Td>
                    <Td className="text-xs">{x.detail}</Td>
                  </tr>
                ))}
              </TBody>
            </Table>
          </Card>
          <p className="mt-3 text-xs text-slate-500">Money moved = the amounts either way added up; net = in minus out from the ISP's side. Credit recharges count the invoice left unpaid. Expiry dates set by hand carry no amount. Nepal days.</p>
        </>
      )}
    </>
  );
}

export function UpgradesPage() {
  const { api, can } = useStaff();
  const [filter, setFilter] = useState<'all' | 'quota' | 'heavy'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const r = useQuery({ queryKey: ['upgrades'], queryFn: () => api.get<UpgradeReport>('/insights/upgrades') });
  const offer = useMutation({ mutationFn: () => api.post<{ results: Record<string, number> }>('/insights/upgrades/offer', { customerIds: [...picked] }), onSuccess: () => setPicked(new Set()) });
  const d = r.data;
  const rows = d?.rows.filter((x) => filter === 'all' || x.reason === filter) ?? [];
  return (
    <>
      <PageHeader title="Upgrade suggestions" description="Customers who have outgrown their plan, and the next plan up for each." />
      {(r.error || offer.error) && <div className="mb-4"><Alert>{errorMessage(r.error ?? offer.error)}</Alert></div>}
      {offer.data && <div className="mb-4"><Alert tone="success">Offers: {Object.entries(offer.data.results).map(([k, v]) => `${v} ${k.replace('_', ' ')}`).join(', ') || 'none sent'}.</Alert></div>}
      {d && (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="All suggestions" value={d.total} active={filter === 'all'} onClick={() => setFilter('all')} />
            <StatTile label="Data cap nearly used" value={d.quota} active={filter === 'quota'} onClick={() => setFilter('quota')} />
            <StatTile label="Heavy users" value={d.heavy} active={filter === 'heavy'} onClick={() => setFilter('heavy')} />
            <StatTile label="If all upgraded" value={`+ ${npr(d.extraIfAllUpgraded)}`} hint={`more per renewal (${d.withBiggerPlan} have a bigger plan)`} />
          </div>
          <Card
            title={`${rows.length} customer${rows.length === 1 ? '' : 's'}`}
            actions={
              <div className="flex gap-2">
                {can('followup.write') && <Button size="sm" disabled={!picked.size} loading={offer.isPending} onClick={() => offer.mutate()}>Send offer by SMS{picked.size ? ` (${picked.size})` : ''}</Button>}
                <Button size="sm" variant="secondary" disabled={!rows.length} onClick={() => downloadCsv('upgrade-suggestions.csv', [['Customer', 'ID', 'Plan now', 'Used 30 days (GB)', 'Why', 'Next plan', 'Difference'], ...rows.map((x) => [x.customer.fullName, x.customer.code, x.planName, (x.usedBytes / GB).toFixed(1), x.why, x.next?.name ?? '', x.difference ?? ''])])}>Export CSV</Button>
              </div>
            }
          >
            <Table>
              <THead>
                {can('followup.write') && <Th className="w-8"><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && rows.every((x) => picked.has(x.customer.id))} onChange={(e) => setPicked(e.target.checked ? new Set(rows.filter((x) => x.next).map((x) => x.customer.id)) : new Set())} /></Th>}
                <Th>Customer</Th><Th>Plan now</Th><Th className="text-right">Used (30 days)</Th><Th>Why</Th><Th>Next plan</Th><Th className="text-right">Difference</Th>
              </THead>
              <TBody>
                {rows.length === 0 && <EmptyRow cols={7}>Nobody has outgrown their plan.</EmptyRow>}
                {rows.map((x) => (
                  <tr key={x.customer.id}>
                    {can('followup.write') && <Td><input type="checkbox" aria-label={`Select ${x.customer.fullName}`} disabled={!x.next} checked={picked.has(x.customer.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(x.customer.id)) n.delete(x.customer.id); else n.add(x.customer.id); return n; })} /></Td>}
                    <Td><CustomerCell c={x.customer} /></Td>
                    <Td>{x.planName}<p className="text-xs text-slate-500">{humanSpeed(x.planSpeedKbps)} · {npr(x.planPrice)}</p></Td>
                    <Td className="text-right tabular-nums">{(x.usedBytes / GB).toFixed(1)} GB</Td>
                    <Td className="max-w-xs text-xs">{x.why}</Td>
                    <Td>{x.next ? <>{x.next.name}<p className="text-xs text-slate-500">{humanSpeed(x.next.downloadKbps)} · {npr(x.next.price)}</p></> : <span className="text-slate-400">Already on the fastest plan</span>}</Td>
                    <Td className="text-right tabular-nums">{x.difference ? `+ ${npr(x.difference)}` : '—'}</Td>
                  </tr>
                ))}
              </TBody>
            </Table>
          </Card>
          <p className="mt-3 text-xs text-slate-500">Heavy = used at least twice what most customers on the same plan use in 30 days (and at least 50 GB). Data cap nearly used = 80% of the plan's cap this cycle. The next plan is the slowest faster plan of the same length, if there is one. An offer SMS goes to each customer at most once a month.</p>
        </>
      )}
    </>
  );
}
