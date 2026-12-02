/**
 * Customer equipment: router/ONT serials and drop wire metres each customer holds, replacements,
 * pickups by staff, receipt in the office, and the recovery list for expired / terminated customers.
 */
import {
  CLOSE_STATUSES,
  EQUIPMENT_ACTIONS,
  EQUIPMENT_KINDS,
  EQUIPMENT_STATUS,
  type EquipmentDto,
  type EquipmentStatus,
  type InventoryItemDto,
  type RecoveryReport,
} from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cable, PackageCheck, Router as RouterIcon, Truck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, formatDate, npr, StatTile, useStaff } from '../../components/ui';
import { useAssignableStaff } from './Jobs';

type Api = ReturnType<typeof useStaff>['api'];

const TONE: Record<EquipmentStatus, 'green' | 'amber' | 'red' | 'slate' | 'indigo'> = {
  WITH_CUSTOMER: 'indigo',
  PICKED_UP: 'amber',
  REPLACED: 'slate',
  COLLECTED: 'green',
  FAULTY: 'green',
  LOST: 'red',
  CHARGED: 'red',
  WIRE_LEFT: 'slate',
  WIRE_REMOVED: 'green',
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const label = (e: EquipmentDto) => (e.kind === 'DROP_WIRE' ? `${e.itemName ?? 'Drop wire'} · ${e.quantity} m` : `${e.itemName ?? EQUIPMENT_KINDS[e.kind]}${e.serial ? ` · ${e.serial}` : ''}`);
const textarea = 'block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900';

function getPosition(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 });
  });
}

/* ---------- New customer form: router SN + drop wire metres ---------- */

export type NewEquipment = { serial: string; itemName: string; metres: string; cableItemId: string };
export const emptyNewEquipment: NewEquipment = { serial: '', itemName: '', metres: '', cableItemId: '' };
export function newEquipmentError(v: NewEquipment): string | null {
  if (v.serial && !/^[A-Za-z0-9:\- ]{4,64}$/.test(v.serial.trim())) return 'Router/ONT serial: 4 to 64 letters and numbers';
  if (v.metres && !(Number(v.metres) > 0 && Number(v.metres) <= 5000)) return 'Drop wire: metres between 1 and 5000';
  return null;
}
export function saveNewEquipment(api: Api, customerId: string, v: NewEquipment) {
  if (!v.serial.trim() && !v.metres) return Promise.resolve(null);
  return api.post<EquipmentDto[]>(`/customers/${customerId}/equipment`, {
    ...(v.serial.trim() ? { serial: v.serial.trim(), itemName: v.itemName.trim() || undefined } : {}),
    ...(v.metres ? { dropWireMetres: Number(v.metres), cableItemId: v.cableItemId || undefined } : {}),
    remark: 'Given at connection',
  });
}

