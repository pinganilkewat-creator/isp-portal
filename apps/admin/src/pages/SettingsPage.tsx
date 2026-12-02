import { DEFAULT_OPTICAL_THRESHOLDS, validateOpticalThresholds, type OpticalThresholds, type Permission, type StaffProfile } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, OpticalBadge, Select, useAuth } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { BillingSettingsCard } from './billing/BillingSettingsCard';
import { AutomationSection } from './settings/AutomationSection';
import { GeneralSection } from './settings/GeneralSection';
import { TwoFactorSection } from './settings/TwoFactorSection';
import { ApiKeysSection, WebhooksSection } from './settings/IntegrationsSections';
import { BrandingSection, IntegrationCheckSection } from './settings/BrandingSections';
import { StaffAlertsSection } from './settings/StaffAlertsSection';
import { useStaff } from '../components/ui';

const SAMPLE_READINGS = [-6.5, -8, -18.2, -24, -24.5, -25, -26, -26.1, -28.4];

const FIELDS: { key: keyof OpticalThresholds; label: string; hint: string }[] = [
  { key: 'overloadAbove', label: 'Too strong above (dBm)', hint: 'Readings stronger than this show "Too Strong / Overload".' },
  { key: 'goodMin', label: 'Good above (dBm)', hint: 'Readings stronger than this show "Okay / Good" (default -25: good is above -25.00).' },
  { key: 'weakBelow', label: 'Weak at or below (dBm)', hint: 'Readings at or below this show "Low / Weak Power" (default -27). In between is "Needs Maintenance".' },
];

export function OpticalThresholdsCard() {
  const { api } = useAuth<StaffProfile>();
  const qc = useQueryClient();
  const current = useQuery({
    queryKey: ['optical-thresholds'],
    queryFn: () => api.get<OpticalThresholds>('/settings/optical-thresholds'),
  });
  const [form, setForm] = useState<Record<keyof OpticalThresholds, string>>({ overloadAbove: '', goodMin: '', weakBelow: '' });
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (current.data) {
      setForm({
        overloadAbove: String(current.data.overloadAbove),
        goodMin: String(current.data.goodMin),
        weakBelow: String(current.data.weakBelow),
      });
    }
  }, [current.data]);

  const parsed: OpticalThresholds = {
    overloadAbove: Number(form.overloadAbove),
    goodMin: Number(form.goodMin),
    weakBelow: Number(form.weakBelow),
  };
  const blank = Object.values(form).some((v) => v.trim() === '');
  const errors = blank ? ['Fill in all three values'] : validateOpticalThresholds(parsed);

  const save = useMutation({
    mutationFn: (t: OpticalThresholds) => api.put<OpticalThresholds>('/settings/optical-thresholds', t),
    onSuccess: (data) => {
      qc.setQueryData(['optical-thresholds'], data);
      setSaved(true);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    if (errors.length) return;
    save.mutate(parsed);
  }

  return (
    <Card title="Optical Rx power thresholds">
      <form onSubmit={submit} className="space-y-5">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          These bands colour the Rx power badge in the admin dashboard, the customer portal, and weak-signal alerts.
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} htmlFor={f.key} hint={f.hint}>
              <Input
                id={f.key}
                type="number"
                step="0.1"
                inputMode="decimal"
                value={form[f.key]}
                onChange={(e) => {
                  setSaved(false);
                  setForm({ ...form, [f.key]: e.target.value });
                }}
              />
            </Field>
          ))}
        </div>

        {errors.length > 0 && !current.isLoading && <Alert>{errors.join('. ')}</Alert>}
        {save.error && <Alert>{errorMessage(save.error)}</Alert>}
        {saved && <Alert tone="success">Thresholds saved</Alert>}

        <div>
          <p className="mb-2 text-sm font-medium">Preview</p>
          <div className="flex flex-wrap gap-2">
            {SAMPLE_READINGS.map((rx) => (
              <div key={rx} className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 dark:border-slate-800">
                <span className="font-mono text-xs tabular-nums">{rx.toFixed(1)}</span>
                <OpticalBadge rx={rx} thresholds={errors.length ? undefined : parsed} />
              </div>
            ))}
          </div>
        </div>

        <div className="flex gap-2">
          <Button type="submit" loading={save.isPending} disabled={errors.length > 0}>
            Save thresholds
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setSaved(false);
              setForm({
                overloadAbove: String(DEFAULT_OPTICAL_THRESHOLDS.overloadAbove),
                goodMin: String(DEFAULT_OPTICAL_THRESHOLDS.goodMin),
                weakBelow: String(DEFAULT_OPTICAL_THRESHOLDS.weakBelow),
              });
            }}
          >
            Restore defaults
          </Button>
        </div>
      </form>
    </Card>
  );
}

