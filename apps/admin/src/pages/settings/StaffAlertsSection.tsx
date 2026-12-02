import { normalizeNepalMobile, type AlertSwitches, type Paginated, type SmsMessageDto, type SmsSettings, type SmsStatusDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Badge, StatTile, useStaff } from '../../components/ui';

const SWITCHES: { key: keyof AlertSwitches; label: string; detail: string }[] = [
  { key: 'routers', label: 'Router down and back up', detail: 'Routers with an API login are checked every 5 minutes. One message when one fails, one when it recovers; a router that keeps flapping sends one message, then stays quiet until it is stable for an hour.' },
  { key: 'ontsSilent', label: 'ONTs not contacting the ACS', detail: 'When half or more of the ONTs have been silent for a day, and again when they are back.' },
  { key: 'ontWeak', label: 'ONTs with weak signal', detail: 'In the hourly digest; each ONT at most once a day.' },
  { key: 'incidents', label: 'Network incidents', detail: 'Open incidents from LibreNMS, Zabbix or staff, in the hourly digest.' },
  { key: 'lowStock', label: 'Low stock', detail: 'Items at or below their reorder level, in the hourly digest.' },
  { key: 'lowWallet', label: 'Low wallet balance', detail: 'Wallets below their low-balance alert (set on Wallet & Recharge), in the hourly digest.' },
];