export function NewEquipmentFields({ value, onChange }: { value: NewEquipment; onChange(v: NewEquipment): void }) {
  const { api, can } = useStaff();
  const items = useQuery({ queryKey: ['inventory-items'], queryFn: () => api.get<InventoryItemDto[]>('/inventory/items'), enabled: can('inventory.read') });
  const cables = items.data?.filter((i) => i.category === 'CABLE' && !i.trackSerials) ?? [];
  const set = <K extends keyof NewEquipment>(k: K, v: NewEquipment[K]) => onChange({ ...value, [k]: v });
  if (!can('inventory.write')) return null;
  return (
    <fieldset className="grid gap-4 rounded-lg border border-slate-200 p-4 sm:grid-cols-3 dark:border-slate-800">
      <legend className="px-1 text-sm font-medium">Equipment given to the customer</legend>
      <Field label="Router / ONT serial (SN)" htmlFor="c-sn" hint="From the label. Taken out of stock if it is there.">
        <Input id="c-sn" autoCapitalize="characters" spellCheck={false} value={value.serial} onChange={(e) => set('serial', e.target.value.toUpperCase())} placeholder="HWTC1A2B3C4D" />
      </Field>
      <Field label="Model (if not in stock)" htmlFor="c-model">
        <Input id="c-model" value={value.itemName} onChange={(e) => set('itemName', e.target.value)} placeholder="Huawei EG8145V5" />
      </Field>
      <Field label="Drop wire (metres)" htmlFor="c-wire" hint={cables.length ? 'Taken from the cable stock below' : undefined}>
        <div className="flex gap-2">
          <Input id="c-wire" inputMode="decimal" value={value.metres} onChange={(e) => set('metres', e.target.value.replace(/[^\d.]/g, ''))} placeholder="120" />
          {cables.length > 1 && (
            <Select aria-label="Cable item" value={value.cableItemId} onChange={(e) => set('cableItemId', e.target.value)} className="w-36">
              <option value="">Most in stock</option>
              {cables.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          )}
        </div>
      </Field>
    </fieldset>
  );
}

/* ---------- Customer page: equipment card ---------- */

type Dialog = { kind: 'add' } | { kind: 'replace'; e: EquipmentDto } | { kind: 'close'; e: EquipmentDto } | { kind: 'receive'; e: EquipmentDto } | { kind: 'note'; e: EquipmentDto } | null;

export function CustomerEquipmentCard({ customerId }: { customerId: string }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['equipment', customerId], queryFn: () => api.get<EquipmentDto[]>(`/customers/${customerId}/equipment`) });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [open, setOpen] = useState<string | null>(null);
  const done = (rows: EquipmentDto[]) => {
    qc.setQueryData(['equipment', customerId], rows);
    void qc.invalidateQueries({ queryKey: ['equipment-recovery'] });
    setDialog(null);
  };
  const write = can('inventory.write');
  const receiver = can('equipment.receive');
  const rows = list.data ?? [];
  const current = rows.filter((e) => e.status === 'WITH_CUSTOMER' || e.status === 'PICKED_UP');
  const past = rows.filter((e) => !current.includes(e));

  const row = (e: EquipmentDto) => (
    <li key={e.id} className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <button type="button" className="text-left" onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}>
          <p className="flex items-center gap-2 font-medium">
            {e.kind === 'DROP_WIRE' ? <Cable size={15} aria-hidden /> : <RouterIcon size={15} aria-hidden />}
            <span className={e.serial ? 'font-mono' : ''}>{label(e)}</span>
          </p>
          <p className="text-xs text-slate-500">
            Given {formatDate(e.issuedAt)}{e.issuedBy ? ` by ${e.issuedBy}` : ''}{e.outsideStock ? ' · not from stock' : ''}{e.valueNpr ? ` · ${npr(e.valueNpr)}` : ''} · {open === e.id ? 'hide history' : `history (${e.events.length})`}
          </p>
          {e.remark && <p className="text-xs text-slate-600 dark:text-slate-300">“{e.remark}”</p>}
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={TONE[e.status]}>{EQUIPMENT_STATUS[e.status]}</Badge>
          {e.status === 'WITH_CUSTOMER' && write && e.kind !== 'DROP_WIRE' && <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'replace', e })}>Replace</Button>}
          {e.status === 'WITH_CUSTOMER' && write && <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'close', e })}>{e.kind === 'DROP_WIRE' ? 'Wire…' : 'Picked up / lost…'}</Button>}
          {(e.status === 'PICKED_UP' || e.status === 'WITH_CUSTOMER') && receiver && e.kind !== 'DROP_WIRE' && <Button size="sm" onClick={() => setDialog({ kind: 'receive', e })}>Receive in office</Button>}
          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'note', e })}>Note</Button>
        </div>
      </div>
      {open === e.id && (
        <ol className="mt-2 space-y-1.5 border-l-2 border-slate-200 pl-3 text-sm dark:border-slate-700">
          {e.events.map((ev) => (
            <li key={ev.id}>
              <span className="font-medium">{EQUIPMENT_ACTIONS[ev.action]}</span>
              <span className="text-slate-500"> · {when(ev.at)}{ev.staff ? ` · ${ev.staff}` : ''}</span>
              {ev.lat !== null && ev.lng !== null && (
                <a className="ml-1 text-xs text-indigo-600 hover:underline" href={`https://www.google.com/maps?q=${ev.lat},${ev.lng}`} target="_blank" rel="noreferrer">GPS</a>
              )}
              {ev.remark && <p className="text-slate-600 dark:text-slate-300">{ev.remark}</p>}
            </li>
          ))}
        </ol>
      )}
    </li>
  );

  return (
    <Card title="Equipment (router, ONT, drop wire)" actions={write && <Button size="sm" onClick={() => setDialog({ kind: 'add' })}>Add equipment</Button>} className="mt-4">
      <div className="px-5 py-3">
        {list.error && <Alert>{errorMessage(list.error)}</Alert>}
        {list.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
        {list.data && rows.length === 0 && <p className="text-sm text-slate-500">Nothing recorded yet. Add the router serial and drop wire length given to this customer.</p>}
        {current.length > 0 && <ul className="divide-y divide-slate-100 dark:divide-slate-800">{current.map(row)}</ul>}
        {past.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-sm text-slate-500">Earlier equipment ({past.length})</summary>
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">{past.map(row)}</ul>
          </details>
        )}
        {dialog && <EquipmentDialog customerId={customerId} dialog={dialog} onClose={() => setDialog(null)} onDone={done} />}
      </div>
    </Card>
  );
}

