import { smsSegments, type AnnouncementDto, type BranchDto, type BroadcastDto, type BroadcastPreview, type CustomerListItem, type CustomerTab, type MessageLanguage, type Paginated, type PlanDto, type SmsSettings } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone, Send, Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, EmptyRow, Pagination, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

interface Status { sms: { configured: boolean; provider: string; credits: string | null; lowCredit: boolean; sentToday: number; failedToday: number }; email: { configured: boolean }; telegram: { configured: boolean } }
interface LogRow { id: string; channel: string; toNumber: string; body: string; purpose: string; status: 'SENT' | 'FAILED' | 'SKIPPED'; error: string | null; customerId: string | null; createdAt: string }

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const TABS: [CustomerTab, string][] = [['all', 'All customers'], ['online', 'Online'], ['offline', 'Offline'], ['ending', 'Ending soon'], ['expired', 'Expired'], ['suspended', 'Suspended'], ['unpaid', 'Unpaid']];

export function useNotifyStatus() {
  const { api } = useStaff();
  return useQuery({ queryKey: ['notify-status'], queryFn: () => api.get<Status>('/notifications/status'), refetchInterval: 60_000 });
}

/** Write once, send to one customer, a number, or a whole group (with a preview of who gets it and the SMS cost). */
function Composer({ onSent }: { onSent(): void }) {
  const { api, user } = useStaff();
  const settings = useQuery({ queryKey: ['sms-settings'], queryFn: () => api.get<SmsSettings>('/sms/settings') });
  const plans = useQuery({ queryKey: ['plans', 'all'], queryFn: () => api.get<PlanDto[]>('/plans', { all: 1 }) });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches'), enabled: !user?.branchId });
  const [mode, setMode] = useState<'group' | 'one' | 'number'>('group');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [textNe, setTextNe] = useState('');
  const [lang, setLang] = useState<MessageLanguage>('en');
  const [channels, setChannels] = useState<('SMS' | 'INAPP')[]>(['SMS']);
  const [aud, setAud] = useState({ tab: 'all' as CustomerTab, planId: '', branchId: '', q: '' });
  const [quiet, setQuiet] = useState(true);
  const [who, setWho] = useState<CustomerListItem | null>(null);
  const [search, setSearch] = useState('');
  const [number, setNumber] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const found = useQuery({ queryKey: ['msg-cust', search], queryFn: () => api.get<Paginated<CustomerListItem>>('/customers', { q: search, pageSize: 6 }), enabled: mode === 'one' && search.trim().length >= 2 && !who });
  const audience = { tab: aud.tab, planId: aud.planId || undefined, branchId: aud.branchId || undefined, q: aud.q || undefined };
  const body = { title: title || 'Message from your ISP', text, textNe: textNe || undefined, language: lang, channels, audience, respectQuietHours: quiet };
  const preview = useMutation({ mutationFn: () => api.post<BroadcastPreview>('/notifications/broadcasts/preview', body) });
  const send = useMutation({
    mutationFn: async () => {
      if (mode === 'group') {
        const b = await api.post<BroadcastDto>('/notifications/broadcasts', body);
        return `Bulk message to ${b.total} customers started.`;
      }
      const r = await api.post<{ result: string }>('/notifications/send', mode === 'one' ? { customerId: who!.id, text, channels } : { to: number, text });
      if (r.result !== 'sent') throw new Error(`Not sent: ${r.result.replace(/_/g, ' ')}`);
      return 'Sent.';
    },
    onSuccess: (m) => { setDone(m); preview.reset(); onSent(); },
  });
  const seg = smsSegments(lang === 'ne' ? textNe : lang === 'both' ? `${text}\n${textNe}` : text);
  const disabled = settings.data && !settings.data.manualAllowed;
  const ready = text.trim() && (lang === 'en' || textNe.trim()) && channels.length && (mode !== 'one' || who) && (mode !== 'number' || /^9\d{9}$/.test(number));

  return (
    <Card title="Send a message">
      {disabled && <div className="mb-4"><Alert tone="info">Sending by hand is switched off. Turn on “Manual messages” in SMS templates & automation.</Alert></div>}
      <div className="mb-4 inline-flex overflow-hidden rounded-lg border border-slate-200 text-sm dark:border-slate-700" role="group" aria-label="Send to">
        {([['group', 'A group of customers'], ['one', 'One customer'], ['number', 'A mobile number']] as const).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={mode === k} onClick={() => { setMode(k); setDone(null); preview.reset(); if (k === 'number') setChannels(['SMS']); }} className={`px-3 py-1.5 ${mode === k ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300' : 'hover:bg-slate-50 dark:hover:bg-slate-800'}`}>{l}</button>
        ))}
      </div>

      {mode === 'group' && (
        <div className="mb-4 grid gap-3 sm:grid-cols-4">
          <Field label="Who" htmlFor="m-tab"><Select id="m-tab" value={aud.tab} onChange={(e) => { setAud({ ...aud, tab: e.target.value as CustomerTab }); preview.reset(); }}>{TABS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Package" htmlFor="m-plan"><Select id="m-plan" value={aud.planId} onChange={(e) => { setAud({ ...aud, planId: e.target.value }); preview.reset(); }}><option value="">Any</option>{plans.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          {!user?.branchId && <Field label="Branch" htmlFor="m-br"><Select id="m-br" value={aud.branchId} onChange={(e) => { setAud({ ...aud, branchId: e.target.value }); preview.reset(); }}><option value="">Any</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>}
          <Field label="Area / search" htmlFor="m-q" hint="Name, username, address…"><Input id="m-q" value={aud.q} onChange={(e) => { setAud({ ...aud, q: e.target.value }); preview.reset(); }} placeholder="e.g. Kalanki" /></Field>
        </div>
      )}
      {mode === 'one' && (
        <div className="mb-4">
          {who ? (
            <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
              <span>{who.fullName} <span className="text-slate-500">{who.code} · {who.phone ?? 'no mobile'}</span></span>
              <Button size="sm" variant="ghost" onClick={() => setWho(null)}>Change</Button>
            </div>
          ) : (
            <Field label="Customer" htmlFor="m-cust">
              <Input id="m-cust" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, account number, phone or username" />
              <ul className="mt-1 text-sm">{found.data?.items.map((c) => <li key={c.id}><button type="button" className="w-full rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => setWho(c)}>{c.fullName} <span className="text-slate-500">{c.code} · {c.phone}</span></button></li>)}</ul>
            </Field>
          )}
        </div>
      )}
      {mode === 'number' && <div className="mb-4 max-w-xs"><Field label="Mobile number" htmlFor="m-num"><Input id="m-num" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="98XXXXXXXX" /></Field></div>}

      <div className="mb-3 flex flex-wrap items-center gap-4 text-sm">
        <span className="text-slate-500">Send as:</span>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={channels.includes('SMS')} onChange={(e) => setChannels(e.target.checked ? [...new Set([...channels, 'SMS' as const])] : channels.filter((c) => c !== 'SMS'))} className="h-4 w-4 rounded" /> SMS</label>
        {mode !== 'number' && <label className="flex items-center gap-1.5"><input type="checkbox" checked={channels.includes('INAPP')} onChange={(e) => setChannels(e.target.checked ? [...new Set([...channels, 'INAPP' as const])] : channels.filter((c) => c !== 'INAPP'))} className="h-4 w-4 rounded" /> In app (portal Messages)</label>}
        {(settings.data?.quickMessages?.length ?? 0) > 0 && (
          <Select aria-label="Quick message" value="" onChange={(e) => { const q = settings.data!.quickMessages[Number(e.target.value)]; if (q) { setText(q.text); setTitle(q.title); } }} className="w-52">
            <option value="">Use a quick message…</option>
            {settings.data!.quickMessages.map((q, i) => <option key={i} value={i}>{q.title}</option>)}
          </Select>
        )}
      </div>
      {mode === 'group' && (
        <div className="mb-3 flex flex-wrap items-end gap-4">
          <Field label="Title (shown in the portal and the history)" htmlFor="m-title"><Input id="m-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Maintenance on Sunday" className="w-72" /></Field>
          <div>
            <p className="mb-1 text-sm font-medium">Send in</p>
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 text-sm dark:border-slate-700" role="group" aria-label="Language">
              {([['en', 'English'], ['ne', 'Nepali (Roman)'], ['both', 'Both']] as [MessageLanguage, string][]).map(([k, l]) => (
                <button key={k} type="button" aria-pressed={lang === k} onClick={() => setLang(k)} className={`px-3 py-1.5 ${lang === k ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300' : 'hover:bg-slate-50 dark:hover:bg-slate-800'}`}>{l}</button>
              ))}
            </div>
          </div>
        </div>
      )}
      <div className={`grid gap-3 ${mode === 'group' && lang !== 'en' ? 'lg:grid-cols-2' : ''}`}>
        {(mode !== 'group' || lang !== 'ne') && (
          <Field label={mode === 'group' ? 'English text' : 'Message'} htmlFor="m-text" hint="{name} {username} {plan} {expiry} {days} {amount} are filled for each customer">
            <textarea id="m-text" rows={3} value={text} onChange={(e) => { setText(e.target.value); preview.reset(); }} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" placeholder="Dear {name}, …" />
          </Field>
        )}
        {mode === 'group' && lang !== 'en' && (
          <Field label="Nepali text (in English letters)" htmlFor="m-ne">
            <textarea id="m-ne" rows={3} value={textNe} onChange={(e) => { setTextNe(e.target.value); preview.reset(); }} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" placeholder="Priya {name}, …" />
          </Field>
        )}
      </div>
      <p className={`mt-1 text-xs ${seg.segments > 1 ? 'text-amber-700' : 'text-slate-500'}`}>{seg.length} characters · {seg.segments} SMS part{seg.segments === 1 ? '' : 's'} (before the signature and names are filled in)</p>
      {mode === 'group' && channels.includes('SMS') && <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} className="h-4 w-4 rounded" /> Wait for the end of quiet hours (no SMS at night)</label>}

      {preview.data && (
        <div className="mt-4 rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 text-sm dark:border-indigo-900 dark:bg-indigo-950/30">
          <p className="font-medium"><Users size={14} className="mr-1 inline" aria-hidden />{preview.data.recipients} customers{channels.includes('SMS') && ` · ${preview.data.withMobile} with a mobile number · about ${preview.data.partsTotal} SMS credits`}{preview.data.credits !== null && ` (you have ${preview.data.credits})`}</p>
          {preview.data.sample.map((x, i) => <pre key={i} className="mt-2 whitespace-pre-wrap rounded bg-white p-2 font-mono text-xs dark:bg-slate-900"><span className="text-slate-500">To {x.name}:</span>{'\n'}{x.text}</pre>)}
        </div>
      )}
      {(preview.error || send.error) && <div className="mt-3"><Alert>{errorMessage(preview.error ?? send.error)}</Alert></div>}
      {done && <div className="mt-3"><Alert tone="success">{done}</Alert></div>}
      <div className="mt-4 flex gap-2">
        {mode === 'group' && <Button variant="secondary" disabled={!ready || disabled} loading={preview.isPending} onClick={() => preview.mutate()}>Preview who gets it</Button>}
        <Button disabled={!ready || disabled || (mode === 'group' && !preview.data)} loading={send.isPending} onClick={() => (mode !== 'group' || confirm(`Send to ${preview.data?.recipients} customers?`)) && send.mutate()}>
          <Send size={14} aria-hidden /> {mode === 'group' ? `Send to ${preview.data?.recipients ?? '…'} customers` : 'Send'}
        </Button>
      </div>
    </Card>
  );
}

