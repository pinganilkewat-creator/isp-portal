import { humanSpeed, isValidIPv4, isValidMac, type BranchDto, type CustomerDetail, type IpPoolDto, type PlanDto, type ResellerDto } from '@isp/shared';
import { Alert, Button, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { LocationPicker, placementError, type Placement } from '../components/LocationPicker';
import { endOfDayIso, toDateInput, useStaff } from '../components/ui';
import { emptyNewEquipment, NewEquipmentFields, newEquipmentError, saveNewEquipment, type NewEquipment } from './ops/Equipment';

function randomPassword(len = 10): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/**
 * Create a customer (customer = null) or edit their details.
 * With createMode, `customer` only prefills the form and a new customer is created.
 */
export function CustomerForm({ customer, createMode = false, onDone }: { customer: CustomerDetail | null; createMode?: boolean; onDone(saved?: CustomerDetail): void }) {
  const { api, can, user } = useStaff();
  const existing = createMode ? null : customer;
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches'), enabled: !user?.branchId && user?.role !== 'RESELLER' });
  const qc = useQueryClient();
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers'), enabled: can('billing.admin') });
  const plans = useQuery({ queryKey: ['plans', 'active'], queryFn: () => api.get<PlanDto[]>('/plans') });
  const pools = useQuery({ queryKey: ['ip-pools'], queryFn: () => api.get<IpPoolDto[]>('/ip-pools') });
  const staticPools = pools.data?.filter((p) => p.purpose === 'STATIC') ?? [];

  const [f, setF] = useState({
    fullName: customer?.fullName ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    address: customer?.address ?? '',
    pppoeUsername: customer?.pppoeUsername ?? '',
    pppoePassword: existing ? '' : randomPassword(),
    planId: customer?.planId ?? '',
    expiresAt: toDateInput(customer?.expiresAt),
    staticIp: customer?.staticIp ?? '',
    macAddress: customer?.macAddress ?? '',
    portalPassword: '',
    notes: customer?.notes ?? '',
    resellerId: customer?.resellerId ?? '',
    branchId: existing ? (existing.branchId ?? '') : (user?.branchId ?? ''),
  });
  const [place, setPlace] = useState<Placement>({
    lat: customer?.lat != null ? String(customer.lat) : '',
    lng: customer?.lng != null ? String(customer.lng) : '',
    fiberNodeId: customer?.fiberNodeId ?? '',
    fiberPort: customer?.fiberPort != null ? String(customer.fiberPort) : '',
  });
  const [expiryReason, setExpiryReason] = useState('');
  const [equip, setEquip] = useState<NewEquipment>(emptyNewEquipment);
  const [equipError, setEquipError] = useState<string | null>(null);
  const superAdmin = user?.role === 'SUPER_ADMIN';
  const expiryChanged = existing ? toDateInput(existing.expiresAt) !== f.expiresAt : Boolean(f.expiresAt);
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  const errors: string[] = [];
  if (f.fullName.trim().length < 2) errors.push('Enter the customer name');
  if (!/^[A-Za-z0-9._@-]{3,64}$/.test(f.pppoeUsername)) errors.push('PPPoE username: 3 to 64 letters, numbers, dots, dashes, underscores or @');
  if (!existing && !/^[\x21-\x7e]{6,64}$/.test(f.pppoePassword)) errors.push('PPPoE password: 6 to 64 characters, no spaces');
  if (!f.planId) errors.push('Choose a plan');
  if (f.staticIp && !isValidIPv4(f.staticIp)) errors.push('Enter a valid static IP, or leave it empty');
  if (f.macAddress && !isValidMac(f.macAddress.replace(/-/g, ':'))) errors.push('Enter the MAC like AA:BB:CC:DD:EE:FF, or leave it empty');
  if (f.portalPassword && f.portalPassword.length < 8) errors.push('Portal password: at least 8 characters');
  if (existing && expiryChanged && expiryReason.trim().length < 3) errors.push('Write why the expiry date is changing');
  const placeErr = placementError(place);
  if (placeErr) errors.push(placeErr);
  const eqErr = existing ? null : newEquipmentError(equip);
  if (eqErr) errors.push(eqErr);

  const nextFree = useMutation({
    mutationFn: (poolId: string) => api.get<{ ip: string | null }>(`/ip-pools/${poolId}/next-free`),
    onSuccess: (r) => set('staticIp', r.ip ?? ''),
  });

  const save = useMutation({
    mutationFn: () => {
      const common = {
        fullName: f.fullName.trim(),
        phone: f.phone.trim() || null,
        email: f.email.trim() || null,
        address: f.address.trim() || null,
        pppoeUsername: f.pppoeUsername.trim(),
        planId: f.planId,
        staticIp: f.staticIp || null,
        macAddress: f.macAddress.trim() || null,
        notes: f.notes.trim() || null,
        lat: place.lat ? Number(place.lat) : null,
        lng: place.lng ? Number(place.lng) : null,
        ...(can('network.read') ? { fiberNodeId: place.fiberNodeId || null, fiberPort: place.fiberNodeId && place.fiberPort ? Number(place.fiberPort) : null } : {}),
        ...(can('billing.admin') ? { resellerId: f.resellerId || null } : {}),
        ...(branches.data?.length ? { branchId: f.branchId || null } : {}),
      };
      if (existing) {
        const body: Record<string, unknown> = { ...common };
        const newExpiry = endOfDayIso(f.expiresAt);
        if (toDateInput(existing.expiresAt) !== f.expiresAt) {
          body.expiresAt = newExpiry;
          body.expiryReason = expiryReason.trim();
        }
        return api.patch<CustomerDetail>(`/customers/${existing.id}`, body);
      }
      return api.post<CustomerDetail>('/customers', {
        ...common,
        pppoePassword: f.pppoePassword,
        ...(f.expiresAt ? { expiresAt: endOfDayIso(f.expiresAt) } : {}),
        ...(f.portalPassword ? { portalPassword: f.portalPassword } : {}),
      });
    },
    onSuccess: async (saved) => {
      if (!existing) {
        // The customer is saved either way; equipment problems are shown on their page
        try { await saveNewEquipment(api, saved.id, equip); } catch (e) { setEquipError(errorMessage(e)); alert(`Customer created, but the equipment was not recorded: ${errorMessage(e)}. Add it from the customer's Devices tab.`); }
      }
      void qc.invalidateQueries({ queryKey: ['customers'] });
      void qc.invalidateQueries({ queryKey: ['customer', saved.id] });
      onDone(saved);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!errors.length) save.mutate();
  }

  const plan = plans.data?.find((p) => p.id === f.planId);

  return (
    <form onSubmit={submit} className="space-y-5">
      {tried && errors.length > 0 && <Alert>{errors.join('. ')}</Alert>}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Full name" htmlFor="c-name">
          <Input id="c-name" value={f.fullName} onChange={(e) => set('fullName', e.target.value)} />
        </Field>
        <Field label="Phone" htmlFor="c-phone">
          <Input id="c-phone" inputMode="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="98XXXXXXXX" />
        </Field>
        <Field label="Email" htmlFor="c-email">
          <Input id="c-email" type="email" value={f.email} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <div className="sm:col-span-3">
          <Field label="Address" htmlFor="c-addr">
            <Input id="c-addr" value={f.address} onChange={(e) => set('address', e.target.value)} />
          </Field>
        </div>
      </div>

      <div className="grid gap-4 rounded-lg border border-slate-200 p-4 sm:grid-cols-3 dark:border-slate-800">
        <Field label="PPPoE username" htmlFor="c-user">
          <Input id="c-user" autoCapitalize="none" spellCheck={false} value={f.pppoeUsername} onChange={(e) => set('pppoeUsername', e.target.value.trim())} />
        </Field>
        {!existing && (
          <Field label="PPPoE password" htmlFor="c-pass" hint="Generated for you; change it if you like">
            <div className="flex gap-2">
              <Input id="c-pass" className="font-mono" value={f.pppoePassword} onChange={(e) => set('pppoePassword', e.target.value)} />
              <Button type="button" variant="secondary" onClick={() => set('pppoePassword', randomPassword())}>
                New
              </Button>
            </div>
          </Field>
        )}
        <Field label="Plan" htmlFor="c-plan" hint={plan ? `${humanSpeed(plan.downloadKbps)} down, NPR ${plan.price} for ${plan.validityDays} days` : undefined}>
          <Select id="c-plan" value={f.planId} onChange={(e) => set('planId', e.target.value)}>
            <option value="">Choose a plan</option>
            {plans.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            {existing?.plan && !plans.data?.some((p) => p.id === existing.plan!.id) && (
              <option value={existing.plan.id}>{existing.plan.name} (turned off)</option>
            )}
          </Select>
        </Field>
        <Field
          label="Expiry date"
          htmlFor="c-exp"
          hint={!superAdmin ? 'Only a super admin can change this by hand. To renew, record the payment in Billing.' : existing ? 'For corrections, free days or migration. Moving it forward on an expired customer reactivates them.' : 'Leave empty to use the plan validity'}
        >
          <Input id="c-exp" type="date" value={f.expiresAt} disabled={!superAdmin} onChange={(e) => set('expiresAt', e.target.value)} />
        </Field>
        {superAdmin && existing && expiryChanged && (
          <div className="sm:col-span-3">
            <Field label="Why is the expiry date changing?" htmlFor="c-exp-why" hint="Saved in the customer's notes and the audit log, with your name.">
              <Input id="c-exp-why" value={expiryReason} onChange={(e) => setExpiryReason(e.target.value)} placeholder="3 free days for the outage on 2 Dec / correction / migrated from old system" />
            </Field>
          </div>
        )}
        <Field label="Static IP" htmlFor="c-ip" hint="Optional. Must be inside a static range.">
          <div className="flex gap-2">
            <Input id="c-ip" value={f.staticIp} onChange={(e) => set('staticIp', e.target.value.trim())} placeholder="Dynamic" />
            {staticPools.length > 0 && (
              <Select
                aria-label="Pick the next free address from a range"
                value=""
                onChange={(e) => e.target.value && nextFree.mutate(e.target.value)}
                className="w-28"
              >
                <option value="">Next free…</option>
                {staticPools.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </Field>
        <Field label="Lock to router MAC" htmlFor="c-mac" hint="Optional. Only this device can log in.">
          <Input id="c-mac" value={f.macAddress} onChange={(e) => set('macAddress', e.target.value)} placeholder="AA:BB:CC:DD:EE:FF" />
        </Field>
      </div>
      {nextFree.data && !nextFree.data.ip && <Alert>That range has no free addresses.</Alert>}

      {can('billing.admin') && (resellers.data?.length ?? 0) > 0 && (
        <Field label="Reseller" htmlFor="c-reseller" hint="Leave as Direct for your own customers">
          <Select id="c-reseller" value={f.resellerId} onChange={(e) => set('resellerId', e.target.value)}>
            <option value="">Direct (no reseller)</option>
            {resellers.data?.filter((r) => r.isActive || r.id === f.resellerId).map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </Select>
        </Field>
      )}
      {(branches.data?.length ?? 0) > 0 && (
        <Field label="Branch" htmlFor="c-branch" hint="Staff in a branch see only its customers">
          <Select id="c-branch" value={f.branchId} onChange={(e) => set('branchId', e.target.value)}>
            <option value="">No branch</option>
            {branches.data?.filter((b) => b.isActive || b.id === f.branchId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      )}
      {!existing && (
        <Field label="Customer portal password" htmlFor="c-portal" hint="Optional. Lets the customer sign in to the self-service portal with their PPPoE username.">
          <Input id="c-portal" type="text" autoComplete="off" value={f.portalPassword} onChange={(e) => set('portalPassword', e.target.value)} />
        </Field>
      )}
      {!existing && <NewEquipmentFields value={equip} onChange={setEquip} />}
      {equipError && <Alert>{equipError}</Alert>}
      <LocationPicker value={place} onChange={setPlace} customerId={existing?.id} />
      <Field label="Notes" htmlFor="c-notes">
        <textarea
          id="c-notes"
          rows={2}
          value={f.notes}
          onChange={(e) => set('notes', e.target.value)}
          className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
        />
      </Field>

      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>
          {existing ? 'Save changes' : 'Create customer'}
        </Button>
        <Button type="button" variant="secondary" onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
