import { formatBytes, nepalToday, type DashboardCollections, type DashboardOverview, type DeviceAlerts, type InventoryItemDto, type RouterDto } from '@isp/shared';
import { Alert, Card } from '@isp/ui';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Badge, MonthPicker, npr, useMonth, useStaff } from '../components/ui';
import { IncidentsCard } from './ops/IncidentsCard';

interface Health {
  status: string;
  database: string;
  databaseUtc?: boolean;
  time: string;
}

const METHOD: Record<string, string> = { CASH: 'Cash', BANK: 'Bank transfer', ESEWA: 'eSewa', KHALTI: 'Khalti', VOUCHER: 'Recharge card', OTHER: 'Other' };
const pct = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)}%` : '0%');
const short = (n: number) => (n >= 100_000 ? `${(n / 100_000).toFixed(1)}L` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

/** A headline count with a coloured status dot. */
function Head({ dot, label, value, hint, to }: { dot?: string; label: string; value: ReactNode; hint: ReactNode; to?: string }) {
  const body = (
    <div className="h-full p-4">
      <p className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">{dot && <span className={`inline-block h-2 w-2 rounded-full ${dot}`} aria-hidden />}{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-slate-400">{hint}</p>
    </div>
  );
  return to ? <Link to={to} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">{body}</Link> : body;
}

/** Part-to-whole ring: thin segments with 2px gaps, legend beside it. */
function Donut({ parts, center, sub }: { parts: { label: string; value: number; color: string }[]; center: string; sub: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  const r = 42;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const gap = parts.filter((p) => p.value > 0).length > 1 ? 2 : 0;
  return (
    <svg viewBox="0 0 110 110" className="h-32 w-32 shrink-0" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
      <circle cx="55" cy="55" r={r} fill="none" strokeWidth="12" className="stroke-slate-100 dark:stroke-slate-800" />
      {total > 0 &&
        parts.map((p) => {
          if (!p.value) return null;
          const len = Math.max(0, (p.value / total) * c - gap);
          const el = <circle key={p.label} cx="55" cy="55" r={r} fill="none" strokeWidth="12" className={p.color} strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} transform="rotate(-90 55 55)" />;
          offset += (p.value / total) * c;
          return el;
        })}
      <text x="55" y="53" textAnchor="middle" className="fill-slate-900 text-[15px] font-semibold dark:fill-slate-100">{center}</text>
      <text x="55" y="68" textAnchor="middle" className="fill-slate-500 text-[8px]">{sub}</text>
    </svg>
  );
}

function Legend({ rows, footer }: { rows: { label: string; value: string; dot?: string }[]; footer?: { label: string; value: string }[] }) {
  return (
    <dl className="flex-1 space-y-2 text-sm">
      {rows.map((r) => (
        <div key={r.label} className="flex justify-between gap-2">
          <dt className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">{r.dot && <span className={`inline-block h-2 w-2 rounded-full ${r.dot}`} aria-hidden />}{r.label}</dt>
          <dd className="tabular-nums">{r.value}</dd>
        </div>
      ))}
      {footer && <div className="border-t border-slate-100 pt-2 dark:border-slate-800" />}
      {footer?.map((r) => <div key={r.label} className="flex justify-between gap-2"><dt className="font-medium">{r.label}</dt><dd className="tabular-nums">{r.value}</dd></div>)}
    </dl>
  );
}

/** Money per day of the month: one series, rounded tops, hover tooltip per day. */
function DailyBars({ c }: { c: DashboardCollections }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(560);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const H = 170, top = 10, bottom = 20, left = 36;
  const plotW = w - left - 4, plotH = H - top - bottom;
  const vals = c.byDay.map((d) => Number(d.amount));
  const max = Math.max(...vals, 1);
  const step = plotW / c.byDay.length;
  const bw = Math.max(2, Math.min(18, step - 2));
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const bar = (x: number, v: number) => {
    const h = (v / max) * plotH;
    if (h <= 0) return '';
    const r = Math.min(4, bw / 2, h);
    const yb = top + plotH, yt = yb - h;
    return `M${x},${yb} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x + bw - r} Q${x + bw},${yt} ${x + bw},${yt + r} V${yb} Z`;
  };
  const h = hover !== null ? c.byDay[hover] : null;
  return (
    <div ref={wrap} className="relative" onMouseLeave={() => setHover(null)}>
      <svg width={w} height={H} role="img" aria-label={`Money collected each day of ${c.label}`} className="block">
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={left} x2={w - 4} y1={y(t * max)} y2={y(t * max)} className="stroke-slate-100 dark:stroke-slate-800" />
            <text x={left - 4} y={y(t * max)} dy="0.32em" textAnchor="end" className="fill-slate-400 text-[9px] tabular-nums">{short(t * max)}</text>
          </g>
        ))}
        {c.byDay.map((d, i) => {
          const x = left + i * step + (step - bw) / 2;
          const future = c.today !== null && d.day > c.today;
          return (
            <g key={d.day}>
              <path d={bar(x, vals[i])} className={hover === null || hover === i ? 'fill-indigo-500 dark:fill-indigo-400' : 'fill-indigo-300 dark:fill-indigo-700'} />
              {(d.day === 1 || d.day % 5 === 0) && <text x={left + i * step + step / 2} y={H - 6} textAnchor="middle" className={`text-[9px] ${future ? 'fill-slate-300' : 'fill-slate-400'}`}>{d.day}</text>}
              <rect x={left + i * step} y={top} width={step} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          );
        })}
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-0 z-10 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-900" style={{ left: Math.min(Math.max(0, left + hover! * step - 80), w - 200) }}>
          Day {h.day} ({h.date}): <strong className="tabular-nums">{npr(h.amount)}</strong> from {h.payments} payment{h.payments === 1 ? '' : 's'}
        </div>
      )}
    </div>
  );
}

function Collections() {
  const { api } = useStaff();
  const m = useMonth();
  const r = useQuery({ queryKey: ['dash-collections', m.month], queryFn: () => api.get<DashboardCollections>('/dashboard/collections', { month: m.month }), refetchInterval: 30_000 });
  const c = r.data;
  const maxMethod = Math.max(1, ...(c?.byMethod.map((x) => Number(x.amount)) ?? [1]));
  const max6 = Math.max(1, ...(c?.last6.map((x) => Number(x.amount)) ?? [1]));
  return (
    <Card
      title={<span>Collections <span className="block text-xs font-normal text-slate-500">Money received each month, Nepal time.{c && ` ${c.from} to ${c.to}.`}</span></span>}
      actions={<div className="flex items-center gap-2"><MonthPicker m={m} /><button type="button" aria-label="Refresh" onClick={() => void r.refetch()} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><RefreshCw size={14} className={r.isFetching ? 'animate-spin' : ''} /></button></div>}
    >
      {r.error && <Alert>Couldn't load collections.</Alert>}
      {c && (
        <>
          <div className="-mx-5 -mt-5 mb-5 grid border-b border-slate-200 sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-800">
            <Head label={`Collected · ${c.label}`} value={npr(c.collected)} hint={c.today ? `So far, day ${c.today} of ${c.days}` : `Whole month, ${c.days} days`} />
            <Head label="Payments" value={c.payments} hint={`About ${npr(c.perDay)} a day`} />
            <Head
              label={`vs ${c.prevLabel}`}
              value={c.changePct === null ? '—' : <span className={c.changePct >= 0 ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>{c.changePct >= 0 ? '+' : ''}{c.changePct}%</span>}
              hint={`${npr(c.prevCollected)} last month (whole month)`}
            />
            <Head label="Still owed" value={<span className={Number(c.stillOwed) > 0 ? 'text-amber-600 dark:text-amber-400' : ''}>{npr(c.stillOwed)}</span>} hint={`${c.owedInvoices} unpaid invoice${c.owedInvoices === 1 ? '' : 's'}, all months`} to="/reports/outstanding" />
          </div>
          <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
            <div>
              <p className="mb-2 text-xs font-medium text-slate-600 dark:text-slate-400">Each day of {c.label}</p>
              {Number(c.collected) > 0 ? <DailyBars c={c} /> : <p className="py-12 text-center text-sm text-slate-500">No payments yet this month.</p>}
            </div>
            <div className="space-y-5">
              <div>
                <p className="mb-2 text-xs font-medium text-slate-600 dark:text-slate-400">By payment method</p>
                {c.byMethod.length === 0 && <p className="text-xs text-slate-500">None yet</p>}
                {c.byMethod.map((x) => (
                  <div key={x.method} className="mb-2 text-xs">
                    <div className="flex justify-between"><span>{METHOD[x.method] ?? x.method} · {x.payments}</span><span className="tabular-nums">{npr(x.amount)}</span></div>
                    <div className="mt-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${(Number(x.amount) / maxMethod) * 100}%` }} /></div>
                  </div>
                ))}
              </div>
              <div>
                <p className="mb-2 text-xs font-medium text-slate-600 dark:text-slate-400">Last 6 months</p>
                <div className="flex h-24 items-end gap-2">
                  {c.last6.map((x) => {
                    const v = Number(x.amount);
                    const current = x.month === c.month;
                    return (
                      <div key={x.month} className="flex flex-1 flex-col items-center gap-1" title={`${x.label}: ${npr(v)}`}>
                        <span className="text-[10px] tabular-nums text-slate-500">{short(v)}</span>
                        <div className={`w-full rounded-t ${current ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-indigo-200 dark:bg-indigo-900'}`} style={{ height: `${Math.max(2, (v / max6) * 56)}px` }} />
                        <span className={`text-[10px] ${current ? 'font-semibold' : 'text-slate-500'}`}>{x.label.slice(0, 3)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

export function DashboardPage() {
  const { api, user, can } = useStaff();
  const [usageDays, setUsageDays] = useState(7);
  const o = useQuery({ queryKey: ['dash-overview', usageDays], queryFn: () => api.get<DashboardOverview>('/dashboard/overview', { usageDays }), refetchInterval: 15_000 });
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get<Health>('/health') });
  const routers = useQuery({ queryKey: ['routers'], queryFn: () => api.get<RouterDto[]>('/routers'), enabled: can('network.read'), refetchInterval: 30_000 });
  const ont = useQuery({ queryKey: ['device-alerts'], queryFn: () => api.get<DeviceAlerts>('/devices/alerts'), enabled: can('devices.read'), retry: false });
  const stock = useQuery({ queryKey: ['inventory-items'], queryFn: () => api.get<InventoryItemDto[]>('/inventory/items'), enabled: can('inventory.read') });
  const d = o.data;
  const c = d?.customers;
  const offline = c ? Math.max(0, c.total - c.online - c.suspended) : 0;

  const attention = [...(d?.attention ?? [])];
  if (ont.data && ont.data.weak.length) attention.push({ key: 'weak', label: `ONT${ont.data.weak.length === 1 ? '' : 's'} with weak signal`, count: ont.data.weak.length, to: '/devices' });
  if (ont.data && ont.data.offline.length) attention.push({ key: 'ontoff', label: `ONT${ont.data.offline.length === 1 ? '' : 's'} offline`, count: ont.data.offline.length, to: '/devices' });
  const low = stock.data?.filter((i) => i.lowStock).length ?? 0;
  if (low) attention.push({ key: 'stock', label: `stock item${low === 1 ? '' : 's'} running low`, count: low, to: '/inventory' });
  const routersDown = routers.data?.filter((r) => r.lastCheckOk === false).length ?? 0;
  if (routersDown) attention.push({ key: 'nas', label: `router${routersDown === 1 ? '' : 's'} failed the last check`, count: routersDown, to: '/routers' });

  return (
    <>
      <PageHeader title="Dashboard" description={`Today (${nepalToday()}) · updates every 15 s`} />
      {user && !user.totpEnabled && (
        <div className="mb-4"><Alert tone="info">Two-factor authentication is off for your account. <Link to="/security" className="font-medium underline">Turn it on</Link>.</Alert></div>
      )}
      {o.isError && <div className="mb-4"><Alert>Couldn't load the dashboard.</Alert></div>}

      <Card className="mb-6 overflow-hidden">
        <div className="-m-5 grid divide-y divide-slate-200 sm:grid-cols-3 sm:divide-y-0 lg:grid-cols-5 lg:divide-x dark:divide-slate-800">
          <Head label="Customers" value={c?.total ?? '—'} hint={c ? `${c.active} active` : ''} to="/customers" />
          <Head dot="bg-green-500" label="Online" value={c?.online ?? '—'} hint={c ? `${pct(c.online, c.active)} of active` : ''} to={can('network.read') ? '/sessions' : undefined} />
          <Head dot="bg-red-500" label="Expired" value={c?.expired ?? '—'} hint={c ? `${pct(c.expired, c.total)} of customers` : ''} to={can('reports.read') ? '/reports/did-not-renew' : '/customers'} />
          <Head dot="bg-amber-500" label="Suspended" value={c?.suspended ?? '—'} hint={c ? `${pct(c.suspended, c.total)} of customers` : ''} to="/customers" />
          <Head dot="bg-indigo-500" label="New customers" value={c?.newThisMonth ?? '—'} hint={c ? `${c.monthLabel} · ${c.newLastMonth} last month` : ''} />
        </div>
      </Card>

      {can('billing.read') && <div className="mb-6"><Collections /></div>}

      <div className="mb-6 grid gap-6 lg:grid-cols-3">
        <Card title={<span>PPPoE sessions <span className="block text-xs font-normal text-slate-500">Customers online right now</span></span>}>
          {c && (
            <div className="flex items-center gap-4">
              <Donut
                center={String(c.online)}
                sub="Online"
                parts={[
                  { label: 'Online', value: c.online, color: 'stroke-green-500' },
                  { label: 'Suspended', value: c.suspended, color: 'stroke-amber-500' },
                  { label: 'Offline', value: offline, color: 'stroke-red-500' },
                ]}
              />
              <Legend
                rows={[
                  { label: 'Online', value: `${c.online} (${pct(c.online, c.total)})`, dot: 'bg-green-500' },
                  { label: 'Suspended', value: `${c.suspended} (${pct(c.suspended, c.total)})`, dot: 'bg-amber-500' },
                  { label: 'Offline', value: `${offline} (${pct(offline, c.total)})`, dot: 'bg-red-500' },
                ]}
                footer={[{ label: 'Total', value: String(c.total) }]}
              />
            </div>
          )}
        </Card>
        {d?.radius && (
          <Card title={<span>RADIUS logins <span className="block text-xs font-normal text-slate-500">Last 24 hours</span></span>} actions={<Link to="/logs/auth" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">View logs</Link>}>
            <div className="flex items-center gap-4">
              <Donut
                center={d.radius.attempts ? `${((d.radius.accepted / d.radius.attempts) * 100).toFixed(1)}%` : '—'}
                sub="Logged in · 24h"
                parts={[
                  { label: 'Logged in', value: d.radius.accepted, color: 'stroke-green-500' },
                  { label: 'Refused', value: d.radius.rejected, color: 'stroke-red-500' },
                ]}
              />
              <Legend
                rows={[
                  { label: 'Logged in', value: `${d.radius.accepted} (${pct(d.radius.accepted, d.radius.attempts)})`, dot: 'bg-green-500' },
                  { label: 'Refused', value: `${d.radius.rejected} (${pct(d.radius.rejected, d.radius.attempts)})`, dot: 'bg-red-500' },
                ]}
                footer={[{ label: 'Customers', value: String(d.radius.usersLoggedIn) }, { label: 'Login attempts', value: d.radius.attempts.toLocaleString() }]}
              />
            </div>
            {d.radius.topRefused.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                <div className="mb-1 flex justify-between text-slate-500"><span>Refused most often</span><span>Attempts</span></div>
                {d.radius.topRefused.map((x) => <div key={x.username} className="flex justify-between gap-2"><span className="font-medium">{x.username}</span><span className="flex-1 truncate text-right text-slate-500">{x.reason}</span><span className="w-10 text-right tabular-nums">{x.attempts}</span></div>)}
              </div>
            )}
          </Card>
        )}
        {d?.topUsage && (
          <Card
            title={<span>Top data usage <span className="block text-xs font-normal text-slate-500">Customers who used the most data</span></span>}
            actions={
              <div className="inline-flex rounded-lg ring-1 ring-slate-200 dark:ring-slate-700">
                {[[1, '24 h'], [7, '7 days'], [30, '30 days']].map(([v, l]) => <button key={v} type="button" onClick={() => setUsageDays(v as number)} className={`whitespace-nowrap px-2 py-0.5 text-xs first:rounded-l-lg last:rounded-r-lg ${usageDays === v ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900' : 'text-slate-600 dark:text-slate-300'}`}>{l}</button>)}
              </div>
            }
          >
            {d.topUsage.length === 0 && <p className="text-sm text-slate-500">No usage recorded in this period.</p>}
            <ol className="space-y-3 text-sm">
              {d.topUsage.map((x, i) => (
                <li key={x.username} className="grid grid-cols-[1rem_1fr_auto] gap-x-2">
                  <span className="text-slate-400">{i + 1}</span>
                  <span className="truncate">{x.customerId ? <Link to={`/customers/${x.customerId}`} className="hover:underline">{x.name}</Link> : x.name}</span>
                  <span className="font-medium tabular-nums">{formatBytes(x.bytes)}</span>
                  <span />
                  <div className="col-span-2 flex items-center gap-2">
                    <div className="h-1.5 flex-1 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${(x.bytes / d.topUsage![0].bytes) * 100}%` }} /></div>
                    <span className="text-xs text-slate-500">{x.username}</span>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        )}
      </div>

      <Card title="Needs attention" className="mb-6" actions={<button type="button" aria-label="Refresh" onClick={() => void o.refetch()} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><RefreshCw size={14} className={o.isFetching ? 'animate-spin' : ''} /></button>}>
        {attention.length === 0 ? (
          <p className="text-sm text-slate-500">Nothing needs attention right now.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {attention.map((a) => <Link key={a.key} to={a.to} className="rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/40"><strong className="tabular-nums">{a.count}</strong> {a.label}</Link>)}
          </div>
        )}
      </Card>

      {d?.staffToday && (
        <Card title="Collected today by staff" className="mb-6">
          {d.staffToday.length === 0 ? (
            <p className="text-sm text-slate-500">No payments recorded by staff today.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">Staff</th><th className="pb-2 text-right font-medium">Payments</th><th className="pb-2 text-right font-medium">Amount</th><th className="pb-2 text-right font-medium">Cash expected</th></tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{d.staffToday.map((s) => <tr key={s.staffId}><td className="py-2">{s.name}</td><td className="py-2 text-right tabular-nums">{s.payments}</td><td className="py-2 text-right tabular-nums">{npr(s.amount)}</td><td className="py-2 text-right tabular-nums">{npr(s.cash)}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      )}

      <div className="mb-6 grid gap-6 lg:grid-cols-[3fr_2fr]">
        {routers.data && (
          <Card
            title={<span>Routers (NAS) <span className="block text-xs font-normal text-slate-500">{routers.data.length} router{routers.data.length === 1 ? '' : 's'} · {routers.data.reduce((s, r) => s + r.onlineSessions, 0)} sessions</span></span>}
            actions={<Link to="/routers" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">Manage routers</Link>}
          >
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">Device</th><th className="pb-2 font-medium">IP address</th><th className="pb-2 text-right font-medium">Sessions</th><th className="pb-2 text-right font-medium">Status</th></tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {routers.data.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 font-medium">{r.name}</td>
                    <td className="py-2 font-mono text-xs">{r.nasIp}</td>
                    <td className="py-2 text-right tabular-nums">{r.onlineSessions}</td>
                    <td className="py-2 text-right">{r.lastCheckOk === false ? <Badge tone="red">Failed check</Badge> : r.lastCheckOk ? <Badge tone="green">Online</Badge> : <Badge>Not checked</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
        {d?.recentLogins && (
          <Card title={<span>Recent events <span className="block text-xs font-normal text-slate-500">Latest RADIUS logins</span></span>} actions={<Link to="/logs/auth" className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">View all →</Link>}>
            {d.recentLogins.length === 0 && <p className="text-sm text-slate-500">No logins yet.</p>}
            <ul className="space-y-1.5 text-xs">
              {d.recentLogins.map((x, i) => (
                <li key={i} className="flex items-center gap-2">
                  <span className="w-10 text-slate-500 tabular-nums">{new Date(x.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}</span>
                  <span className={`inline-block h-2 w-2 rounded-full ${x.accepted ? 'bg-green-500' : 'bg-red-500'}`} aria-label={x.accepted ? 'accepted' : 'refused'} />
                  <span className="font-medium">{x.username}</span>
                  <span className="flex-1 truncate text-right text-slate-500">{x.reason}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      {can('network.read') && <div className="mb-6"><IncidentsCard /></div>}

      <Card title="System status">
        {health.isLoading ? (
          <p className="text-sm text-slate-500">Checking…</p>
        ) : health.isError ? (
          <Alert>Can't reach the API or database.</Alert>
        ) : (
          <>
            {health.data?.databaseUtc === false && <div className="mb-4"><Alert>The database isn't running in UTC, so session times and usage are wrong. Set default-time-zone to +00:00 in the MariaDB config and restart it.</Alert></div>}
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-slate-500 dark:text-slate-400">API</dt><dd className="font-medium text-green-600 dark:text-green-400">{health.data?.status}</dd></div>
              <div><dt className="text-slate-500 dark:text-slate-400">Database</dt><dd className="font-medium text-green-600 dark:text-green-400">{health.data?.database}</dd></div>
              <div><dt className="text-slate-500 dark:text-slate-400">Server time</dt><dd className="font-medium">{health.data && new Date(health.data.time).toLocaleString()}</dd></div>
            </dl>
          </>
        )}
      </Card>
    </>
  );
}