function EquipmentDialog({ customerId, dialog, onClose, onDone }: { customerId: string; dialog: NonNullable<Dialog>; onClose(): void; onDone(rows: EquipmentDto[]): void }) {
  const { api, can } = useStaff();
  const [add, setAdd] = useState<NewEquipment>(emptyNewEquipment);
  const [serial, setSerial] = useState('');
  const [model, setModel] = useState('');
  const [cond, setCond] = useState<'FAULTY' | 'GOOD' | 'LEFT'>('FAULTY');
  const e = 'e' in dialog ? dialog.e : null;
  const wire = e?.kind === 'DROP_WIRE';
  const options = e ? CLOSE_STATUSES[wire ? 'wire' : 'device'].filter((s) => s !== 'CHARGED' || can('billing.write')) : [];
  const [status, setStatus] = useState<EquipmentStatus>(options[0] ?? 'PICKED_UP');
  const [amount, setAmount] = useState(e?.valueNpr ? String(e.valueNpr) : '');
  const [remark, setRemark] = useState('');
  const save = useMutation({
    mutationFn: async (): Promise<EquipmentDto[]> => {
      switch (dialog.kind) {
        case 'add': {
          const r = await saveNewEquipment(api, customerId, { ...add, serial: add.serial });
          return r ?? [];
        }
        case 'replace':
          return api.post(`/equipment/${dialog.e.id}/replace`, { newSerial: serial.trim(), oldCondition: cond, remark: remark.trim(), itemName: model.trim() || undefined });
        case 'close': {
          const p = await getPosition();
          return api.post(`/equipment/${dialog.e.id}/close`, { status, remark: remark.trim() || undefined, ...(status === 'CHARGED' && amount ? { amount: Number(amount) } : {}), ...(status === 'PICKED_UP' && cond !== 'LEFT' ? { condition: cond } : {}), ...(p ?? {}) });
        }
        case 'receive':
          return api.post(`/equipment/${dialog.e.id}/receive`, { condition: cond === 'FAULTY' ? 'FAULTY' : 'GOOD', remark: remark.trim() || undefined });
        case 'note':
          return api.post(`/equipment/${dialog.e.id}/note`, { remark: remark.trim() });
      }
    },
    onSuccess: onDone,
  });
  const needRemark = dialog.kind === 'replace' || dialog.kind === 'note' || (dialog.kind === 'close' && status !== 'WIRE_REMOVED');
  const err =
    dialog.kind === 'add' ? newEquipmentError(add) ?? (!add.serial.trim() && !add.metres ? 'Enter a serial or drop wire metres' : null)
    : dialog.kind === 'replace' && serial.trim().length < 4 ? 'Enter the new unit’s serial'
    : needRemark && remark.trim().length < 3 ? 'Write a remark'
    : null;
  const title = { add: 'Add equipment', replace: `Replace ${e ? label(e) : ''}`, close: `Update ${e ? label(e) : ''}`, receive: `Receive ${e ? label(e) : ''} in office`, note: `Note on ${e ? label(e) : ''}` }[dialog.kind];

  return (
    <div className="mt-3 space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/40 p-4 dark:border-indigo-900 dark:bg-indigo-950/30">
      <p className="font-medium">{title}</p>
      {dialog.kind === 'add' && <NewEquipmentFields value={add} onChange={setAdd} />}
      {dialog.kind === 'replace' && (
        <>
          <p className="text-sm text-slate-600 dark:text-slate-300">The new unit is given to the customer. If you take the old one back, it stays on your name as “picked up” until the office receives it.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="New serial (SN)" htmlFor="eq-new"><Input id="eq-new" value={serial} onChange={(ev) => setSerial(ev.target.value.toUpperCase())} /></Field>
            <Field label="Model (if not in stock)" htmlFor="eq-model"><Input id="eq-model" value={model} onChange={(ev) => setModel(ev.target.value)} /></Field>
            <Field label="Old unit" htmlFor="eq-old">
              <Select id="eq-old" value={cond} onChange={(ev) => setCond(ev.target.value as typeof cond)}>
                <option value="FAULTY">Taken back: damaged / faulty</option>
                <option value="GOOD">Taken back: working</option>
                <option value="LEFT">Left with the customer</option>
              </Select>
            </Field>
          </div>
        </>
      )}
      {dialog.kind === 'close' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="What happened" htmlFor="eq-st">
            <Select id="eq-st" value={status} onChange={(ev) => setStatus(ev.target.value as EquipmentStatus)}>
              {options.map((s) => <option key={s} value={s}>{s === 'PICKED_UP' ? 'Picked up by me (hand in at office)' : EQUIPMENT_STATUS[s]}</option>)}
            </Select>
          </Field>
          {status === 'PICKED_UP' && (
            <Field label="How it looks" htmlFor="eq-look">
              <Select id="eq-look" value={cond} onChange={(ev) => setCond(ev.target.value as typeof cond)}>
                <option value="GOOD">Working</option>
                <option value="FAULTY">Damaged / faulty</option>
                <option value="LEFT">Not checked</option>
              </Select>
            </Field>
          )}
          {status === 'CHARGED' && (
            <Field label="Charge (NPR)" htmlFor="eq-amt" hint="Creates an invoice on the customer"><Input id="eq-amt" inputMode="decimal" value={amount} onChange={(ev) => setAmount(ev.target.value)} /></Field>
          )}
        </div>
      )}
      {dialog.kind === 'receive' && e && (
        <>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {e.status === 'PICKED_UP'
              ? `Picked up by ${e.events.filter((x) => x.action === 'PICKED_UP').at(-1)?.staff ?? 'staff'} on ${formatDate(e.events.filter((x) => x.action === 'PICKED_UP').at(-1)?.at ?? null)}. Receiving puts it back into stock.`
              : 'The customer brought it to the office. Receiving puts it back into stock.'}
          </p>
          <Field label="Condition" htmlFor="eq-cond">
            <Select id="eq-cond" value={cond === 'FAULTY' ? 'FAULTY' : 'GOOD'} onChange={(ev) => setCond(ev.target.value as typeof cond)}>
              <option value="GOOD">Working: back to stock</option>
              <option value="FAULTY">Faulty: to faulty stock</option>
            </Select>
          </Field>
        </>
      )}
      {dialog.kind !== 'add' && (
        <Field label={needRemark ? 'Remark' : 'Remark (optional)'} htmlFor="eq-rem">
          <textarea id="eq-rem" rows={2} className={textarea} value={remark} onChange={(ev) => setRemark(ev.target.value)} placeholder={dialog.kind === 'replace' ? 'Power board burnt after storm, customer active' : dialog.kind === 'close' ? 'Collected from customer at home / not found / customer refused' : ''} />
        </Field>
      )}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button size="sm" loading={save.isPending} disabled={!!err} onClick={() => save.mutate()}>Save</Button>
        <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
        {err && <span className="self-center text-xs text-slate-500">{err}</span>}
      </div>
    </div>
  );
}

