import type { BranchDto, BulkAction, BulkResult, CustomerListItem, CustomerMoneyFlag, CustomerTab, CustomerTabCounts, Paginated, PlanDto, ResellerDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Download, Eye, Layers, MoreHorizontal, Plus, Search, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Menu } from '../components/Menu';
import { PageHeader } from '../components/PageHeader';
import { Badge, EmptyRow, npr, Pagination, useStaff } from '../components/ui';
import { PromiseBadge } from './billing/CustomerLedger';
import { CustomerForm } from './CustomerForm';

const TAB_LABELS: [CustomerTab, string][] = [
  ['all', 'All customers'],
  ['online', 'Online'],
  ['offline', 'Offline'],
  ['ending', 'Ending soon'],
  ['expired', 'Expired'],
  ['suspended', 'Suspended'],
  ['unpaid', 'Unpaid'],
];

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
const daysLeft = (iso: string | null) => (iso ? Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000) : null);
const ymd = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 345 * 60_000).toISOString().slice(0, 10) : '—');

function StatusPill({ c }: { c: CustomerListItem }) {
  const ended = c.status === 'EXPIRED' || (c.status === 'ACTIVE' && c.expiresAt && new Date(c.expiresAt) <= new Date());
  if (c.status === 'SUSPENDED') return <Badge tone="amber">Suspended</Badge>;
  if (c.status === 'TERMINATED') return <Badge tone="slate">Closed</Badge>;
  if (ended) return <Badge tone="red">Expired</Badge>;
  return c.online ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-green-50 px-2.5 py-0.5 text-xs font-medium text-green-700 dark:bg-green-950/40 dark:text-green-300"><span className="h-1.5 w-1.5 rounded-full bg-green-500" aria-hidden />Online</span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"><span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden />Offline</span>
  );
}

/** Bulk change form shown above the table for the ticked customers. */
function BulkPanel({ action, ids, plans, branches, resellers, onDone }: { action: BulkAction; ids: string[]; plans: PlanDto[]; branches: BranchDto[]; resellers: ResellerDto[]; onDone(r: BulkResult | null): void }) {
  const { api } = useStaff();
  const [v, setV] = useState({ planId: '', branchId: '', resellerId: '', days: '30', reason: '' });
  const run = useMutation({
    mutationFn: () => api.post<BulkResult>('/customers/bulk', { ids, action, planId: v.planId || undefined, branchId: action === 'branch' ? v.branchId : undefined, resellerId: action === 'reseller' ? v.resellerId : undefined, days: action === 'extend' ? Number(v.days) : undefined, reason: action === 'extend' ? v.reason.trim() : undefined }),
    onSuccess: (r) => onDone(r),
  });
  const titles: Record<BulkAction, string> = { plan: 'Change package', branch: 'Move to branch', reseller: 'Move to reseller', extend: 'Extend package end date', suspend: 'Suspend', activate: 'Reactivate' };
  const n = `${ids.length} customer${ids.length === 1 ? '' : 's'}`;
  return (
    <Card title={`${titles[action]} · ${n}`} className="mb-4">
      {run.error && <div className="mb-3"><Alert>{errorMessage(run.error)}</Alert></div>}
      <div className="flex flex-wrap items-end gap-3">
        {action === 'plan' && (
          <Field label="New package" htmlFor="b-plan"><Select id="b-plan" value={v.planId} onChange={(e) => setV({ ...v, planId: e.target.value })} className="w-64"><option value="">Choose…</option>{plans.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        )}
        {action === 'branch' && (
          <Field label="Branch" htmlFor="b-br"><Select id="b-br" value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value })} className="w-64"><option value="">No branch</option>{branches.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        )}
        {action === 'reseller' && (
          <Field label="Reseller" htmlFor="b-rs"><Select id="b-rs" value={v.resellerId} onChange={(e) => setV({ ...v, resellerId: e.target.value })} className="w-64"><option value="">Sold by the ISP</option>{resellers.filter((r) => r.isActive).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        )}
        {action === 'extend' && (
          <>
            <Field label="Days to add" htmlFor="b-days" hint="Added to today, or to the end date if it is later. Ended lines become active again."><Input id="b-days" type="number" min="1" max="3650" value={v.days} onChange={(e) => setV({ ...v, days: e.target.value })} className="w-32" /></Field>
            <Field label="Reason (saved in each customer's notes)" htmlFor="b-reason"><Input id="b-reason" value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} placeholder="Outage compensation, 2 Dec" className="w-80" /></Field>
          </>
        )}
        {(action === 'suspend' || action === 'activate') && (
          <p className="text-sm text-slate-600 dark:text-slate-400">{action === 'suspend' ? 'They are disconnected and RADIUS refuses their logins until reactivated.' : 'Lines whose package has ended stay off until their end date is moved forward (use “Extend” instead).'}</p>
        )}
        <Button
          loading={run.isPending}
          disabled={(action === 'plan' && !v.planId) || (action === 'extend' && (!(Number(v.days) > 0) || v.reason.trim().length < 3))}
          onClick={() => confirm(`${titles[action]} for ${n}?`) && run.mutate()}
          variant={action === 'suspend' ? 'danger' : 'primary'}
        >
          Apply to {n}
        </Button>
        <Button variant="secondary" onClick={() => onDone(null)}>Cancel</Button>
      </div>
    </Card>
  );
}