export function StaffAlertsSection() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['sms-settings'], queryFn: () => api.get<SmsSettings>('/sms/settings') });
  const status = useQuery({ queryKey: ['sms-status'], queryFn: () => api.get<SmsStatusDto>('/sms/status') });
  const log = useQuery({ queryKey: ['sms-log', 'ADMIN_ALERT'], queryFn: () => api.get<Paginated<SmsMessageDto>>('/sms/log', { purpose: 'ADMIN_ALERT', pageSize: 50 }) });
  const [c, setC] = useState({ name: '', phone: '' });
  const [limit, setLimit] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (patch: Partial<SmsSettings>) => api.put<SmsSettings>('/sms/settings', patch),
    onSuccess: (d) => { qc.setQueryData(['sms-settings'], d); setLimit(null); },
  });
  const test = useMutation({ mutationFn: (to: string) => api.post<{ result: string }>('/sms/test', { to }), onSuccess: () => void log.refetch() });
  const s = settings.data;
  if (!s) return <Card><p className="text-sm text-slate-500">{settings.error ? errorMessage(settings.error) : 'Loading…'}</p></Card>;
  const contacts = s.alertContacts;
  const sentAlerts = log.data?.items.filter((m) => m.status === 'SENT').length ?? 0;
  const phoneOk = Boolean(normalizeNepalMobile(c.phone));

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Alert contacts" value={`${contacts.filter((x) => x.enabled).length} on`} hint={`${contacts.length} of 10 saved${s.adminPhones.length ? ` · ${s.adminPhones.length} older staff numbers` : ''}`} />
        <StatTile label="SMS account" value={status.data ? (status.data.configured ? status.data.provider : 'Not set up') : '…'} hint="Carries router, ONT and stock alerts" tone={status.data && !status.data.configured ? 'warn' : undefined} />
        <StatTile label="Daily limit" value={s.alertDailyLimit || 'Off'} hint="Alert SMS per day" />
        <StatTile label="Last 50 alerts" value={log.data?.items.length ?? 0} hint={`${sentAlerts} sent`} />
      </div>
      {status.data && !status.data.configured && <Alert tone="info">No SMS account can send alerts yet. Set SMS_PROVIDER and SMS_TOKEN in the API's .env; until then alerts are only recorded below.</Alert>}
      {(save.error || test.error) && <Alert>{errorMessage(save.error ?? test.error)}</Alert>}
      {test.data && <Alert tone={test.data.result === 'sent' ? 'success' : 'info'}>Test message: {test.data.result.replace('_', ' ')}</Alert>}

      <Card title={<span className="flex items-center gap-2"><BellRing size={16} aria-hidden /> Alert contacts</span>}>
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Everyone switched on here gets the alerts below. 10-digit Nepal mobile numbers.</p>
        <form onSubmit={(e) => { e.preventDefault(); if (phoneOk && c.name.trim()) save.mutate({ alertContacts: [...contacts, { name: c.name.trim(), phone: c.phone, enabled: true }] }, { onSuccess: () => setC({ name: '', phone: '' }) }); }} className="mb-4 flex flex-wrap items-end gap-2">
          <Field label="Name" htmlFor="ac-name"><Input id="ac-name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} placeholder="e.g. NOC phone" className="w-48" /></Field>
          <Field label="Mobile number" htmlFor="ac-phone" error={c.phone && !phoneOk ? 'Not a Nepal mobile number' : undefined}><Input id="ac-phone" inputMode="tel" value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} placeholder="98XXXXXXXX" className="w-40" /></Field>
          <Button type="submit" disabled={!phoneOk || !c.name.trim() || contacts.length >= 10} loading={save.isPending}>Add contact</Button>
        </form>
        {contacts.length === 0 ? (
          <p className="text-sm text-slate-500">No alert contacts yet.{s.adminPhones.length ? ' The older staff-number list under SMS alerts still gets them.' : ' Nobody gets staff alerts until you add one.'}</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {contacts.map((x, i) => (
              <li key={`${x.phone}${i}`} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <span className="w-40 font-medium">{x.name}</span>
                <span className="font-mono">{x.phone}</span>
                {x.enabled ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
                <span className="flex-1" />
                <Button size="sm" variant="ghost" loading={test.isPending && test.variables === x.phone} onClick={() => test.mutate(x.phone)}>Send test</Button>
                <Button size="sm" variant="secondary" onClick={() => save.mutate({ alertContacts: contacts.map((y, j) => (j === i ? { ...y, enabled: !y.enabled } : y)) })}>{x.enabled ? 'Turn off' : 'Turn on'}</Button>
                <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Remove ${x.name}?`)) save.mutate({ alertContacts: contacts.filter((_, j) => j !== i) }); }}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="What to text about">
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {SWITCHES.map((w) => (
            <li key={w.key} className="flex items-start justify-between gap-4 py-3">
              <div><p className="text-sm font-medium">{w.label}</p><p className="text-xs text-slate-500">{w.detail}</p></div>
              <button type="button" role="switch" aria-checked={s.alerts[w.key]} aria-label={w.label} onClick={() => save.mutate({ alerts: { ...s.alerts, [w.key]: !s.alerts[w.key] } })} className={`relative mt-1 h-6 w-11 shrink-0 rounded-full ${s.alerts[w.key] ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'}`}>
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${s.alerts[w.key] ? 'left-[1.375rem]' : 'left-0.5'}`} />
              </button>
            </li>
          ))}
        </ul>
        <form onSubmit={(e) => { e.preventDefault(); if (limit !== null) save.mutate({ alertDailyLimit: Number(limit) }); }} className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
          <Field label="Daily limit (0 = no limit)" htmlFor="ac-limit"><Input id="ac-limit" type="number" min="0" max="500" value={limit ?? s.alertDailyLimit} onChange={(e) => setLimit(e.target.value)} className="w-28" /></Field>
          <Button type="submit" variant="secondary" disabled={limit === null}>Save limit</Button>
          <p className="text-xs text-slate-500">The most alert SMS sent in one day (Nepal time). Further alerts are recorded as skipped.</p>
        </form>
      </Card>

      <Card title="Recent alerts" actions={<Button size="sm" variant="secondary" onClick={() => void log.refetch()}><RefreshCw size={14} aria-hidden /> Refresh</Button>}>
        {log.data?.items.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">Nothing sent yet. Alerts appear here with their outcome.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {log.data?.items.map((m) => (
              <li key={m.id} className="flex gap-3 py-2">
                <span className="w-28 shrink-0 text-xs text-slate-500">{new Date(m.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                <span className="font-mono text-xs">{m.toNumber}</span>
                <span className="flex-1 text-xs">{m.body}</span>
                <Badge tone={m.status === 'SENT' ? 'green' : m.status === 'FAILED' ? 'red' : 'slate'}>{m.status.toLowerCase()}</Badge>
              </li>
            ))}
          </ul>
        )}
        {log.data?.items.some((m) => m.error) && <p className="mt-2 text-xs text-slate-500">Skipped and failed messages show why in the SMS log under SMS messages.</p>}
      </Card>
    </div>
  );
}
