import { humanSpeed, mikrotikRateLimit, validateRateSpec, type BranchDto, type IpPoolDto, type PlanDto, type ResellerDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Checkbox, downloadCsv, EmptyRow, kbpsToMbps, mbpsToKbps, Pills, Table, TBody, Td, Th, THead, useStaff } from '../components/ui';

interface FormState {
  name: string;
  serviceType: 'PPPOE' | 'HOTSPOT';
  download: string;
  upload: string;
  price: string;
  validityDays: string;
  sharedUsers: string;
  ipPoolId: string;
  dataCapGb: string;
  fupDown: string;
  fupUp: string;
  burst: boolean;
  burstDown: string;
  burstUp: string;
  thresholdDown: string;
  thresholdUp: string;
  burstTime: string;
  description: string;
  isActive: boolean;
  code: string;
  availability: 'ALL' | 'ISP_ONLY' | 'SELECTED';
  branchIds: string[];
  resellerIds: string[];
}

const EMPTY: FormState = {
  name: '',
  serviceType: 'PPPOE',
  download: '',
  upload: '',
  price: '',
  validityDays: '30',
  sharedUsers: '1',
  ipPoolId: '',
  dataCapGb: '',
  fupDown: '',
  fupUp: '',
  burst: false,
  burstDown: '',
  burstUp: '',
  thresholdDown: '',
  thresholdUp: '',
  burstTime: '16',
  description: '',
  isActive: true,
  code: '',
  availability: 'ALL',
  branchIds: [],
  resellerIds: [],
};

function fromPlan(p: PlanDto): FormState {
  return {
    name: p.name,
    serviceType: p.serviceType,
    download: kbpsToMbps(p.downloadKbps),
    upload: kbpsToMbps(p.uploadKbps),
    price: p.price,
    validityDays: String(p.validityDays),
    sharedUsers: String(p.sharedUsers),
    ipPoolId: p.ipPoolId ?? '',
    dataCapGb: p.dataLimitMb ? String(p.dataLimitMb / 1000) : '',
    fupDown: kbpsToMbps(p.fupDownloadKbps),
    fupUp: kbpsToMbps(p.fupUploadKbps),
    burst: Boolean(p.burstDownloadKbps),
    burstDown: kbpsToMbps(p.burstDownloadKbps),
    burstUp: kbpsToMbps(p.burstUploadKbps),
    thresholdDown: kbpsToMbps(p.burstThresholdDownloadKbps),
    thresholdUp: kbpsToMbps(p.burstThresholdUploadKbps),
    burstTime: p.burstTimeSec ? String(p.burstTimeSec) : '16',
    description: p.description ?? '',
    isActive: p.isActive,
    code: p.code ?? '',
    availability: p.availability,
    branchIds: p.branches.map((b) => b.id),
    resellerIds: p.resellers.map((r) => r.id),
  };
}

function toPayload(f: FormState) {
  const cap = f.dataCapGb.trim() ? Math.round(Number(f.dataCapGb) * 1000) : null;
  return {
    name: f.name.trim(),
    serviceType: f.serviceType,
    downloadKbps: mbpsToKbps(f.download),
    uploadKbps: mbpsToKbps(f.upload),
    price: Number(f.price),
    validityDays: Number(f.validityDays),
    sharedUsers: Number(f.sharedUsers),
    ipPoolId: f.ipPoolId || null,
    dataLimitMb: cap,
    fupDownloadKbps: cap ? mbpsToKbps(f.fupDown) : null,
    fupUploadKbps: cap ? mbpsToKbps(f.fupUp) : null,
    burstDownloadKbps: f.burst ? mbpsToKbps(f.burstDown) : null,
    burstUploadKbps: f.burst ? mbpsToKbps(f.burstUp) : null,
    burstThresholdDownloadKbps: f.burst ? mbpsToKbps(f.thresholdDown) : null,
    burstThresholdUploadKbps: f.burst ? mbpsToKbps(f.thresholdUp) : null,
    burstTimeSec: f.burst ? Number(f.burstTime) : null,
    description: f.description.trim() || null,
    isActive: f.isActive,
    code: f.code.trim() || null,
    availability: f.availability,
    branchIds: f.availability === 'SELECTED' ? f.branchIds : [],
    resellerIds: f.availability === 'SELECTED' ? f.resellerIds : [],
  };
}

