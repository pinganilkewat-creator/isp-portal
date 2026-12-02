import type { BillingSettings } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, MessageSquare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStaff } from '../../components/ui';

interface General {
  companyName: string;
  pan: string;
  phone: string;
  email: string;
  address: string;
  portalUrl: string;
  customers: number;
  withoutPassword: number;
  invitedThisMonth: number;
}

export function GeneralSection() {
  const { api, can, user } = useStaff();
  const qc = useQueryClient();
  const g = useQuery({ queryKey: ['settings-general'], queryFn: () => api.get<General>('/settings/general') });
  const [f, setF] = useState({ companyName: '', pan: '', phone: '', email: '', address: '' });
  const [copied, setCopied] = useState(false);
  const [pw, setPw] = useState('');
  useEffect(() => {
    if (g.data) setF({ companyName: g.data.companyName, pan: g.data.pan, phone: g.data.phone, email: g.data.email, address: g.data.address });
  }, [g.data]);
  const save = useMutation({
    mutationFn: () => api.put<BillingSettings>('/settings/billing', f),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['settings-general'] }); void qc.invalidateQueries({ queryKey: ['billing-settings'] }); },
  });
  const invite = useMutation({ mutationFn: () => api.post<{ customers: number; results: Record<string, number> }>('/settings/general/portal-invite'), onSuccess: () => void g.refetch() });
  const backup = useMutation({
    mutationFn: () => api.post<unknown>('/settings/backup', { password: pw }),
    onSuccess: (data) => {
      setPw('');
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      Object.assign(document.createElement('a'), { href: url, download: `isp-backup-${new Date().toISOString().slice(0, 10)}.json` }).click();
      URL.revokeObjectURL(url);
    },
  });
  const d = g.data;
  if (!d) return <Card><p className="text-sm text-slate-500">{g.error ? errorMessage(g.error) : 'Loading…'}</p></Card>;
  const editable = can('billing.admin');
  const dirty = (Object.keys(f) as (keyof typeof f)[]).some((k) => f[k] !== d[k]);
  const text = (k: keyof typeof f, label: string, mono = false) => (
    <Field label={label} htmlFor={`gs-${k}`}><Input id={`gs-${k}`} className={mono ? 'font-mono' : ''} disabled={!editable} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  );

  return (
    <div className="space-y-6">
      <Card title="ISP details">
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">Printed on every invoice and receipt, and used as {'{company}'} in SMS.</p>
        {save.error && <div className="mb-3"><Alert>{errorMessage(save.error)}</Alert></div>}
        <div className="grid gap-4 sm:grid-cols-2">
          {text('companyName', 'ISP / company name')}
          {text('pan', 'PAN / VAT number', true)}
          {text('email', 'Contact e-mail')}
          {text('phone', 'Phone')}
          <div className="sm:col-span-2">{text('address', 'Address')}</div>
        </div>
        {editable && <Button className="mt-4" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save details</Button>}
      </Card>

      <Card title="Customer portal">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Customers sign in at <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">{d.portalUrl}</code> with their PPPoE username. The first time
          (or if they forget it), “Get a code” texts a code to their phone and lets them choose a password. They see their plan and usage, change Wi-Fi, report problems and ask to renew.
        </p>
        <p className="mt-2 text-sm">{d.withoutPassword} of {d.customers} customers have a mobile number but no portal password yet.{d.invitedThisMonth > 0 && ` ${d.invitedThisMonth} were texted the link this month.`}</p>
        {invite.error && <div className="mt-3"><Alert>{errorMessage(invite.error)}</Alert></div>}
        {invite.data && <div className="mt-3"><Alert tone="success">Texted {invite.data.customers} customers: {Object.entries(invite.data.results).map(([k, v]) => `${v} ${k.replace('_', ' ')}`).join(', ')}.</Alert></div>}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => { void navigator.clipboard.writeText(d.portalUrl); setCopied(true); setTimeout(() => setCopied(false), 2000); }}><Copy size={14} aria-hidden /> {copied ? 'Copied' : 'Copy portal link'}</Button>
          <Button variant="secondary" disabled={!d.withoutPassword} loading={invite.isPending} onClick={() => { if (confirm(`Text the portal link to ${d.withoutPassword} customers without a password? Each gets it at most once a month.`)) invite.mutate(); }}>
            <MessageSquare size={14} aria-hidden /> SMS the link to customers without a password
          </Button>
        </div>
      </Card>

      <Card title="Your password">
        <p className="text-sm text-slate-600 dark:text-slate-400">Change the password for your own sign-in ({user?.email}) and set up two-factor on the My security page. Your other sessions are signed out when you change it.</p>
        <Link to="/security" className="mt-3 inline-block"><Button variant="secondary">Open My security</Button></Link>
      </Card>

      {user?.role === 'SUPER_ADMIN' && (
        <Card title="Backup">
          <p className="text-sm text-slate-600 dark:text-slate-400">Download a file with this ISP's data: customers and their PPPoE passwords, plans, branches, resellers and wallets, invoices and payments, recharge cards, routers, IP pools, staff (without passwords), roles, settings, ONTs, tickets and stock.</p>
          <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">The file contains customer details and PPPoE passwords. Keep it somewhere private. Staff passwords, two-factor secrets and router/RADIUS secrets are left out; re-enter them after a restore. For a full server backup, also back up the MariaDB database itself.</p>
          {backup.error && <div className="mt-3"><Alert>{errorMessage(backup.error)}</Alert></div>}
          <form onSubmit={(e) => { e.preventDefault(); if (pw) backup.mutate(); }} className="mt-3 flex flex-wrap items-end gap-2">
            <Field label="Your password, to confirm" htmlFor="bk-pw"><Input id="bk-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} className="w-56" /></Field>
            <Button type="submit" disabled={!pw} loading={backup.isPending}><Download size={14} aria-hidden /> Download backup</Button>
          </form>
        </Card>
      )}
    </div>
  );
}
