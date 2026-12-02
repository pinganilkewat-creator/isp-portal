import { TICKET_CATEGORIES, TICKET_STATUS_LABELS, type CustomerListItem, type Paginated, type TicketCategory, type TicketDetail, type TicketListItem, type TicketPriority, type TicketStatus } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, Checkbox, EmptyRow, Pagination, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';
import { JobPanel, useAssignableStaff, WorkBadge } from './Jobs';

export const PRIORITY_TONE = { URGENT: 'red', HIGH: 'amber', NORMAL: 'slate', LOW: 'slate' } as const;
export const STATUS_TONE = { OPEN: 'indigo', IN_PROGRESS: 'indigo', WAITING_CUSTOMER: 'amber', RESOLVED: 'green', CLOSED: 'slate' } as const;
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function useStaffList() {
  const { api, can } = useStaff();
  return useQuery({ queryKey: ['staff'], queryFn: () => api.get<{ id: string; name: string; isActive: boolean; role: string }[]>('/staff'), enabled: can('staff.manage') }).data;
}

type PickedCustomer = Pick<CustomerListItem, 'id' | 'fullName' | 'code' | 'pppoeUsername'> & { phone?: string | null };

/** New-ticket form. With `fixedCustomer` (from a customer's page) the customer is already chosen and can't be changed. */
export function NewTicket({ onDone, fixedCustomer }: { onDone(id?: string): void; fixedCustomer?: PickedCustomer }) {
  const { api } = useStaff();
  const [q, setQ] = useState('');
  const [customer, setCustomer] = useState<PickedCustomer | null>(fixedCustomer ?? null);
  const { can } = useStaff();
  const staffList = useAssignableStaff();
  const [f, setF] = useState({ subject: '', category: 'NO_INTERNET' as TicketCategory, priority: '', body: '', source: 'PHONE', notify: true, assignedToId: '', site: '', scheduledFor: '' });
  const found = useQuery({ queryKey: ['cust-search', q], queryFn: () => api.get<Paginated<CustomerListItem>>('/customers', { q, pageSize: 5 }), enabled: q.trim().length >= 2 && !customer });
  const create = useMutation({
    mutationFn: () => api.post<TicketDetail>('/tickets', { customerId: customer?.id ?? null, subject: f.subject, category: f.category, priority: f.priority || undefined, body: f.body, source: f.source, notifyCustomer: f.notify, assignedToId: f.assignedToId || null, site: f.site || null, scheduledFor: f.scheduledFor ? new Date(f.scheduledFor).toISOString() : null }),
    onSuccess: (t) => onDone(t.id),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (f.subject.trim().length >= 3 && f.body.trim()) create.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {create.error && <Alert>{errorMessage(create.error)}</Alert>}
      <Field label="Customer" htmlFor="t-cust" hint={fixedCustomer ? undefined : "Search by name, account number, phone or username. Leave empty for a non-customer enquiry."}>
        {customer ? (
          <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
            <span>{customer.fullName} <span className="text-slate-500">{customer.code} · {customer.pppoeUsername}</span></span>
            {!fixedCustomer && <Button type="button" size="sm" variant="ghost" onClick={() => setCustomer(null)}>Change</Button>}
          </div>
        ) : (
          <>
            <Input id="t-cust" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ram Sharma, C000123, 98…" />
            <ul className="mt-1 text-sm">
              {found.data?.items.map((c) => (
                <li key={c.id}><button type="button" className="w-full rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => setCustomer(c)}>{c.fullName} <span className="text-slate-500">{c.code} · {c.phone}</span></button></li>
              ))}
            </ul>
          </>
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Category" htmlFor="t-cat">
          <Select id="t-cat" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as TicketCategory })}>
            {Object.entries(TICKET_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Priority" htmlFor="t-pri" hint="Automatic: high for no internet">
          <Select id="t-pri" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
            <option value="">Automatic</option>
            {['URGENT', 'HIGH', 'NORMAL', 'LOW'].map((p) => <option key={p} value={p}>{p[0] + p.slice(1).toLowerCase()}</option>)}
          </Select>
        </Field>
        <Field label="Came in by" htmlFor="t-src">
          <Select id="t-src" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
            <option value="PHONE">Phone</option>
            <option value="WALK_IN">Walk-in</option>
          </Select>
        </Field>
      </div>
      <Field label="Subject" htmlFor="t-subj"><Input id="t-subj" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="No internet since morning" /></Field>
      <Field label="What the customer said" htmlFor="t-body">
        <textarea id="t-body" rows={3} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        {can('jobs.assign') && (
          <Field label="Give the job to" htmlFor="t-to" hint="They must accept it. “Anyone” lets any staff take it.">
            <Select id="t-to" value={f.assignedToId} onChange={(e) => setF({ ...f, assignedToId: e.target.value })}>
              <option value="">Anyone (open job)</option>
              {staffList.data?.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.openJobs} open</option>)}
            </Select>
          </Field>
        )}
        <Field label="Visit on (optional)" htmlFor="t-when"><Input id="t-when" type="datetime-local" value={f.scheduledFor} onChange={(e) => setF({ ...f, scheduledFor: e.target.value })} /></Field>
        <Field label="Site / address" htmlFor="t-site" hint="Empty = the customer's address"><Input id="t-site" value={f.site} onChange={(e) => setF({ ...f, site: e.target.value })} placeholder="Pole 14, Kalanki" /></Field>
      </div>
      {customer && <Checkbox id="t-notify" label="Send the customer an SMS with the ticket number" checked={f.notify} onChange={(v) => setF({ ...f, notify: v })} />}
      <div className="flex gap-2">
        <Button type="submit" loading={create.isPending}>Create ticket</Button>
        <Button type="button" variant="secondary" onClick={() => onDone()}>Cancel</Button>
      </div>
    </form>
  );
}

