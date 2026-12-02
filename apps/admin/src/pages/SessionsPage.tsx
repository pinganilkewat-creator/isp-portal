import { formatBytes, formatDuration, type Paginated, type RouterDto, type SessionActionResult, type SessionDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { ActionResults, Badge, Checkbox, EmptyRow, Pagination, Table, TBody, Td, Th, THead, useStaff } from '../components/ui';

export function SessionsPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [routerId, setRouterId] = useState('');
  const [staleOnly, setStaleOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<SessionActionResult[] | undefined>();
  const [notice, setNotice] = useState<string | null>(null);

  const routers = useQuery({ queryKey: ['routers'], queryFn: () => api.get<RouterDto[]>('/routers') });
  const sessions = useQuery({
    queryKey: ['sessions', q, routerId, staleOnly, page],
    queryFn: () => api.get<Paginated<SessionDto>>('/sessions', { q, routerId, staleOnly: staleOnly ? '1' : undefined, page }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const disconnect = useMutation({
    mutationFn: (username: string) => api.post<SessionActionResult[]>('/sessions/disconnect', { username }),
    onSuccess: (r) => {
      setNotice(null);
      setResults(r);
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['sessions'] }), 2000);
    },
  });
  const closeStale = useMutation({
    mutationFn: () => api.post<{ closed: number }>('/sessions/close-stale'),
    onSuccess: (r) => {
      setResults(undefined);
      setNotice(`Closed ${r.closed} stale sessions`);
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    },
  });

  const writable = can('network.write');

  return (
    <>
      <PageHeader
        title="Active sessions"
        description="Open RADIUS accounting sessions. Routers send updates every 5 minutes; no update for 15 minutes marks a session as stale."
        actions={
          writable && (
            <Button
              variant="secondary"
              loading={closeStale.isPending}
              onClick={() => confirm('Close every session with no update for 15 minutes?') && closeStale.mutate()}
            >
              Close stale sessions
            </Button>
          )
        }
      />
      <div className="mb-4 space-y-2">
        {notice && <Alert tone="success">{notice}</Alert>}
        {(disconnect.error || closeStale.error) && <Alert>{errorMessage(disconnect.error ?? closeStale.error)}</Alert>}
        <ActionResults results={results} />
      </div>

      <Card
        title={sessions.data ? `${sessions.data.total.toLocaleString()} sessions` : 'Sessions'}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Checkbox id="stale" label="Stale only" checked={staleOnly} onChange={(v) => { setStaleOnly(v); setPage(1); }} />
            <Select aria-label="Router" value={routerId} onChange={(e) => { setRouterId(e.target.value); setPage(1); }} className="w-44">
              <option value="">All routers</option>
              {routers.data?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
            <Input aria-label="Search" placeholder="Username, IP or MAC" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-52" />
          </div>
        }
      >
        {sessions.isError ? (
          <Alert>{errorMessage(sessions.error)}</Alert>
        ) : (
          <Table>
            <THead>
              <Th>User</Th>
              <Th>Router</Th>
              <Th>IP / MAC</Th>
              <Th>Uptime</Th>
              <Th>Down / up</Th>
              <Th />
            </THead>
            <TBody>
              {sessions.isLoading && <EmptyRow cols={6}>Loading…</EmptyRow>}
              {sessions.data?.items.length === 0 && <EmptyRow cols={6}>No sessions match.</EmptyRow>}
              {sessions.data?.items.map((s) => (
                <tr key={s.id}>
                  <Td>
                    {s.customerId ? (
                      <Link to={`/customers/${s.customerId}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                        {s.customerName}
                      </Link>
                    ) : (
                      <span className="font-medium">Unknown user</span>
                    )}
                    <p className="font-mono text-xs text-slate-500">{s.username}</p>
                  </Td>
                  <Td>
                    {s.routerName ?? <span className="text-amber-600">Unregistered</span>}
                    <p className="font-mono text-xs text-slate-500">{s.nasIp}</p>
                  </Td>
                  <Td className="font-mono text-xs">
                    {s.framedIp ?? '—'}
                    <p className="text-slate-500">{s.callerId ?? ''}</p>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {formatDuration(s.uptimeSec)} {s.stale && <Badge tone="amber">Stale</Badge>}
                  </Td>
                  <Td className="whitespace-nowrap tabular-nums">
                    {formatBytes(s.downloadBytes)} / {formatBytes(s.uploadBytes)}
                  </Td>
                  <Td className="text-right">
                    {writable && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={disconnect.isPending && disconnect.variables === s.username}
                        onClick={() => confirm(`Disconnect ${s.username}?`) && disconnect.mutate(s.username)}
                      >
                        Disconnect
                      </Button>
                    )}
                  </Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
        {sessions.data && <Pagination page={page} pageSize={sessions.data.pageSize} total={sessions.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
