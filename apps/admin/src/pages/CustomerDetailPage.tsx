import { formatBytes, formatDuration, humanSpeed, type ContactDto, type CustomerDetail, type DailyUsage, type SessionActionResult } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowLeft, BookOpenText, CalendarDays, CalendarClock, Gauge, HardDrive, LayoutGrid, LifeBuoy, PhoneCall, Receipt, Wallet, Wifi, WifiOff } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ActionResults, Badge, formatDate, KeyValue, StatusBadge, useStaff } from '../components/ui';
import { CustomerForm } from './CustomerForm';
import { CustomerBillingCard } from './billing/CustomerBillingCard';
import { CustomerDeviceCard } from './devices/CustomerDeviceCard';
import { CustomerTicketsCard } from './ops/CustomerTicketsCard';
import { CustomerEquipmentCard } from './ops/Equipment';
import { Troubleshoot } from './customers/Troubleshoot';
import { LiveSpeed } from './customers/LiveSpeed';
import { PlanScheduleCard } from './customers/PlanSchedule';
import { ContactCell, LogContact } from './reports/FollowupPages';
import { balanceText, CustomerLedgerPanel, MoneyAlert, PromiseForm, PromiseList, useLedger } from './billing/CustomerLedger';

const TABS = [
  ['overview', 'Overview', LayoutGrid],
  ['billing', 'Billing', Receipt],
  ['ledger', 'Ledger', BookOpenText],
  ['promises', 'Promise to pay', CalendarClock],
  ['followup', 'Follow-up', PhoneCall],
  ['network', 'Network', Activity],
  ['devices', 'Devices', HardDrive],
  ['tickets', 'Tickets', LifeBuoy],
] as const;
type Tab = (typeof TABS)[number][0];