export function TicketsPage() {
  const { api } = useStaff();
  const navigate = useNavigate();
  const [view, setView] = useState('open');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ['tickets', view, q, page], queryFn: () => api.get<Paginated<TicketListItem>>('/tickets', { view, q, page }), placeholderData: keepPreviousData, refetchInterval: 30_000 });
  const views: [string, string][] = [['open', 'Open'], ['mine', 'Assigned to me'], ['waiting', 'Waiting to accept'], ['working', 'Accepted / ongoing'], ['notTaken', 'Not taken'], ['overdue', 'Overdue'], ['completed', 'Completed'], ['all', 'All']];

  return (
    <>
      <PageHeader title="Tickets" description="Customer complaints and requests" actions={!adding && <Button onClick={() => setAdding(true)}>New ticket</Button>} />
      {adding && <Card title="New ticket" className="mb-6"><NewTicket onDone={(id) => { setAdding(false); if (id) navigate(`/tickets/${id}`); }} /></Card>}
      <div className="mb-4 flex flex-wrap gap-1">
        {views.map(([k, label]) => (
          <button key={k} onClick={() => { setView(k); setPage(1); }} className={`rounded-full px-3 py-1 text-sm ${view === k ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700'}`}>{label}</button>
        ))}
      </div>
      <Card title={list.data ? `${list.data.total} ${list.data.total === 1 ? "ticket" : "tickets"}` : 'Tickets'} actions={<Input aria-label="Search" placeholder="Number, subject, customer" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-56" />}>
        {list.isError ? <Alert>{errorMessage(list.error)}</Alert> : (
          <Table>
            <THead><Th>Ticket</Th><Th>Customer</Th><Th>Status</Th><Th>Job</Th><Th>Due</Th></THead>
            <TBody>
              {list.data?.items.length === 0 && <EmptyRow cols={5}>Nothing here.</EmptyRow>}
              {list.data?.items.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <Td>
                    <Link to={`/tickets/${t.id}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{t.subject}</Link>
                    <p className="text-xs text-slate-500"><span className="font-mono">{t.number}</span> · {TICKET_CATEGORIES[t.category]} · {t.source.toLowerCase().replace('_', '-')}</p>
                  </Td>
                  <Td>{t.customerName ?? <span className="text-slate-400">—</span>}<p className="text-xs text-slate-500">{t.customerCode}</p></Td>
                  <Td className="whitespace-nowrap"><Badge tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Badge> {t.priority !== 'NORMAL' && <Badge tone={PRIORITY_TONE[t.priority]}>{t.priority.toLowerCase()}</Badge>}</Td>
                  <Td><WorkBadge t={t} />{t.workStatus === 'COMPLETED' && t.completedAt && <p className="mt-0.5 text-xs text-slate-500">{when(t.completedAt)}</p>}</Td>
                  <Td className={`whitespace-nowrap text-xs ${t.overdue ? 'font-medium text-red-600 dark:text-red-400' : 'text-slate-500'}`}>{t.dueAt ? when(t.dueAt) : '—'}{t.overdue && ' · overdue'}</Td>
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

export function TicketDetailPage() {
  const { id = '' } = useParams();
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const t = useQuery({ queryKey: ['ticket', id], queryFn: () => api.get<TicketDetail>(`/tickets/${id}`), refetchInterval: 20_000 });
  const set = (d: TicketDetail) => {
    qc.setQueryData(['ticket', id], d);
    void qc.invalidateQueries({ queryKey: ['tickets'] });
  };
  const reply = useMutation({ mutationFn: () => api.post<TicketDetail>(`/tickets/${id}/messages`, { body, internal }), onSuccess: (d) => { setBody(''); set(d); } });
  const update = useMutation({ mutationFn: (b: { status?: TicketStatus; priority?: TicketPriority; assignedToId?: string | null }) => api.patch<TicketDetail>(`/tickets/${id}`, b), onSuccess: set });

  if (t.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (!t.data) return <Alert>{errorMessage(t.error)}</Alert>;
  const x = t.data;
  const writable = can('tickets.write');

  return (
    <>
      <Link to="/tickets" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"><ArrowLeft size={14} /> Tickets</Link>
      <div className="mb-6">
        <h1 className="text-xl font-semibold">{x.subject}</h1>
        <p className="mt-1 text-sm text-slate-500">
          <span className="font-mono">{x.number}</span> · {TICKET_CATEGORIES[x.category]} · opened {when(x.createdAt)}
          {x.customerId && <> · <Link to={`/customers/${x.customerId}`} className="text-indigo-600 hover:underline dark:text-indigo-400">{x.customerName}</Link></>}
        </p>
      </div>
      {(update.error || reply.error) && <div className="mb-4"><Alert>{errorMessage(update.error ?? reply.error)}</Alert></div>}
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          {x.messages.map((m) => (
            <div key={m.id} className={`rounded-xl border p-4 text-sm ${m.authorKind === 'system' ? 'border-dashed border-slate-300 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-400' : m.internal ? 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30' : m.authorKind === 'customer' ? 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900' : 'border-indigo-200 bg-indigo-50 dark:border-indigo-900 dark:bg-indigo-950/30'}`}>
              <p className="mb-1 text-xs text-slate-500">
                {m.authorKind === 'system' ? 'System' : m.authorName ?? (m.authorKind === 'customer' ? 'Customer' : 'Staff')} · {when(m.createdAt)}
                {m.internal && m.authorKind !== 'system' && <Badge tone="amber">Internal note</Badge>}
              </p>
              <p className="whitespace-pre-wrap">{m.body}</p>
            </div>
          ))}
          {writable && x.status !== 'CLOSED' && (
            <form onSubmit={(e) => { e.preventDefault(); if (body.trim()) reply.mutate(); }} className="space-y-2">
              <textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={internal ? 'Note for staff only' : 'Reply to the customer (shown in their portal)'} className={`block w-full rounded-lg border px-3 py-2 text-sm dark:bg-slate-900 ${internal ? 'border-amber-300 bg-amber-50' : 'border-slate-300 bg-white dark:border-slate-600'}`} />
              <div className="flex items-center justify-between">
                <Checkbox id="int" label="Internal note (customer can't see it)" checked={internal} onChange={setInternal} />
                <Button type="submit" size="sm" loading={reply.isPending} disabled={!body.trim()}>{internal ? 'Add note' : 'Send reply'}</Button>
              </div>
            </form>
          )}
        </div>
        <div className="space-y-6">
        <JobPanel t={x} onChange={set} />
        <Card>
          <div className="space-y-4 text-sm">
            <Field label="Status" htmlFor="ts">
              <Select id="ts" value={x.status} disabled={!writable} onChange={(e) => update.mutate({ status: e.target.value as TicketStatus })}>
                {Object.entries(TICKET_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="Priority" htmlFor="tp">
              <Select id="tp" value={x.priority} disabled={!writable} onChange={(e) => update.mutate({ priority: e.target.value as TicketPriority })}>
                {['URGENT', 'HIGH', 'NORMAL', 'LOW'].map((p) => <option key={p} value={p}>{p[0] + p.slice(1).toLowerCase()}</option>)}
              </Select>
            </Field>
            <p className={x.overdue ? 'font-medium text-red-600' : 'text-slate-500'}>Due {x.dueAt ? when(x.dueAt) : '—'}{x.overdue && ' (overdue)'}</p>
          </div>
        </Card>
        </div>
      </div>
    </>
  );
}
