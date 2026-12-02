import {
  formatMoney,
  PAYMENT_METHOD_LABELS,
  type BillingSummary,
  type InvoiceDto,
  type Paginated,
  type PaymentDto,
  type PaymentMethod,
  type ResellerDto,
  type ResellerTransactionDto,
} from '@isp/shared';
import { Alert, Button, Card, errorMessage, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, EmptyRow, formatDate, Pagination, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';
import { BillingSettingsCard } from './BillingSettingsCard';
import { VouchersTab } from './VouchersTab';

const INVOICE_TONE = { UNPAID: 'red', PARTIAL: 'amber', PAID: 'green', VOID: 'slate' } as const;
const PAYMENT_TONE = { PENDING: 'amber', COMPLETED: 'green', FAILED: 'red', VOID: 'slate' } as const;

export function InvoiceStatus({ status }: { status: InvoiceDto['status'] }) {
  return <Badge tone={INVOICE_TONE[status]}>{status === 'PARTIAL' ? 'Part paid' : status[0] + status.slice(1).toLowerCase()}</Badge>;
}

export function PaymentStatus({ status }: { status: PaymentDto['status'] }) {
  return <Badge tone={PAYMENT_TONE[status]}>{status[0] + status.slice(1).toLowerCase()}</Badge>;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-2 text-xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
    </div>
  );
}

function InvoicesTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [status, setStatus] = useState('OPEN');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ['invoices', status, q, page],
    queryFn: () => api.get<Paginated<InvoiceDto>>('/invoices', { status, q, page }),
    placeholderData: keepPreviousData,
  });
  const voidInv = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/invoices/${id}/void`, { reason }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['invoices'] }),
  });

  return (
    <Card
      title={list.data ? `${list.data.total.toLocaleString()} invoices` : 'Invoices'}
      actions={
        <div className="flex gap-3">
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-36">
            <option value="OPEN">Unpaid</option>
            <option value="PAID">Paid</option>
            <option value="VOID">Void</option>
            <option value="">All</option>
          </Select>
          <Input aria-label="Search" placeholder="Customer or INV-…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-52" />
        </div>
      }
    >
      {voidInv.error && <div className="mb-4"><Alert>{errorMessage(voidInv.error)}</Alert></div>}
      <Table>
        <THead>
          <Th>Invoice</Th>
          <Th>Customer</Th>
          <Th>For</Th>
          <Th>Total</Th>
          <Th>Due</Th>
          <Th>Status</Th>
          <Th />
        </THead>
        <TBody>
          {list.isLoading && <EmptyRow cols={7}>Loading…</EmptyRow>}
          {list.data?.items.length === 0 && <EmptyRow cols={7}>No invoices here.</EmptyRow>}
          {list.data?.items.map((i) => (
            <tr key={i.id}>
              <Td className="font-mono text-xs">
                <a href={`/print/invoice/${i.id}`} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline dark:text-indigo-400">
                  {i.number}
                </a>
                <p className="font-sans text-slate-500">{formatDate(i.issuedAt)}</p>
              </Td>
              <Td>
                <Link to={`/customers/${i.customerId}`} className="hover:underline">{i.customerName}</Link>
                <p className="text-xs text-slate-500">{i.customerCode}</p>
              </Td>
              <Td className="text-xs">{i.kind === 'RENEWAL' ? `${i.planName}, ${i.periodDays} days` : i.items[0]?.description}</Td>
              <Td className="whitespace-nowrap tabular-nums">
                {formatMoney(i.total)}
                {i.status === 'PARTIAL' && <p className="text-xs text-slate-500">{formatMoney(i.balanceDue)} left</p>}
              </Td>
              <Td className="whitespace-nowrap">{formatDate(i.dueDate)}</Td>
              <Td><InvoiceStatus status={i.status} /></Td>
              <Td className="text-right">
                {can('billing.admin') && i.status === 'UNPAID' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const reason = prompt(`Void ${i.number}? Give a reason:`);
                      if (reason && reason.trim().length >= 3) voidInv.mutate({ id: i.id, reason: reason.trim() });
                    }}
                  >
                    Void
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </TBody>
      </Table>
      {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
    </Card>
  );
}

function PaymentsTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [method, setMethod] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['payments', status, method, q, page],
    queryFn: () => api.get<Paginated<PaymentDto>>('/payments', { status, method, q, page }),
    placeholderData: keepPreviousData,
  });
  const recheck = useMutation({
    mutationFn: (id: string) => api.post<{ status: string }>(`/payments/${id}/recheck`),
    onSuccess: (r) => {
      setNotice(r.status === 'success' ? 'Payment confirmed by the gateway' : r.status === 'failed' ? 'The gateway says this payment did not go through' : 'Still pending at the gateway');
      void qc.invalidateQueries({ queryKey: ['payments'] });
    },
  });
  const voidPay = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/payments/${id}/void`, { reason }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['payments'] }),
  });

  return (
    <Card
      title={list.data ? `${list.data.total.toLocaleString()} payments` : 'Payments'}
      actions={
        <div className="flex flex-wrap gap-3">
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-36">
            <option value="">Any status</option>
            <option value="COMPLETED">Completed</option>
            <option value="PENDING">Pending</option>
            <option value="FAILED">Failed</option>
            <option value="VOID">Void</option>
          </Select>
          <Select aria-label="Method" value={method} onChange={(e) => { setMethod(e.target.value); setPage(1); }} className="w-36">
            <option value="">Any method</option>
            {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Input aria-label="Search" placeholder="Customer or RCPT-…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-48" />
        </div>
      }
    >
      <div className="mb-4 space-y-2">
        {notice && <Alert tone="info">{notice}</Alert>}
        {(recheck.error || voidPay.error) && <Alert>{errorMessage(recheck.error ?? voidPay.error)}</Alert>}
      </div>
      <Table>
        <THead>
          <Th>Receipt</Th>
          <Th>Customer</Th>
          <Th>Method</Th>
          <Th>Amount</Th>
          <Th>Status</Th>
          <Th />
        </THead>
        <TBody>
          {list.isLoading && <EmptyRow cols={6}>Loading…</EmptyRow>}
          {list.data?.items.length === 0 && <EmptyRow cols={6}>No payments here.</EmptyRow>}
          {list.data?.items.map((p) => (
            <tr key={p.id}>
              <Td className="font-mono text-xs">
                {p.receiptNo ? (
                  <a href={`/print/receipt/${p.id}`} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline dark:text-indigo-400">{p.receiptNo}</a>
                ) : '—'}
                <p className="font-sans text-slate-500">{new Date(p.completedAt ?? p.createdAt).toLocaleString()}</p>
              </Td>
              <Td>
                <Link to={`/customers/${p.customerId}`} className="hover:underline">{p.customerName}</Link>
                <p className="text-xs text-slate-500">{p.customerCode}</p>
              </Td>
              <Td className="text-xs">
                {PAYMENT_METHOD_LABELS[p.method]}
                {p.reference && <p className="font-mono text-slate-500">{p.reference}</p>}
                {p.receivedBy && <p className="text-slate-500">by {p.receivedBy}</p>}
              </Td>
              <Td className="whitespace-nowrap tabular-nums">{formatMoney(p.amount)}</Td>
              <Td>
                <PaymentStatus status={p.status} />
                {p.failedReason && <p className="mt-1 max-w-48 text-xs text-slate-500">{p.failedReason}</p>}
              </Td>
              <Td className="whitespace-nowrap text-right">
                {p.status === 'PENDING' && (
                  <Button size="sm" variant="secondary" loading={recheck.isPending && recheck.variables === p.id} onClick={() => recheck.mutate(p.id)}>
                    Check again
                  </Button>
                )}
                {can('billing.admin') && p.status === 'COMPLETED' && ['CASH', 'BANK', 'OTHER'].includes(p.method as PaymentMethod) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const reason = prompt(`Void receipt ${p.receiptNo}? This only works if the money hasn't been used yet. Reason:`);
                      if (reason && reason.trim().length >= 3) voidPay.mutate({ id: p.id, reason: reason.trim() });
                    }}
                  >
                    Void
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </TBody>
      </Table>
      {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
    </Card>
  );
}

function ResellerWallet() {
  const { api } = useStaff();
  const me = useQuery({ queryKey: ['reseller-me'], queryFn: () => api.get<{ reseller: ResellerDto; transactions: ResellerTransactionDto[] }>('/resellers/me') });
  if (!me.data) return null;
  const r = me.data.reseller;
  return (
    <Card title="Your wallet" className="mb-6">
      <p className="text-2xl font-semibold tabular-nums">{formatMoney(r.walletBalance)}</p>
      <p className="mt-1 text-sm text-slate-500">
        You keep {Number(r.commissionPercent)}% of each collection; the rest is taken from this wallet. Ask the ISP to top it up.
      </p>
    </Card>
  );
}

type Tab = 'invoices' | 'payments' | 'cards' | 'settings';

export function BillingPage() {
  const { api, can, user } = useStaff();
  const [tab, setTab] = useState<Tab>('invoices');
  const summary = useQuery({ queryKey: ['billing-summary'], queryFn: () => api.get<BillingSummary>('/billing/summary') });
  const s = summary.data;
  const admin = can('billing.admin');
  const tabs: [Tab, string][] = [
    ['invoices', 'Invoices'],
    ['payments', 'Payments'],
    ...(admin ? ([['cards', 'Recharge cards'], ['settings', 'Settings']] as [Tab, string][]) : []),
  ];

  return (
    <>
      <PageHeader title="Billing" description="Invoices, payments and renewals" />
      {user?.role === 'RESELLER' && <ResellerWallet />}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Collected today" value={s ? formatMoney(s.collectedToday) : '—'} />
        <Stat
          label="Collected this month"
          value={s ? formatMoney(s.collectedThisMonth) : '—'}
          hint={s?.byMethodThisMonth.map((m) => `${PAYMENT_METHOD_LABELS[m.method]} ${formatMoney(m.total)}`).join(' · ')}
        />
        <Stat label="Outstanding" value={s ? formatMoney(s.outstanding) : '—'} hint={s ? `${s.unpaidInvoices} unpaid invoices` : undefined} />
        <Stat label="Online payments pending" value={s ? String(s.pendingOnline) : '—'} hint="Re-checked with the gateway every 2 minutes" />
      </div>
      <div className="mb-4 flex gap-1 border-b border-slate-200 dark:border-slate-800" role="tablist">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === key ? 'border-indigo-600 font-medium text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'invoices' && <InvoicesTab />}
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'cards' && <VouchersTab />}
      {tab === 'settings' && <BillingSettingsCard />}
    </>
  );
}
