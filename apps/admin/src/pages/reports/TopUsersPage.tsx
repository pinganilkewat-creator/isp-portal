import { formatBytes, type TopUser } from '@isp/shared';
import { Alert, Button, Card, errorMessage } from '@isp/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { downloadCsv, EmptyRow, Pills, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

/** Who used the most data (download + upload), from RADIUS accounting. */
export function TopUsersPage() {
  const { api } = useStaff();
  const [days, setDays] = useState<1 | 7 | 30>(1);
  const q = useQuery({ queryKey: ['top-users', days], queryFn: () => api.get<TopUser[]>('/traffic/top', { days, limit: 100 }) });
  const rows = q.data ?? [];
  const max = Math.max(1, ...rows.map((r) => r.downloadBytes + r.uploadBytes));
  const total = rows.reduce((s, r) => s + r.downloadBytes + r.uploadBytes, 0);
  return (
    <>
      <PageHeader title="Top data users" description="Heaviest users by data, from RADIUS accounting (sessions active in the period)." />
      <Card
        title={`Top ${rows.length} · ${formatBytes(total)}`}
        actions={
          <div className="flex items-center gap-2">
            <Pills value={days} options={[[1, 'Today (24 h)'], [7, '7 days'], [30, '30 days']]} onChange={setDays} />
            <Button size="sm" variant="secondary" disabled={!rows.length} onClick={() => downloadCsv(`top-users-${days}d.csv`, [['Username', 'Name', 'Plan', 'Download bytes', 'Upload bytes'], ...rows.map((r) => [r.username, r.name, r.planName, r.downloadBytes, r.uploadBytes])])}>CSV</Button>
          </div>
        }
      >
        {q.error && <Alert>{errorMessage(q.error)}</Alert>}
        <Table>
          <THead><Th className="w-10">#</Th><Th>Customer</Th><Th>Plan</Th><Th className="w-[40%]">Download / upload</Th><Th className="text-right">Total</Th></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow cols={5}>{q.isLoading ? 'Loading…' : 'No usage recorded in this period.'}</EmptyRow>}
            {rows.map((r, i) => (
              <tr key={r.username}>
                <Td className="tabular-nums text-slate-500">{i + 1}</Td>
                <Td>{r.customerId ? <Link to={`/customers/${r.customerId}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{r.username}</Link> : <span className="font-medium">{r.username}</span>}<p className="text-xs text-slate-500">{r.name ?? 'not a customer'}</p></Td>
                <Td className="text-xs">{r.planName ?? '—'}</Td>
                <Td>
                  <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" title={`Download ${formatBytes(r.downloadBytes)}, upload ${formatBytes(r.uploadBytes)}`}>
                    <div className="h-full bg-indigo-600" style={{ width: `${(r.downloadBytes / max) * 100}%` }} />
                    <div className="h-full border-l-2 border-white bg-teal-600 dark:border-slate-900" style={{ width: `${(r.uploadBytes / max) * 100}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-slate-500">↓ {formatBytes(r.downloadBytes)} · ↑ {formatBytes(r.uploadBytes)}</p>
                </Td>
                <Td className="text-right font-medium tabular-nums">{formatBytes(r.downloadBytes + r.uploadBytes)}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <p className="mt-3 text-xs text-slate-500"><span className="mr-1 inline-block h-2 w-3 rounded-sm bg-indigo-600 align-middle" />Download <span className="ml-3 mr-1 inline-block h-2 w-3 rounded-sm bg-teal-600 align-middle" />Upload. Long sessions count fully if they were running in the period.</p>
      </Card>
    </>
  );
}
