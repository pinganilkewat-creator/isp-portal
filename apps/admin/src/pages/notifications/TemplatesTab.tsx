import { composeMessage, CUSTOMER_EVENTS, DEFAULT_NEPALI, DEFAULT_SMS_SETTINGS, SMS_EVENT_INFO, SMS_PLACEHOLDERS, smsSegments, type MessageLanguage, type SmsEvent, type SmsSettings, type SmsTemplate } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge, useStaff } from '../../components/ui';
import { AutomationSection } from '../settings/AutomationSection';

const SAMPLE = { name: 'Ram', fullname: 'Ram Sharma', username: 'ram.sharma', plan: '20 Mbps Home', expiry: '15 Dec', days: 7, amount: '1,000.00', receipt: 'RCP-000123', due: '2083-09-01', percent: 80, hours: 2, ticket: 'TKT-2026-000123', area: 'Kalanki', next: '40 Mbps Home', speed: '40 Mbps', price: '1,500.00', link: 'https://portal.example.com', code: '482913', company: 'Your ISP', isp: 'Your ISP' };

function Toggle({ on, onChange, label }: { on: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[1.375rem]' : 'left-0.5'}`} />
    </button>
  );
}

function TextArea({ id, value, onChange, areaRef, placeholder }: { id: string; value: string; onChange(v: string): void; areaRef?: React.RefObject<HTMLTextAreaElement | null>; placeholder?: string }) {
  return <textarea ref={areaRef} id={id} rows={3} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />;
}

/** Chips that insert a {placeholder} where the cursor is. */
function Chips({ event, target, onInsert }: { event: SmsEvent; target: React.RefObject<HTMLTextAreaElement | null>; onInsert(text: string): void }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {[...new Set(['name', 'username', ...SMS_PLACEHOLDERS[event]])].map((p) => (
        <button
          key={p}
          type="button"
          className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
          onClick={() => {
            const el = target.current;
            const tag = `{${p}}`;
            if (!el) return onInsert(tag);
            const v = el.value;
            onInsert(v.slice(0, el.selectionStart) + tag + v.slice(el.selectionEnd));
          }}
        >{`{${p}}`}</button>
      ))}
    </div>
  );
}

