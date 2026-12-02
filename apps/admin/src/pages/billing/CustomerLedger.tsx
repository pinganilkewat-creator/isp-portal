import { formatBs, nepalToday, PROMISE_STATE_LABELS, type CustomerLedger, type PromiseDto, type PromiseState } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, Download, HandCoins, Plus, Receipt } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge, downloadCsv, EmptyRow, npr, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

export const PROMISE_TONE: Record<PromiseState, 'red' | 'amber' | 'green' | 'indigo' | 'slate'> = { broken: 'red', partial: 'amber', pending: 'indigo', kept: 'green', cancelled: 'slate' };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** "NPR 500.00 owed" / "NPR 200.00 in advance" / "Settled" */
export function balanceText(balance: string) {
  const b = Number(balance);
  return b > 0 ? `${npr(b)} owed` : b < 0 ? `${npr(-b)} in advance` : 'Settled';
}

export function useLedger(customerId: string) {
  const { api, can } = useStaff();
  return useQuery({ queryKey: ['ledger', customerId], queryFn: () => api.get<CustomerLedger>(`/customers/${customerId}/ledger`), enabled: can('billing.read') });
}

function useRefreshMoney(customerId: string) {
  const qc = useQueryClient();
  return () => {
    for (const k of [['ledger', customerId], ['customer-billing', customerId], ['customer', customerId], ['contacts', customerId], ['promises-report'], ['money-flags'], ['billing-summary']]) void qc.invalidateQueries({ queryKey: k });
  };
}

/** A red/amber strip on the customer's page when money is owed or a promise is broken or due. */
export function MoneyAlert({ customerId }: { customerId: string }) {
  const ledger = useLedger(customerId);
  if (!ledger.data) return null;
  const due = Number(ledger.data.totals.balance);
  const open = ledger.data.promises.filter((p) => p.state === 'broken' || p.state === 'pending' || p.state === 'partial');
  const broken = open.filter((p) => p.state === 'broken');
  const today = open.filter((p) => p.state !== 'broken' && p.daysLeft === 0);
  if (!broken.length && !today.length && due <= 0) return null;
  const tone = broken.length ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200' : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200';
  return (
    <div role="alert" className={`mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-4 py-3 text-sm ${tone}`}>
      <AlertTriangle size={16} aria-hidden />
      {due > 0 && <span className="font-semibold">{npr(due)} unpaid</span>}
      {broken.map((p) => (
        <span key={p.id}>Promise broken: {npr(p.remaining)} was due {p.date} ({Math.abs(p.daysLeft)} day{Math.abs(p.daysLeft) === 1 ? '' : 's'} ago)</span>
      ))}
      {today.map((p) => (
        <span key={p.id}>Promised to pay {npr(p.remaining)} today</span>
      ))}
    </div>
  );
}

export function PromiseBadge({ p }: { p: Pick<PromiseDto, 'state' | 'remaining' | 'daysLeft'> }) {
  const extra = p.state === 'broken' ? ` · ${npr(p.remaining)} unpaid` : p.state === 'partial' ? ` · ${npr(p.remaining)} left` : p.state === 'pending' ? (p.daysLeft === 0 ? ' · due today' : ` · in ${p.daysLeft}d`) : '';
  return <Badge tone={PROMISE_TONE[p.state]}>{PROMISE_STATE_LABELS[p.state]}{extra}</Badge>;
}

