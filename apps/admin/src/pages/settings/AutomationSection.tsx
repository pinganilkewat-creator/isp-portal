import type { AutomationPreview, AutomationSettings } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, PauseCircle, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Badge, StatTile, useStaff } from '../../components/ui';

function Toggle({ on, onChange, label }: { on: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[1.375rem]' : 'left-0.5'}`} />
    </button>
  );
}

function Rule({ title, on, onToggle, children, effect }: { title: string; on: boolean; onToggle(v: boolean): void; children: ReactNode; effect: ReactNode }) {
  return (
    <div className={`flex flex-col rounded-xl border bg-white dark:bg-slate-900 ${on ? 'border-slate-200 dark:border-slate-800' : 'border-dashed border-slate-300 dark:border-slate-700'}`}>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <p className="text-sm font-medium">{title}</p>
        <Toggle on={on} onChange={onToggle} label={title} />
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4 text-sm">
        {children}
        <p className="mt-auto flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs font-medium dark:bg-slate-950">{effect}</p>
      </div>
    </div>
  );
}

export function AutomationSection() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const r = useQuery({ queryKey: ['automation'], queryFn: () => api.get<AutomationPreview>('/sms/automation') });
  const [f, setF] = useState<AutomationSettings | null>(null);
  useEffect(() => {
    if (r.data && !f) setF(r.data.settings);
  }, [r.data, f]);
  const save = useMutation({
    mutationFn: () => api.put<AutomationSettings>('/sms/automation', f),
    onSuccess: (s) => { setF(s); void qc.invalidateQueries({ queryKey: ['automation'] }); },
  });
  const d = r.data;
  if (!f || !d) return <Card><p className="text-sm text-slate-500">{r.error ? errorMessage(r.error) : 'Loading…'}</p></Card>;
  const dirty = JSON.stringify(f) !== JSON.stringify(d.settings);
  const rulesOn = [f.remindBefore.enabled, f.remindAfter.enabled, f.autoExpire.enabled].filter(Boolean).length;
  const n = (x: number, what: string) => `${x} line${x === 1 ? '' : 's'} would be ${what}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-600 dark:text-slate-400">Rules that run by themselves on each line's package end date. Each rule shows what it would do now, before you turn it on.</p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => void r.refetch()}><RefreshCw size={14} className={r.isFetching ? 'animate-spin' : ''} aria-hidden /> Refresh</Button>
          <Button onClick={() => save.mutate()} disabled={!dirty} loading={save.isPending}>Save</Button>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Rules on" value={`${rulesOn} / 3`} />
        <StatTile label="Reminders next run" value={d.remindBefore + d.remindAfter} hint="From the rules that are on" />
        <StatTile label="To expire now" value={d.toExpire} hint="Active lines past their end" tone={d.toExpire ? 'warn' : undefined} />
        <StatTile label="Recent events" value={d.recent.length} hint="See below" />
      </div>
      <Alert tone="info">Reminders go out as SMS through the provider set in the API's .env (Settings → Integration check shows which). Wording is edited under SMS messages. All three rules follow the line's package end date, not an invoice's due date. Reminders wait for the end of quiet hours.</Alert>
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 lg:grid-cols-3">
        <Rule title="Remind before the package ends" on={f.remindBefore.enabled} onToggle={(v) => setF({ ...f, remindBefore: { ...f.remindBefore, enabled: v } })} effect={<><BellRing size={14} aria-hidden /> {n(d.remindBefore, 'reminded')}</>}>
          <p className="text-slate-600 dark:text-slate-400">A line with this many days or fewer left gets one reminder SMS, unless their credit already covers the renewal.</p>
          <Field label="Days before the package ends" htmlFor="au-before"><Input id="au-before" type="number" min="1" max="30" value={f.remindBefore.days} onChange={(e) => setF({ ...f, remindBefore: { ...f.remindBefore, days: Number(e.target.value) } })} className="w-28" /></Field>
        </Rule>
        <Rule title="Remind after the package ended" on={f.remindAfter.enabled} onToggle={(v) => setF({ ...f, remindAfter: { ...f.remindAfter, enabled: v } })} effect={<><BellRing size={14} aria-hidden /> {n(d.remindAfter, 'reminded')}</>}>
          <p className="text-slate-600 dark:text-slate-400">A line that ended this many days ago and hasn't been renewed gets one "please renew" SMS. 0 sends it as soon as the package ends.</p>
          <Field label="Days after the package ended" htmlFor="au-after"><Input id="au-after" type="number" min="0" max="30" value={f.remindAfter.days} onChange={(e) => setF({ ...f, remindAfter: { ...f.remindAfter, days: Number(e.target.value) } })} className="w-28" /></Field>
        </Rule>
        <Rule title="Expire lines whose package ended" on={f.autoExpire.enabled} onToggle={(v) => setF({ ...f, autoExpire: { enabled: v } })} effect={<><PauseCircle size={14} aria-hidden /> {n(d.toExpire, 'expired')}</>}>
          <p className="text-slate-600 dark:text-slate-400">Every minute, an Active line past its package end becomes Expired, its session is ended and RADIUS stops accepting it. Switched off, ended lines stay Active until someone changes them (editing such a line still blocks it).</p>
        </Rule>
      </div>
      <Card title="Recent activity">
        {d.recent.length === 0 ? (
          <p className="text-sm text-slate-500">Nothing yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">When</th><th className="pb-2 font-medium">Event</th><th className="pb-2 font-medium">Details</th><th className="pb-2 font-medium">By</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {d.recent.map((x, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-xs">{new Date(x.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                  <td className="whitespace-nowrap py-2 pr-3"><Badge tone={x.kind === 'expired' ? 'amber' : 'indigo'}>{x.kind === 'expired' ? 'Auto-expired' : x.kind === 'reminder' ? 'Reminder' : 'Ended notice'}</Badge></td>
                  <td className="py-2 pr-3 font-mono text-xs">{x.detail}</td>
                  <td className="py-2 text-xs">{x.by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
