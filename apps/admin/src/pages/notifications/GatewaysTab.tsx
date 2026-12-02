import { monthOf, nepalToday, shiftMonth, type GatewaySettings, type GatewaySettingsInput } from '@isp/shared';
import { Alert, Button, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Badge, useStaff } from '../../components/ui';

function GatewayCard({ title, ok, children }: { title: string; ok: boolean; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <header className="flex items-center justify-between border-b border-slate-100 px-5 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">{title}</h2>
        {ok ? <Badge tone="green">Set up</Badge> : <Badge tone="slate">Not set up</Badge>}
      </header>
      <div className="space-y-4 p-5">{children}</div>
    </section>
  );
}

function SecretInput({ id, set, value, onChange, placeholder }: { id: string; set: boolean; value: string; onChange(v: string): void; placeholder: string }) {
  return <Input id={id} type="password" autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} placeholder={set ? '•••••••• saved — type to replace' : placeholder} />;
}

export function GatewaysTab() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const g = useQuery({ queryKey: ['gateways'], queryFn: () => api.get<GatewaySettings>('/notifications/gateways') });
  const [sms, setSms] = useState({ provider: 'log' as 'aakash' | 'sparrow' | 'log', token: '', from: '', lowCreditWarn: '100' });
  const [mail, setMail] = useState({ host: '', port: '587', security: 'starttls' as 'starttls' | 'tls' | 'none', username: '', password: '', fromAddress: '', fromName: '' });
  const [tg, setTg] = useState({ token: '', chatId: '', alerts: true, dailySummary: false });
  const [rep, setRep] = useState({ enabled: false, to: '' });
  const [testTo, setTestTo] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!g.data) return;
    const d = g.data;
    setSms({ provider: d.sms.provider, token: '', from: d.sms.from, lowCreditWarn: String(d.sms.lowCreditWarn) });
    setMail({ host: d.email.host, port: String(d.email.port), security: d.email.security, username: d.email.username, password: '', fromAddress: d.email.fromAddress, fromName: d.email.fromName });
    setTg({ token: '', chatId: d.telegram.chatId, alerts: d.telegram.alerts, dailySummary: d.telegram.dailySummary });
    setRep({ enabled: d.monthlyReport.enabled, to: d.monthlyReport.to.join(', ') });
  }, [g.data]);

  const save = useMutation({
    mutationFn: (body: GatewaySettingsInput) => api.put<GatewaySettings>('/notifications/gateways', body),
    onSuccess: (d) => { qc.setQueryData(['gateways'], d); void qc.invalidateQueries({ queryKey: ['notify-status'] }); setMsg({ ok: true, text: 'Saved.' }); },
    onError: (e) => setMsg({ ok: false, text: errorMessage(e) }),
  });
  const test = useMutation({
    mutationFn: (kind: 'email' | 'telegram') => api.post<{ ok: boolean; error: string | null }>(`/notifications/test/${kind}`, kind === 'email' ? { to: testTo } : {}),
    onSuccess: (r) => setMsg(r.ok ? { ok: true, text: 'Test sent — check that it arrived.' } : { ok: false, text: r.error ?? 'Failed' }),
    onError: (e) => setMsg({ ok: false, text: errorMessage(e) }),
  });
  const sendReport = useMutation({
    mutationFn: () => api.post<{ ok: boolean; error: string | null; to: string[] }>('/notifications/monthly-report/send'),
    onSuccess: (r) => setMsg(r.ok ? { ok: true, text: `Report sent to ${r.to.join(', ')}.` } : { ok: false, text: r.error ?? 'Failed' }),
  });
  const download = async () => {
    try { await api.download('/notifications/monthly-report.pdf', { month: shiftMonth(monthOf('BS', nepalToday()), -1) }); } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); }
  };

  if (!g.data) return <p className="text-sm text-slate-500">{g.error ? errorMessage(g.error) : 'Loading…'}</p>;
  const d = g.data;
  const smsOk = d.sms.provider !== 'log' && d.sms.tokenSet;
  const mailOk = Boolean(d.email.host && d.email.fromAddress);
  const tgOk = d.telegram.tokenSet && Boolean(d.telegram.chatId);

  return (
    <div className="space-y-6">
      {msg && <Alert tone={msg.ok ? 'success' : 'danger'}>{msg.text}</Alert>}
      <div className="grid gap-6 lg:grid-cols-2">
        <GatewayCard title={sms.provider === 'sparrow' ? 'SMS (Sparrow SMS)' : sms.provider === 'aakash' ? 'SMS (Aakash SMS)' : 'SMS'} ok={smsOk}>
          <Field label="Provider" htmlFor="g-prov">
            <Select id="g-prov" value={sms.provider} onChange={(e) => setSms({ ...sms, provider: e.target.value as typeof sms.provider })}>
              <option value="aakash">Aakash SMS</option>
              <option value="sparrow">Sparrow SMS</option>
              <option value="log">Not sending (record only — for testing)</option>
            </Select>
          </Field>
          {sms.provider !== 'log' && (
            <Field label={sms.provider === 'aakash' ? 'Aakash SMS auth token' : 'Sparrow token'} htmlFor="g-tok" hint="The token generated on the provider's website — not your login password.">
              <SecretInput id="g-tok" set={d.sms.tokenSet && d.sms.provider === sms.provider} value={sms.token} onChange={(v) => setSms({ ...sms, token: v })} placeholder="Paste the token" />
            </Field>
          )}
          {sms.provider === 'sparrow' && <Field label="Sender identity" htmlFor="g-from"><Input id="g-from" value={sms.from} onChange={(e) => setSms({ ...sms, from: e.target.value })} placeholder="e.g. NetStream" /></Field>}
          <Field label="Warn me when credit is below" htmlFor="g-low" hint="Staff alert (SMS/Telegram) once a day at 8:00. 0 = never."><Input id="g-low" type="number" min="0" value={sms.lowCreditWarn} onChange={(e) => setSms({ ...sms, lowCreditWarn: e.target.value })} className="w-40" /></Field>
          <p className="text-xs text-slate-500">
            Messages go out through your own SMS account and use its credit. Nepal mobile numbers only (10 digits starting with 96, 97 or 98).
            {d.sms.source === 'env' && ' Right now the server’s .env settings are used; saving here takes over.'}
          </p>
          <Button loading={save.isPending} onClick={() => save.mutate({ sms: { provider: sms.provider, ...(sms.token ? { token: sms.token } : {}), from: sms.from, lowCreditWarn: Number(sms.lowCreditWarn) || 0 } })}>Save</Button>
        </GatewayCard>

        <GatewayCard title="Email (SMTP)" ok={mailOk}>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <Field label="SMTP host" htmlFor="g-host"><Input id="g-host" value={mail.host} onChange={(e) => setMail({ ...mail, host: e.target.value })} placeholder="smtp.gmail.com" /></Field>
            <Field label="Port" htmlFor="g-port"><Input id="g-port" type="number" value={mail.port} onChange={(e) => setMail({ ...mail, port: e.target.value })} /></Field>
          </div>
          <Field label="Encryption" htmlFor="g-sec">
            <Select id="g-sec" value={mail.security} onChange={(e) => { const v = e.target.value as typeof mail.security; setMail({ ...mail, security: v, port: v === 'tls' ? '465' : v === 'starttls' ? '587' : mail.port }); }}>
              <option value="starttls">STARTTLS (port 587) — Gmail, Office 365</option>
              <option value="tls">TLS (port 465)</option>
              <option value="none">None (local mail relay only)</option>
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Username" htmlFor="g-user"><Input id="g-user" value={mail.username} onChange={(e) => setMail({ ...mail, username: e.target.value })} autoComplete="off" /></Field>
            <Field label="Password" htmlFor="g-pass" hint="Gmail: an “app password”"><SecretInput id="g-pass" set={d.email.passwordSet} value={mail.password} onChange={(v) => setMail({ ...mail, password: v })} placeholder="Mail password" /></Field>
            <Field label="From address" htmlFor="g-fa"><Input id="g-fa" type="email" value={mail.fromAddress} onChange={(e) => setMail({ ...mail, fromAddress: e.target.value })} placeholder="billing@yourisp.com.np" /></Field>
            <Field label="From name" htmlFor="g-fn"><Input id="g-fn" value={mail.fromName} onChange={(e) => setMail({ ...mail, fromName: e.target.value })} placeholder="Your ISP" /></Field>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Button loading={save.isPending} onClick={() => save.mutate({ email: { host: mail.host, port: Number(mail.port), security: mail.security, username: mail.username, ...(mail.password ? { password: mail.password } : {}), fromAddress: mail.fromAddress, fromName: mail.fromName } })}>Save</Button>
            <Input aria-label="Test address" type="email" placeholder="you@example.com" value={testTo} onChange={(e) => setTestTo(e.target.value)} className="w-52" />
            <Button variant="secondary" disabled={!mailOk || !testTo} loading={test.isPending && test.variables === 'email'} onClick={() => test.mutate('email')}>Send test</Button>
          </div>
        </GatewayCard>

        <GatewayCard title="Telegram (staff)" ok={tgOk}>
          <p className="text-sm text-slate-600 dark:text-slate-400">Staff alerts and a morning summary in your team's Telegram group. Create a bot with @BotFather, add it to the group, then paste its token and the group's chat ID. For several bots and groups, use the <a href="/notifications?tab=telegram" className="text-indigo-600 underline">Telegram bots</a> tab: once a task there has a bot and group, network and job alerts go there instead.</p>
          <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
            <Field label="Bot token" htmlFor="g-bt"><SecretInput id="g-bt" set={d.telegram.tokenSet} value={tg.token} onChange={(v) => setTg({ ...tg, token: v })} placeholder="123456:ABC-…" /></Field>
            <Field label="Chat ID" htmlFor="g-ci"><Input id="g-ci" value={tg.chatId} onChange={(e) => setTg({ ...tg, chatId: e.target.value })} placeholder="-1001234567890" /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={tg.alerts} onChange={(e) => setTg({ ...tg, alerts: e.target.checked })} className="h-4 w-4 rounded" /> Staff alerts (router down, ONTs silent, low stock, low SMS credit)</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={tg.dailySummary} onChange={(e) => setTg({ ...tg, dailySummary: e.target.checked })} className="h-4 w-4 rounded" /> Morning summary at 8:00 (yesterday's collections, renewals, new customers)</label>
          <div className="flex gap-2">
            <Button loading={save.isPending} onClick={() => save.mutate({ telegram: { ...(tg.token ? { token: tg.token } : {}), chatId: tg.chatId, alerts: tg.alerts, dailySummary: tg.dailySummary } })}>Save</Button>
            <Button variant="secondary" disabled={!tgOk} loading={test.isPending && test.variables === 'telegram'} onClick={() => test.mutate('telegram')}>Send test</Button>
          </div>
        </GatewayCard>

        <GatewayCard title="Monthly report by e-mail" ok={d.monthlyReport.enabled && mailOk}>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            On the first morning of each Nepali month the owner gets last month's figures as a PDF: money collected, renewals, new and lost customers, what is still owed by age, and staff collections.
            {!mailOk && ' E-mail is not set up yet, so nothing is sent.'}
          </p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={rep.enabled} onChange={(e) => setRep({ ...rep, enabled: e.target.checked })} className="h-4 w-4 rounded" /> Send the monthly report</label>
          <Field label="Send to (up to 5, comma separated)" htmlFor="g-rt" hint="Empty = the ISP e-mail in Settings → General"><Input id="g-rt" value={rep.to} onChange={(e) => setRep({ ...rep, to: e.target.value })} placeholder="owner@yourisp.com.np" /></Field>
          {d.monthlyReport.lastSentMonth && <p className="text-xs text-slate-500">Last sent for {d.monthlyReport.lastSentMonth.replace('BS:', '')} BS.</p>}
          <div className="flex flex-wrap gap-2">
            <Button loading={save.isPending} onClick={() => save.mutate({ monthlyReport: { enabled: rep.enabled, to: rep.to.split(',').map((x) => x.trim()).filter(Boolean) } })}>Save</Button>
            <Button variant="secondary" onClick={() => void download()}>Download last month (PDF)</Button>
            <Button variant="secondary" disabled={!mailOk} loading={sendReport.isPending} onClick={() => sendReport.mutate()}>Send last month now</Button>
          </div>
        </GatewayCard>
      </div>
      <p className="text-xs text-slate-500">Tokens and passwords are stored encrypted and never shown again. WhatsApp can be added later.</p>
    </div>
  );
}