function PaymentForm({ customerId, suggested, onDone }: { customerId: string; suggested: number; onDone(): void }) {
  const { api } = useStaff();
  const refresh = useRefreshMoney(customerId);
  const [f, setF] = useState({ amount: suggested > 0 ? String(suggested) : '', method: 'CASH', reference: '', notes: '' });
  const m = useMutation({
    mutationFn: () => api.post(`/customers/${customerId}/payments`, { amount: Number(f.amount), method: f.method, reference: f.reference || null, notes: f.notes || null }),
    onSuccess: () => { refresh(); onDone(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (Number(f.amount) > 0) m.mutate(); };
  return (
    <form onSubmit={submit} className="space-y-3">
      {m.error && <Alert>{errorMessage(m.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Amount (NPR)" htmlFor="lp-amt"><Input id="lp-amt" type="number" min="1" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
        <Field label="Method" htmlFor="lp-m"><Select id="lp-m" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option value="CASH">Cash</option><option value="BANK">Bank transfer</option><option value="OTHER">Other</option></Select></Field>
        <Field label="Reference" htmlFor="lp-ref"><Input id="lp-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="Bank ref, cheque no." /></Field>
        <Field label="Note" htmlFor="lp-note"><Input id="lp-note" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <p className="text-xs text-slate-500">The payment pays the oldest unpaid charges first, then counts toward open promises. Anything extra stays as advance.</p>
      <div className="flex gap-2"><Button type="submit" loading={m.isPending}>Record payment</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

function ChargeForm({ customerId, onDone }: { customerId: string; onDone(): void }) {
  const { api } = useStaff();
  const refresh = useRefreshMoney(customerId);
  const [f, setF] = useState({ description: 'Previous dues', amount: '' });
  const m = useMutation({
    mutationFn: () => api.post('/invoices', { customerId, items: [{ description: f.description.trim(), quantity: 1, unitPrice: Number(f.amount) }] }),
    onSuccess: () => { refresh(); onDone(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (Number(f.amount) > 0 && f.description.trim()) m.mutate(); };
  return (
    <form onSubmit={submit} className="space-y-3">
      {m.error && <Alert>{errorMessage(m.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <Field label="What for" htmlFor="lc-d">
          <Input id="lc-d" list="lc-list" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required maxLength={200} />
          <datalist id="lc-list">{['Previous dues', 'Opening balance from old system', 'Installation charge', 'Router / ONT', 'Cable and fitting', 'Reconnection fee', 'Late fee'].map((x) => <option key={x} value={x} />)}</datalist>
        </Field>
        <Field label="Amount (NPR)" htmlFor="lc-a"><Input id="lc-a" type="number" min="1" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
      </div>
      <p className="text-xs text-slate-500">Adds a charge (invoice) the customer owes. Any advance they have is used on it straight away.</p>
      <div className="flex gap-2"><Button type="submit" loading={m.isPending}>Add charge</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

export function PromiseForm({ customerId, suggested, onDone }: { customerId: string; suggested: number; onDone(): void }) {
  const { api } = useStaff();
  const refresh = useRefreshMoney(customerId);
  const today = nepalToday();
  const [f, setF] = useState({ amount: suggested > 0 ? String(suggested) : '', date: today, channel: 'CALL', note: '' });
  const m = useMutation({
    mutationFn: () => api.post(`/customers/${customerId}/promises`, { amount: Number(f.amount), date: f.date, channel: f.channel, note: f.note || null }),
    onSuccess: () => { refresh(); onDone(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (Number(f.amount) > 0) m.mutate(); };
  const quick = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return (
    <form onSubmit={submit} className="space-y-3">
      {m.error && <Alert>{errorMessage(m.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Promised amount (NPR)" htmlFor="pp-a" hint={suggested > 0 ? `Owes ${npr(suggested)} now` : undefined}><Input id="pp-a" type="number" min="1" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
        <Field label="Will pay by" htmlFor="pp-d" hint={`${formatBs(f.date)} BS`}><Input id="pp-d" type="date" min={today} max={quick(60)} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
        <Field label="Said by" htmlFor="pp-c"><Select id="pp-c" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}><option value="CALL">Phone call</option><option value="VISIT">Visit / counter</option><option value="SMS">SMS</option><option value="OTHER">Other</option></Select></Field>
        <Field label="Note" htmlFor="pp-n"><Input id="pp-n" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="After salary on Friday" /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <span className="text-slate-500">Quick date:</span>
        {[[0, 'Today'], [1, 'Tomorrow'], [3, '3 days'], [7, '1 week'], [15, '15 days']].map(([d, l]) => (
          <button key={d} type="button" onClick={() => setF({ ...f, date: quick(d as number) })} className="rounded-full px-2 py-0.5 ring-1 ring-slate-200 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800">{l}</button>
        ))}
      </div>
      <p className="text-xs text-slate-500">Payments after now count toward this promise. A part payment leaves the rest pending; if the date passes with money still pending, the promise turns red as broken.</p>
      <div className="flex gap-2"><Button type="submit" loading={m.isPending}>Save promise</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

/** Promise list with progress bars. */
export function PromiseList({ customerId, promises }: { customerId: string; promises: PromiseDto[] }) {
  const { api, can } = useStaff();
  const refresh = useRefreshMoney(customerId);
  const cancel = useMutation({ mutationFn: (id: string) => api.post(`/promises/${id}/cancel`, { reason: prompt('Why cancel this promise? (optional)') ?? null }), onSuccess: refresh });
  if (!promises.length) return <p className="py-4 text-center text-sm text-slate-500">No promises to pay recorded.</p>;
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {cancel.error && <li className="pb-2"><Alert>{errorMessage(cancel.error)}</Alert></li>}
      {promises.map((p) => {
        const amount = Number(p.amount ?? 0);
        const pct = amount > 0 ? Math.min(100, Math.round((Number(p.paid) / amount) * 100)) : p.state === 'kept' ? 100 : 0;
        const red = p.state === 'broken';
        return (
          <li key={p.id} className={`py-3 ${red ? '-mx-2 rounded-lg bg-red-50 px-2 dark:bg-red-950/30' : ''}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className={`font-medium ${red ? 'text-red-700 dark:text-red-300' : ''}`}>
                  {p.amount ? npr(p.amount) : 'Payment'} by {p.date} <span className="text-xs font-normal text-slate-500">({formatBs(p.date)} BS)</span>
                </p>
                <p className="text-xs text-slate-500">Promised {when(p.createdAt)}{p.staffName && ` · noted by ${p.staffName}`}{p.note && ` · “${p.note}”`}</p>
              </div>
              <div className="flex items-center gap-2">
                <PromiseBadge p={p} />
                {can('followup.write') && (p.state === 'pending' || p.state === 'partial' || p.state === 'broken') && (
                  <Button size="sm" variant="ghost" onClick={() => confirm('Cancel this promise?') && cancel.mutate(p.id)}>Cancel</Button>
                )}
              </div>
            </div>
            {p.amount && p.state !== 'cancelled' && (
              <div className="mt-2">
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Paid of the promise">
                  <div className={`h-full rounded-full ${p.state === 'kept' ? 'bg-green-500' : red ? 'bg-red-500' : 'bg-amber-500'}`} style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  Paid {npr(p.paid)} of {npr(p.amount)}
                  {Number(p.remaining) > 0 && <span className={red ? 'font-semibold text-red-700 dark:text-red-300' : 'font-medium'}> · {npr(p.remaining)} pending</span>}
                  {p.keptAt && ` · completed ${when(p.keptAt)}`}
                </p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Full ledger for one customer: totals, actions, promises and every charge and payment with a running balance. */
export function CustomerLedgerPanel({ customerId, customerName }: { customerId: string; customerName: string }) {
  const { can } = useStaff();
  const ledger = useLedger(customerId);
  const [open, setOpen] = useState<'payment' | 'charge' | 'promise' | null>(null);
  const [newestFirst, setNewestFirst] = useState(true);
  if (!can('billing.read')) return <Alert tone="info">You don't have access to billing.</Alert>;
  if (ledger.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (ledger.isError || !ledger.data) return <Alert>{errorMessage(ledger.error)}</Alert>;
  const { entries, totals, promises } = ledger.data;
  const bal = Number(totals.balance);
  const openPromises = promises.filter((p) => p.state === 'pending' || p.state === 'partial' || p.state === 'broken');
  const promisedPending = openPromises.reduce((s, p) => s + Number(p.remaining), 0);
  const rows = newestFirst ? [...entries].reverse() : entries;
  const exportCsv = () =>
    downloadCsv(`ledger-${customerName.replace(/\W+/g, '-').toLowerCase()}.csv`, [
      ['Date', 'Type', 'Reference', 'Description', 'Charged', 'Paid', 'Balance', 'Voided'],
      ...entries.map((e) => [e.at.slice(0, 16).replace('T', ' '), e.kind === 'invoice' ? 'Charge' : 'Payment', e.ref ?? '', e.description, e.debit ?? '', e.credit ?? '', e.balance ?? '', e.voided ? 'yes' : '']),
    ]);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Balance" value={bal > 0 ? npr(bal) : bal < 0 ? npr(-bal) : npr(0)} hint={bal > 0 ? 'The customer owes this' : bal < 0 ? 'Paid in advance' : 'Nothing owed'} tone={bal > 0 ? 'bad' : bal < 0 ? 'good' : undefined} />
        <StatTile label="Charged in total" value={npr(totals.charged)} hint={`${totals.openInvoices} unpaid charge${totals.openInvoices === 1 ? '' : 's'}`} />
        <StatTile label="Paid in total" value={npr(totals.paid)} hint={totals.lastPaymentAt ? `Last paid ${when(totals.lastPaymentAt)}` : 'No payment yet'} tone="good" />
        <StatTile label="Promised, not yet paid" value={npr(promisedPending)} hint={`${openPromises.length} open promise${openPromises.length === 1 ? '' : 's'}${openPromises.some((p) => p.state === 'broken') ? ' · some broken' : ''}`} tone={openPromises.some((p) => p.state === 'broken') ? 'bad' : promisedPending ? 'warn' : undefined} />
      </div>

      <div className="flex flex-wrap gap-2">
        {can('billing.write') && <Button onClick={() => setOpen(open === 'payment' ? null : 'payment')}><HandCoins size={15} aria-hidden /> Record payment</Button>}
        {can('followup.write') && <Button variant="secondary" onClick={() => setOpen(open === 'promise' ? null : 'promise')}><CalendarClock size={15} aria-hidden /> Promise to pay</Button>}
        {can('billing.write') && <Button variant="secondary" onClick={() => setOpen(open === 'charge' ? null : 'charge')}><Plus size={15} aria-hidden /> Add charge</Button>}
      </div>
      {open && (
        <Card title={open === 'payment' ? 'Record a payment' : open === 'charge' ? 'Add a charge' : 'Promise to pay'}>
          {open === 'payment' && <PaymentForm customerId={customerId} suggested={Math.max(0, bal)} onDone={() => setOpen(null)} />}
          {open === 'charge' && <ChargeForm customerId={customerId} onDone={() => setOpen(null)} />}
          {open === 'promise' && <PromiseForm customerId={customerId} suggested={Math.max(0, bal)} onDone={() => setOpen(null)} />}
        </Card>
      )}

      <Card title="Promises to pay">
        <PromiseList customerId={customerId} promises={promises} />
      </Card>

      <Card
        title="Ledger"
        actions={
          <div className="flex gap-2">
            <Select aria-label="Order" value={newestFirst ? 'new' : 'old'} onChange={(e) => setNewestFirst(e.target.value === 'new')} className="w-36"><option value="new">Newest first</option><option value="old">Oldest first</option></Select>
            <Button size="sm" variant="secondary" className="whitespace-nowrap" disabled={!entries.length} onClick={exportCsv}><Download size={14} aria-hidden /> CSV</Button>
          </div>
        }
      >
        <Table>
          <THead><Th>Date</Th><Th>Details</Th><Th className="text-right">Charged</Th><Th className="text-right">Paid</Th><Th className="text-right">Balance</Th></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow cols={5}>No charges or payments yet.</EmptyRow>}
            {rows.map((e) => {
              const b = e.balance === null ? null : Number(e.balance);
              return (
                <tr key={`${e.kind}-${e.id}`} className={e.voided ? 'text-slate-400 line-through decoration-slate-300 dark:text-slate-600' : ''}>
                  <Td className="whitespace-nowrap font-mono text-xs">{when(e.at)}</Td>
                  <Td>
                    <p className="flex items-center gap-1.5">
                      {e.kind === 'invoice' ? <Receipt size={13} className="shrink-0 text-slate-400" aria-hidden /> : <HandCoins size={13} className="shrink-0 text-green-600" aria-hidden />}
                      {e.description}
                    </p>
                    <p className="text-xs text-slate-500 no-underline">
                      {e.ref && <span className="font-mono">{e.ref}</span>}
                      {e.kind === 'invoice' && !e.voided && e.status !== 'PAID' && <> · <span className={e.status === 'PARTIAL' ? 'text-amber-600' : 'text-red-600'}>{e.status === 'PARTIAL' ? 'part paid' : 'unpaid'}</span></>}
                      {e.by && ` · received by ${e.by}`}
                    </p>
                  </Td>
                  <Td className="whitespace-nowrap text-right tabular-nums">{e.debit ? npr(e.debit) : ''}</Td>
                  <Td className="whitespace-nowrap text-right tabular-nums text-green-700 dark:text-green-400">{e.credit ? npr(e.credit) : ''}</Td>
                  <Td className={`whitespace-nowrap text-right font-medium tabular-nums ${b === null ? '' : b > 0 ? 'text-red-600 dark:text-red-400' : b < 0 ? 'text-green-700 dark:text-green-400' : ''}`}>
                    {b === null ? 'voided' : b > 0 ? `${npr(b)} due` : b < 0 ? `${npr(-b)} adv.` : npr(0)}
                  </Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
        <p className="mt-3 text-xs text-slate-500">Charges add to what the customer owes; payments take it away. Crossed-out lines were voided and don't count. Red balance = owed, green = paid in advance.</p>
      </Card>
    </div>
  );
}