export function CustomersPage() {
  const { api, can, user } = useStaff();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState(params.get('q') ?? '');
  const [debouncedQ, setDebouncedQ] = useState(q);
  const [planId, setPlanId] = useState('');
  const [branchId, setBranchId] = useState('');
  const resellerParam = params.get('reseller') ?? '';
  const [resellerId, setResellerId] = useState(resellerParam);
  const tab = (TAB_LABELS.find(([k]) => k === params.get('tab'))?.[0] ?? 'all') as CustomerTab;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const [exportError, setExportError] = useState<unknown>(null);

  useEffect(() => {
    const t = setTimeout(() => { setDebouncedQ(q); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const filters = { q: debouncedQ || undefined, planId: planId || undefined, branchId: branchId || undefined, resellerId: resellerId || undefined };
  const plans = useQuery({ queryKey: ['plans', 'all'], queryFn: () => api.get<PlanDto[]>('/plans', { all: 1 }) });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches'), enabled: !user?.branchId });
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers'), enabled: can('billing.admin') });
  const counts = useQuery({ queryKey: ['customer-counts', filters], queryFn: () => api.get<CustomerTabCounts>('/customers/counts', filters), placeholderData: keepPreviousData, refetchInterval: 30_000 });
  const customers = useQuery({
    queryKey: ['customers', filters, tab, page, pageSize],
    queryFn: () => api.get<Paginated<CustomerListItem>>('/customers', { ...filters, tab, page, pageSize }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const ids = customers.data?.items.map((c) => c.id) ?? [];
  const flags = useQuery({
    queryKey: ['money-flags', ids.join(',')],
    queryFn: () => api.get<Record<string, CustomerMoneyFlag>>('/followup/money-flags', { ids: ids.join(',') }),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
  });

  const setTab = (t: CustomerTab) => { setParams((p) => { const n = new URLSearchParams(p); if (t === 'all') n.delete('tab'); else n.set('tab', t); return n; }, { replace: true }); setPage(1); setSelected(new Set()); };
  const allOnPage = ids.length > 0 && ids.every((id) => selected.has(id));
  const toggleAll = () => setSelected((s) => { const n = new Set(s); if (allOnPage) ids.forEach((id) => n.delete(id)); else ids.forEach((id) => n.add(id)); return n; });
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const canBulk = can('customers.bulk') && can('customers.write');
  const planName = useMemo(() => new Map((plans.data ?? []).map((p) => [p.id, p])), [plans.data]);

  const exportFile = async (format: 'xlsx' | 'csv' | 'mikrotik', passwords: boolean, onlySelected = false) => {
    setExporting(format); setExportError(null);
    try {
      await api.download('/customers/export', { ...filters, tab, format, passwords: passwords ? '1' : undefined, ids: onlySelected ? [...selected].join(',') : undefined });
    } catch (e) { setExportError(e); } finally { setExporting(null); }
  };
  const status = useMutation({
    mutationFn: (v: { id: string; status: 'ACTIVE' | 'SUSPENDED' }) => api.patch(`/customers/${v.id}`, { status: v.status }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['customers'] }); void qc.invalidateQueries({ queryKey: ['customer-counts'] }); },
  });

  return (
    <>
      <PageHeader
        title="Customers"
        description="Subscribers, their PPPoE accounts, what they owe and their promises to pay"
        actions={
          <div className="flex flex-wrap gap-2">
            <Menu
              label="Export customers"
              button={<><Download size={15} aria-hidden /> {exporting ? 'Exporting…' : 'Export'} <ChevronDown size={14} aria-hidden /></>}
              items={[
                { label: 'Excel (.xlsx)', hint: 'The customers in this tab and filters', onClick: () => void exportFile('xlsx', false) },
                { label: 'CSV', hint: 'Same list, plain text', onClick: () => void exportFile('csv', false) },
                can('customers.bulk') && { label: 'Excel with PPPoE passwords', hint: 'For moving to another system — keep it safe', onClick: () => void exportFile('xlsx', true) },
                can('customers.bulk') && { label: 'MikroTik script (.rsc)', hint: '/ppp secret add … with passwords', onClick: () => void exportFile('mikrotik', true) },
              ]}
            />
            {can('customers.write') && !adding && <Button onClick={() => setAdding(true)}><Plus size={15} aria-hidden /> Add customer</Button>}
            {canBulk && <Button variant="secondary" onClick={() => navigate('/customers/import')}><Upload size={15} aria-hidden /> Import</Button>}
            {canBulk && (
              <Menu
                label="Bulk actions"
                disabled={selected.size === 0}
                button={<><Layers size={15} aria-hidden /> Bulk{selected.size ? ` (${selected.size})` : ''} <ChevronDown size={14} aria-hidden /></>}
                items={[
                  { label: 'Change package', onClick: () => setBulk('plan') },
                  user?.role === 'SUPER_ADMIN' && { label: 'Extend end date (free days)', onClick: () => setBulk('extend') },
                  !user?.branchId && { label: 'Move to branch', onClick: () => setBulk('branch') },
                  can('billing.admin') && { label: 'Move to reseller', onClick: () => setBulk('reseller') },
                  { label: 'Reactivate', onClick: () => setBulk('activate') },
                  { label: 'Suspend', danger: true, onClick: () => setBulk('suspend') },
                  { label: 'Export ticked (Excel)', onClick: () => void exportFile('xlsx', false, true) },
                  can('customers.bulk') && { label: 'Export ticked with passwords', onClick: () => void exportFile('xlsx', true, true) },
                ]}
              />
            )}
          </div>
        }
      />
      {Boolean(exportError) && <div className="mb-4"><Alert>{errorMessage(exportError)}</Alert></div>}
      {adding && (
        <Card title="New customer" className="mb-6">
          <CustomerForm customer={null} onDone={(saved) => { setAdding(false); if (saved) navigate(`/customers/${saved.id}`); }} />
        </Card>
      )}
      {bulk && (
        <BulkPanel
          action={bulk}
          ids={[...selected]}
          plans={plans.data ?? []}
          branches={branches.data ?? []}
          resellers={resellers.data ?? []}
          onDone={(r) => {
            setBulk(null);
            if (r) {
              setBulkResult(r);
              setSelected(new Set(r.failed.map((f) => f.id)));
              for (const k of ['customers', 'customer-counts', 'money-flags']) void qc.invalidateQueries({ queryKey: [k] });
            }
          }}
        />
      )}
      {bulkResult && (
        <div className="mb-4">
          <Alert tone={bulkResult.failed.length ? 'info' : 'success'}>
            {bulkResult.ok} changed{bulkResult.failed.length ? `, ${bulkResult.failed.length} not changed (still ticked):` : '.'}
            {bulkResult.failed.length > 0 && <ul className="mt-1 list-disc pl-5">{bulkResult.failed.slice(0, 10).map((f) => <li key={f.id}>{f.name}: {f.error}</li>)}</ul>}
            <button type="button" className="ml-2 underline" onClick={() => setBulkResult(null)}>Dismiss</button>
          </Alert>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap gap-3 border-b border-slate-100 p-4 dark:border-slate-800">
          <div className="relative min-w-64 flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
            <Input aria-label="Search customers" placeholder="Search name, account ID, phone, email, username, MAC or IP" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
          </div>
          <Select aria-label="Package" value={planId} onChange={(e) => { setPlanId(e.target.value); setPage(1); }} className="w-56">
            <option value="">Package: All</option>
            {plans.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          {!user?.branchId && (branches.data?.length ?? 0) > 0 && (
            <Select aria-label="Branch" value={branchId} onChange={(e) => { setBranchId(e.target.value); setPage(1); }} className="w-44">
              <option value="">Branch: All</option>
              <option value="none">No branch</option>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          )}
          {can('billing.admin') && (
            <Select aria-label="Reseller" value={resellerId} onChange={(e) => { setResellerId(e.target.value); setPage(1); }} className="w-44">
              <option value="">Reseller: All</option>
              <option value="none">Sold by the ISP</option>
              {resellers.data?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          )}
        </div>
        <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-4 dark:border-slate-800" role="tablist" aria-label="Customer groups">
          {TAB_LABELS.map(([k, label]) => {
            const n = counts.data?.[k];
            const red = k === 'unpaid' || k === 'expired';
            return (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm ${tab === k ? 'border-indigo-600 font-medium text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}>
                {label}
                <span className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${red && n ? 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{n ?? '…'}</span>
              </button>
            );
          })}
        </div>

        {customers.isError ? (
          <div className="p-4"><Alert>{errorMessage(customers.error)}</Alert></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="w-10 px-4 py-3">{canBulk && <input type="checkbox" aria-label="Tick all on this page" checked={allOnPage} onChange={toggleAll} className="h-4 w-4 rounded border-slate-300" />}</th>
                  <th className="px-3 py-3 font-medium">ID</th>
                  <th className="px-3 py-3 font-medium">Customer</th>
                  <th className="px-3 py-3 font-medium">Branch</th>
                  <th className="px-3 py-3 font-medium">Username</th>
                  <th className="px-3 py-3 font-medium">Package</th>
                  <th className="px-3 py-3 font-medium">Status</th>
                  <th className="px-3 py-3 font-medium">Payment</th>
                  <th className="px-3 py-3 text-right font-medium">Days left</th>
                  <th className="px-3 py-3 font-medium">Next renewal</th>
                  <th className="px-3 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {customers.isLoading && <EmptyRow cols={11}>Loading…</EmptyRow>}
                {customers.data?.items.length === 0 && <EmptyRow cols={11}>No customers match.</EmptyRow>}
                {customers.data?.items.map((c) => {
                  const f = flags.data?.[c.id];
                  const due = f ? Number(f.due) : 0;
                  const broken = f?.promise?.state === 'broken';
                  const d = daysLeft(c.expiresAt);
                  const plan = c.planId ? planName.get(c.planId) : undefined;
                  const rowCls = broken ? 'bg-red-50/70 hover:bg-red-50 dark:bg-red-950/20' : due > 0 ? 'bg-amber-50/40 hover:bg-amber-50/70 dark:bg-amber-950/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40';
                  return (
                    <tr key={c.id} className={`${rowCls} ${selected.has(c.id) ? 'bg-indigo-50/60 dark:bg-indigo-950/20' : ''}`}>
                      <td className={`px-4 py-3 ${broken ? 'border-l-4 border-red-500' : due > 0 ? 'border-l-4 border-amber-400' : 'border-l-4 border-transparent'}`}>
                        {canBulk && <input type="checkbox" aria-label={`Tick ${c.fullName}`} checked={selected.has(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4 rounded border-slate-300" />}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-xs text-slate-600 dark:text-slate-400">{c.code}</td>
                      <td className="px-3 py-3">
                        <Link to={`/customers/${c.id}`} className="flex items-center gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300" aria-hidden>{initials(c.fullName)}</span>
                          <span className="min-w-0">
                            <span className="block font-medium text-slate-900 hover:text-indigo-600 dark:text-slate-100">{c.fullName}</span>
                            <span className="block text-xs text-slate-500">{c.phone ?? '—'}</span>
                          </span>
                        </Link>
                      </td>
                      <td className="px-3 py-3 text-xs">{c.branchName ?? <span className="text-slate-400">—</span>}{c.resellerName && <span className="block text-slate-500">{c.resellerName}</span>}</td>
                      <td className="px-3 py-3 font-mono text-xs">{c.pppoeUsername}{c.staticIp && <span className="block text-slate-500">{c.staticIp}</span>}</td>
                      <td className="max-w-52 px-3 py-3" title={c.planName ?? ''}>
                        <span className="line-clamp-2">{c.planName ?? '—'}</span>
                        {c.fupActive && <Badge tone="amber">FUP</Badge>}
                        {plan && <span className="block text-xs text-slate-500">{npr(plan.price)}</span>}
                      </td>
                      <td className="px-3 py-3"><StatusPill c={c} /></td>
                      <td className="px-3 py-3 text-xs">
                        {f?.promise ? <PromiseBadge p={f.promise} /> : null}
                        {due > 0 ? <span className={`block font-medium ${broken ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'}`}>{npr(due)} unpaid</span> : f && !f.promise ? <span className="text-slate-400">Paid up</span> : null}
                      </td>
                      <td className={`whitespace-nowrap px-3 py-3 text-right font-semibold tabular-nums ${d === null ? 'text-slate-400' : d < 0 ? 'text-red-600 dark:text-red-400' : d <= 3 ? 'text-amber-600 dark:text-amber-400' : ''}`}>{d === null ? '—' : d < 0 ? `${d}d` : `${d}d`}</td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-xs">{ymd(c.expiresAt)}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Link to={`/customers/${c.id}`} title="View" aria-label={`View ${c.fullName}`} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800"><Eye size={16} /></Link>
                          <Menu
                            label={`More for ${c.fullName}`}
                            variant="icon"
                            button={<MoreHorizontal size={16} />}
                            items={[
                              { label: 'Open profile', onClick: () => navigate(`/customers/${c.id}`) },
                              can('billing.read') && { label: 'Ledger', onClick: () => navigate(`/customers/${c.id}?tab=ledger`) },
                              can('followup.write') && { label: 'Promise to pay', onClick: () => navigate(`/customers/${c.id}?tab=promises`) },
                              can('billing.read') && { label: 'Billing & renew', onClick: () => navigate(`/customers/${c.id}?tab=billing`) },
                              { label: 'Copy username', onClick: () => void navigator.clipboard?.writeText(c.pppoeUsername) },
                              can('customers.write') && c.status === 'ACTIVE' && { label: 'Suspend', danger: true, onClick: () => confirm(`Suspend ${c.fullName}?`) && status.mutate({ id: c.id, status: 'SUSPENDED' }) },
                              can('customers.write') && c.status === 'SUSPENDED' && { label: 'Reactivate', onClick: () => status.mutate({ id: c.id, status: 'ACTIVE' }) },
                            ]}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {status.error && <div className="p-4"><Alert>{errorMessage(status.error)}</Alert></div>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-sm dark:border-slate-800">
          <div className="flex items-center gap-3 text-slate-500">
            {selected.size > 0 && <span>{selected.size} ticked · <button type="button" className="underline" onClick={() => setSelected(new Set())}>clear</button></span>}
            <label className="flex items-center gap-2">Rows <Select aria-label="Rows per page" value={String(pageSize)} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }} className="w-20">{[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n}</option>)}</Select></label>
            <span className="hidden items-center gap-2 text-xs md:flex"><span className="h-3 w-1 rounded bg-red-500" aria-hidden />broken promise <span className="ml-2 h-3 w-1 rounded bg-amber-400" aria-hidden />unpaid</span>
          </div>
          {customers.data && <Pagination page={page} pageSize={customers.data.pageSize} total={customers.data.total} onPage={setPage} />}
        </div>
      </div>
    </>
  );
}