function EventCard({ event, saved, signature, smsReady, onSave }: { event: SmsEvent; saved: SmsTemplate; signature: string; smsReady: boolean; onSave(t: SmsTemplate): Promise<unknown> }) {
  const { api } = useStaff();
  const [t, setT] = useState<SmsTemplate>(saved);
  const [testTo, setTestTo] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const en = useRef<HTMLTextAreaElement>(null);
  const ne = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setT(saved), [saved]);
  const info = SMS_EVENT_INFO[event];
  const lang = t.language ?? 'en';
  const neText = t.textNe ?? DEFAULT_NEPALI[event] ?? '';
  const preview = composeMessage({ ...t, textNe: neText }, SAMPLE, event === 'PORTAL_CODE' ? '' : signature, event);
  const seg = smsSegments(preview);
  const dirty = JSON.stringify(t) !== JSON.stringify(saved);
  const save = useMutation({ mutationFn: () => onSave({ ...t, textNe: t.textNe ?? undefined }), onSuccess: () => setNote({ ok: true, text: 'Saved.' }), onError: (e) => setNote({ ok: false, text: errorMessage(e) }) });
  const test = useMutation({
    mutationFn: () => api.post<{ result: string }>('/notifications/test/template', { event, to: testTo, text: t.text, textNe: neText, language: lang }),
    onSuccess: (r) => setNote({ ok: r.result === 'sent', text: r.result === 'sent' ? `Test sent to ${testTo}.` : `Not sent: ${r.result.replace('_', ' ')}` }),
    onError: (e) => setNote({ ok: false, text: errorMessage(e) }),
  });
  const sendSms = t.sms !== false;

  return (
    <section className={`rounded-xl border bg-white dark:bg-slate-900 ${t.enabled ? 'border-slate-200 dark:border-slate-800' : 'border-dashed border-slate-300 dark:border-slate-700'}`}>
      <header className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <div>
          <h3 className="text-sm font-semibold">{info.title}</h3>
          <p className="mt-0.5 max-w-3xl text-sm text-slate-600 dark:text-slate-400">{info.when}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={t.enabled ? 'green' : 'slate'}>{t.enabled ? [sendSms && (t.delivery === 'approve' ? 'SMS (staff send)' : 'SMS'), t.inApp && 'In app'].filter(Boolean).join(' + ') || 'On' : 'Off'}</Badge>
          {event !== 'PORTAL_CODE' && <Toggle on={t.enabled} onChange={(v) => setT({ ...t, enabled: v })} label={`${info.title} on/off`} />}
        </div>
      </header>
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <span className="text-slate-500">Send as:</span>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={sendSms} onChange={(e) => setT({ ...t, sms: e.target.checked })} disabled={event === 'PORTAL_CODE'} className="h-4 w-4 rounded" /> SMS</label>
          {event !== 'PORTAL_CODE' && <label className="flex items-center gap-1.5"><input type="checkbox" checked={Boolean(t.inApp)} onChange={(e) => setT({ ...t, inApp: e.target.checked })} className="h-4 w-4 rounded" /> In app (customer portal Messages)</label>}
        </div>
        {sendSms && event !== 'PORTAL_CODE' && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-slate-500">When it happens:</span>
            <label className="flex items-center gap-1.5"><input type="radio" name={`dl-${event}`} checked={(t.delivery ?? 'auto') === 'approve'} onChange={() => setT({ ...t, delivery: 'approve' })} /> Prepare it — staff press Send (Notifications → To send)</label>
            <label className="flex items-center gap-1.5"><input type="radio" name={`dl-${event}`} checked={(t.delivery ?? 'auto') === 'auto'} onChange={() => setT({ ...t, delivery: 'auto' })} /> Send automatically</label>
          </div>
        )}
        {sendSms && !smsReady && t.enabled && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">SMS is not set up yet (Gateway settings → SMS), so no SMS is sent for this event.</p>}
        <div>
          <p className="mb-1.5 text-sm font-medium">Send in</p>
          <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 text-sm dark:border-slate-700" role="group" aria-label="Language">
            {([['en', 'English'], ['ne', 'Nepali (Roman)'], ['both', 'Both']] as [MessageLanguage, string][]).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={lang === k} onClick={() => setT({ ...t, language: k })} className={`px-3 py-1.5 ${lang === k ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300' : 'hover:bg-slate-50 dark:hover:bg-slate-800'}`}>{l}</button>
            ))}
          </div>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className={lang === 'ne' ? 'opacity-60' : ''}>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor={`t-en-${event}`} className="text-sm font-medium">English text</label>
              <button type="button" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800" onClick={() => setT({ ...t, text: DEFAULT_SMS_SETTINGS.templates[event].text })}><RotateCcw size={12} aria-hidden /> Use default</button>
            </div>
            <TextArea id={`t-en-${event}`} areaRef={en} value={t.text} onChange={(v) => setT({ ...t, text: v })} />
            <Chips event={event} target={en} onInsert={(v) => setT({ ...t, text: v })} />
          </div>
          <div className={lang === 'en' ? 'opacity-60' : ''}>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor={`t-ne-${event}`} className="text-sm font-medium">Nepali text (in English letters)</label>
              <button type="button" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800" onClick={() => setT({ ...t, textNe: DEFAULT_NEPALI[event] ?? '' })}><RotateCcw size={12} aria-hidden /> Use default</button>
            </div>
            <TextArea id={`t-ne-${event}`} areaRef={ne} value={neText} placeholder="Priya {name}, …" onChange={(v) => setT({ ...t, textNe: v })} />
            <Chips event={event} target={ne} onInsert={(v) => setT({ ...t, textNe: v })} />
          </div>
        </div>
        <p className="text-xs text-slate-500">Write Nepali in English letters (Roman Nepali, e.g. “tapaiko package sakinchha”). Devanagari halves the length of an SMS. The Nepali default wording is a draft: read and correct it before you switch an event to Nepali.</p>
        <div>
          <p className="mb-1 text-sm font-medium">Preview (sample customer)</p>
          <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs dark:bg-slate-950">{preview}</pre>
          <p className={`mt-1 text-xs ${seg.segments > 1 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500'}`}>{seg.length} characters · {seg.segments} SMS part{seg.segments === 1 ? '' : 's'} per customer ({seg.unicode ? 70 : 160} characters per SMS{seg.unicode ? ', because of non-English letters' : ''}). Each part uses SMS credit.</p>
        </div>
        {note && <Alert tone={note.ok ? 'success' : 'danger'}>{note.text}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
          <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
          <div className="flex gap-2">
            <Input aria-label="Test number" placeholder="98XXXXXXXX" value={testTo} onChange={(e) => setTestTo(e.target.value)} className="w-40" />
            <Button variant="secondary" disabled={!/^9\d{9}$/.test(testTo)} loading={test.isPending} onClick={() => test.mutate()}><Send size={14} aria-hidden /> Send test</Button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function TemplatesTab() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ['sms-settings'], queryFn: () => api.get<SmsSettings>('/sms/settings') });
  const status = useQuery({ queryKey: ['notify-status'], queryFn: () => api.get<{ sms: { configured: boolean } }>('/notifications/status') });
  const [sig, setSig] = useState('');
  const [quick, setQuick] = useState<SmsSettings['quickMessages']>([]);
  const [manual, setManual] = useState(true);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!s.data) return;
    setSig(s.data.signature ?? '');
    setQuick(s.data.quickMessages ?? []);
    setManual(s.data.manualAllowed ?? true);
  }, [s.data]);
  const save = useMutation({
    mutationFn: (body: Partial<SmsSettings>) => api.put<SmsSettings>('/sms/settings', body),
    onSuccess: (d) => { qc.setQueryData(['sms-settings'], d); setNote({ ok: true, text: 'Saved.' }); },
    onError: (e) => setNote({ ok: false, text: errorMessage(e) }),
  });
  if (!s.data) return <p className="text-sm text-slate-500">{s.error ? errorMessage(s.error) : 'Loading…'}</p>;
  const d = s.data;
  const saveTemplate = (event: SmsEvent) => (t: SmsTemplate) => api.put<SmsSettings>('/sms/settings', { templates: { ...d.templates, [event]: t } }).then((r) => qc.setQueryData(['sms-settings'], r));
  const sigOk = /^[\x20-\x7e]*$/.test(sig) && sig.length <= 60;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold">SMS templates</h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">Choose which customer events send a message, in English, Nepali (written in English letters) or both, and edit the wording.</p>
      </div>
      {note && <Alert tone={note.ok ? 'success' : 'danger'}>{note.text}</Alert>}
      <Card title="Signature">
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Added on a new line at the end of every customer SMS, including the ones staff type by hand. Leave empty for none.</p>
        <Field label="Signature text" htmlFor="sig" hint="Plain letters only, at most 60 characters. It counts toward the SMS length.">
          <Input id="sig" value={sig} onChange={(e) => setSig(e.target.value)} placeholder="e.g. - Net Stream, 01-1234567" className="max-w-lg" />
        </Field>
        {!sigOk && <p className="mt-1 text-xs text-red-600">Use plain English letters, at most 60 characters.</p>}
        <Button className="mt-3" disabled={!sigOk || sig === (d.signature ?? '')} loading={save.isPending} onClick={() => save.mutate({ signature: sig })}>Save</Button>
      </Card>

      <Card title="Manual messages" actions={<div className="flex items-center gap-2"><Badge tone={manual ? 'green' : 'slate'}>{manual ? 'Allowed' : 'Off'}</Badge><Toggle on={manual} onChange={(v) => { setManual(v); save.mutate({ manualAllowed: v }); }} label="Allow manual messages" /></div>}>
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">Rules for SMS staff type by hand (Notifications → Messages → Send). Plain text only: write Nepali in English letters. The signature is added to these too.</p>
        <div className="mb-2 flex items-center justify-between">
          <p className="text-sm font-medium">Quick messages ({quick.length} of 10)</p>
          <Button size="sm" variant="secondary" disabled={quick.length >= 10} onClick={() => setQuick([...quick, { title: '', text: '' }])}><Plus size={14} aria-hidden /> Add</Button>
        </div>
        <p className="mb-3 text-xs text-slate-500">Saved texts staff can pick when sending, such as an outage notice or a payment reminder. {'{name}'} and the other placeholders work here.</p>
        <div className="space-y-3">
          {quick.map((q, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800 sm:grid-cols-[12rem_1fr_auto]">
              <Input aria-label="Title" placeholder="Title (e.g. Outage)" value={q.title} onChange={(e) => setQuick(quick.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
              <Input aria-label="Text" placeholder="Dear {name}, …" value={q.text} onChange={(e) => setQuick(quick.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => setQuick(quick.filter((_, j) => j !== i))}><Trash2 size={14} /></Button>
            </div>
          ))}
        </div>
        <Button className="mt-3" disabled={JSON.stringify(quick) === JSON.stringify(d.quickMessages ?? [])} loading={save.isPending} onClick={() => save.mutate({ quickMessages: quick })}>Save</Button>
      </Card>

      {[...CUSTOMER_EVENTS, 'PORTAL_CODE' as SmsEvent].map((e) => (
        <EventCard key={e} event={e} saved={d.templates[e]} signature={d.signature ?? ''} smsReady={Boolean(status.data?.sms.configured)} onSave={saveTemplate(e)} />
      ))}

      <div className="pt-4">
        <h2 className="text-base font-semibold">Automation</h2>
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">When reminders go out and when lines are expired. The reminder SMS uses the wording above.</p>
        <AutomationSection />
      </div>
    </div>
  );
}
