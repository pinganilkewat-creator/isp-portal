import type { StaffAlertDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Badge, useStaff } from '../components/ui';

const KIND_LABELS: Record<string, string> = { import_clash: 'Import: same username' };

/** Header bell: open alerts for this staff member's permissions. */
export function AlertsBell() {
  const { api } = useStaff();
  const count = useQuery({ queryKey: ['staff-alerts-count'], queryFn: () => api.get<{ open: number }>('/staff-alerts/count'), refetchInterval: 60_000 });
  const n = count.data?.open ?? 0;
  return (
    <Link
      to="/alerts"
      aria-label={n ? `${n} open alerts` : 'Alerts'}
      className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
    >
      <Bell size={18} aria-hidden />
      {n > 0 && (
        <span className="absolute -right-0.5 -top-0.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">{n > 99 ? '99+' : n}</span>
      )}
    </Link>
  );
}

export function AlertsPage() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [show, setShow] = useState<'open' | 'all'>('open');
  const list = useQuery({ queryKey: ['staff-alerts', show], queryFn: () => api.get<{ open: number; items: StaffAlertDto[] }>('/staff-alerts', { show }) });
  const resolve = useMutation({
    mutationFn: (id: string) => api.post(`/staff-alerts/${id}/resolve`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff-alerts'] });
      void qc.invalidateQueries({ queryKey: ['staff-alerts-count'] });
    },
  });

  return (
    <>
      <PageHeader
        title="Alerts"
        description="Things staff should check, such as usernames that already existed during a customer import"
        actions={
          <div className="flex gap-1">
            {(['open', 'all'] as const).map((s) => (
              <Button key={s} size="sm" variant={show === s ? 'primary' : 'ghost'} onClick={() => setShow(s)}>
                {s === 'open' ? 'Open' : 'All'}
              </Button>
            ))}
          </div>
        }
      />
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {resolve.error && <Alert>{errorMessage(resolve.error)}</Alert>}
      {list.data?.items.length === 0 && <Card><p className="text-sm text-slate-500">{show === 'open' ? 'No open alerts.' : 'No alerts yet.'}</p></Card>}
      <div className="space-y-4">
        {list.data?.items.map((a) => (
          <Card key={a.id}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {a.title} <Badge tone={a.resolvedAt ? 'slate' : 'amber'}>{KIND_LABELS[a.kind] ?? a.kind}</Badge>
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {new Date(a.createdAt).toLocaleString()}
                  {a.resolvedAt && ` · checked by ${a.resolvedBy ?? 'staff'} ${new Date(a.resolvedAt).toLocaleString()}`}
                </p>
              </div>
              {!a.resolvedAt && (
                <Button size="sm" variant="secondary" loading={resolve.isPending && resolve.variables === a.id} onClick={() => resolve.mutate(a.id)}>
                  Mark as checked
                </Button>
              )}
            </div>
            <AlertBody a={a} />
          </Card>
        ))}
      </div>
    </>
  );
}

type ClashRow = { line: number; username: string; importedAs: string | null; action: string; existing: { name: string; code: string } | null };

function AlertBody({ a }: { a: StaffAlertDto }) {
  const rows = a.kind === 'import_clash' ? ((a.meta?.rows as ClashRow[] | undefined) ?? null) : null;
  if (!rows) return <pre className="mt-3 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">{a.body}</pre>;
  const outcome = (r: ClashRow) =>
    r.action === 'skip' ? <Badge>Skipped</Badge> : r.action === 'update' ? <Badge tone="red">Overwritten</Badge> : r.action === 'create' ? <Badge tone="green">Imported as {r.importedAs}</Badge> : <Badge tone="red">Not imported</Badge>;
  return (
    <div className="mt-3 overflow-x-auto">
      <p className="mb-2 text-sm text-slate-600 dark:text-slate-400">Imported by {String(a.meta?.by ?? 'staff')}. Check each one is a different person, or the same person you meant to update.</p>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500">
          <tr><th className="py-1 pr-3 font-medium">Line</th><th className="pr-3 font-medium">Username in file</th><th className="pr-3 font-medium">Already here as</th><th className="font-medium">What happened</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((r) => (
            <tr key={r.line}>
              <td className="py-1.5 pr-3 tabular-nums">{r.line}</td>
              <td className="pr-3 font-mono">{r.username}</td>
              <td className="pr-3">{r.existing ? `${r.existing.name} (${r.existing.code})` : '—'}</td>
              <td>{outcome(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
