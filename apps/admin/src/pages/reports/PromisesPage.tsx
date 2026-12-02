import { formatBs, type PromiseFilter, type PromisesReport } from '@isp/shared';
import { Alert, Card, errorMessage, Input } from '@isp/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { downloadCsv, EmptyRow, npr, Pills, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';
import { PromiseBadge } from '../billing/CustomerLedger';

/** Every promise to pay: broken ones in red at the top, then due today and upcoming. */
export function PromisesPage() {
  const { api } = useStaff();
  const [filter, setFilter] = useState<PromiseFilter>('open');
  const [q, setQ] = useState('');
  const r = useQuery({ queryKey: ['promises-report', filter, q], queryFn: () => api.get<PromisesReport>('/followup/promises', { filter, q }), placeholderData: keepPreviousData, refetchInterval: 60_000 });
  const d = r.data;
  return (
    <>
      <PageHeader title="Promises to pay" description="Customers who said they would pay by a date. Payments after the promise count toward it; red = the date passed with money still pending." />
      {d && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <StatTile label="Broken" value={d.counts.broken} tone={d.counts.broken ? 'bad' : undefined} hint="Date passed, not fully paid" onClick={() => setFilter('broken')} active={filter === 'broken'} />
          <StatTile label="Due today" value={d.counts.dueToday} tone={d.counts.dueToday ? 'warn' : undefined} onClick={() => setFilter('today')} active={filter === 'today'} />
          <StatTile label="Upcoming" value={d.counts.upcoming} hint={`${d.counts.partial} part paid`} onClick={() => setFilter('open')} active={filter === 'open'} />
          <StatTile label="Kept this month" value={d.counts.keptThisMonth} tone="good" onClick={() => setFilter('kept')} active={filter === 'kept'} />
          <StatTile label="Still to collect" value={npr(d.pendingAmount)} hint="Open and broken promises" />
        </div>
      )}
      <Card
        title="Promises"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Pills value={filter} onChange={setFilter} options={[['open', 'Open'], ['today', 'Due today'], ['broken', 'Broken'], ['kept', 'Kept'], ['all', 'All']]} />
            <Input aria-label="Search" placeholder="Name, username, phone" value={q} onChange={(e) => setQ(e.target.value)} className="w-52" />
            <button
              type="button"
              className="rounded-lg px-3 py-2 text-sm ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-50 dark:ring-slate-700 dark:hover:bg-slate-800"
              disabled={!d?.items.length}
              onClick={() => downloadCsv(`promises-${filter}.csv`, [['Customer', 'Username', 'Phone', 'Branch', 'Promised by', 'Amount', 'Paid', 'Pending', 'State', 'Noted by', 'Note'], ...d!.items.map((p) => [p.customer.fullName, p.customer.pppoeUsername, p.customer.phone, p.customer.branchName, p.date, p.amount, p.paid, p.remaining, p.state, p.staffName, p.note])])}
            >
              CSV
            </button>
          </div>
        }
      >
        {r.isError ? (
          <Alert>{errorMessage(r.error)}</Alert>
        ) : (
          <Table>
            <THead><Th>Customer</Th><Th>Pay by</Th><Th className="text-right">Promised</Th><Th className="text-right">Paid</Th><Th className="text-right">Pending</Th><Th>State</Th><Th>Note</Th></THead>
            <TBody>
              {d?.items.length === 0 && <EmptyRow cols={7}>No promises here.</EmptyRow>}
              {d?.items.map((p) => {
                const red = p.state === 'broken';
                return (
                  <tr key={p.id} className={red ? 'bg-red-50 dark:bg-red-950/25' : p.daysLeft === 0 && p.state !== 'kept' ? 'bg-amber-50/60 dark:bg-amber-950/20' : ''}>
                    <Td className={red ? 'border-l-4 border-red-500' : ''}>
                      <Link to={`/customers/${p.customer.id}?tab=promises`} className={`font-medium hover:underline ${red ? 'text-red-700 dark:text-red-300' : 'text-indigo-600 dark:text-indigo-400'}`}>{p.customer.fullName}</Link>
                      <p className="text-xs text-slate-500"><span className="font-mono">{p.customer.pppoeUsername}</span>{p.customer.phone && ` · ${p.customer.phone}`}{p.customer.branchName && ` · ${p.customer.branchName}`}</p>
                    </Td>
                    <Td className="whitespace-nowrap">
                      <span className={red ? 'font-semibold text-red-700 dark:text-red-300' : ''}>{p.date}</span>
                      <p className="text-xs text-slate-500">{formatBs(p.date)} BS · {p.daysLeft === 0 ? 'today' : p.daysLeft > 0 ? `in ${p.daysLeft} days` : `${-p.daysLeft} days ago`}</p>
                    </Td>
                    <Td className="whitespace-nowrap text-right tabular-nums">{p.amount ? npr(p.amount) : '—'}</Td>
                    <Td className="whitespace-nowrap text-right tabular-nums text-green-700 dark:text-green-400">{npr(p.paid)}</Td>
                    <Td className={`whitespace-nowrap text-right font-semibold tabular-nums ${Number(p.remaining) > 0 ? (red ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300') : ''}`}>{npr(p.remaining)}</Td>
                    <Td><PromiseBadge p={p} /></Td>
                    <Td className="max-w-64 text-xs text-slate-600 dark:text-slate-400">{p.note}{p.staffName && <span className="block text-slate-400">by {p.staffName}</span>}</Td>
                  </tr>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
