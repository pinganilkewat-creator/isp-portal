import type { CustomerDetail, CustomerListItem, DeviceDetail, DeviceTaskDto, Paginated, PlanDto } from '@isp/shared';
import { Alert, Button, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Badge, useStaff } from '../../components/ui';

const PW_CHARS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomPassword = () => Array.from(crypto.getRandomValues(new Uint32Array(10)), (n) => PW_CHARS[n % PW_CHARS.length]).join('');

/**
 * For an ONT whose customer still logs in through another portal: create (or pick) the customer here, then write
 * their new PPPoE login into the ONT so it logs in through this RADIUS.
 */
export function MoveToPortal({ d, onDone }: { d: DeviceDetail; onDone(): void }) {
  const { api, can } = useStaff();
  // Only routed PPPoE connections dial themselves; a bridged one is dialled by the customer's own router.
  const pppConns = d.wanConnections
    .filter((w) => w.kind === 'ppp' && w.canSetLogin && w.connectionType !== 'PPPoE_Bridged' && w.connectionType !== 'IP_Bridged' && (!w.management || w.managementSharesInternet))
    .sort((a, b) => Number(Boolean(b.username)) - Number(Boolean(a.username)));
  const [connection, setConnection] = useState(pppConns[0]?.path ?? '');
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const clash = d.portal === 'clash';
  const [f, setF] = useState({
    fullName: '',
    phone: '',
    planId: '',
    pppoeUsername: d.pppoeUsername ? (clash ? `n_${d.pppoeUsername}` : d.pppoeUsername) : '',
    pppoePassword: randomPassword(),
  });
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<CustomerListItem | null>(null);
  const [result, setResult] = useState<{ task: DeviceTaskDto; customer: { id: string; name: string; username: string } } | null>(null);
  const plans = useQuery({ queryKey: ['plans', 'active'], queryFn: () => api.get<PlanDto[]>('/plans'), enabled: mode === 'new' });
  const search = useQuery({ queryKey: ['customer-search', q], queryFn: () => api.get<Paginated<CustomerListItem>>('/customers', { q, pageSize: 6 }), enabled: mode === 'existing' && q.trim().length >= 2 });

  const move = useMutation({
    mutationFn: async () => {
      let customer: { id: string; name: string; username: string };
      if (mode === 'new') {
        const c = await api.post<CustomerDetail>('/customers', {
          fullName: f.fullName.trim(),
          phone: f.phone.trim() || null,
          planId: f.planId,
          pppoeUsername: f.pppoeUsername.trim(),
          pppoePassword: f.pppoePassword,
        });
        customer = { id: c.id, name: c.fullName, username: c.pppoeUsername };
      } else {
        customer = { id: picked!.id, name: picked!.fullName, username: picked!.pppoeUsername };
      }
      const r = await api.post<{ task: DeviceTaskDto }>(`/devices/${d.id}/move-to-portal`, { customerId: customer.id, connection });
      return { task: r.task, customer };
    },
    // Refresh the page only when staff close the result, so it stays on screen.
    onSuccess: (r) => setResult(r),
  });

  if (!can('customers.write')) return null;
  if (result) {
    const ok = result.task.status === 'DONE';
    return (
      <div className="space-y-2 text-sm">
        <Alert tone={ok ? 'success' : result.task.status === 'QUEUED' ? 'info' : 'danger'}>
          {ok
            ? `Done. The ONT now uses ${result.customer.username} and will reconnect through this RADIUS in a few seconds.`
            : result.task.status === 'QUEUED'
              ? `Linked to ${result.customer.name}. The ONT didn't answer right away; it gets the new login (${result.customer.username}) at its next contact with GenieACS.`
              : `Linked to ${result.customer.name}, but the ONT refused the new login: ${result.task.message ?? result.task.status}. Fix it from the WAN connections card.`}
        </Alert>
        <div className="flex items-center gap-3">
          <Link to={`/customers/${result.customer.id}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">Open {result.customer.name}</Link>
          <Button size="sm" variant="secondary" onClick={onDone}>Done</Button>
        </div>
      </div>
    );
  }

  const errors: string[] = [];
  if (!connection) errors.push(d.wanConnections.some((w) => w.connectionType === 'PPPoE_Bridged') ? "This ONT's internet WAN is bridged: the customer's own router dials PPPoE, so change the login there" : 'This ONT reports no PPPoE connection the portal can change');
  if (mode === 'new') {
    if (f.fullName.trim().length < 2) errors.push('Enter the customer name');
    if (!f.planId) errors.push('Choose a plan');
    if (!/^[A-Za-z0-9._@-]{3,64}$/.test(f.pppoeUsername.trim())) errors.push('Username: 3 to 64 letters, numbers, . _ - @');
    if (!/^[\x21-\x7e]{6,64}$/.test(f.pppoePassword)) errors.push('Password: 6 to 64 characters, no spaces');
  } else if (!picked) errors.push('Choose the customer');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (errors.length) return;
    const who = mode === 'new' ? `${f.fullName.trim()} (${f.pppoeUsername.trim()})` : `${picked!.fullName} (${picked!.pppoeUsername})`;
    if (confirm(`Move this ONT to ${who}? The ONT gets the new PPPoE login and reconnects (about 10 seconds offline). From then on it logs in through this portal, not the old one.`)) move.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      <p className="font-medium">Move this customer to this portal</p>
      <p className="text-slate-600 dark:text-slate-400">
        Creates the customer here (or picks one you already added) and writes their new PPPoE login into this ONT, so it
        logs in through this RADIUS instead of the old portal.
      </p>
      {move.error && <Alert>{errorMessage(move.error)}</Alert>}
      {pppConns.length > 1 && (
        <Field label="Internet (PPPoE) connection on the ONT" htmlFor="mv-conn">
          <Select id="mv-conn" value={connection} onChange={(e) => setConnection(e.target.value)}>
            {pppConns.map((w) => <option key={w.path} value={w.path}>{w.name ?? w.path.replace(/^.*WANConnectionDevice\./, 'WAN ')} · {w.username ?? '(no username)'}{w.vlan !== null ? ` · VLAN ${w.vlan}` : ''}</option>)}
          </Select>
        </Field>
      )}
      <div className="flex gap-1">
        <Button type="button" size="sm" variant={mode === 'new' ? 'primary' : 'ghost'} onClick={() => setMode('new')}>New customer</Button>
        <Button type="button" size="sm" variant={mode === 'existing' ? 'primary' : 'ghost'} onClick={() => setMode('existing')}>Customer already added</Button>
      </div>
      {mode === 'new' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name" htmlFor="mv-name"><Input id="mv-name" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
          <Field label="Phone" htmlFor="mv-phone"><Input id="mv-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Plan" htmlFor="mv-plan">
            <Select id="mv-plan" value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })}>
              <option value="">Choose…</option>
              {plans.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="New PPPoE username" htmlFor="mv-user" hint={clash ? `${d.clashCustomer?.name} already uses ${d.pppoeUsername} here, so use a different one` : 'Same as on the old portal is fine if nobody here uses it'}>
            <Input id="mv-user" value={f.pppoeUsername} onChange={(e) => setF({ ...f, pppoeUsername: e.target.value.trim() })} />
          </Field>
          <Field label="New PPPoE password" htmlFor="mv-pw" hint="Written into the ONT; the customer never types it">
            <div className="flex gap-2">
              <Input id="mv-pw" value={f.pppoePassword} onChange={(e) => setF({ ...f, pppoePassword: e.target.value })} autoComplete="off" />
              <Button type="button" size="sm" variant="ghost" onClick={() => setF({ ...f, pppoePassword: randomPassword() })}>New</Button>
            </div>
          </Field>
        </div>
      ) : (
        <div className="space-y-1">
          {picked ? (
            <p>
              {picked.fullName} <span className="text-xs text-slate-500">{picked.code} · {picked.pppoeUsername}</span>{' '}
              <Button type="button" size="sm" variant="ghost" onClick={() => setPicked(null)}>Change</Button>
            </p>
          ) : (
            <>
              <Input aria-label="Find customer" placeholder="Find the customer you added…" value={q} onChange={(e) => setQ(e.target.value)} />
              <ul>
                {search.data?.items.map((c) => (
                  <li key={c.id} className="flex items-center justify-between py-1">
                    <span>{c.fullName} <span className="text-xs text-slate-500">{c.code} · {c.pppoeUsername}</span></span>
                    <Button type="button" size="sm" variant="secondary" onClick={() => setPicked(c)}>Choose</Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {errors.length > 0 && <p className="text-xs text-slate-500">{errors.join(' · ')}</p>}
      <Button type="submit" loading={move.isPending} disabled={errors.length > 0}>
        {mode === 'new' ? 'Create customer and move ONT' : 'Move ONT to this customer'}
      </Button>
    </form>
  );
}

/** One line under the Customer card explaining why an ONT isn't linked. */
export function PortalStatus({ d }: { d: DeviceDetail }) {
  if (d.portal === 'linked') return null;
  return d.portal === 'clash' ? (
    <Alert tone="info">
      <Badge tone="amber">Same username here</Badge> This ONT logs in as <span className="font-mono">{d.pppoeUsername}</span> through another portal. A
      customer here, {d.clashCustomer?.name} ({d.clashCustomer?.code}), has the same username, so it is probably a different
      person. Don't link them unless you're sure.
    </Alert>
  ) : (
    <p className="text-sm text-slate-600 dark:text-slate-400">
      <Badge>Other portal</Badge> Not linked: this ONT's customer isn't in this portal (or logs in through another RADIUS).
    </p>
  );
}
