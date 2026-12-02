import { formatBs, nepalToday, type BillingSettings, type GatewayStatus } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Checkbox, useStaff } from '../../components/ui';

export function BillingSettingsCard() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['billing-settings'], queryFn: () => api.get<BillingSettings>('/settings/billing') });
  const gateways = useQuery({ queryKey: ['gateways'], queryFn: () => api.get<GatewayStatus>('/billing/gateways') });
  const [f, setF] = useState<BillingSettings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (settings.data) setF(settings.data);
  }, [settings.data]);

  const save = useMutation({
    mutationFn: (body: BillingSettings) => api.put<BillingSettings>('/settings/billing', body),
    onSuccess: (d) => {
      qc.setQueryData(['billing-settings'], d);
      setSaved(true);
    },
  });

  if (!f) return <Card><p className="text-sm text-slate-500">Loading…</p></Card>;
  const set = <K extends keyof BillingSettings>(k: K, v: BillingSettings[K]) => {
    setSaved(false);
    setF({ ...f, [k]: v });
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate(f!);
  }
  const text = (k: 'companyName' | 'address' | 'phone' | 'email' | 'pan', label: string) => (
    <Field label={label} htmlFor={`bs-${k}`}>
      <Input id={`bs-${k}`} value={f[k]} onChange={(e) => set(k, e.target.value)} />
    </Field>
  );

  return (
    <div className="space-y-6">
      <Card title="Billing settings">
        <form onSubmit={submit} className="space-y-5">
          {save.error && <Alert>{errorMessage(save.error)}</Alert>}
          {saved && <Alert tone="success">Billing settings saved</Alert>}
          <p className="text-sm text-slate-600 dark:text-slate-400">Shown on invoices and receipts.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {text('companyName', 'Company name')}
            {text('pan', 'PAN')}
            {text('address', 'Address')}
            {text('phone', 'Phone')}
            {text('email', 'Email')}
            <Field label="Invoice footer" htmlFor="bs-footer">
              <Input id="bs-footer" value={f.invoiceFooter} onChange={(e) => set('invoiceFooter', e.target.value)} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Invoice number prefix" htmlFor="bs-ip" hint={`e.g. ${f.invoicePrefix}-2026-000123`}>
              <Input id="bs-ip" value={f.invoicePrefix} onChange={(e) => set('invoicePrefix', e.target.value.toUpperCase())} />
            </Field>
            <Field label="Receipt number prefix" htmlFor="bs-rp">
              <Input id="bs-rp" value={f.receiptPrefix} onChange={(e) => set('receiptPrefix', e.target.value.toUpperCase())} />
            </Field>
            <Field label="Renewal invoice lead time (days)" htmlFor="bs-lead" hint="Created this many days before expiry">
              <Input id="bs-lead" type="number" min="0" max="30" value={f.renewalLeadDays} onChange={(e) => set('renewalLeadDays', Number(e.target.value))} />
            </Field>
          </div>
          <Checkbox
            id="bs-auto"
            label="Renew expired customers automatically when their credit covers the plan"
            checked={f.autoRenewFromCredit}
            onChange={(v) => set('autoRenewFromCredit', v)}
          />
          <div className="grid gap-6 rounded-lg border border-slate-200 p-4 lg:grid-cols-2 dark:border-slate-800">
            <div className="space-y-4">
              <p className="font-medium">Due dates and credit recharge</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Invoice due days" htmlFor="bs-due" hint="For manual invoices">
                  <Input id="bs-due" type="number" min="0" max="60" value={f.invoiceDueDays} onChange={(e) => set('invoiceDueDays', Number(e.target.value))} />
                </Field>
                <Field label="Credit grace (days)" htmlFor="bs-grace" hint="Usual grace">
                  <Input id="bs-grace" type="number" min="1" max={f.creditMaxGraceDays} value={f.creditGraceDays} onChange={(e) => set('creditGraceDays', Number(e.target.value))} />
                </Field>
                <Field label="Longest grace" htmlFor="bs-maxgrace" hint="Staff can't give more">
                  <Input id="bs-maxgrace" type="number" min="1" max="30" value={f.creditMaxGraceDays} onChange={(e) => set('creditMaxGraceDays', Number(e.target.value))} />
                </Field>
              </div>
              <Checkbox id="bs-credit" label="Staff may give credit recharges" checked={f.creditRenewalEnabled} onChange={(v) => set('creditRenewalEnabled', v)} />
            </div>
            <Preview f={f} />
          </div>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </form>
      </Card>
      <Card title="Online payment gateways">
        <div className="space-y-3 text-sm">
          {gateways.data &&
            (['esewa', 'khalti'] as const).map((g) => (
              <div key={g} className="flex items-center gap-3">
                <span className="w-16 font-medium">{g === 'esewa' ? 'eSewa' : 'Khalti'}</span>
                {gateways.data[g].enabled ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
                <Badge tone={gateways.data[g].mode === 'live' ? 'indigo' : 'amber'}>{gateways.data[g].mode === 'live' ? 'Live' : 'Test mode'}</Badge>
              </div>
            ))}
          <p className="text-slate-500">Gateway keys are set on the server (apps/api/.env), not here, so they never pass through the browser.</p>
          <p className="text-slate-500">Customer self-service payments are switched off (the portal has no Bill screen), so these gateways are not used until that is turned back on.</p>
        </div>
      </Card>
    </div>
  );
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** What the due-date and credit settings do, worked out for today. */
function Preview({ f }: { f: BillingSettings }) {
  const today = nepalToday();
  const due = addDays(today, f.invoiceDueDays);
  const graceEnd = addDays(today, f.creditGraceDays);
  return (
    <div className="space-y-3 rounded-lg bg-slate-50 p-4 text-sm dark:bg-slate-900">
      <p className="font-medium">What this does</p>
      <div>
        <p className="text-slate-500">A manual invoice issued today</p>
        <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-4 font-mono text-xs">
          <dt>Issued</dt><dd>{today} ({formatBs(today)} BS)</dd>
          <dt>Due</dt><dd>{due} ({formatBs(due)} BS)</dd>
          <dt>Overdue from</dt><dd>{addDays(due, 1)}</dd>
        </dl>
      </div>
      <p>
        <span className="text-slate-500">Credit recharge: </span>
        {f.creditRenewalEnabled
          ? `a line whose package ended gets ${f.creditGraceDays} day${f.creditGraceDays === 1 ? '' : 's'} of service now (until ${graceEnd}). When the customer pays, those days come off the new period. If they don't pay, the line expires again.`
          : 'turned off.'}
      </p>
      <p className="text-xs text-slate-500">Renewal invoices fall due on the package end date, not after these days. Reminders and expiry follow the package end date too.</p>
    </div>
  );
}