function Broadcasts() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['broadcasts'], queryFn: () => api.get<BroadcastDto[]>('/notifications/broadcasts'), refetchInterval: (q) => (q.state.data?.some((b) => b.status === 'RUNNING' || b.status === 'QUEUED') ? 2000 : 30_000) });
  const cancel = useMutation({ mutationFn: (id: string) => api.post(`/notifications/broadcasts/${id}/cancel`), onSuccess: () => qc.invalidateQueries({ queryKey: ['broadcasts'] }) });
  if (!list.data?.length) return null;
  return (
    <Card title="Bulk messages">
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {list.data.map((b) => {
          const pct = b.total ? Math.round(((b.sent + b.failed + b.skipped) / b.total) * 100) : 0;
          return (
            <li key={b.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{b.title} <Badge tone={b.status === 'DONE' ? 'green' : b.status === 'CANCELLED' ? 'slate' : 'indigo'}>{b.status.toLowerCase()}</Badge></p>
                  <p className="text-xs text-slate-500">{b.audienceLabel} · {b.channels.map((c) => (c === 'INAPP' ? 'in app' : c)).join(' + ')} · {when(b.createdAt)}{b.byName && ` · ${b.byName}`}</p>
                </div>
                <div className="flex items-center gap-3 text-xs tabular-nums">
                  <span className="text-green-700 dark:text-green-400">{b.sent} sent</span>
                  {b.failed > 0 && <span className="text-red-600">{b.failed} failed</span>}
                  {b.skipped > 0 && <span className="text-slate-500">{b.skipped} skipped</span>}
                  <span className="text-slate-500">of {b.total}</span>
                  {(b.status === 'RUNNING' || b.status === 'QUEUED') && <Button size="sm" variant="ghost" onClick={() => confirm('Stop sending this message?') && cancel.mutate(b.id)}>Stop</Button>}
                </div>
              </div>
              {(b.status === 'RUNNING' || b.status === 'QUEUED') && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-indigo-500" style={{ width: `${pct}%` }} /></div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Log() {
  const { api } = useStaff();
  const [f, setF] = useState({ channel: '', status: '', q: '' });
  const [page, setPage] = useState(1);
  const r = useQuery({ queryKey: ['msg-log', f, page], queryFn: () => api.get<Paginated<LogRow>>('/notifications/log', { ...f, page, pageSize: 50 }), placeholderData: keepPreviousData, refetchInterval: 15_000 });
  return (
    <Card
      title="Message history"
      actions={
        <div className="flex flex-wrap gap-2">
          <Select aria-label="Channel" value={f.channel} onChange={(e) => { setF({ ...f, channel: e.target.value }); setPage(1); }} className="w-32"><option value="">All channels</option><option value="SMS">SMS</option><option value="INAPP">In app</option><option value="EMAIL">E-mail</option><option value="TELEGRAM">Telegram</option></Select>
          <Select aria-label="Status" value={f.status} onChange={(e) => { setF({ ...f, status: e.target.value }); setPage(1); }} className="w-32"><option value="">Any status</option><option value="SENT">Sent</option><option value="FAILED">Failed</option><option value="SKIPPED">Skipped</option></Select>
          <Input aria-label="Search" placeholder="Number or text" value={f.q} onChange={(e) => { setF({ ...f, q: e.target.value }); setPage(1); }} className="w-44" />
        </div>
      }
    >
      {r.isError ? <Alert>{errorMessage(r.error)}</Alert> : (
        <Table>
          <THead><Th>When</Th><Th>To</Th><Th>Message</Th><Th>Kind</Th><Th>Result</Th></THead>
          <TBody>
            {r.data?.items.length === 0 && <EmptyRow cols={5}>Nothing yet.</EmptyRow>}
            {r.data?.items.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap font-mono text-xs">{when(m.createdAt)}</Td>
                <Td className="text-xs">{m.customerId ? <Link to={`/customers/${m.customerId}`} className="font-mono text-indigo-600 hover:underline dark:text-indigo-400">{m.toNumber}</Link> : <span className="font-mono">{m.toNumber}</span>}<span className="block text-slate-500">{m.channel === 'INAPP' ? 'in app' : m.channel.toLowerCase()}</span></Td>
                <Td className="max-w-lg text-xs"><span className="line-clamp-2 whitespace-pre-line">{m.body}</span></Td>
                <Td className="text-xs">{m.purpose.replace(/_/g, ' ').toLowerCase()}</Td>
                <Td className="text-xs"><Badge tone={m.status === 'SENT' ? 'green' : m.status === 'FAILED' ? 'red' : 'slate'}>{m.status.toLowerCase()}</Badge>{m.error && <span className="mt-1 block text-red-600 dark:text-red-400">{m.error}</span>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      )}
      {r.data && <Pagination page={page} pageSize={r.data.pageSize} total={r.data.total} onPage={setPage} />}
    </Card>
  );
}

export function MessagesTab() {
  const { can } = useStaff();
  const qc = useQueryClient();
  const s = useNotifyStatus();
  const d = s.data;
  return (
    <div className="space-y-6">
      {d && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="SMS gateway" value={d.sms.configured ? d.sms.provider[0].toUpperCase() + d.sms.provider.slice(1) : 'Not set up'} tone={d.sms.configured ? 'good' : 'warn'} hint={d.sms.configured ? 'Sending for real' : 'Messages are only recorded'} />
          <StatTile label="SMS credit" value={d.sms.credits ?? '—'} tone={d.sms.lowCredit ? 'bad' : undefined} hint={d.sms.lowCredit ? 'Low: recharge soon' : 'From the SMS provider'} />
          <StatTile label="Sent in 24 h" value={d.sms.sentToday} tone="good" />
          <StatTile label="Failed in 24 h" value={d.sms.failedToday} tone={d.sms.failedToday ? 'bad' : undefined} hint="See history below" />
        </div>
      )}
      {can('messages.send') && <Composer onSent={() => { for (const k of ['broadcasts', 'msg-log', 'notify-status']) void qc.invalidateQueries({ queryKey: [k] }); }} />}
      <Broadcasts />
      <Log />
    </div>
  );
}

export function AnnouncementsTab() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const plans = useQuery({ queryKey: ['plans', 'all'], queryFn: () => api.get<PlanDto[]>('/plans', { all: 1 }) });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches') });
  const list = useQuery({ queryKey: ['announcements'], queryFn: () => api.get<AnnouncementDto[]>('/notifications/announcements') });
  const [f, setF] = useState({ title: '', body: '', startsAt: '', endsAt: '', planId: '', branchId: '', banner: true });
  const add = useMutation({
    mutationFn: () => api.post('/notifications/announcements', { title: f.title, body: f.body, startsAt: f.startsAt ? new Date(f.startsAt).toISOString() : null, endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : null, audience: { planId: f.planId || undefined, branchId: f.branchId || undefined }, banner: f.banner }),
    onSuccess: () => { setF({ title: '', body: '', startsAt: '', endsAt: '', planId: '', branchId: '', banner: true }); void qc.invalidateQueries({ queryKey: ['announcements'] }); },
  });
  const remove = useMutation({ mutationFn: (id: string) => api.request(`/notifications/announcements/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['announcements'] }) });
  return (
    <div className="space-y-6">
      <Card title="New announcement">
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">Shown in the customer portal (and as a banner on its home page) for the time you choose. No SMS credit is used — to also text it, use Messages → Send.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title" htmlFor="a-t"><Input id="a-t" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Fiber work on Sunday" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Show from" htmlFor="a-s" hint="Empty = now"><Input id="a-s" type="datetime-local" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
            <Field label="Until" htmlFor="a-e" hint="Empty = until removed"><Input id="a-e" type="datetime-local" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></Field>
          </div>
        </div>
        <Field label="Text" htmlFor="a-b"><textarea id="a-b" rows={3} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" /></Field>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <Field label="Only for package" htmlFor="a-p"><Select id="a-p" value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })} className="w-52"><option value="">All packages</option>{plans.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Only for branch" htmlFor="a-br"><Select id="a-br" value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })} className="w-44"><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={f.banner} onChange={(e) => setF({ ...f, banner: e.target.checked })} className="h-4 w-4 rounded" /> Banner on the portal home</label>
        </div>
        {add.error && <div className="mt-3"><Alert>{errorMessage(add.error)}</Alert></div>}
        <Button className="mt-4" disabled={f.title.trim().length < 2 || !f.body.trim()} loading={add.isPending} onClick={() => add.mutate()}><Megaphone size={14} aria-hidden /> Publish</Button>
      </Card>
      <Card title="Announcements">
        {list.data?.length === 0 && <p className="text-sm text-slate-500">None yet.</p>}
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {list.data?.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
              <div>
                <p className="font-medium">{a.title} {a.active ? <Badge tone="green">showing</Badge> : <Badge tone="slate">{a.endsAt && new Date(a.endsAt) < new Date() ? 'ended' : 'scheduled'}</Badge>} {a.banner && <Badge tone="indigo">banner</Badge>}</p>
                <p className="mt-0.5 whitespace-pre-line text-slate-600 dark:text-slate-400">{a.body}</p>
                <p className="mt-1 text-xs text-slate-500">{a.audienceLabel} · from {when(a.startsAt!)}{a.endsAt ? ` until ${when(a.endsAt)}` : ''}{a.byName && ` · ${a.byName}`}</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => confirm('Remove this announcement?') && remove.mutate(a.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
