import type { HealthCheck, SystemHealth } from '@isp/shared';
import { Alert, Button, Card, errorMessage } from '@isp/ui';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, MinusCircle, RefreshCw, XCircle } from 'lucide-react';
import { PageHeader } from '../../components/PageHeader';
import { useStaff } from '../../components/ui';

const ICON = {
  ok: { Icon: CheckCircle2, cls: 'text-green-600', label: 'OK' },
  warn: { Icon: AlertTriangle, cls: 'text-amber-500', label: 'Warning' },
  fail: { Icon: XCircle, cls: 'text-red-600', label: 'Problem' },
  off: { Icon: MinusCircle, cls: 'text-slate-400', label: 'Not set up' },
} as const;
const GROUPS: [HealthCheck['group'], string][] = [
  ['core', 'Core services'],
  ['network', 'Network'],
  ['jobs', 'Background jobs'],
  ['storage', 'Storage and backups'],
];

export function SystemHealthPage() {
  const { api } = useStaff();
  const h = useQuery({ queryKey: ['system-health'], queryFn: () => api.get<SystemHealth>('/system/health'), refetchInterval: 60_000 });
  const d = h.data;
  const up = d ? `${Math.floor(d.server.uptimeSec / 86400)}d ${Math.floor((d.server.uptimeSec % 86400) / 3600)}h` : '';
  return (
    <>
      <PageHeader title="System health" description="Database, RADIUS, GenieACS, routers, background jobs, disk and backups. Problems are also sent to the Telegram network-alerts group." actions={<Button variant="secondary" loading={h.isFetching} onClick={() => void h.refetch()}><RefreshCw size={15} aria-hidden /> Check now</Button>} />
      {h.error && <Alert>{errorMessage(h.error)}</Alert>}
      {d && (
        <>
          <div className={`mb-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-4 ${d.overall === 'ok' ? 'border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/40' : d.overall === 'warn' ? 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40' : 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40'}`}>
            <p className="font-semibold">{d.overall === 'ok' ? 'Everything is running normally' : d.overall === 'warn' ? `${d.checks.filter((c) => c.state === 'warn').length} warnings` : `${d.checks.filter((c) => c.state === 'fail').length} problems need attention`}</p>
            <p className="text-xs text-slate-600 dark:text-slate-400">{d.server.host} · Node {d.server.node} · API up {up} · {d.server.memoryMb} MB RAM · jobs {d.server.jobsEnabled ? 'on' : 'off'} · checked {new Date(d.at).toLocaleTimeString()}</p>
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            {GROUPS.map(([g, title]) => {
              const items = d.checks.filter((c) => c.group === g);
              if (!items.length) return null;
              return (
                <Card key={g} title={title}>
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {items.map((c) => {
                      const { Icon, cls, label } = ICON[c.state];
                      return (
                        <li key={c.key} className="flex gap-3 py-2.5 text-sm">
                          <Icon size={18} className={`mt-0.5 shrink-0 ${cls}`} aria-label={label} />
                          <div className="min-w-0"><p className="font-medium">{c.label}</p><p className="text-slate-600 dark:text-slate-400">{c.detail}</p></div>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              );
            })}
          </div>
        </>
      )}
      {!d && !h.error && <p className="text-sm text-slate-500">Checking…</p>}
    </>
  );
}
