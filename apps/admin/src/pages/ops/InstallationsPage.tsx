import { INSTALL_STATUS_LABELS, INSTALL_STEPS, type CustomerDetail, type InstallationDto, type InventoryItemDto, type InstallStatus, type Paginated, type PlanDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, EmptyRow, Pagination, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';
import { CustomerForm } from '../CustomerForm';
import { useStaffList } from './TicketsPage';

const TONE: Record<InstallStatus, 'slate' | 'indigo' | 'amber' | 'green' | 'red'> = { REQUESTED: 'slate', SURVEYED: 'indigo', SCHEDULED: 'amber', INSTALLED: 'indigo', ACTIVATED: 'green', CANCELLED: 'red' };
const localInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');

function NewJob({ onDone }: { onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const plans = useQuery({ queryKey: ['plans', 'active'], queryFn: () => api.get<PlanDto[]>('/plans') });
  const [f, setF] = useState({ name: '', phone: '', address: '', location: '', planId: '', notes: '' });
  const save = useMutation({ mutationFn: () => api.post('/installations', { ...f, planId: f.planId || null, location: f.location || null, notes: f.notes || null }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['installs'] }); onDone(); } });
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="i-name"><Input id="i-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Mobile" htmlFor="i-phone"><Input id="i-phone" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="98XXXXXXXX" /></Field>
        <Field label="Plan wanted" htmlFor="i-plan">
          <Select id="i-plan" value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })}>
            <option value="">Not decided</option>
            {plans.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2"><Field label="Address" htmlFor="i-addr"><Input id="i-addr" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field></div>
        <Field label="Map link or landmark" htmlFor="i-loc"><Input id="i-loc" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
      </div>
      <Field label="Notes" htmlFor="i-notes"><Input id="i-notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <div className="flex gap-2"><Button type="submit" loading={save.isPending}>Add request</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

function Job({ job }: { job: InstallationDto }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const staff = useStaffList();
  const items = useQuery({ queryKey: ['inventory-items'], queryFn: () => api.get<InventoryItemDto[]>('/inventory/items'), enabled: can('inventory.read') });
  const [when, setWhen] = useState(localInput(job.scheduledAt));
  const [mat, setMat] = useState({ itemId: '', serial: '', quantity: '' });
  const [activating, setActivating] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['installs'] });
  const update = useMutation({ mutationFn: (b: object) => api.patch(`/installations/${job.id}`, b), onSuccess: refresh });
  const issue = useMutation({ mutationFn: () => api.post(`/installations/${job.id}/materials`, { itemId: mat.itemId, serial: mat.serial || null, quantity: mat.quantity ? Number(mat.quantity) : undefined }), onSuccess: () => { setMat({ itemId: mat.itemId, serial: '', quantity: '' }); refresh(); } });
  const activate = useMutation({ mutationFn: (customerId: string) => api.post(`/installations/${job.id}/activate`, { customerId }), onSuccess: () => { setActivating(false); refresh(); } });
  const item = items.data?.find((i) => i.id === mat.itemId);
  const open = job.status !== 'ACTIVATED' && job.status !== 'CANCELLED';
  const next = INSTALL_STEPS[INSTALL_STEPS.indexOf(job.status) + 1];

  return (
    <div className="space-y-4 text-sm">
      {(update.error || issue.error || activate.error) && <Alert>{errorMessage(update.error ?? issue.error ?? activate.error)}</Alert>}
      <ol className="flex flex-wrap gap-2 text-xs">
        {INSTALL_STEPS.map((s, i) => (
          <li key={s} className={`rounded-full px-2.5 py-1 ${INSTALL_STEPS.indexOf(job.status) >= i ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}>{INSTALL_STATUS_LABELS[s]}</li>
        ))}
      </ol>
      {open && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Visit date and time" htmlFor={`w-${job.id}`}><Input id={`w-${job.id}`} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
          {staff && (
            <Field label="Technician" htmlFor={`a-${job.id}`}>
              <Select id={`a-${job.id}`} value={job.assignedToId ?? ''} onChange={(e) => update.mutate({ assignedToId: e.target.value || null })}>
                <option value="">Nobody</option>
                {staff.filter((s) => s.isActive && s.role !== 'RESELLER').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
          )}
          <Button size="sm" variant="secondary" disabled={!when} onClick={() => update.mutate({ scheduledAt: new Date(when).toISOString(), ...(job.status === 'REQUESTED' || job.status === 'SURVEYED' ? { status: 'SCHEDULED' } : {}) })}>Save date</Button>
          {next && next !== 'ACTIVATED' && next !== 'SCHEDULED' && <Button size="sm" onClick={() => update.mutate({ status: next })}>Mark {INSTALL_STATUS_LABELS[next].toLowerCase()}</Button>}
          {(job.status === 'INSTALLED' || job.status === 'SCHEDULED') && can('customers.write') && <Button size="sm" onClick={() => setActivating(!activating)}>Create customer account</Button>}
          <Button size="sm" variant="ghost" onClick={() => { const reason = prompt('Why is this job cancelled?'); if (reason) update.mutate({ status: 'CANCELLED', cancelReason: reason }); }}>Cancel job</Button>
        </div>
      )}
      {activating && (
        <Card title={`New customer for ${job.number}`}>
          <CustomerForm
            customer={{ fullName: job.name, phone: job.phone, address: job.address, planId: job.planId } as unknown as CustomerDetail}
            createMode
            onDone={(saved) => { if (saved) activate.mutate(saved.id); else setActivating(false); }}
          />
        </Card>
      )}
      <div>
        <p className="mb-1 font-medium">Materials used</p>
        <ul className="text-xs text-slate-600 dark:text-slate-400">
          {job.materials.length === 0 && <li>None recorded</li>}
          {job.materials.map((m, i) => <li key={i}>{m.itemName} {m.serial ? <span className="font-mono">{m.serial}</span> : `× ${m.quantity} ${m.unit}`}</li>)}
        </ul>
        {open && can('inventory.write') && items.data && (
          <form onSubmit={(e) => { e.preventDefault(); if (mat.itemId) issue.mutate(); }} className="mt-2 flex flex-wrap items-end gap-2">
            <Select aria-label="Item" value={mat.itemId} onChange={(e) => setMat({ ...mat, itemId: e.target.value })} className="w-56">
              <option value="">Add material…</option>
              {items.data.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.inStock} {i.unit})</option>)}
            </Select>
            {item?.trackSerials ? <Input aria-label="Serial" className="w-48 font-mono" value={mat.serial} onChange={(e) => setMat({ ...mat, serial: e.target.value })} placeholder="Serial number" /> : item && <Input aria-label="Quantity" type="number" min="0.01" step="0.01" className="w-28" value={mat.quantity} onChange={(e) => setMat({ ...mat, quantity: e.target.value })} placeholder={item.unit} />}
            <Button size="sm" variant="secondary" type="submit" disabled={!mat.itemId} loading={issue.isPending}>Issue</Button>
          </form>
        )}
      </div>
      {job.customerId && <p>Customer: <Link className="text-indigo-600 hover:underline dark:text-indigo-400" to={`/customers/${job.customerId}`}>open account</Link></p>}
      {job.cancelReason && <p className="text-red-600">Cancelled: {job.cancelReason}</p>}
    </div>
  );
}

export function InstallationsPage() {
  const { api, can } = useStaff();
  const [status, setStatus] = useState('ACTIVE');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['installs', status, q, page], queryFn: () => api.get<Paginated<InstallationDto>>('/installations', { status, q, page }), placeholderData: keepPreviousData });

  return (
    <>
      <PageHeader title="New connections" description="Requests through survey, installation and activation" actions={can('tickets.write') && !adding && <Button onClick={() => setAdding(true)}>New request</Button>} />
      {adding && <Card title="New connection request" className="mb-6"><NewJob onDone={() => setAdding(false)} /></Card>}
      <Card
        title={list.data ? `${list.data.total} ${list.data.total === 1 ? "job" : "jobs"}` : 'Jobs'}
        actions={
          <div className="flex gap-2">
            <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-40">
              <option value="ACTIVE">In progress</option>
              {Object.entries(INSTALL_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              <option value="">All</option>
            </Select>
            <Input aria-label="Search" placeholder="Name, phone, address" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-48" />
          </div>
        }
      >
        <Table>
          <THead><Th>Job</Th><Th>Address</Th><Th>Status</Th><Th>Visit</Th><Th /></THead>
          <TBody>
            {list.data?.items.length === 0 && <EmptyRow cols={5}>No jobs here.</EmptyRow>}
            {list.data?.items.map((j) => [
              <tr key={j.id}>
                <Td><p className="font-medium">{j.name}</p><p className="text-xs text-slate-500"><span className="font-mono">{j.number}</span> · {j.phone}{j.planName && ` · ${j.planName}`}</p></Td>
                <Td className="max-w-xs text-xs">{j.address}</Td>
                <Td><Badge tone={TONE[j.status]}>{INSTALL_STATUS_LABELS[j.status]}</Badge></Td>
                <Td className="whitespace-nowrap text-xs">{j.scheduledAt ? new Date(j.scheduledAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}<p className="text-slate-500">{j.assignedToName ?? ''}</p></Td>
                <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setOpen(open === j.id ? null : j.id)}>{open === j.id ? 'Close' : 'Open'}</Button></Td>
              </tr>,
              open === j.id && <tr key={`${j.id}-x`}><td colSpan={5} className="bg-slate-50 px-5 py-4 dark:bg-slate-950"><Job job={j} /></td></tr>,
            ])}
          </TBody>
        </Table>
        {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
