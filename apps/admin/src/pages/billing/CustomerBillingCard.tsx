import { formatMoney, PAYMENT_METHOD_LABELS, type CustomerBilling, type PaymentDto, type SettlementResult } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Badge, formatDate, useStaff } from '../../components/ui';
import { InvoiceStatus, PaymentStatus } from './BillingPage';

function settlementText(s: SettlementResult): string {
  const parts: string[] = [];
  if (s.invoicesPaid.length) parts.push(`Paid ${s.invoicesPaid.join(', ')}`);
  if (s.renewedUntil) parts.push(`renewed until ${formatDate(s.renewedUntil)}`);
  if (s.reconnected) parts.push('they can connect again now');
  if (Number(s.creditBalance) > 0) parts.push(`${formatMoney(s.creditBalance)} left as credit`);
  return parts.length ? `${parts.join('; ')}.` : 'Added to their credit.';
}

export function CustomerBillingCard({ customerId, lapsed = false, onChanged }: { customerId: string; lapsed?: boolean; onChanged(): void }) {
  const { api, can, user } = useStaff();
  const qc = useQueryClient();
  const billing = useQuery({ queryKey: ['customer-billing', customerId], queryFn: () => api.get<CustomerBilling>(`/customers/${customerId}/billing`) });
  const reseller = user?.role === 'RESELLER';
  const [f, setF] = useState({ amount: '', method: 'CASH', reference: '', notes: '' });
  const [card, setCard] = useState('');
  const [credit, setCredit] = useState<{ open: boolean; days: string; note: string }>({ open: false, days: '', note: '' });
  const giveCredit = useMutation({
    mutationFn: () => api.post<{ givenOnCredit: boolean; graceUntil: string | null; settlement: SettlementResult; invoice: { number: string } }>(`/customers/${customerId}/renew-on-credit`, { ...(credit.days ? { graceDays: Number(credit.days) } : {}), note: credit.note || null }),
    onSuccess: (r) => {
      setCredit({ open: false, days: '', note: '' });
      setMsg(
        r.givenOnCredit
          ? { tone: 'success', text: `Back online until ${formatDate(r.graceUntil)} on credit. Invoice ${r.invoice.number} stays unpaid; when it is paid the grace days come off the new period.` }
          : { tone: 'success', text: `Their credit already covered it. ${settlementText(r.settlement)}` },
      );
      refresh();
    },
    onError: (e) => setMsg({ tone: 'danger', text: errorMessage(e) }),
  });
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['customer-billing', customerId] });
    void qc.invalidateQueries({ queryKey: ['billing-summary'] });
    void qc.invalidateQueries({ queryKey: ['reseller-me'] });
    onChanged();
  };
  const pay = useMutation({
    mutationFn: () =>
      api.post<{ payment: PaymentDto; settlement: SettlementResult }>(`/customers/${customerId}/payments`, {
        amount: Number(f.amount),
        method: reseller ? 'CASH' : f.method,
        reference: f.reference || null,
        notes: f.notes || null,
      }),
    onSuccess: (r) => {
      setF({ amount: '', method: f.method, reference: '', notes: '' });
      setMsg({ tone: 'success', text: `Receipt ${r.payment.receiptNo} for ${formatMoney(r.payment.amount)}. ${settlementText(r.settlement)}` });
      refresh();
    },
    onError: (e) => setMsg({ tone: 'danger', text: errorMessage(e) }),
  });
  const renewal = useMutation({
    mutationFn: () => api.post<{ settlement: SettlementResult }>(`/customers/${customerId}/renewal-invoice`),
    onSuccess: (r) => {
      setMsg({ tone: 'info', text: r.settlement.invoicesPaid.length ? settlementText(r.settlement) : 'Renewal invoice ready. Record a payment to renew.' });
      refresh();
    },
    onError: (e) => setMsg({ tone: 'danger', text: errorMessage(e) }),
  });
  const redeem = useMutation({
    mutationFn: () => api.post<{ value: string; renewedUntil: string | null }>(`/customers/${customerId}/vouchers/redeem`, { code: card }),
    onSuccess: (r) => {
      setCard('');
      setMsg({ tone: 'success', text: `Card worth ${formatMoney(r.value)} added.${r.renewedUntil ? ` Renewed until ${formatDate(r.renewedUntil)}.` : ''}` });
      refresh();
    },
    onError: (e) => setMsg({ tone: 'danger', text: errorMessage(e) }),
  });

  const b = billing.data;
  if (!can('billing.read')) return null;
  const amount = Number(f.amount);

  function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (!(amount >= 1)) return setMsg({ tone: 'danger', text: 'Enter the amount received' });
    pay.mutate();
  }

  return (
    <Card title="Billing" className="lg:col-span-2">
      {!b ? (
        <p className="text-sm text-slate-500">{billing.isError ? errorMessage(billing.error) : 'Loading…'}</p>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <p className="text-sm text-slate-500">Amount due</p>
              <p className={`text-xl font-semibold tabular-nums ${Number(b.amountDue) > 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{formatMoney(b.amountDue)}</p>
            </div>
            <div>
              <p className="text-sm text-slate-500">Credit</p>
              <p className="text-xl font-semibold tabular-nums">{formatMoney(b.creditBalance)}</p>
            </div>
            <div>
              <p className="text-sm text-slate-500">One renewal</p>
              <p className="text-xl font-semibold tabular-nums">{b.renewalPrice ? formatMoney(b.renewalPrice) : '—'}</p>
              {b.resellerName && <p className="text-xs text-slate-500">Reseller: {b.resellerName}</p>}
            </div>
          </div>

          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

          {can('billing.write') && (
            <div className="grid gap-6 lg:grid-cols-2">
              <form onSubmit={submit} className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                <p className="text-sm font-medium">Record a payment</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Amount received (NPR)" htmlFor="pay-amt">
                    <div className="flex gap-2">
                      <Input id="pay-amt" type="number" min="1" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
                      {(Number(b.amountDue) > 0 || b.renewalPrice) && (
                        <Button type="button" size="sm" variant="ghost" className="h-10" onClick={() => setF({ ...f, amount: Number(b.amountDue) > 0 ? b.amountDue : b.renewalPrice! })}>
                          Fill
                        </Button>
                      )}
                    </div>
                  </Field>
                  {!reseller && (
                    <Field label="Method" htmlFor="pay-method">
                      <Select id="pay-method" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
                        <option value="CASH">Cash</option>
                        <option value="BANK">Bank transfer</option>
                        <option value="OTHER">Other</option>
                      </Select>
                    </Field>
                  )}
                  <Field label="Reference" htmlFor="pay-ref" hint={f.method === 'BANK' ? 'Bank transaction ID' : 'Optional'}>
                    <Input id="pay-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
                  </Field>
                  <Field label="Note" htmlFor="pay-note">
                    <Input id="pay-note" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
                  </Field>
                </div>
                <p className="text-xs text-slate-500">
                  Payments pay open invoices first. An expired customer whose credit covers the plan is renewed and reconnected straight away.
                  {reseller && ' The plan cost less your commission comes out of your wallet.'}
                </p>
                <div className="flex gap-2">
                  <Button type="submit" loading={pay.isPending}>Record payment</Button>
                  <Button type="button" variant="secondary" loading={renewal.isPending} onClick={() => { setMsg(null); renewal.mutate(); }}>
                    Create renewal invoice
                  </Button>
                  {lapsed && can('billing.credit') && (
                    <Button type="button" variant="secondary" onClick={() => setCredit({ ...credit, open: !credit.open })}>Credit recharge</Button>
                  )}
                </div>
                {credit.open && (
                  <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm dark:bg-amber-950/30">
                    <p>Give a few days of service now, before they pay. Their renewal invoice stays unpaid; the days come off the new period when it is paid.</p>
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label="Grace days" htmlFor="cr-days" hint="Empty = your usual grace">
                        <Input id="cr-days" type="number" min="1" max="30" value={credit.days} onChange={(e) => setCredit({ ...credit, days: e.target.value })} className="w-24" />
                      </Field>
                      <Field label="Note" htmlFor="cr-note"><Input id="cr-note" value={credit.note} onChange={(e) => setCredit({ ...credit, note: e.target.value })} placeholder="Will pay Friday" className="w-56" /></Field>
                      <Button type="button" loading={giveCredit.isPending} onClick={() => { setMsg(null); giveCredit.mutate(); }}>Give credit</Button>
                    </div>
                  </div>
                )}
              </form>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setMsg(null);
                  if (card.trim()) redeem.mutate();
                }}
                className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-800"
              >
                <p className="text-sm font-medium">Redeem a recharge card</p>
                <Field label="Card code" htmlFor="card-code">
                  <Input id="card-code" className="font-mono uppercase" value={card} onChange={(e) => setCard(e.target.value)} placeholder="ABCD-EFGH-JKMN" />
                </Field>
                <Button type="submit" variant="secondary" loading={redeem.isPending}>Redeem</Button>
              </form>
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            <div>
              <p className="mb-2 text-sm font-medium">Invoices</p>
              <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
                {b.invoices.length === 0 && <li className="py-2 text-slate-500">None yet</li>}
                {b.invoices.slice(0, 8).map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                    <a href={`/print/invoice/${i.id}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-indigo-600 hover:underline dark:text-indigo-400">{i.number}</a>
                    <span className="flex-1 truncate text-xs text-slate-500">{i.kind === 'RENEWAL' ? i.planName : i.items[0]?.description}</span>
                    <span className="tabular-nums">{formatMoney(i.total)}</span>
                    {i.creditGivenAt && (i.status === 'UNPAID' || i.status === 'PARTIAL') && <Badge tone="amber">credit</Badge>}
                    {i.overdue && <Badge tone="red">overdue</Badge>}
                    <InvoiceStatus status={i.status} />
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-2 text-sm font-medium">Payments</p>
              <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
                {b.payments.length === 0 && <li className="py-2 text-slate-500">None yet</li>}
                {b.payments.slice(0, 8).map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                    {p.receiptNo ? (
                      <a href={`/print/receipt/${p.id}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-indigo-600 hover:underline dark:text-indigo-400">{p.receiptNo}</a>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                    <span className="flex-1 text-xs text-slate-500">{PAYMENT_METHOD_LABELS[p.method]} · {formatDate(p.completedAt ?? p.createdAt)}</span>
                    <span className="tabular-nums">{formatMoney(p.amount)}</span>
                    <PaymentStatus status={p.status} />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
