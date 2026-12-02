import { STAFF_ROLE_LABELS, STAFF_ROLES, type CustomRoleDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, StatTile, useStaff } from '../../components/ui';

interface Rules {
  rules: { id: string; who: string; whoLabel: string; from: string; setBy: string | null; inForce: boolean }[];
  totals: { staff: number; on: number };
  byRole: { key: string; label: string; staff: number; on: number }[];
  recent: { at: string; by: string | null; action: string; meta: { who?: string; from?: string } | null }[];
}

const day = (iso: string) => iso.slice(0, 10);
const addDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export function TwoFactorSection() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const r = useQuery({ queryKey: ['2fa-rules'], queryFn: () => api.get<Rules>('/security/2fa-rules') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<{ custom: CustomRoleDto[] }>('/roles') });
  const [who, setWho] = useState('ALL');
  const [from, setFrom] = useState(addDays(7));
  const set = (d: Rules) => qc.setQueryData(['2fa-rules'], d);
  const add = useMutation({ mutationFn: (b: { who: string; from: string }) => api.post<Rules>('/security/2fa-rules', b), onSuccess: set });
  const remove = useMutation({ mutationFn: (id: string) => api.request<Rules>(`/security/2fa-rules/${id}`, { method: 'DELETE' }), onSuccess: set });
  const d = r.data;
  if (!d) return <Card><p className="text-sm text-slate-500">{r.error ? errorMessage(r.error) : 'Loading…'}</p></Card>;
  const whoLabel = (k: string) => (k === 'ALL' ? 'all staff' : k.startsWith('custom:') ? (roles.data?.custom.find((x) => `custom:${x.id}` === k)?.name ?? 'that role') : STAFF_ROLE_LABELS[k as keyof typeof STAFF_ROLE_LABELS]);
  const affected = who === 'ALL' ? d.totals.staff - d.totals.on : (() => { const g = d.byRole.find((x) => x.key === who); return g ? g.staff - g.on : 0; })();

  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-slate-600 dark:text-slate-400">Require two-factor (an authenticator app) for your staff, or for one role. Before the date people only see a reminder; from the date, anyone who hasn't set it up can sign in only to set it up. People who already have it on can't turn it off while a rule covers them. If several rules reach one person, the earliest date applies.</p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Two-factor on" value={`${d.totals.on} / ${d.totals.staff}`} hint={`${d.totals.staff ? Math.round((d.totals.on / d.totals.staff) * 100) : 0}% of active staff`} />
        <StatTile label="Without it" value={d.totals.staff - d.totals.on} tone={d.totals.staff - d.totals.on ? 'warn' : 'good'} hint="Staff who haven't set it up" />
        <StatTile label="Rules in force" value={d.rules.filter((x) => x.inForce).length} />
        <StatTile label="Scheduled" value={d.rules.filter((x) => !x.inForce).length} hint="Start on a later date" />
      </div>
      {(add.error || remove.error) && <Alert>{errorMessage(add.error ?? remove.error)}</Alert>}
      <Card title="Add a rule">
        <form onSubmit={(e) => { e.preventDefault(); add.mutate({ who, from: new Date(`${from}T00:00:00+05:45`).toISOString() }); }} className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Who" htmlFor="tf-who">
              <Select id="tf-who" value={who} onChange={(e) => setWho(e.target.value)} className="w-56">
                <option value="ALL">All staff</option>
                {STAFF_ROLES.map((x) => <option key={x} value={x}>{STAFF_ROLE_LABELS[x]}</option>)}
                {roles.data?.custom.map((x) => <option key={x.id} value={`custom:${x.id}`}>{x.name}</option>)}
              </Select>
            </Field>
            <Field label="Required from" htmlFor="tf-from"><input id="tf-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-900" /></Field>
            {[['Today', 0], ['In 7 days', 7], ['In 30 days', 30]].map(([l, n]) => <Button key={l} type="button" size="sm" variant="secondary" onClick={() => setFrom(addDays(n as number))}>{l}</Button>)}
          </div>
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm dark:bg-slate-900">From {from}, two-factor would be required for {whoLabel(who)}. {affected} {affected === 1 ? 'person has' : 'people have'} not set it up and would be asked to at their next sign-in.</p>
          <Button type="submit" loading={add.isPending}>Save rule</Button>
        </form>
      </Card>
      <Card title="Rules">
        {d.rules.length === 0 ? (
          <p className="py-4 text-center text-sm text-slate-500">No rule yet: two-factor stays optional for everyone.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">Who</th><th className="pb-2 font-medium">Required from</th><th className="pb-2 font-medium">Set by</th><th /></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {d.rules.map((x) => (
                <tr key={x.id}>
                  <td className="py-2">{x.whoLabel}</td>
                  <td className="py-2">{day(x.from)} {x.inForce ? <Badge tone="green">in force</Badge> : <Badge tone="amber">scheduled</Badge>}</td>
                  <td className="py-2 text-xs">{x.setBy}</td>
                  <td className="py-2 text-right"><Button size="sm" variant="ghost" onClick={() => { if (confirm(`Remove the rule for ${x.whoLabel}?`)) remove.mutate(x.id); }}>Remove</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Card title="Who has it on today, by role">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">Role</th><th className="pb-2 text-right font-medium">Staff</th><th className="pb-2 text-right font-medium">Two-factor on</th><th className="pb-2 pl-4 font-medium">Coverage</th><th /></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {d.byRole.map((g) => (
              <tr key={g.key}>
                <td className="py-2">{g.label}</td>
                <td className="py-2 text-right tabular-nums">{g.staff}</td>
                <td className="py-2 text-right tabular-nums">{g.on}</td>
                <td className="py-2 pl-4"><div className="flex items-center gap-2"><div className="h-1.5 w-28 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${(g.on / g.staff) * 100}%` }} /></div><span className="text-xs tabular-nums">{Math.round((g.on / g.staff) * 100)}%</span></div></td>
                <td className="py-2 text-right"><Button size="sm" variant="secondary" onClick={() => { setWho(g.key); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Require for this role</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-slate-500">Check this before you set a date: anyone without it when the date arrives must set it up at their next sign-in. If someone loses their phone, a staff admin can reset it on the Staff page (they then set it up again).</p>
      </Card>
      <Card title="Recent policy changes">
        {d.recent.length === 0 ? <p className="text-sm text-slate-500">None yet.</p> : (
          <ul className="space-y-1 text-sm">
            {d.recent.map((x, i) => <li key={i}><span className="font-mono text-xs text-slate-500">{new Date(x.at).toLocaleString()}</span> · {x.by} · {x.action.endsWith('add') ? 'Required two-factor' : 'Removed the requirement'} for {x.meta?.who}{x.action.endsWith('add') && x.meta?.from ? ` from ${day(x.meta.from)}` : ''}</li>)}
          </ul>
        )}
      </Card>
    </div>
  );
}
