import { BRAND_ASSETS, whiteContrast, type BrandAssetKind, type PublicBranding } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select, useBranding } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Copy, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Badge, Checkbox, StatTile, useStaff } from '../../components/ui';

type Form = Omit<PublicBranding, 'urls'>;

export function BrandingSection() {
  const { api } = useStaff();
  const { reload } = useBranding();
  const qc = useQueryClient();
  const r = useQuery({ queryKey: ['branding'], queryFn: () => api.get<PublicBranding>('/settings/branding') });
  const [f, setF] = useState<Form | null>(null);
  useEffect(() => {
    if (r.data) {
      const { urls: _u, ...rest } = r.data;
      setF(rest);
    }
  }, [r.data]);
  const done = (d: PublicBranding) => { qc.setQueryData(['branding'], d); reload(); };
  const save = useMutation({ mutationFn: () => api.put<PublicBranding>('/settings/branding', f), onSuccess: done });
  const reset = useMutation({ mutationFn: () => api.post<PublicBranding>('/settings/branding/reset'), onSuccess: done });
  const upload = useMutation({ mutationFn: (b: { kind: BrandAssetKind; data: string }) => api.post<PublicBranding>('/settings/branding/assets', b), onSuccess: done });
  const drop = useMutation({ mutationFn: (kind: BrandAssetKind) => api.request<PublicBranding>(`/settings/branding/assets/${kind}`, { method: 'DELETE' }), onSuccess: done });
  const d = r.data;
  if (!f || !d) return <Card><p className="text-sm text-slate-500">{r.error ? errorMessage(r.error) : 'Loading…'}</p></Card>;
  const { urls: _urls, ...saved } = d;
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const contrast = f.color ? whiteContrast(f.color) : null;
  const colorOk = !f.color || (contrast !== null && contrast >= 4.5);
  const pick = (kind: BrandAssetKind, file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => upload.mutate({ kind, data: String(reader.result) });
    reader.readAsDataURL(file);
  };
  const preview = f.color || '#4f46e5';
  const text = (k: 'appName' | 'tabTitle' | 'supportEmail' | 'supportPhone' | 'supportLink' | 'signInHeadline', label: string, placeholder = '') => (
    <Field label={label} htmlFor={`br-${k}`}><Input id={`br-${k}`} value={f[k]} placeholder={placeholder} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  );

  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-slate-600 dark:text-slate-400">Show your ISP's own name, logo and colour in the admin dashboard, the customer portal and on both sign-in pages. Anything left empty keeps the standard look. The colour must be readable behind white text; images must be real PNG, JPEG or WebP files (PNG or ICO for the favicon, no SVG).</p>
      {(save.error || reset.error || upload.error || drop.error) && <Alert>{errorMessage(save.error ?? reset.error ?? upload.error ?? drop.error)}</Alert>}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {text('appName', 'Name shown in the app', 'e.g. Acme Net')}
              {text('tabTitle', 'Browser tab title')}
            </div>
            <Field label="Main colour" htmlFor="br-color" error={colorOk ? undefined : `Too light: white text on it has contrast ${contrast?.toFixed(1)} (needs 4.5)`}>
              <div className="flex gap-2">
                <input type="color" aria-label="Pick a colour" value={f.color || '#4f46e5'} onChange={(e) => setF({ ...f, color: e.target.value })} className="h-10 w-12 rounded border border-slate-300 dark:border-slate-600" />
                <Input id="br-color" className="font-mono" value={f.color} placeholder="#1d4ed8 (empty = standard)" onChange={(e) => setF({ ...f, color: e.target.value.trim() })} />
              </div>
            </Field>
            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
              {(Object.keys(BRAND_ASSETS) as BrandAssetKind[]).map((k) => (
                <div key={k} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{BRAND_ASSETS[k].label}</p>
                    <p className="text-xs text-slate-500">{BRAND_ASSETS[k].types.map((t) => t.split('/')[1].replace('x-icon', 'ICO').toUpperCase()).join(', ')}, up to {BRAND_ASSETS[k].maxKb} KB</p>
                  </div>
                  {d.urls[k] ? <img src={d.urls[k]} alt="" className="h-8 max-w-24 rounded border border-slate-200 object-contain dark:border-slate-700" /> : <span className="text-xs text-slate-400">Not set</span>}
                  <label className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 focus-within:ring-2 focus-within:ring-indigo-500 dark:border-slate-700 dark:hover:bg-slate-800">
                    {d.urls[k] ? 'Replace' : 'Upload'}
                    <input type="file" aria-label={BRAND_ASSETS[k].label} accept={BRAND_ASSETS[k].types.join(',')} onChange={(e) => { pick(k, e.target.files?.[0]); e.target.value = ''; }} className="sr-only" />
                  </label>
                  {d.urls[k] && <Button size="sm" variant="ghost" onClick={() => drop.mutate(k)}>Remove</Button>}
                </div>
              ))}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {text('supportEmail', 'Support e-mail')}
              {text('supportPhone', 'Support phone')}
            </div>
            {text('supportLink', 'Support link', 'https://example.com/help')}
            <fieldset className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-800">
              <legend className="px-1 text-sm font-medium">Sign-in page</legend>
              <Field label="Layout" htmlFor="br-layout">
                <Select id="br-layout" value={f.signInLayout} onChange={(e) => setF({ ...f, signInLayout: e.target.value as Form['signInLayout'] })}>
                  <option value="centered">Standard (one centred card)</option>
                  <option value="split">Picture on the left, sign-in on the right</option>
                </Select>
              </Field>
              {text('signInHeadline', 'Headline', 'e.g. Welcome back to Acme Net')}
              <Field label="Message" htmlFor="br-msg"><textarea id="br-msg" rows={2} value={f.signInMessage} placeholder="One or two sentences, e.g. Pay your bill and check your usage." onChange={(e) => setF({ ...f, signInMessage: e.target.value })} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" /></Field>
            </fieldset>
            <Checkbox id="br-powered" label='Show "Powered by" on the sign-in page' checked={f.showPoweredBy} onChange={(v) => setF({ ...f, showPoweredBy: v })} />
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={!dirty || !colorOk} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
              <Button variant="secondary" onClick={() => { if (confirm('Go back to the standard look? Uploaded images are deleted.')) reset.mutate(); }}>Reset to the standard look</Button>
              <span className="text-sm text-slate-500">{dirty ? 'Unsaved changes' : 'No changes'}</span>
            </div>
          </div>
        </Card>
        <Card title="Preview">
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <img src={d.urls.icon || d.urls.logo || '/favicon.svg'} alt="" className="h-8 w-8 rounded object-contain" />
              <span className="font-semibold">{f.appName || 'ISP Admin'}</span>
            </div>
            <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <p className="font-medium">{f.signInHeadline || f.appName || 'Welcome back'}</p>
              <p className="mb-2 text-xs text-slate-500">{f.signInMessage || 'Sign in to manage your connection'}</p>
              <div className="mb-2 h-7 rounded border border-slate-200 dark:border-slate-700" />
              <div className="rounded py-1.5 text-center text-xs font-medium text-white" style={{ backgroundColor: colorOk ? preview : '#94a3b8' }}>Sign in</div>
            </div>
            <p className="text-xs text-slate-500">{f.supportPhone || f.supportEmail ? `Need help? ${[f.supportPhone, f.supportEmail].filter(Boolean).join(' · ')}` : 'No support contact set.'}</p>
            <p className="text-xs text-slate-500">Saving applies the look right away in this browser; others see it next time they open the app.</p>
          </div>
        </Card>
      </div>
      <Card title="Your own web address">
        <p className="text-sm text-slate-600 dark:text-slate-400">To use an address like <code className="font-mono text-xs">billing.example.com</code>, point its DNS at your server and add it to your web server (and its TLS certificate) in front of the portal; set <code className="font-mono text-xs">PORTAL_URL</code> in the API .env to that address so links in SMS use it. The look comes from the settings above whatever address people use.</p>
      </Card>
    </div>
  );
}

