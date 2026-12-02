import { smsSegments, SMS_EVENT_INFO, type PendingSmsDto, type SmsEvent } from '@isp/shared';
import { Alert, Button, errorMessage, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Pencil, Send } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, npr, useStaff } from '../../components/ui';

const TONE: Partial<Record<string, 'green' | 'indigo' | 'amber' | 'red' | 'slate'>> = { PAYMENT: 'green', DUES_CLEARED: 'green', CHARGE_ADDED: 'amber', EXPIRY_REMINDER: 'indigo', EXPIRED: 'red', PROMISE_REMINDER: 'amber', CREDIT_GIVEN: 'amber' };
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function Row({ p, onDone }: { p: PendingSmsDto; onDone(msg: string): void }) {
  const { api } = useStaff();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.text);
  const send = useMutation({
    mutationFn: () => api.post<{ result: string; error: string | null }>(`/notifications/pending/${p.id}/send`, text !== p.text ? { text } : {}),
    onSuccess: (r) => onDone(r.result === 'sent' ? `Sent to ${p.customer.fullName} (${p.phone}).` : `Could not send to ${p.customer.fullName}: ${r.error}`),
  });
  const discard = useMutation({ mutationFn: () => api.post(`/notifications/pending/${p.id}/discard`), onSuccess: () => onDone(`Set aside the message for ${p.customer.fullName}.`) });
  const seg = smsSegments(text);
  const due = Number(p.now.due);
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <Link to={`/customers/${p.customer.id}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{p.customer.fullName}</Link>
            <Badge tone={TONE[p.event] ?? 'slate'}>{p.eventTitle}</Badge>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            <span className="font-mono">{p.customer.code}</span> · <span className="font-mono">{p.customer.pppoeUsername}</span>{p.customer.branchName && ` · ${p.customer.branchName}`} · prepared {when(p.createdAt)}
          </p>
          <p className="mt-1 text-xs">
            {p.now.daysLeft !== null && <span className={p.now.daysLeft < 0 ? 'text-red-600' : p.now.daysLeft <= 7 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-600 dark:text-slate-400'}>{p.now.daysLeft < 0 ? `ended ${-p.now.daysLeft}d ago` : `${p.now.daysLeft}d left`}</span>}
            {' · '}
            <span className={due > 0 ? 'font-medium text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}>{due > 0 ? `${npr(due)} owed now` : 'nothing owed now'}</span>
          </p>
        </div>
        <div className="text-right text-sm">
          {p.phone ? <span className="font-mono">{p.phone}</span> : <span className="text-red-600">No mobile number</span>}
          <p className="text-xs text-slate-500">registered number</p>
        </div>
      </div>
      {editing ? (
        <div className="mt-3">
          <textarea aria-label="Message text" rows={3} value={text} onChange={(e) => setText(e.target.value)} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
          <p className={`mt-1 text-xs ${seg.segments > 1 ? 'text-amber-700' : 'text-slate-500'}`}>{seg.length} characters · {seg.segments} SMS part{seg.segments === 1 ? '' : 's'}</p>
        </div>
      ) : (
        <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs dark:bg-slate-950">{text}</pre>
      )}
      {(send.error || discard.error) && <div className="mt-2"><Alert>{errorMessage(send.error ?? discard.error)}</Alert></div>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={!p.phone || !text.trim()} loading={send.isPending} onClick={() => send.mutate()}><Send size={14} aria-hidden /> Send</Button>
        <Button size="sm" variant="secondary" onClick={() => setEditing(!editing)}><Pencil size={14} aria-hidden /> {editing ? 'Done editing' : 'Edit'}</Button>
        <Button size="sm" variant="ghost" loading={discard.isPending} onClick={() => discard.mutate()}>Don't send</Button>
      </div>
    </li>
  );
}

/** SMS the system prepared (payments, dues cleared, charges, expiry and promise reminders). Staff send each one. */
export function ToSendTab() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [event, setEvent] = useState('');
  const [q, setQ] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const list = useQuery({ queryKey: ['pending-sms', event, q], queryFn: () => api.get<PendingSmsDto[]>('/notifications/pending', { event, q }), placeholderData: keepPreviousData, refetchInterval: 30_000 });
  const done = (msg: string) => {
    setLog((l) => [msg, ...l].slice(0, 5));
    for (const k of ['pending-sms', 'notify-status', 'msg-log']) void qc.invalidateQueries({ queryKey: [k] });
  };
  const items = list.data ?? [];
  const counts = items.reduce<Record<string, number>>((m, p) => ({ ...m, [p.event]: (m[p.event] ?? 0) + 1 }), {});
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-3xl text-sm text-slate-600 dark:text-slate-400">
          These SMS were written automatically when something happened — a payment, dues cleared, a charge, a package ending within 7 days, a promised payment date. They go to the customer's registered mobile only when you press <strong>Send</strong>. Edit the text first if you like. Ones that no longer apply (the customer renewed or paid) leave this list by themselves.
        </p>
        <div className="flex gap-2">
          <Select aria-label="Kind" value={event} onChange={(e) => setEvent(e.target.value)} className="w-52">
            <option value="">All kinds</option>
            {(['PAYMENT', 'DUES_CLEARED', 'CHARGE_ADDED', 'EXPIRY_REMINDER', 'EXPIRED', 'PROMISE_REMINDER', 'CREDIT_GIVEN'] as SmsEvent[]).map((e) => <option key={e} value={e}>{SMS_EVENT_INFO[e].title}{counts[e] && !event ? ` (${counts[e]})` : ''}</option>)}
          </Select>
          <Input aria-label="Search" placeholder="Number or text" value={q} onChange={(e) => setQ(e.target.value)} className="w-44" />
        </div>
      </div>
      {log.length > 0 && <Alert tone="success">{log[0]}</Alert>}
      {list.isError ? (
        <Alert>{errorMessage(list.error)}</Alert>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          <CheckCircle2 size={24} className="text-green-600" aria-hidden />
          {list.isLoading ? 'Loading…' : 'Nothing waiting to be sent.'}
        </div>
      ) : (
        <>
          <p className="text-sm font-medium">{items.length} message{items.length === 1 ? '' : 's'} waiting</p>
          <ul className="space-y-3">{items.map((p) => <Row key={p.id} p={p} onDone={done} />)}</ul>
        </>
      )}
    </div>
  );
}
