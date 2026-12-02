import { INVENTORY_CATEGORIES, type InventoryCategory, type InventoryItemDto, type Paginated, type SerialDto, type StockMovementDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, Checkbox, EmptyRow, Pagination, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

const CATEGORY_LABEL: Record<InventoryCategory, string> = { ONT: 'ONT', ROUTER: 'Router', CABLE: 'Cable', SPLITTER: 'Splitter', CONNECTOR: 'Connector', OTHER: 'Other' };
const SERIAL_TONE = { IN_STOCK: 'green', ASSIGNED: 'indigo', FAULTY: 'red', RETIRED: 'slate' } as const;
const REASON_LABEL: Record<string, string> = { RECEIVE: 'Received', ISSUE: 'Issued', RETURN: 'Returned', FAULTY: 'Returned faulty', ADJUST: 'Adjusted' };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const num = (s: string) => String(Number(s));

function ItemForm({ item, onDone }: { item: InventoryItemDto | null; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({
    sku: item?.sku ?? '',
    name: item?.name ?? '',
    category: (item?.category ?? 'ONT') as InventoryCategory,
    unit: item?.unit ?? 'pcs',
    trackSerials: item?.trackSerials ?? true,
    reorderLevel: item ? num(item.reorderLevel) : '5',
    unitCost: item?.unitCost ?? '',
  });
  const save = useMutation({
    mutationFn: () => {
      const common = { name: f.name.trim(), reorderLevel: Number(f.reorderLevel || 0), unitCost: f.unitCost === '' ? null : Number(f.unitCost) };
      return item ? api.patch(`/inventory/items/${item.id}`, common) : api.post('/inventory/items', { ...common, sku: f.sku.trim(), category: f.category, unit: f.unit.trim(), trackSerials: f.trackSerials });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['inventory-items'] }); onDone(); },
  });
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="SKU" htmlFor="it-sku"><Input id="it-sku" disabled={!!item} value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} placeholder="ONT-HG8145V5" /></Field>
        <div className="sm:col-span-2"><Field label="Name" htmlFor="it-name"><Input id="it-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Huawei HG8145V5 ONT" /></Field></div>
        <Field label="Category" htmlFor="it-cat">
          <Select id="it-cat" disabled={!!item} value={f.category} onChange={(e) => { const c = e.target.value as InventoryCategory; setF({ ...f, category: c, trackSerials: c === 'ONT' || c === 'ROUTER', unit: c === 'CABLE' ? 'm' : 'pcs' }); }}>
            {INVENTORY_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </Select>
        </Field>
        <Field label="Unit" htmlFor="it-unit"><Input id="it-unit" disabled={!!item} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
        <Field label="Warn when stock is at or below" htmlFor="it-re"><Input id="it-re" type="number" min="0" value={f.reorderLevel} onChange={(e) => setF({ ...f, reorderLevel: e.target.value })} /></Field>
        <Field label="Unit cost (NPR)" htmlFor="it-cost"><Input id="it-cost" type="number" min="0" step="0.01" value={f.unitCost} onChange={(e) => setF({ ...f, unitCost: e.target.value })} placeholder="Optional" /></Field>
      </div>
      {!item && <Checkbox id="it-ser" label="Track each unit by serial number (ONTs and routers)" checked={f.trackSerials} onChange={(v) => setF({ ...f, trackSerials: v })} />}
      <div className="flex gap-2"><Button type="submit" loading={save.isPending}>{item ? 'Save' : 'Add item'}</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

type StockAction = 'receive' | 'issue' | 'return' | 'adjust';

function StockForm({ item, action, onDone }: { item: InventoryItemDto; action: StockAction; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [serials, setSerials] = useState('');
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [customerCode, setCustomerCode] = useState('');
  const [faulty, setFaulty] = useState(false);
  const list = serials.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const run = useMutation({
    mutationFn: async () => {
      if (action === 'receive') return api.post('/inventory/receive', { itemId: item.id, ...(item.trackSerials ? { serials: list } : { quantity: Number(quantity) }), note: note || null });
      if (action === 'adjust') return api.post(`/inventory/items/${item.id}/adjust`, { change: Number(quantity), note });
      if (action === 'return') return Promise.all(list.map((serial) => api.post('/inventory/return', { serial, faulty, note: note || null })));
      let customerId: string | null = null;
      if (customerCode.trim()) {
        const found = await api.get<Paginated<{ id: string; code: string }>>('/customers', { q: customerCode.trim(), pageSize: 2 });
        const exact = found.items.find((c) => c.code.toLowerCase() === customerCode.trim().toLowerCase()) ?? (found.items.length === 1 ? found.items[0] : undefined);
        if (!exact) throw new Error('No single customer matches that account number');
        customerId = exact.id;
      }
      if (item.trackSerials) return Promise.all(list.map((serial) => api.post('/inventory/issue', { itemId: item.id, serial, customerId, note: note || null })));
      return api.post('/inventory/issue', { itemId: item.id, quantity: Number(quantity), customerId, note: note || null });
    },
    onSuccess: () => {
      for (const k of ['inventory-items', 'inventory-serials', 'inventory-moves']) void qc.invalidateQueries({ queryKey: [k] });
      onDone();
    },
  });
  const usesSerials = item.trackSerials && action !== 'adjust';
  const ready = usesSerials ? list.length > 0 : Number(quantity) !== 0 && quantity !== '' && (action !== 'adjust' || note.trim().length >= 3);
  const title = { receive: 'Receive stock', issue: 'Issue to a customer', return: 'Take back a unit', adjust: 'Correct the count' }[action];

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) run.mutate(); }} className="space-y-3 rounded-lg border border-slate-200 p-4 text-sm dark:border-slate-800">
      <p className="font-medium">{title}: {item.name}</p>
      {run.error && <Alert>{errorMessage(run.error)}</Alert>}
      {usesSerials ? (
        <Field label={list.length ? `Serial numbers (${list.length})` : 'Serial numbers'} htmlFor="sf-ser" hint="One per line, or scan them in one after another">
          <textarea id="sf-ser" rows={action === 'receive' ? 5 : 2} value={serials} onChange={(e) => setSerials(e.target.value)} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-600 dark:bg-slate-900" />
        </Field>
      ) : (
        <Field label={action === 'adjust' ? `Change in ${item.unit} (negative to remove)` : `Quantity (${item.unit})`} htmlFor="sf-q">
          <Input id="sf-q" type="number" step="0.01" min={action === 'adjust' ? undefined : '0.01'} value={quantity} onChange={(e) => setQuantity(e.target.value)} className="w-40" />
        </Field>
      )}
      {action === 'issue' && <Field label="Customer account number" htmlFor="sf-c" hint="Optional. For new connections, issue from the job instead."><Input id="sf-c" value={customerCode} onChange={(e) => setCustomerCode(e.target.value)} placeholder="C000123" className="w-40" /></Field>}
      {action === 'return' && <Checkbox id="sf-f" label="The unit is faulty (keep it out of stock)" checked={faulty} onChange={setFaulty} />}
      <Field label={action === 'adjust' ? 'Reason' : 'Note'} htmlFor="sf-n"><Input id="sf-n" value={note} onChange={(e) => setNote(e.target.value)} placeholder={action === 'receive' ? 'Supplier, bill number' : action === 'adjust' ? 'Stock count on…' : 'Optional'} /></Field>
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={!ready} loading={run.isPending}>{title}</Button><Button type="button" size="sm" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

