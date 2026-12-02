import { TICKET_CATEGORIES, type ReportPeriodRow, type ReportSummary, type TicketCategory } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { EmptyRow, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

/** Business dates are Nepal dates (UTC+5:45), matching the API's grouping. */
const NPT_MS = 345 * 60_000;
const nptToday = () => new Date(Date.now() + NPT_MS).toISOString().slice(0, 10);
const shift = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);

function preset(name: string): { from: string; to: string; groupBy: 'day' | 'month' } {
  const today = nptToday();
  const [y, m] = today.split('-').map(Number);
  switch (name) {
    case 'last-month': {
      const first = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
      const last = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
      return { from: first, to: last, groupBy: 'day' };
    }
    case '30d':
      return { from: shift(today, -29), to: today, groupBy: 'day' };
    case 'year':
      return { from: `${y}-01-01`, to: today, groupBy: 'month' };
    case '12m':
      return { from: new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 10), to: today, groupBy: 'month' };
    default:
      return { from: `${today.slice(0, 7)}-01`, to: today, groupBy: 'day' };
  }
}

const npr = (s: string | number) => `NPR ${Number(s).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const nprShort = (n: number) => (n >= 100_000 ? `${(n / 100_000).toFixed(n >= 1_000_000 ? 0 : 1)}L` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));
const METHOD_LABEL: Record<string, string> = { CASH: 'Cash', BANK: 'Bank transfer', ESEWA: 'eSewa', KHALTI: 'Khalti', VOUCHER: 'Recharge card', CHEQUE: 'Cheque', OTHER: 'Other' };
const periodLabel = (p: string, long = false) => {
  const d = new Date(p.length === 7 ? `${p}-01T00:00:00Z` : `${p}T00:00:00Z`);
  return d.toLocaleDateString(undefined, p.length === 7 ? { month: 'short', year: long ? 'numeric' : '2-digit', timeZone: 'UTC' } : { month: 'short', day: 'numeric', ...(long ? { weekday: 'short' } : {}), timeZone: 'UTC' });
};

function niceMax(v: number) {
  if (v <= 0) return 1000;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= v)!;
}

/** One series (money collected per period): single hue, rounded data-end, per-bar hover tooltip. */
function CollectedChart({ rows }: { rows: ReportPeriodRow[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const H = 220, top = 12, bottom = 26, left = 44, right = 8;
  const plotW = width - left - right, plotH = H - top - bottom;
  const values = rows.map((r) => Number(r.collected));
  const max = niceMax(Math.max(...values, 0));
  const step = plotW / Math.max(rows.length, 1);
  const gap = 2;
  const barW = Math.max(1, Math.min(28, step - gap));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const labelEvery = Math.ceil(rows.length / Math.max(1, Math.floor(plotW / 56)));
  const y = (v: number) => top + plotH - (v / max) * plotH;

  const bar = (x: number, v: number) => {
    const h = (v / max) * plotH;
    if (h <= 0) return '';
    const r = Math.min(4, barW / 2, h);
    const yb = top + plotH, yt = yb - h;
    return `M${x},${yb} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x + barW - r} Q${x + barW},${yt} ${x + barW},${yt + r} V${yb} Z`;
  };
  const h = hover !== null ? rows[hover] : null;
  const tipX = hover !== null ? left + hover * step + step / 2 : 0;

  return (
    <div ref={wrap} className="relative" onMouseLeave={() => setHover(null)}>
      <svg width={width} height={H} role="img" aria-label="Money collected per period" className="block">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} className="stroke-slate-200 dark:stroke-slate-800" strokeWidth={1} />
            <text x={left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-slate-400 text-[10px] tabular-nums">{nprShort(t)}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const x = left + i * step + (step - barW) / 2;
          return (
            <g key={r.period}>
              <path d={bar(x, values[i])} className={hover === null || hover === i ? 'fill-indigo-500 dark:fill-indigo-400' : 'fill-indigo-300 dark:fill-indigo-700'} />
              {i % labelEvery === 0 && <text x={left + i * step + step / 2} y={H - 8} textAnchor="middle" className="fill-slate-400 text-[10px]">{periodLabel(r.period)}</text>}
              <rect x={left + i * step} y={top} width={step} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          );
        })}
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-0 z-10 w-56 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-900" style={{ left: tipX > width / 2 ? Math.max(0, tipX - step / 2 - 232) : tipX + step / 2 + 8 }}>
          <p className="font-medium text-slate-900 dark:text-slate-100">{periodLabel(h.period, true)}</p>
          <p className="mt-1 tabular-nums text-slate-700 dark:text-slate-300">{npr(h.collected)} · {h.payments} payments</p>
          {Object.entries(h.byMethod).map(([m, v]) => <p key={m} className="tabular-nums text-slate-500">{METHOD_LABEL[m] ?? m}: {npr(v)}</p>)}
          <p className="mt-1 text-slate-500">{h.newCustomers} new · {h.renewals} renewals · {h.churned} lapsed</p>
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
    </div>
  );
}

export function ReportsPage() {
  const { api } = useStaff();
  const [range, setRange] = useState(() => preset('month'));
  const [which, setWhich] = useState('month');
  const report = useQuery({ queryKey: ['report', range], queryFn: () => api.get<ReportSummary>('/reports/summary', range), placeholderData: keepPreviousData });
  const csv = useMutation({
    mutationFn: () => api.getText('/reports/summary.csv', range),
    onSuccess: (text) => {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `report-${range.from}-to-${range.to}.csv` });
      a.click();
      URL.revokeObjectURL(url);
    },
  });
  const r = report.data;
  const methods = r ? Object.entries(r.rows.reduce<Record<string, number>>((acc, row) => { for (const [m, v] of Object.entries(row.byMethod)) acc[m] = (acc[m] ?? 0) + Number(v); return acc; }, {})).sort((a, b) => b[1] - a[1]) : [];

  return (
    <>
      <PageHeader title="Reports" description="Collections, growth, churn and support" actions={<Button variant="secondary" onClick={() => csv.mutate()} loading={csv.isPending}>Download CSV</Button>} />
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <Field label="Period" htmlFor="r-preset">
          <Select id="r-preset" value={which} onChange={(e) => { setWhich(e.target.value); if (e.target.value !== 'custom') setRange(preset(e.target.value)); }} className="w-40">
            <option value="month">This month</option><option value="last-month">Last month</option><option value="30d">Last 30 days</option><option value="year">This year</option><option value="12m">Last 12 months</option><option value="custom">Custom</option>
          </Select>
        </Field>
        <Field label="From" htmlFor="r-from"><Input id="r-from" type="date" value={range.from} max={range.to} onChange={(e) => { setWhich('custom'); setRange({ ...range, from: e.target.value }); }} /></Field>
        <Field label="To" htmlFor="r-to"><Input id="r-to" type="date" value={range.to} min={range.from} onChange={(e) => { setWhich('custom'); setRange({ ...range, to: e.target.value }); }} /></Field>
        <Field label="Group by" htmlFor="r-group">
          <Select id="r-group" value={range.groupBy} onChange={(e) => setRange({ ...range, groupBy: e.target.value as 'day' | 'month' })} className="w-28"><option value="day">Day</option><option value="month">Month</option></Select>
        </Field>
      </div>
      {(report.error || csv.error) && <div className="mb-4"><Alert>{errorMessage(report.error ?? csv.error)}</Alert></div>}
      {r && (
        <div className={report.isFetching ? 'opacity-70 transition-opacity' : ''}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Tile label="Collected" value={npr(r.totals.collected)} hint={`${r.totals.payments} payments`} />
            <Tile label="New customers" value={r.totals.newCustomers} hint={`${r.totals.renewals} renewals`} />
            <Tile label="Lapsed" value={r.totals.churned} hint="Expired in this period and not renewed" />
            <Tile label="Active customers" value={r.activeCustomers} hint={`ARPU ${npr(r.arpu)} a month`} />
          </div>

          <Card title="Money collected" className="mt-6">
            {Number(r.totals.collected) === 0 ? <p className="py-10 text-center text-sm text-slate-500">No payments in this period.</p> : <CollectedChart rows={r.rows} />}
          </Card>

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card title="By payment method">
              <Table>
                <THead><Th>Method</Th><Th className="text-right">Amount</Th><Th className="text-right">Share</Th></THead>
                <TBody>
                  {methods.length === 0 && <EmptyRow cols={3}>No payments.</EmptyRow>}
                  {methods.map(([m, v]) => <tr key={m}><Td>{METHOD_LABEL[m] ?? m}</Td><Td className="text-right tabular-nums">{npr(v)}</Td><Td className="text-right tabular-nums text-slate-500">{((v / Number(r.totals.collected)) * 100).toFixed(0)}%</Td></tr>)}
                </TBody>
              </Table>
            </Card>
            <Card title="Unpaid invoices by age">
              <Table>
                <THead><Th>Age</Th><Th className="text-right">Invoices</Th><Th className="text-right">Amount due</Th></THead>
                <TBody>
                  {r.aging.map((a) => <tr key={a.bucket}><Td>{a.bucket}</Td><Td className="text-right tabular-nums">{a.invoices}</Td><Td className="text-right tabular-nums">{npr(a.amount)}</Td></tr>)}
                </TBody>
              </Table>
            </Card>
            <Card title="Customers by plan">
              <Table>
                <THead><Th>Plan</Th><Th className="text-right">Active</Th><Th className="text-right">Collected</Th></THead>
                <TBody>
                  {r.byPlan.length === 0 && <EmptyRow cols={3}>No active customers.</EmptyRow>}
                  {r.byPlan.map((p) => <tr key={p.plan}><Td>{p.plan}</Td><Td className="text-right tabular-nums">{p.customers}</Td><Td className="text-right tabular-nums">{npr(p.revenue)}</Td></tr>)}
                </TBody>
              </Table>
            </Card>
            {r.byReseller.length > 0 && (
              <Card title="Collected by reseller">
                <Table>
                  <THead><Th>Reseller</Th><Th className="text-right">Payments</Th><Th className="text-right">Collected</Th></THead>
                  <TBody>{r.byReseller.map((x) => <tr key={x.reseller}><Td>{x.reseller}</Td><Td className="text-right tabular-nums">{x.payments}</Td><Td className="text-right tabular-nums">{npr(x.collected)}</Td></tr>)}</TBody>
                </Table>
              </Card>
            )}
            <Card title="Support">
              <dl className="mb-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <div><dt className="text-slate-500">Open now</dt><dd className="text-lg font-semibold tabular-nums">{r.tickets.open}</dd></div>
                <div><dt className="text-slate-500">Overdue</dt><dd className="text-lg font-semibold tabular-nums">{r.tickets.overdue}</dd></div>
                <div><dt className="text-slate-500">Resolved</dt><dd className="text-lg font-semibold tabular-nums">{r.tickets.resolvedInPeriod}</dd></div>
                <div><dt className="text-slate-500">Avg. time to fix</dt><dd className="text-lg font-semibold tabular-nums">{r.tickets.avgResolutionHours === null ? '—' : `${r.tickets.avgResolutionHours.toFixed(1)} h`}</dd></div>
              </dl>
              {r.tickets.byCategory.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {r.tickets.byCategory.map((c) => <li key={c.category} className="flex justify-between"><span>{TICKET_CATEGORIES[c.category as TicketCategory] ?? c.category}</span><span className="tabular-nums text-slate-500">{c.count}</span></li>)}
                </ul>
              )}
            </Card>
          </div>

          <Card title={range.groupBy === 'day' ? 'Day by day' : 'Month by month'} className="mt-6">
            <Table>
              <THead><Th>{range.groupBy === 'day' ? 'Date' : 'Month'}</Th><Th className="text-right">Collected</Th><Th className="text-right">Payments</Th><Th className="text-right">New</Th><Th className="text-right">Renewals</Th><Th className="text-right">Lapsed</Th></THead>
              <TBody>
                {[...r.rows].reverse().map((row) => (
                  <tr key={row.period}>
                    <Td>{periodLabel(row.period, true)}</Td>
                    <Td className="text-right tabular-nums">{Number(row.collected) ? npr(row.collected) : <span className="text-slate-400">—</span>}</Td>
                    <Td className="text-right tabular-nums">{row.payments || ''}</Td>
                    <Td className="text-right tabular-nums">{row.newCustomers || ''}</Td>
                    <Td className="text-right tabular-nums">{row.renewals || ''}</Td>
                    <Td className="text-right tabular-nums">{row.churned || ''}</Td>
                  </tr>
                ))}
              </TBody>
            </Table>
          </Card>
        </div>
      )}
    </>
  );
}