type Section = { key: string; label: string; group: string; element?: ReactNode; link?: string; permission?: Permission };

/** The settings hub: one menu of sections, like a setup wizard you can come back to. */
const SECTIONS: Section[] = [
  { key: 'general', label: 'General', group: 'Account', element: <GeneralSection /> },
  { key: 'branches', label: 'Branches', group: 'Account', link: '/branches', permission: 'billing.admin' },
  { key: 'staff', label: 'Staff', group: 'Account', link: '/staff', permission: 'staff.manage' },
  { key: 'roles', label: 'Roles', group: 'Account', link: '/roles', permission: 'staff.manage' },
  { key: 'plans', label: 'Price plans', group: 'Billing', link: '/plans', permission: 'customers.read' },
  { key: 'billing', label: 'Billing configuration', group: 'Billing', element: <BillingSettingsCard />, permission: 'billing.admin' },
  { key: 'automation', label: 'Automation', group: 'Billing', element: <AutomationSection /> },
  { key: 'two-factor', label: 'Two-factor', group: 'Security', element: <TwoFactorSection />, permission: 'staff.manage' },
  { key: 'alerts', label: 'Staff alerts', group: 'Integrations', element: <StaffAlertsSection /> },
  { key: 'sms', label: 'SMS & notifications', group: 'Integrations', link: '/notifications?tab=templates' },
  { key: 'webhooks', label: 'Webhooks', group: 'Integrations', element: <WebhooksSection /> },
  { key: 'api-keys', label: 'API keys', group: 'Integrations', element: <ApiKeysSection /> },
  { key: 'integrations', label: 'Integration check', group: 'Integrations', element: <IntegrationCheckSection /> },
  { key: 'optical', label: 'Optical thresholds', group: 'Devices', element: <OpticalThresholdsCard /> },
  { key: 'branding', label: 'Branding', group: 'Appearance', element: <BrandingSection /> },
];

export function SettingsPage() {
  const { section = 'general' } = useParams();
  const { can } = useStaff();
  const visible = SECTIONS.filter((x) => !x.permission || can(x.permission));
  const current = visible.find((x) => x.key === section && x.element) ?? visible.find((x) => x.element)!;
  const groups = [...new Set(visible.map((x) => x.group))];
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title="Settings" description="How this ISP is set up: billing, automation, alerts, security and integrations" />
      <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <Select aria-label="Settings section" className="lg:hidden" value={current.key} onChange={(e) => { const x = visible.find((v) => v.key === e.target.value); if (x) void navigate(x.link ?? `/settings/${x.key}`); }}>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {visible.filter((x) => x.group === g).map((x) => <option key={x.key} value={x.key}>{x.label}{x.link ? ' ↗' : ''}</option>)}
            </optgroup>
          ))}
        </Select>
        <nav aria-label="Settings sections" className="hidden h-fit lg:block rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
          {groups.map((g) => (
            <div key={g} className="mb-2">
              <p className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{g}</p>
              {visible.filter((x) => x.group === g).map((x) => (
                <Link
                  key={x.key}
                  to={x.link ?? `/settings/${x.key}`}
                  className={`block rounded-lg px-2 py-1.5 text-sm ${x.key === current.key ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300' : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800/40'}`}
                >
                  {x.label}{x.link && <span className="text-slate-400"> ↗</span>}
                </Link>
              ))}
            </div>
          ))}
        </nav>
        <div>
          <h2 className="mb-4 text-lg font-semibold">{current.label}</h2>
          {current.element}
        </div>
      </div>
    </>
  );
}
