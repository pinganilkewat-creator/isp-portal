import { TICKET_CATEGORIES, TICKET_STATUS_LABELS, type CustomerDetail, type Paginated, type TicketListItem } from '@isp/shared';
import { Alert, Button, Card, errorMessage } from '@isp/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareWarning } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Badge, Pagination, useStaff } from '../../components/ui';
import { NewTicket, PRIORITY_TONE, STATUS_TONE, when } from './TicketsPage';

const SOURCE_LABELS: Record<string, string> = { PORTAL: 'My Internet app', PHONE: 'Phone', WALK_IN: 'Walk-in', SMS: 'SMS', EMAIL: 'E-mail' };
const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? s.toLowerCase().replace(/_/g, '-');

const VIEWS = [['all', 'All'], ['open', 'Open'], ['resolved', 'Resolved']] as const;

/** Every complaint or request this customer has made (from the My Internet app, by phone or at the counter), newest first. */
export function CustomerTicketsCard({ customer }: { customer: Pick<CustomerDetail, 'id' | 'fullName' | 'code' | 'pppoeUsername' | 'phone'> }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [view, setView] = useState<(typeof VIEWS)[number][0]>('all');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: ['customer-tickets', customer.id, view, page],
    queryFn: () => api.get<Paginated<TicketListItem>>('/tickets', { customerId: customer.id, view, sort: 'newest', page, pageSize: 10 }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const open = useQuery({
    queryKey: ['customer-tickets', customer.id, 'open-count'],
    queryFn: () => api.get<Paginated<TicketListItem>>('/tickets', { customerId: customer.id, view: 'open', pageSize: 1 }),
  });
  const total = useQuery({
    queryKey: ['customer-tickets', customer.id, 'all-count'],
    queryFn: () => api.get<Paginated<TicketListItem>>('/tickets', { customerId: customer.id, view: 'all', pageSize: 1 }),
  });
  const openCount = open.data?.total ?? 0;
  const allCount = total.data?.total ?? 0;

  return (
    <Card
      title="Complaints & tickets"
      actions={can('tickets.write') && !adding && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>New ticket</Button>}
    >
      {adding && (
        <div className="mb-5 rounded-lg border border-slate-200 p-4 dark:border-slate-800">
          <NewTicket
            fixedCustomer={customer}
            onDone={(id) => {
              setAdding(false);
              void qc.invalidateQueries({ queryKey: ['customer-tickets', customer.id] });
              if (id) void navigate(`/tickets/${id}`);
            }}
          />
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {allCount === 0 ? 'No complaints yet.' : <>{allCount} in total · <span className={openCount ? 'font-medium text-amber-700 dark:text-amber-400' : ''}>{openCount} open</span></>}
        </p>
        <div className="flex gap-1" role="group" aria-label="Show">
          {VIEWS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={view === k} onClick={() => { setView(k); setPage(1); }} className={`rounded-full px-3 py-1 text-xs ${view === k ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700'}`}>{label}</button>
          ))}
        </div>
      </div>
      {list.isError ? (
        <Alert>{errorMessage(list.error)}</Alert>
      ) : list.data?.items.length === 0 ? (
        <div className="flex flex-col items-center gap-1 py-6 text-center text-sm text-slate-500">
          <MessageSquareWarning size={20} aria-hidden />
          {view === 'all' ? 'Complaints the customer reports in the My Internet app, or that staff log for them, are kept here.' : `No ${view} tickets.`}
        </div>
      ) : (
        <ol className="divide-y divide-slate-100 dark:divide-slate-800">
          {list.data?.items.map((t) => (
            <li key={t.id} className="py-3 first:pt-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link to={`/tickets/${t.id}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{t.subject}</Link>
                  <p className="text-xs text-slate-500"><span className="font-mono">{t.number}</span> · {TICKET_CATEGORIES[t.category]} · via {sourceLabel(t.source)}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  {t.priority !== 'NORMAL' && <Badge tone={PRIORITY_TONE[t.priority]}>{t.priority.toLowerCase()}</Badge>}
                  <Badge tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABELS[t.status]}</Badge>
                </div>
              </div>
              {t.firstMessage && <p className="mt-1.5 line-clamp-2 whitespace-pre-line text-sm text-slate-700 dark:text-slate-300">“{t.firstMessage}”</p>}
              <p className="mt-1.5 text-xs text-slate-500">
                Reported {when(t.createdAt)}
                {t.resolvedAt ? ` · resolved ${when(t.resolvedAt)}` : t.lastMessageAt && Date.parse(t.lastMessageAt) - Date.parse(t.createdAt) > 60_000 ? ` · last reply ${when(t.lastMessageAt)}` : ''}
                {t.assignedToName && ` · ${t.assignedToName}`}
                {t.overdue && <span className="font-medium text-red-600 dark:text-red-400"> · overdue</span>}
              </p>
            </li>
          ))}
        </ol>
      )}
      {list.data && list.data.total > list.data.pageSize && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
    </Card>
  );
}