interface Checks {
  checkedAt: string;
  totals: { all: number; working: number; attention: number; off: number };
  checks: { key: string; title: string; status: 'working' | 'attention' | 'off'; summary: string; problems: { text: string; who: 'you' | 'server' }[]; link: string }[];
}

export function IntegrationCheckSection() {
  const { api } = useStaff();
  const r = useQuery({ queryKey: ['integration-check'], queryFn: () => api.get<Checks>('/settings/integrations') });
  const [filter, setFilter] = useState<'all' | 'working' | 'attention' | 'off'>('all');
  const d = r.data;
  const serverFixes = d?.checks.flatMap((c) => c.problems.filter((p) => p.who === 'server').map((p) => `${c.title}: ${p.text}`)) ?? [];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-600 dark:text-slate-400">Whether each integration really works for this ISP, and what is missing when it doesn't. "Off" is not a fault: the feature simply hasn't been set up.</p>
        <div className="flex items-center gap-2 text-sm text-slate-500">
          {d && `Checked ${new Date(d.checkedAt).toLocaleTimeString()}`}
          <Button variant="secondary" onClick={() => void r.refetch()}><RefreshCw size={14} className={r.isFetching ? 'animate-spin' : ''} aria-hidden /> Check again</Button>
        </div>
      </div>
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {d && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="All integrations" value={d.totals.all} active={filter === 'all'} onClick={() => setFilter('all')} />
            <StatTile label="Working" value={d.totals.working} tone="good" active={filter === 'working'} onClick={() => setFilter('working')} />
            <StatTile label="Needs attention" value={d.totals.attention} tone={d.totals.attention ? 'warn' : undefined} active={filter === 'attention'} onClick={() => setFilter('attention')} />
            <StatTile label="Off" value={d.totals.off} active={filter === 'off'} onClick={() => setFilter('off')} />
          </div>
          {serverFixes.length > 0 && (
            <Alert tone="info">
              <span className="flex flex-wrap items-center justify-between gap-2">
                {serverFixes.length} thing{serverFixes.length === 1 ? '' : 's'} can only be fixed on the server (the API's .env).
                <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(serverFixes.join('\n'))}><Copy size={14} aria-hidden /> Copy a list for whoever runs the server</Button>
              </span>
            </Alert>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            {d.checks.filter((c) => filter === 'all' || c.status === filter).map((c) => (
              <Card key={c.key} title={c.title} actions={<Badge tone={c.status === 'working' ? 'green' : c.status === 'attention' ? 'amber' : 'slate'}>{c.status === 'working' ? 'Working' : c.status === 'attention' ? 'Needs attention' : 'Off'}</Badge>}>
                <p className="text-sm">{c.summary}</p>
                {c.problems.map((p, i) => (
                  <div key={i} className="mt-3 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-900">
                    <p>{p.text}</p>
                    <span className="mt-1 inline-block"><Badge tone={p.who === 'server' ? 'amber' : 'indigo'}>{p.who === 'server' ? 'Server setting' : 'You'}</Badge></span>
                  </div>
                ))}
                <Link to={c.link} className="mt-3 inline-flex items-center gap-1 text-sm text-indigo-600 hover:underline dark:text-indigo-400">Open <ArrowRight size={14} aria-hidden /></Link>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
