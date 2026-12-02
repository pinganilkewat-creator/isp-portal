import { TICKET_CATEGORIES, TICKET_STATUS_LABELS, type TicketCategory, type TicketDetail, type TicketListItem } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select, useAuth } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const STATUS_CLASS: Record<string, string> = {
  OPEN: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
  IN_PROGRESS: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
  WAITING_CUSTOMER: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  RESOLVED: 'bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300',
  CLOSED: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};
const CUSTOMER_STATUS: Record<string, string> = { ...TICKET_STATUS_LABELS, WAITING_CUSTOMER: 'Waiting for your reply' };
function Status({ s }: { s: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[s] ?? ''}`}>{CUSTOMER_STATUS[s] ?? s}</span>;
}
/** Categories a customer can pick; installation requests come in through sales. */
const PICKABLE: TicketCategory[] = (Object.keys(TICKET_CATEGORIES) as TicketCategory[]).filter((c) => c !== 'INSTALLATION');

function NewTicket({ onDone }: { onDone(id?: string): void }) {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [f, setF] = useState({ category: 'NO_INTERNET' as TicketCategory, subject: '', body: '' });
  const [err, setErr] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<TicketDetail>('/portal/tickets', { ...f, subject: f.subject.trim(), body: f.body.trim() }),
    onSuccess: (t) => { void qc.invalidateQueries({ queryKey: ['portal-tickets'] }); onDone(t.id); },
    onError: (e) => setErr(errorMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (f.subject.trim().length < 3) return setErr('Write a short title for the problem');
    if (f.body.trim().length < 5) return setErr('Tell us a little more about the problem');
    create.mutate();
  }
  return (
    <Card>
      <form onSubmit={submit} className="space-y-4">
        {err && <Alert>{err}</Alert>}
        <Field label="What's wrong?" htmlFor="nt-cat">
          <Select id="nt-cat" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as TicketCategory })}>
            {PICKABLE.map((c) => <option key={c} value={c}>{TICKET_CATEGORIES[c]}</option>)}
          </Select>
        </Field>
        <Field label="Title" htmlFor="nt-subj"><Input id="nt-subj" maxLength={160} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="Internet not working since morning" /></Field>
        <Field label="Details" htmlFor="nt-body" hint="When did it start? Which lights on the router are on or red?">
          <textarea id="nt-body" rows={4} maxLength={5000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" loading={create.isPending}>Send to support</Button>
          <Button type="button" variant="secondary" onClick={() => onDone()}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

export function SupportPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ['portal-tickets'], queryFn: () => api.get<TicketListItem[]>('/portal/tickets') });
  const items = list.data ?? [];
  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Support</h1>
        {!adding && <Button size="sm" onClick={() => setAdding(true)}>Report a problem</Button>}
      </div>
      {adding && <NewTicket onDone={(id) => { setAdding(false); if (id) navigate(`/support/${id}`); }} />}
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      <Card>
        {list.isLoading ? <p className="text-sm text-slate-500">Loading…</p> : items.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-400">You haven't reported any problems. If something isn't working, tap “Report a problem” and we'll get back to you.</p>
        ) : (
          <ul className="-my-2 divide-y divide-slate-100 dark:divide-slate-800">
            {items.map((t) => (
              <li key={t.id}>
                <Link to={`/support/${t.id}`} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{t.subject}</p>
                    <p className="text-xs text-slate-500"><span className="font-mono">{t.number}</span> · {when(t.createdAt)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2"><Status s={t.status} /><ChevronRight size={16} className="text-slate-400" aria-hidden /></div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

export function SupportTicketPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const t = useQuery({ queryKey: ['portal-ticket', id], queryFn: () => api.get<TicketDetail>(`/portal/tickets/${id}`), refetchInterval: 30_000 });
  const reply = useMutation({
    mutationFn: () => api.post<TicketDetail>(`/portal/tickets/${id}/messages`, { body: body.trim() }),
    onSuccess: (d) => { setBody(''); qc.setQueryData(['portal-ticket', id], d); void qc.invalidateQueries({ queryKey: ['portal-tickets'] }); },
  });
  if (t.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (!t.data) return <Alert>{errorMessage(t.error)}</Alert>;
  const x = t.data;
  return (
    <>
      <Link to="/support" className="inline-flex items-center gap-1 text-sm text-slate-500"><ArrowLeft size={14} /> Support</Link>
      <div>
        <h1 className="text-xl font-semibold">{x.subject}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500"><span className="font-mono">{x.number}</span> · {TICKET_CATEGORIES[x.category]} <Status s={x.status} /></p>
      </div>
      <div className="space-y-3">
        {x.messages.map((m) => (
          <div key={m.id} className={`rounded-xl p-3 text-sm ${m.authorKind === 'customer' ? 'ml-8 bg-indigo-600 text-white' : 'mr-8 border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'}`}>
            <p className={`mb-1 text-xs ${m.authorKind === 'customer' ? 'text-indigo-100' : 'text-slate-500'}`}>{m.authorKind === 'customer' ? 'You' : m.authorName ?? 'Support team'} · {when(m.createdAt)}</p>
            <p className="whitespace-pre-wrap">{m.body}</p>
          </div>
        ))}
      </div>
      {x.status === 'CLOSED' ? (
        <p className="text-sm text-slate-500">This ticket is closed. Report a new problem if you still need help.</p>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); if (body.trim()) reply.mutate(); }} className="space-y-2">
          {reply.error && <Alert>{errorMessage(reply.error)}</Alert>}
          <textarea aria-label="Your reply" rows={3} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={x.status === 'RESOLVED' ? 'Still not working? Reply here and we will reopen it.' : 'Write a reply'} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
          <Button type="submit" loading={reply.isPending} disabled={!body.trim()}>Send</Button>
        </form>
      )}
    </>
  );
}