function SummaryCard({ icon, iconCls, label, value, children }: { icon: ReactNode; iconCls: string; label: string; value: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <span className={`mb-3 inline-flex h-9 w-9 items-center justify-center rounded-lg ${iconCls}`}>{icon}</span>
      <p className="text-xs text-slate-500">{label}</p>
      <div className="mt-0.5 text-xl font-semibold tabular-nums">{value}</div>
      {children && <div className="mt-1 flex flex-1 flex-col text-xs text-slate-500">{children}</div>}
    </div>
  );
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** The customer's promises with an "add promise" form. */
function PromisesTab({ customerId }: { customerId: string }) {
  const { can } = useStaff();
  const ledger = useLedger(customerId);
  const [adding, setAdding] = useState(false);
  if (ledger.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (!ledger.data) return <Alert>{errorMessage(ledger.error)}</Alert>;
  const due = Math.max(0, Number(ledger.data.totals.balance));
  return (
    <div className="space-y-6">
      {adding && <Card title="Promise to pay"><PromiseForm customerId={customerId} suggested={due} onDone={() => setAdding(false)} /></Card>}
      <Card title="Promises to pay" actions={can('followup.write') && !adding && <Button size="sm" onClick={() => setAdding(true)}>New promise</Button>}>
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Now: {balanceText(ledger.data.totals.balance)}. Payments made after a promise count toward it, so a part payment leaves the rest pending; a promise whose day passes with money pending turns red.</p>
        <PromiseList customerId={customerId} promises={ledger.data.promises} />
      </Card>
    </div>
  );
}

function UsageChart({ data }: { data: DailyUsage[] }) {
  if (!data.length) return <p className="text-sm text-slate-500">No usage recorded in the last 30 days.</p>;
  const max = Math.max(...data.map((d) => d.downloadBytes + d.uploadBytes), 1);
  const w = 100 / data.length;
  return (
    <div>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-40 w-full" role="img" aria-label="Daily data use">
        {data.map((d, i) => {
          const down = (d.downloadBytes / max) * 38;
          const up = (d.uploadBytes / max) * 38;
          return (
            <g key={d.date}>
              <title>{`${d.date}: ${formatBytes(d.downloadBytes)} down, ${formatBytes(d.uploadBytes)} up`}</title>
              <rect x={i * w + w * 0.15} y={40 - down - up} width={w * 0.7} height={up} className="fill-sky-400" />
              <rect x={i * w + w * 0.15} y={40 - down} width={w * 0.7} height={down} className="fill-indigo-500" />
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex justify-between text-xs text-slate-500">
        <span>{data[0].date}</span>
        <span className="flex gap-3">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-indigo-500" /> Download
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-sky-400" /> Upload
          </span>
        </span>
        <span>{data[data.length - 1].date}</span>
      </div>
    </div>
  );
}

function PasswordsCard({ customer }: { customer: CustomerDetail }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [pppoe, setPppoe] = useState('');
  const [portal, setPortal] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const reveal = useMutation({ mutationFn: () => api.get<{ password: string | null }>(`/customers/${customer.id}/pppoe-password`) });
  const setPppoePw = useMutation({
    mutationFn: () => api.post(`/customers/${customer.id}/pppoe-password`, { password: pppoe }),
    onSuccess: () => {
      setPppoe('');
      reveal.reset();
      setMsg('PPPoE password changed. It applies at the next login.');
    },
  });
  const setPortalPw = useMutation({
    mutationFn: (password: string | null) => api.post(`/customers/${customer.id}/portal-password`, { password }),
    onSuccess: (_d, password) => {
      setPortal('');
      setMsg(password ? 'Portal password set' : 'Portal password removed');
      void qc.invalidateQueries({ queryKey: ['customer', customer.id] });
    },
  });
  if (!can('customers.write')) return null;
  const err = reveal.error ?? setPppoePw.error ?? setPortalPw.error;

  function submitPppoe(e: FormEvent) {
    e.preventDefault();
    if (/^[\x21-\x7e]{6,64}$/.test(pppoe)) setPppoePw.mutate();
  }
  function submitPortal(e: FormEvent) {
    e.preventDefault();
    if (portal.length >= 8) setPortalPw.mutate(portal);
  }

  return (
    <Card title="Passwords">
      <div className="space-y-5">
        {msg && <Alert tone="success">{msg}</Alert>}
        {err && <Alert>{errorMessage(err)}</Alert>}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-slate-500">PPPoE password:</span>
          {reveal.data ? (
            <code className="rounded bg-slate-100 px-2 py-0.5 font-mono dark:bg-slate-800">{reveal.data.password ?? '(none set)'}</code>
          ) : (
            <Button size="sm" variant="secondary" loading={reveal.isPending} onClick={() => reveal.mutate()}>
              Show
            </Button>
          )}
          <span className="text-xs text-slate-400">Viewing it is recorded in the audit log.</span>
        </div>
        <form onSubmit={submitPppoe} className="flex max-w-md items-end gap-2">
          <div className="flex-1">
            <Field label="New PPPoE password" htmlFor="pw-pppoe" hint="6 to 64 characters, no spaces">
              <Input id="pw-pppoe" autoComplete="off" value={pppoe} onChange={(e) => setPppoe(e.target.value)} />
            </Field>
          </div>
          <Button type="submit" variant="secondary" disabled={!/^[\x21-\x7e]{6,64}$/.test(pppoe)} loading={setPppoePw.isPending}>
            Set
          </Button>
        </form>
        <form onSubmit={submitPortal} className="flex max-w-md items-end gap-2">
          <div className="flex-1">
            <Field
              label={customer.hasPortalPassword ? 'New portal password' : 'Portal password (not set)'}
              htmlFor="pw-portal"
              hint="At least 8 characters. Signs the customer out of the portal."
            >
              <Input id="pw-portal" autoComplete="off" value={portal} onChange={(e) => setPortal(e.target.value)} />
            </Field>
          </div>
          <Button type="submit" variant="secondary" disabled={portal.length < 8} loading={setPortalPw.isPending && setPortalPw.variables !== null}>
            Set
          </Button>
          {customer.hasPortalPassword && (
            <Button type="button" variant="ghost" onClick={() => setPortalPw.mutate(null)}>
              Remove
            </Button>
          )}
        </form>
      </div>
    </Card>
  );
}

export function CustomerDetailPage() {
  const { id = '' } = useParams();
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [results, setResults] = useState<SessionActionResult[] | undefined>();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'overview') as Tab;

  const customer = useQuery({ queryKey: ['customer', id], queryFn: () => api.get<CustomerDetail>(`/customers/${id}`) });
  const usage = useQuery({ queryKey: ['customer-usage', id], queryFn: () => api.get<DailyUsage[]>(`/customers/${id}/usage`, { days: 30 }) });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['customer', id] });
    void qc.invalidateQueries({ queryKey: ['customers'] });
  };
  const disconnect = useMutation({
    mutationFn: () => api.post<SessionActionResult[]>(`/customers/${id}/disconnect`),
    onSuccess: (r) => {
      setResults(r);
      setTimeout(refresh, 2000);
    },
  });
  const setStatus = useMutation({
    mutationFn: (status: 'ACTIVE' | 'SUSPENDED' | 'TERMINATED') =>
      api.patch<CustomerDetail & { actions: SessionActionResult[] }>(`/customers/${id}`, { status }),
    onSuccess: (r) => {
      setResults(r.actions);
      qc.setQueryData(['customer', id], r);
      refresh();
    },
  });

  if (customer.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (customer.isError || !customer.data) return <Alert>{errorMessage(customer.error)}</Alert>;
  const c = customer.data;
  const writable = can('customers.write');
  const capPct = c.dataLimitBytes ? Math.min(100, Math.round((c.cycleUsageBytes / c.dataLimitBytes) * 100)) : null;

  const daysLeft = c.expiresAt ? Math.ceil((new Date(c.expiresAt).getTime() - Date.now()) / 86_400_000) : null;
  const visibleTabs = TABS.filter(([k]) => (k === 'billing' || k === 'ledger' || k === 'promises' || k === 'followup' ? can('billing.read') : k === 'tickets' ? can('tickets.read') : true));
  const go = (t: Tab) => setParams((p) => { const n = new URLSearchParams(p); if (t === 'overview') n.delete('tab'); else n.set('tab', t); return n; }, { replace: true });

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-4 flex items-center gap-1 text-sm text-slate-500">
        <Link to="/customers" className="inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200"><ArrowLeft size={14} /> Customers</Link>
        <span aria-hidden>›</span><span className="text-slate-800 dark:text-slate-200">{c.fullName}</span>
      </nav>
      <div className="mb-4 flex flex-wrap items-center justify-end gap-2">
        {can('network.write') && c.online && (
          <Button variant="secondary" loading={disconnect.isPending} onClick={() => confirm('Disconnect this customer now?') && disconnect.mutate()}>Disconnect</Button>
        )}
        {writable && c.status === 'ACTIVE' && (
          <Button variant="secondary" loading={setStatus.isPending} onClick={() => confirm('Suspend this customer? They will be disconnected and blocked.') && setStatus.mutate('SUSPENDED')}>Suspend</Button>
        )}
        {writable && (c.status === 'SUSPENDED' || c.status === 'TERMINATED') && (
          <Button variant="secondary" loading={setStatus.isPending} onClick={() => setStatus.mutate('ACTIVE')}>Reactivate</Button>
        )}
        {writable && !editing && <Button onClick={() => setEditing(true)}>Edit profile</Button>}
      </div>

      <div className="mb-4 space-y-2">
        {(disconnect.error || setStatus.error) && <Alert>{errorMessage(disconnect.error ?? setStatus.error)}</Alert>}
        <ActionResults results={results} />
      </div>
      {can('billing.read') && <MoneyAlert customerId={c.id} />}
      <Troubleshoot customerId={c.id} />

      <div className="mb-6 grid gap-4 md:grid-cols-2 xl:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
        <div className="flex gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xl font-semibold text-white" aria-hidden>{initials(c.fullName)}</span>
          <div className="min-w-0 space-y-1 text-sm">
            <h1 className="text-xl font-semibold leading-tight">{c.fullName}</h1>
            <div className="flex flex-wrap items-center gap-1.5"><StatusBadge status={c.status} />{c.fupActive && <Badge tone="amber">On FUP speed</Badge>}</div>
            <p className="text-slate-500"><span className="font-mono">{c.code}</span> · <span className="font-mono">{c.pppoeUsername}</span></p>
            {c.phone && <p>📞 {c.phone}</p>}
            {c.address && <p className="text-slate-600 dark:text-slate-400">{c.address}</p>}
            {(c.branchName || c.resellerName) && <p className="text-xs text-slate-500">{c.branchName && `Branch: ${c.branchName}`}{c.branchName && c.resellerName && ' · '}{c.resellerName && `Reseller: ${c.resellerName}`}</p>}
          </div>
        </div>
        <SummaryCard icon={<Gauge size={18} />} iconCls="bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300" label="Internet plan" value={c.plan ? humanSpeed(c.plan.downloadKbps) : 'None'}>
          {c.plan?.name}
        </SummaryCard>
        <SummaryCard icon={<CalendarDays size={18} />} iconCls="bg-green-50 text-green-600 dark:bg-green-950/50 dark:text-green-300" label="Term ends" value={c.expiresAt ? c.expiresAt.slice(0, 10) : '—'}>
          <span className={daysLeft !== null && daysLeft < 0 ? 'font-medium text-red-600' : daysLeft !== null && daysLeft <= 3 ? 'font-medium text-amber-600' : ''}>
            {daysLeft === null ? 'No end date' : daysLeft < 0 ? `Ended ${-daysLeft} day${daysLeft === -1 ? '' : 's'} ago` : `${daysLeft}d left`}
          </span>
          <span className="mt-auto pt-2">Customer since {c.createdAt.slice(0, 10)}</span>
        </SummaryCard>
        <BalanceCard customerId={c.id} onOpen={() => go('ledger')} />
        <SummaryCard icon={c.online ? <Wifi size={18} /> : <WifiOff size={18} />} iconCls={c.online ? 'bg-green-50 text-green-600 dark:bg-green-950/50 dark:text-green-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'} label="Connection" value={c.online ? 'Online' : 'Offline'}>
          {c.sessions[0]?.framedIp && <span className="font-mono">{c.sessions[0].framedIp}</span>}
          {!c.hasAccess && c.status === 'ACTIVE' && <span className="text-red-600">Login blocked (no plan or ended)</span>}
        </SummaryCard>
      </div>

      {editing && (
        <Card title="Edit customer" className="mb-6">
          <CustomerForm
            customer={c}
            onDone={(saved) => {
              setEditing(false);
              if (saved) {
                setResults((saved as CustomerDetail & { actions?: SessionActionResult[] }).actions);
                qc.setQueryData(['customer', id], saved);
              }
            }}
          />
        </Card>
      )}

      <div className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800" role="tablist" aria-label="Customer sections">
        {visibleTabs.map(([k, label, Icon]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => go(k)} className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm ${tab === k ? 'border-indigo-600 font-medium text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}>
            <Icon size={15} aria-hidden /> {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="lg:col-span-2"><PlanScheduleCard customerId={c.id} planId={c.planId} expiresAt={c.expiresAt} /></div>
          <Card title="Service details">
            <KeyValue
              items={[
                ['Plan', c.plan ? `${c.plan.name} (${humanSpeed(c.plan.downloadKbps)} / ${humanSpeed(c.plan.uploadKbps)})` : 'None'],
                ['Expires', formatDate(c.expiresAt)],
                ['Static IP', c.staticIp ?? 'Dynamic'],
                ['Locked to MAC', c.macAddress ?? 'Any device'],
                ['Phone', c.phone],
                ['Email', c.email],
                ['Address', c.address],
                ['Customer since', formatDate(c.createdAt)],
                ...(c.branchName ? ([['Branch', c.branchName]] as [string, string][]) : []),
                ...(c.resellerName ? ([['Reseller', c.resellerName]] as [string, string][]) : []),
              ]}
            />
            {c.notes && <p className="mt-4 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-800/50">{c.notes}</p>}
          </Card>
          <Card title="Usage this cycle">
            <p className="text-sm text-slate-500">Since {formatDate(c.cycleStartedAt)}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {formatBytes(c.cycleUsageBytes)}
              {c.dataLimitBytes && <span className="text-base font-normal text-slate-500"> of {formatBytes(c.dataLimitBytes)}</span>}
            </p>
            {capPct !== null && (
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div className={`h-full ${capPct >= 100 ? 'bg-red-500' : capPct > 80 ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${capPct}%` }} />
              </div>
            )}
            {c.fupActive && c.plan?.fupDownloadKbps && (
              <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">Over the cap: limited to {humanSpeed(c.plan.fupDownloadKbps)} until the next cycle.</p>
            )}
            <div className="mt-5">{usage.isError ? <Alert>{errorMessage(usage.error)}</Alert> : <UsageChart data={usage.data ?? []} />}</div>
          </Card>
          <PasswordsCard customer={c} />
        </div>
      )}
      {tab === 'billing' && (
        <CustomerBillingCard
          customerId={c.id}
          lapsed={c.status === 'EXPIRED' || (c.status === 'ACTIVE' && Boolean(c.expiresAt && new Date(c.expiresAt) <= new Date()))}
          onChanged={refresh}
        />
      )}
      {tab === 'ledger' && <CustomerLedgerPanel customerId={c.id} customerName={c.fullName} />}
      {tab === 'promises' && <PromisesTab customerId={c.id} />}
      {tab === 'followup' && <FollowupCard customerId={c.id} />}
      {tab === 'network' && <LiveSpeed customerId={c.id} online={c.online} />}
      {tab === 'network' && (
        <Card title={`Live sessions (${c.sessions.length})`}>
          {c.sessions.length === 0 ? (
            <p className="text-sm text-slate-500">Not connected. Past logins are under RADIUS logins and Session log (search the username {c.pppoeUsername}).</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {c.sessions.map((s) => (
                <div key={s.id} className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-800">
                  <KeyValue
                    items={[
                      ['IP address', <span className="font-mono">{s.framedIp ?? '—'}</span>],
                      ['Router', `${s.routerName ?? 'Unregistered'} (${s.nasIp})`],
                      ['Device MAC', <span className="font-mono">{s.callerId ?? '—'}</span>],
                      ['Uptime', <>{formatDuration(s.uptimeSec)} {s.stale && <Badge tone="amber">Stale</Badge>}</>],
                      ['Downloaded', formatBytes(s.downloadBytes)],
                      ['Uploaded', formatBytes(s.uploadBytes)],
                    ]}
                  />
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 flex gap-3 text-sm">
            <Link className="text-indigo-600 hover:underline dark:text-indigo-400" to={`/logs/auth?q=${encodeURIComponent(c.pppoeUsername)}`}>RADIUS logins →</Link>
            <Link className="text-indigo-600 hover:underline dark:text-indigo-400" to={`/logs/sessions?q=${encodeURIComponent(c.pppoeUsername)}`}>Session log →</Link>
          </div>
        </Card>
      )}
      {tab === 'devices' && <CustomerDeviceCard customerId={c.id} />}
      {tab === 'devices' && <CustomerEquipmentCard customerId={c.id} />}
      {tab === 'tickets' && can('tickets.read') && <CustomerTicketsCard customer={c} />}
    </>
  );
}

/** Account balance card: owed in red, advance in green. */
function BalanceCard({ customerId, onOpen }: { customerId: string; onOpen(): void }) {
  const { can } = useStaff();
  const ledger = useLedger(customerId);
  const bal = ledger.data ? Number(ledger.data.totals.balance) : null;
  const broken = ledger.data?.promises.some((p) => p.state === 'broken');
  return (
    <SummaryCard
      icon={<Wallet size={18} />}
      iconCls={bal !== null && bal > 0 ? 'bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-300' : 'bg-violet-50 text-violet-600 dark:bg-violet-950/50 dark:text-violet-300'}
      label={bal !== null && bal > 0 ? 'Unpaid' : 'Account balance'}
      value={!can('billing.read') ? '—' : bal === null ? '…' : <span className={bal > 0 ? 'text-red-600 dark:text-red-400' : bal < 0 ? 'text-green-700 dark:text-green-400' : ''}>NPR {Math.abs(bal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>}
    >
      <span>{bal === null ? '' : bal > 0 ? 'The customer owes this' : bal < 0 ? 'Paid in advance' : 'Nothing owed'}{broken && <span className="font-medium text-red-600"> · promise broken</span>}</span>
      {can('billing.read') && <Button size="sm" className="mt-auto" onClick={onOpen}>Open ledger</Button>}
    </SummaryCard>
  );
}

/** Follow-up calls, SMS and promises to pay for this customer. */
function FollowupCard({ customerId }: { customerId: string }) {
  const { api, can } = useStaff();
  const [adding, setAdding] = useState(false);
  const contacts = useQuery({ queryKey: ['contacts', customerId], queryFn: () => api.get<ContactDto[]>(`/customers/${customerId}/contacts`), enabled: can('billing.read') });
  if (!can('billing.read')) return null;
  return (
    <Card title="Follow-up" actions={can('followup.write') && !adding && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>Log contact</Button>}>
      {adding && <div className="mb-4"><LogContact customerId={customerId} onDone={() => { setAdding(false); void contacts.refetch(); }} /></div>}
      {contacts.data?.length === 0 && <p className="text-sm text-slate-500">No calls or promises logged yet.</p>}
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {contacts.data?.map((x) => (
          <li key={x.id} className="flex gap-3 py-2">
            <span className="w-14 shrink-0 text-xs text-slate-500">{x.channel === 'CALL' ? 'Call' : x.channel === 'SMS' ? 'SMS' : x.channel === 'VISIT' ? 'Visit' : 'Other'}</span>
            <ContactCell c={x} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