function Serials({ items }: { items: InventoryItemDto[] }) {
  const { api } = useStaff();
  const [itemId, setItemId] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ['inventory-serials', itemId, status, q, page], queryFn: () => api.get<Paginated<SerialDto>>('/inventory/serials', { itemId, status, q, page }), placeholderData: keepPreviousData });
  return (
    <Card
      title="Serial numbers"
      actions={
        <div className="flex flex-wrap gap-2">
          <Select aria-label="Item" value={itemId} onChange={(e) => { setItemId(e.target.value); setPage(1); }} className="w-44">
            <option value="">All items</option>
            {items.filter((i) => i.trackSerials).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </Select>
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-32">
            <option value="">Any status</option><option value="IN_STOCK">In stock</option><option value="ASSIGNED">With customer</option><option value="FAULTY">Faulty</option><option value="RETIRED">Retired</option>
          </Select>
          <Input aria-label="Search serial" placeholder="Serial" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-40 font-mono" />
        </div>
      }
    >
      <Table>
        <THead><Th>Serial</Th><Th>Status</Th><Th>Customer</Th><Th>Since</Th></THead>
        <TBody>
          {list.data?.items.length === 0 && <EmptyRow cols={4}>No serials match.</EmptyRow>}
          {list.data?.items.map((s) => (
            <tr key={s.id}>
              <Td className="font-mono">{s.serial}{s.deviceId && <Link to={`/devices/${encodeURIComponent(s.deviceId)}`} className="ml-2 font-sans text-xs text-indigo-600 hover:underline dark:text-indigo-400">ONT online in ACS</Link>}</Td>
              <Td><Badge tone={SERIAL_TONE[s.status]}>{s.status === 'IN_STOCK' ? 'In stock' : s.status === 'ASSIGNED' ? 'With customer' : s.status.toLowerCase()}</Badge></Td>
              <Td>{s.customerId ? <Link to={`/customers/${s.customerId}`} className="text-indigo-600 hover:underline dark:text-indigo-400">{s.customerName}</Link> : <span className="text-slate-400">—</span>}{s.note && <p className="text-xs text-slate-500">{s.note}</p>}</Td>
              <Td className="text-xs text-slate-500">{when(s.assignedAt)}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
      {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
    </Card>
  );
}

function Movements({ items }: { items: InventoryItemDto[] }) {
  const { api } = useStaff();
  const [itemId, setItemId] = useState('');
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ['inventory-moves', itemId, page], queryFn: () => api.get<Paginated<StockMovementDto>>('/inventory/movements', { itemId, page }), placeholderData: keepPreviousData });
  return (
    <Card
      title="Stock history"
      actions={
        <Select aria-label="Item" value={itemId} onChange={(e) => { setItemId(e.target.value); setPage(1); }} className="w-44">
          <option value="">All items</option>
          {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </Select>
      }
    >
      <Table>
        <THead><Th>When</Th><Th>Item</Th><Th className="text-right">Change</Th><Th>What</Th><Th>By</Th></THead>
        <TBody>
          {list.data?.items.length === 0 && <EmptyRow cols={5}>No stock movements yet.</EmptyRow>}
          {list.data?.items.map((m) => (
            <tr key={m.id}>
              <Td className="whitespace-nowrap text-xs text-slate-500">{when(m.createdAt)}</Td>
              <Td>{m.itemName}{m.serial && <p className="font-mono text-xs text-slate-500">{m.serial}</p>}</Td>
              <Td className={`text-right tabular-nums ${Number(m.change) < 0 ? 'text-slate-700 dark:text-slate-300' : 'text-green-700 dark:text-green-400'}`}>{Number(m.change) > 0 ? '+' : ''}{num(m.change)}</Td>
              <Td>{REASON_LABEL[m.reason] ?? m.reason}{m.customerName && ` · ${m.customerName}`}{m.note && <p className="text-xs text-slate-500">{m.note}</p>}</Td>
              <Td className="text-xs">{m.staffName ?? '—'}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
      {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
    </Card>
  );
}

export function InventoryPage() {
  const { api, can } = useStaff();
  const items = useQuery({ queryKey: ['inventory-items'], queryFn: () => api.get<InventoryItemDto[]>('/inventory/items') });
  const [editing, setEditing] = useState<InventoryItemDto | 'new' | null>(null);
  const [stock, setStock] = useState<{ item: InventoryItemDto; action: StockAction } | null>(null);
  const [tab, setTab] = useState<'serials' | 'history'>('serials');
  const writable = can('inventory.write');
  const low = items.data?.filter((i) => i.lowStock) ?? [];

  return (
    <>
      <PageHeader title="Inventory" description="ONTs, routers, cable and fittings in the store" actions={writable && !editing && <Button onClick={() => setEditing('new')}>Add item</Button>} />
      {editing && <Card title={editing === 'new' ? 'New item' : `Edit ${editing.name}`} className="mb-6"><ItemForm item={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /></Card>}
      {low.length > 0 && <div className="mb-4"><Alert tone="info">Running low: {low.map((i) => `${i.name} (${num(i.inStock)} ${i.unit} left)`).join(', ')}.</Alert></div>}
      <Card title="Items" className="mb-6">
        {items.isError ? <Alert>{errorMessage(items.error)}</Alert> : (
          <Table>
            <THead><Th>Item</Th><Th className="text-right">In stock</Th><Th className="text-right">With customers</Th><Th className="text-right">Faulty</Th><Th /></THead>
            <TBody>
              {items.data?.length === 0 && <EmptyRow cols={5}>No items yet. Add ONTs, routers and cable to start tracking stock.</EmptyRow>}
              {items.data?.map((i) => [
                <tr key={i.id}>
                  <Td>
                    <p className="font-medium">{i.name} {i.lowStock && <Badge tone="amber">Low stock</Badge>}</p>
                    <p className="text-xs text-slate-500"><span className="font-mono">{i.sku}</span> · {CATEGORY_LABEL[i.category]}{i.trackSerials && ' · by serial'}{i.unitCost && ` · NPR ${i.unitCost} each`}</p>
                  </Td>
                  <Td className="text-right tabular-nums">{num(i.inStock)} <span className="text-xs text-slate-500">{i.unit}</span></Td>
                  <Td className="text-right tabular-nums">{i.trackSerials ? i.assigned : '—'}</Td>
                  <Td className="text-right tabular-nums">{i.trackSerials ? i.faulty : '—'}</Td>
                  <Td className="whitespace-nowrap text-right">
                    {writable && (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="secondary" onClick={() => setStock({ item: i, action: 'receive' })}>Receive</Button>
                        <Button size="sm" variant="ghost" onClick={() => setStock({ item: i, action: 'issue' })}>Issue</Button>
                        {i.trackSerials ? <Button size="sm" variant="ghost" onClick={() => setStock({ item: i, action: 'return' })}>Return</Button> : <Button size="sm" variant="ghost" onClick={() => setStock({ item: i, action: 'adjust' })}>Correct</Button>}
                        <Button size="sm" variant="ghost" onClick={() => setEditing(i)}>Edit</Button>
                      </div>
                    )}
                  </Td>
                </tr>,
                stock?.item.id === i.id && <tr key={`${i.id}-s`}><td colSpan={5} className="bg-slate-50 px-5 py-4 dark:bg-slate-950"><StockForm key={stock.action} item={i} action={stock.action} onDone={() => setStock(null)} /></td></tr>,
              ])}
            </TBody>
          </Table>
        )}
      </Card>
      <div className="mb-4 flex gap-1">
        {(['serials', 'history'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-full px-3 py-1 text-sm ${tab === t ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700'}`}>{t === 'serials' ? 'Serial numbers' : 'Stock history'}</button>
        ))}
      </div>
      {items.data && (tab === 'serials' ? <Serials items={items.data} /> : <Movements items={items.data} />)}
    </>
  );
}