/* ---------- Recovery page ---------- */

export function EquipmentRecoveryPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [days, setDays] = useState(30);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [assignee, setAssignee] = useState('');
  const [date, setDate] = useState('');
  const [receiving, setReceiving] = useState<EquipmentDto | null>(null);
  const report = useQuery({ queryKey: ['equipment-recovery', days, q], queryFn: () => api.get<RecoveryReport>('/equipment/recovery', { days, ...(q ? { q } : {}) }) });
  const staff = useAssignableStaff();
  const jobs = useMutation({
    mutationFn: () => api.post<{ created: number }>('/equipment/pickups', { customerIds: [...picked], assignedToId: assignee || undefined, scheduledFor: date || undefined }),
    onSuccess: () => { setPicked(new Set()); void qc.invalidateQueries({ queryKey: ['equipment-recovery'] }); },
  });
  const r = report.data;
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <>
      <PageHeader title="Equipment recovery" description="Routers, ONTs and drop wire still with customers who have left or stopped paying, and items staff have picked up that the office has not received yet." />
      {report.error && <Alert>{errorMessage(report.error)}</Alert>}
      {r && (
        <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <StatTile label="Customers to visit" value={r.summary.customers} />
          <StatTile label="Routers / ONTs out" value={r.summary.devices} tone={r.summary.devices ? 'warn' : undefined} />
          <StatTile label="Drop wire out" value={`${r.summary.wireMetres} m`} />
          <StatTile label="Value out" value={npr(r.summary.valueNpr)} />
          <StatTile label="Awaiting office" value={r.summary.awaitingReceipt} tone={r.summary.awaitingReceipt ? 'warn' : undefined} hint="Picked up, not received" />
          <StatTile label="This month" value={`${r.summary.recoveredThisMonth} back`} hint={`${r.summary.lostOrChargedThisMonth} lost / charged`} />
        </div>
      )}

      {r && r.awaiting.length > 0 && (
        <Card title={<span className="inline-flex items-center gap-2"><PackageCheck size={16} aria-hidden /> Picked up, waiting to be received in the office</span>} className="mb-4">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500"><tr><th className="px-5 py-2">Item</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Picked up by</th><th className="px-3 py-2">When</th><th className="px-3 py-2">Remark</th><th /></tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.awaiting.map((a) => (
                  <tr key={a.item.id}>
                    <td className="px-5 py-2 font-mono">{label(a.item)}</td>
                    <td className="px-3 py-2"><Link className="text-indigo-600 hover:underline dark:text-indigo-400" to={`/customers/${a.customer.id}?tab=devices`}>{a.customer.name}</Link> <span className="text-xs text-slate-500">{a.customer.username}</span></td>
                    <td className="px-3 py-2">{a.pickedUpBy ?? '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{when(a.pickedUpAt)}</td>
                    <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{a.remark ?? ''}</td>
                    <td className="px-3 py-2 text-right">{can('equipment.receive') ? <Button size="sm" onClick={() => setReceiving(a.item)}>Receive</Button> : <span className="text-xs text-slate-500">Admin receives</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {receiving && (
            <div className="px-5 pb-4">
              <EquipmentDialog customerId={receiving.customerId} dialog={{ kind: 'receive', e: receiving }} onClose={() => setReceiving(null)} onDone={() => { setReceiving(null); void qc.invalidateQueries({ queryKey: ['equipment-recovery'] }); }} />
            </div>
          )}
        </Card>
      )}

      <Card
        title="Still with the customer"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, username, serial" className="w-48" />
            <Select aria-label="Ended at least" value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-44">
              {[0, 7, 15, 30, 60, 90, 180].map((d) => <option key={d} value={d}>{d === 0 ? 'Expired any time' : `Expired ${d}+ days`}</option>)}
            </Select>
          </div>
        }
      >
        {can('jobs.assign') && picked.size > 0 && (
          <div className="flex flex-wrap items-end gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950">
            <span className="self-center text-sm font-medium">{picked.size} selected</span>
            <Select aria-label="Technician" value={assignee} onChange={(e) => setAssignee(e.target.value)} className="w-48">
              <option value="">Not assigned yet</option>
              {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.openJobs} open)</option>)}
            </Select>
            <Input aria-label="Visit date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
            <Button size="sm" loading={jobs.isPending} onClick={() => jobs.mutate()}><Truck size={14} aria-hidden /> Create pickup jobs</Button>
            {jobs.error && <Alert>{errorMessage(jobs.error)}</Alert>}
          </div>
        )}
        {jobs.isSuccess && <p className="px-5 pt-3 text-sm text-green-700">Pickup jobs created. They show in Jobs and in the technician’s field app.</p>}
        {r && r.rows.length === 0 && <p className="px-5 py-6 text-sm text-slate-500">No equipment is out with expired or terminated customers.</p>}
        {r && r.rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr><th className="w-8 px-5 py-2" /><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Items</th><th className="px-3 py-2 text-right">Value</th><th className="px-3 py-2">Pickup job</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.rows.map((row) => (
                  <tr key={row.customer.id} className="align-top">
                    <td className="px-5 py-2">{can('jobs.assign') && !row.openJob && <input type="checkbox" aria-label={`Select ${row.customer.name}`} checked={picked.has(row.customer.id)} onChange={() => toggle(row.customer.id)} />}</td>
                    <td className="px-3 py-2">
                      <Link className="font-medium text-indigo-600 hover:underline dark:text-indigo-400" to={`/customers/${row.customer.id}?tab=devices`}>{row.customer.name}</Link>
                      <p className="text-xs text-slate-500">{row.customer.username}{row.customer.phone ? ` · ${row.customer.phone}` : ''}</p>
                      {row.customer.address && <p className="text-xs text-slate-500">{row.customer.address}</p>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <Badge tone={row.customer.status === 'TERMINATED' ? 'red' : 'amber'}>{row.customer.status.toLowerCase()}</Badge>
                      {row.daysSinceEnd !== null && <p className="text-xs text-slate-500">{row.daysSinceEnd} days ago</p>}
                    </td>
                    <td className="px-3 py-2">{row.items.map((i) => <p key={i.id} className={i.serial ? 'font-mono text-xs' : 'text-xs'}>{label(i)}</p>)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.valueNpr ? npr(row.valueNpr) : '—'}</td>
                    <td className="px-3 py-2">{row.openJob ? <Link className="text-indigo-600 hover:underline dark:text-indigo-400" to={`/tickets/${row.openJob.id}`}>{row.openJob.number}</Link> : <span className="text-xs text-slate-500">none</span>}{row.openJob?.assignedTo && <p className="text-xs text-slate-500">{row.openJob.assignedTo} · {row.openJob.workStatus.toLowerCase()}</p>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

/* ---------- Field app: items on a pickup job ---------- */

export function FieldEquipment({ ticketId }: { ticketId: string }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['ticket-equipment', ticketId], queryFn: () => api.get<EquipmentDto[]>(`/tickets/${ticketId}/equipment`) });
  const [remark, setRemark] = useState('');
  const act = useMutation({
    mutationFn: async ({ id, status, condition }: { id: string; status: EquipmentStatus; condition?: 'GOOD' | 'FAULTY' }) => {
      const p = await getPosition();
      return api.post<EquipmentDto[]>(`/equipment/${id}/close`, { status, remark: remark.trim() || undefined, ...(condition ? { condition } : {}), ...(p ?? {}) });
    },
    onSuccess: () => { setRemark(''); void qc.invalidateQueries({ queryKey: ['ticket-equipment', ticketId] }); },
  });
  if (!list.data?.length) return null;
  const btn = 'rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50';
  const ok = remark.trim().length >= 3;
  return (
    <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
      <p className="font-medium">Equipment to collect</p>
      <textarea value={remark} onChange={(e) => setRemark(e.target.value)} rows={2} placeholder="Remark (needed): e.g. collected from customer’s son, adapter missing" className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-950" />
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {list.data.map((e) => (
          <li key={e.id} className="py-2">
            <div className="flex items-center justify-between gap-2">
              <span className={e.serial ? 'font-mono text-sm' : 'text-sm'}>{label(e)}</span>
              <Badge tone={TONE[e.status]}>{EQUIPMENT_STATUS[e.status]}</Badge>
            </div>
            {e.status === 'WITH_CUSTOMER' && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {e.kind === 'DROP_WIRE' ? (
                  <>
                    <button type="button" disabled={act.isPending} className={`${btn} bg-green-100 text-green-800`} onClick={() => act.mutate({ id: e.id, status: 'WIRE_REMOVED' })}>Wire removed</button>
                    <button type="button" disabled={!ok || act.isPending} className={`${btn} bg-slate-100 text-slate-700`} onClick={() => act.mutate({ id: e.id, status: 'WIRE_LEFT' })}>Left on pole</button>
                  </>
                ) : (
                  <>
                    <button type="button" disabled={!ok || act.isPending} className={`${btn} bg-green-100 text-green-800`} onClick={() => act.mutate({ id: e.id, status: 'PICKED_UP', condition: 'GOOD' })}>Picked up (working)</button>
                    <button type="button" disabled={!ok || act.isPending} className={`${btn} bg-amber-100 text-amber-800`} onClick={() => act.mutate({ id: e.id, status: 'PICKED_UP', condition: 'FAULTY' })}>Picked up (damaged)</button>
                    <button type="button" disabled={!ok || act.isPending} className={`${btn} bg-red-100 text-red-800`} onClick={() => act.mutate({ id: e.id, status: 'LOST' })}>Not found</button>
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-slate-500">Saved with your name and GPS. Hand routers in at the office; they go back to stock once received there.</p>
      {act.error && <Alert>{errorMessage(act.error)}</Alert>}
    </section>
  );
}