function PlanForm({ plan, pools, onDone }: { plan: PlanDto | null; pools: IpPoolDto[]; onDone(msg?: string): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState<FormState>(plan ? fromPlan(plan) : EMPTY);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  const payload = toPayload(f);

  const localErrors: string[] = [];
  if (!payload.name) localErrors.push('Enter a plan name');
  if (!Number.isFinite(payload.price) || payload.price < 0 || f.price.trim() === '') localErrors.push('Enter a price');
  if (!Number.isInteger(payload.validityDays) || payload.validityDays < 1) localErrors.push('Validity must be at least 1 day');
  const rateErrors =
    payload.downloadKbps && payload.uploadKbps
      ? validateRateSpec(payload as Parameters<typeof validateRateSpec>[0])
      : ['Enter download and upload speeds'];
  const errors = [...localErrors, ...rateErrors];
  const preview = rateErrors.length ? null : mikrotikRateLimit(payload as Parameters<typeof mikrotikRateLimit>[0]);

  const save = useMutation({
    mutationFn: () =>
      plan ? api.patch<PlanDto & { liveUpdates: number }>(`/plans/${plan.id}`, payload) : api.post<PlanDto>('/plans', payload),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['plans'] });
      const live = (res as { liveUpdates?: number }).liveUpdates;
      onDone(live ? `Saved. Updating the speed for ${live} customers who are online now.` : 'Plan saved');
    },
  });
  const [tried, setTried] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!errors.length) save.mutate();
  }

  const dynamicPools = pools.filter((p) => p.purpose === 'DYNAMIC');
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches') }).data ?? [];
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers') }).data ?? [];
  const toggleIn = (k: 'branchIds' | 'resellerIds', id: string) => set(k, f[k].includes(id) ? f[k].filter((x) => x !== id) : [...f[k], id]);

  return (
    <form onSubmit={submit} className="space-y-5">
      {tried && errors.length > 0 && <Alert>{errors.join('. ')}</Alert>}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Plan name" htmlFor="p-name">
          <Input id="p-name" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="Fiber 50" />
        </Field>
        <Field label="Service" htmlFor="p-type">
          <Select id="p-type" value={f.serviceType} onChange={(e) => set('serviceType', e.target.value as FormState['serviceType'])}>
            <option value="PPPOE">PPPoE</option>
            <option value="HOTSPOT">Hotspot</option>
          </Select>
        </Field>
        <Field label="Price (NPR)" htmlFor="p-price">
          <Input id="p-price" type="number" min="0" step="0.01" value={f.price} onChange={(e) => set('price', e.target.value)} />
        </Field>
        <Field label="Download (Mbps)" htmlFor="p-down">
          <Input id="p-down" type="number" min="0" step="0.1" value={f.download} onChange={(e) => set('download', e.target.value)} />
        </Field>
        <Field label="Upload (Mbps)" htmlFor="p-up">
          <Input id="p-up" type="number" min="0" step="0.1" value={f.upload} onChange={(e) => set('upload', e.target.value)} />
        </Field>
        <Field label="Validity (days)" htmlFor="p-days">
          <Input id="p-days" type="number" min="1" value={f.validityDays} onChange={(e) => set('validityDays', e.target.value)} />
        </Field>
        <Field label="IP pool" htmlFor="p-pool" hint="A /ip pool on your routers. Leave empty to use the router's PPPoE profile.">
          <Select id="p-pool" value={f.ipPoolId} onChange={(e) => set('ipPoolId', e.target.value)}>
            <option value="">Router default</option>
            {dynamicPools.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Devices at once" htmlFor="p-shared" hint="Simultaneous logins allowed">
          <Input id="p-shared" type="number" min="1" max="100" value={f.sharedUsers} onChange={(e) => set('sharedUsers', e.target.value)} />
        </Field>
        <Field label="Data cap per cycle (GB)" htmlFor="p-cap" hint="Leave empty for unlimited">
          <Input id="p-cap" type="number" min="0" step="1" value={f.dataCapGb} onChange={(e) => set('dataCapGb', e.target.value)} />
        </Field>
      </div>

      {f.dataCapGb.trim() && (
        <div className="grid gap-4 rounded-lg border border-slate-200 p-4 sm:grid-cols-3 dark:border-slate-800">
          <p className="text-sm text-slate-600 sm:col-span-3 dark:text-slate-400">After the cap, slow the customer down to (FUP):</p>
          <Field label="FUP download (Mbps)" htmlFor="p-fupd">
            <Input id="p-fupd" type="number" min="0" step="0.1" value={f.fupDown} onChange={(e) => set('fupDown', e.target.value)} />
          </Field>
          <Field label="FUP upload (Mbps)" htmlFor="p-fupu">
            <Input id="p-fupu" type="number" min="0" step="0.1" value={f.fupUp} onChange={(e) => set('fupUp', e.target.value)} />
          </Field>
        </div>
      )}

      <Checkbox id="p-burst" label="Allow bursts (short periods above the normal speed)" checked={f.burst} onChange={(v) => set('burst', v)} />
      {f.burst && (
        <div className="grid gap-4 rounded-lg border border-slate-200 p-4 sm:grid-cols-3 dark:border-slate-800">
          <Field label="Burst download (Mbps)" htmlFor="b-d">
            <Input id="b-d" type="number" step="0.1" value={f.burstDown} onChange={(e) => set('burstDown', e.target.value)} />
          </Field>
          <Field label="Burst upload (Mbps)" htmlFor="b-u">
            <Input id="b-u" type="number" step="0.1" value={f.burstUp} onChange={(e) => set('burstUp', e.target.value)} />
          </Field>
          <Field label="Burst time (seconds)" htmlFor="b-t">
            <Input id="b-t" type="number" min="1" value={f.burstTime} onChange={(e) => set('burstTime', e.target.value)} />
          </Field>
          <Field label="Download threshold (Mbps)" htmlFor="b-td" hint="Burst is allowed while average use is below this">
            <Input id="b-td" type="number" step="0.1" value={f.thresholdDown} onChange={(e) => set('thresholdDown', e.target.value)} />
          </Field>
          <Field label="Upload threshold (Mbps)" htmlFor="b-tu">
            <Input id="b-tu" type="number" step="0.1" value={f.thresholdUp} onChange={(e) => set('thresholdUp', e.target.value)} />
          </Field>
        </div>
      )}

      <div className="grid gap-4 rounded-lg border border-slate-200 p-4 sm:grid-cols-3 dark:border-slate-800">
        <Field label="Short code" htmlFor="p-code" hint="Shown on lists, e.g. F100M">
          <Input id="p-code" className="font-mono" value={f.code} onChange={(e) => set('code', e.target.value.toUpperCase())} />
        </Field>
        <Field label="Who can sell it" htmlFor="p-avail">
          <Select id="p-avail" value={f.availability} onChange={(e) => set('availability', e.target.value as FormState['availability'])}>
            <option value="ALL">Everyone</option>
            <option value="ISP_ONLY">ISP-level staff only</option>
            <option value="SELECTED">ISP staff and the branches/resellers below</option>
          </Select>
        </Field>
        {f.availability === 'SELECTED' && (
          <div className="space-y-2 sm:col-span-3">
            <p className="text-sm font-medium">Branches</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">{branches.length ? branches.map((b) => <Checkbox key={b.id} id={`pb-${b.id}`} label={b.name} checked={f.branchIds.includes(b.id)} onChange={() => toggleIn('branchIds', b.id)} />) : <span className="text-sm text-slate-500">No branches</span>}</div>
            <p className="text-sm font-medium">Resellers</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">{resellers.length ? resellers.map((r) => <Checkbox key={r.id} id={`pr-${r.id}`} label={r.name} checked={f.resellerIds.includes(r.id)} onChange={() => toggleIn('resellerIds', r.id)} />) : <span className="text-sm text-slate-500">No resellers</span>}</div>
          </div>
        )}
      </div>

      <Field label="Description" htmlFor="p-desc">
        <Input id="p-desc" value={f.description} onChange={(e) => set('description', e.target.value)} />
      </Field>
      <Checkbox id="p-active" label="Available for new customers" checked={f.isActive} onChange={(v) => set('isActive', v)} />

      {preview && (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Sent to MikroTik as <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">Mikrotik-Rate-Limit = {preview}</code>
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>
          {plan ? 'Save plan' : 'Create plan'}
        </Button>
        <Button type="button" variant="secondary" onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function PlansPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PlanDto | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const plans = useQuery({ queryKey: ['plans', 'all'], queryFn: () => api.get<PlanDto[]>('/plans', { all: 1 }) });
  const pools = useQuery({ queryKey: ['ip-pools'], queryFn: () => api.get<IpPoolDto[]>('/ip-pools') });
  const remove = useMutation({
    mutationFn: (id: string) => api.request(`/plans/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['plans'] }),
  });
  const writable = can('network.write');
  const [tab, setTab] = useState<'all' | 'ALL' | 'ISP_ONLY' | 'branch' | 'reseller'>('all');
  const [q, setQ] = useState('');
  const [svc, setSvc] = useState('');
  const [moving, setMoving] = useState<string | null>(null);
  const [moveTo, setMoveTo] = useState('');
  const move = useMutation({
    mutationFn: (fromPlanId: string) => api.post<{ moved: number; failed: { id: string; message: string }[] }>('/customers/move-plan', { fromPlanId, toPlanId: moveTo }),
    onSuccess: (r) => {
      setMoving(null);
      setNotice(`Moved ${r.moved} customers.${r.failed.length ? ` ${r.failed.length} could not be moved: ${r.failed[0].message}` : ''}`);
      void qc.invalidateQueries({ queryKey: ['plans'] });
      void qc.invalidateQueries({ queryKey: ['customers'] });
    },
  });
  const all = plans.data ?? [];
  const term = q.trim().toLowerCase();
  const shown = all.filter(
    (p) =>
      (tab === 'all' || (tab === 'branch' ? p.availability === 'SELECTED' && p.branches.length > 0 : tab === 'reseller' ? p.availability === 'SELECTED' && p.resellers.length > 0 : p.availability === tab)) &&
      (!svc || p.serviceType === svc) &&
      (!term || [p.name, p.code ?? '', p.description ?? ''].some((v) => v.toLowerCase().includes(term))),
  );
  const availText = (p: PlanDto) => (p.availability === 'ALL' ? 'Everyone' : p.availability === 'ISP_ONLY' ? 'ISP only' : [...p.branches, ...p.resellers].map((x) => x.name).join(', ') || 'ISP only');

  return (
    <>
      <PageHeader
        title="Plans"
        description="Speeds, prices and data caps. Each plan is a RADIUS group that MikroTik applies at login."
        actions={writable && !editing && <Button onClick={() => { setNotice(null); setEditing('new'); }}>New plan</Button>}
      />
      {notice && (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Pills
          value={tab}
          onChange={setTab}
          options={[
            ['all', `All plans ${all.length}`],
            ['ALL', `For everyone ${all.filter((p) => p.availability === 'ALL').length}`],
            ['ISP_ONLY', `ISP only ${all.filter((p) => p.availability === 'ISP_ONLY').length}`],
            ['branch', `Branch plans ${all.filter((p) => p.availability === 'SELECTED' && p.branches.length).length}`],
            ['reseller', `Reseller plans ${all.filter((p) => p.availability === 'SELECTED' && p.resellers.length).length}`],
          ]}
        />
        <Input aria-label="Search plans" placeholder="Name, code or description" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
        <Select aria-label="Service type" value={svc} onChange={(e) => setSvc(e.target.value)} className="w-32"><option value="">All services</option><option value="PPPOE">PPPoE</option><option value="HOTSPOT">Hotspot</option></Select>
        <Button size="sm" variant="secondary" onClick={() => downloadCsv('plans.csv', [['Code', 'Plan', 'Service', 'Download kbps', 'Upload kbps', 'Price', 'Days', 'Data cap MB', 'Who can sell', 'Customers', 'Active'], ...shown.map((p) => [p.code, p.name, p.serviceType, p.downloadKbps, p.uploadKbps, p.price, p.validityDays, p.dataLimitMb, availText(p), p.customerCount, p.isActive ? 'yes' : 'no'])])}>Export CSV</Button>
      </div>
      {(remove.error || move.error) && <div className="mb-4"><Alert>{errorMessage(remove.error ?? move.error)}</Alert></div>}
      {editing && (
        <Card title={editing === 'new' ? 'New plan' : `Edit ${editing.name}`} className="mb-6">
          <PlanForm
            key={editing === 'new' ? 'new' : editing.id}
            plan={editing === 'new' ? null : editing}
            pools={pools.data ?? []}
            onDone={(msg) => {
              setEditing(null);
              setNotice(msg ?? null);
            }}
          />
        </Card>
      )}
      <Card>
        {plans.isError ? (
          <Alert>{errorMessage(plans.error)}</Alert>
        ) : (
          <Table>
            <THead>
              <Th>Plan</Th>
              <Th>Speed (down / up)</Th>
              <Th>Price</Th>
              <Th>Data cap</Th>
              <Th>Customers</Th>
              <Th />
            </THead>
            <TBody>
              {plans.isLoading && <EmptyRow cols={6}>Loading…</EmptyRow>}
              {plans.data?.length === 0 && <EmptyRow cols={6}>No plans yet. Create one to start adding customers.</EmptyRow>}
              {shown.map((p) => (
                <tr key={p.id} className={p.isActive ? '' : 'opacity-60'}>
                  <Td>
                    <p className="font-medium">
                      {p.name} {!p.isActive && <Badge>Off</Badge>} {p.serviceType === 'HOTSPOT' && <Badge tone="indigo">Hotspot</Badge>}
                    </p>
                    <p className="font-mono text-xs text-slate-500">{p.code && <span className="mr-2 rounded bg-slate-100 px-1 dark:bg-slate-800">{p.code}</span>}{p.rateLimit}</p>
                    <p className="text-xs text-slate-500">Sold by: {availText(p)}</p>
                    {moving === p.id && (
                      <form onSubmit={(e) => { e.preventDefault(); if (moveTo && confirm(`Move all ${p.customerCount} customers on ${p.name} to the chosen plan? Their speed changes now.`)) move.mutate(p.id); }} className="mt-2 flex flex-wrap items-center gap-2">
                        <Select aria-label="Move to plan" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className="w-48">
                          <option value="">Move customers to…</option>
                          {all.filter((x) => x.id !== p.id && x.isActive).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </Select>
                        <Button size="sm" type="submit" disabled={!moveTo} loading={move.isPending}>Move</Button>
                        <Button size="sm" type="button" variant="ghost" onClick={() => setMoving(null)}>Cancel</Button>
                      </form>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {humanSpeed(p.downloadKbps)} / {humanSpeed(p.uploadKbps)}
                    {p.burstDownloadKbps && <p className="text-xs text-slate-500">Burst to {humanSpeed(p.burstDownloadKbps)}</p>}
                  </Td>
                  <Td className="whitespace-nowrap">
                    NPR {Number(p.price).toLocaleString()}
                    <p className="text-xs text-slate-500">{p.validityDays} days</p>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {p.dataLimitMb ? (
                      <>
                        {(p.dataLimitMb / 1000).toLocaleString()} GB
                        <p className="text-xs text-slate-500">then {humanSpeed(p.fupDownloadKbps!)}</p>
                      </>
                    ) : (
                      'Unlimited'
                    )}
                  </Td>
                  <Td>{p.customerCount}</Td>
                  <Td className="space-x-1 whitespace-nowrap text-right">
                    {writable && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => { setNotice(null); setEditing(p); }}>
                          Edit
                        </Button>
                        {p.customerCount > 0 && can('customers.write') && <Button size="sm" variant="ghost" onClick={() => { setMoveTo(''); setMoving(moving === p.id ? null : p.id); }}>Move customers</Button>}
                        {p.customerCount === 0 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => confirm(`Delete plan ${p.name}?`) && remove.mutate(p.id)}
                          >
                            Delete
                          </Button>
                        )}
                      </>
                    )}
                  </Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
