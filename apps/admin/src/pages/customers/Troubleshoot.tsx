import type { CheckState, Diagnosis } from '@isp/shared';
import { Alert, Button, errorMessage } from '@isp/ui';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Info, Stethoscope, XCircle } from 'lucide-react';
import { useStaff } from '../../components/ui';

const ICON: Record<CheckState, { Icon: typeof Info; cls: string }> = {
  ok: { Icon: CheckCircle2, cls: 'text-green-600' },
  warn: { Icon: AlertTriangle, cls: 'text-amber-500' },
  fail: { Icon: XCircle, cls: 'text-red-600' },
  info: { Icon: Info, cls: 'text-slate-400' },
};
const BANNER: Record<CheckState, string> = {
  ok: 'border-green-200 bg-green-50 text-green-900 dark:border-green-900 dark:bg-green-950/40 dark:text-green-200',
  warn: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
  fail: 'border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200',
  info: 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900',
};

/** "Why can't this customer browse?" — runs every check and says the most likely cause first. */
export function Troubleshoot({ customerId }: { customerId: string }) {
  const { api } = useStaff();
  const run = useMutation({ mutationFn: () => api.get<Diagnosis>(`/diagnose/customer/${customerId}`) });
  const d = run.data;
  return (
    <div className="mb-6 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Troubleshoot connection</p>
          <p className="text-xs text-slate-500">Checks account, RADIUS, session, ONT signal, OLT, router, outages and the fibre box in one go.</p>
        </div>
        <Button size="sm" variant={d ? 'secondary' : 'primary'} loading={run.isPending} onClick={() => run.mutate()}>
          <Stethoscope size={15} aria-hidden /> {d ? 'Check again' : 'Why is it not working?'}
        </Button>
      </div>
      {run.error && <div className="mt-3"><Alert>{errorMessage(run.error)}</Alert></div>}
      {d && (
        <div className="mt-4 space-y-3">
          <div className={`rounded-lg border p-3 text-sm font-medium ${BANNER[d.verdictState]}`}>{d.verdict}</div>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {d.checks.map((c) => {
              const { Icon, cls } = ICON[c.state];
              return (
                <li key={c.key} className="flex gap-3 py-2 text-sm">
                  <Icon size={18} className={`mt-0.5 shrink-0 ${cls}`} aria-label={c.state} />
                  <div className="min-w-0">
                    <p><span className="font-medium">{c.label}:</span> {c.detail}</p>
                    {c.fix && c.state !== 'ok' && <p className="text-xs text-slate-500">→ {c.fix}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-slate-400">Checked {new Date(d.at).toLocaleTimeString()}. Router and ONT states come from the last poll (every 1–5 minutes).</p>
        </div>
      )}
    </div>
  );
}
