import { formatMoney, type ResellerDto, type ResellerTransactionDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Badge, Checkbox, EmptyRow, Table, TBody, Td, Th, THead, useStaff } from '../components/ui';

function ResellerForm({ reseller, onDone }: { reseller: ResellerDto | null; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: reseller?.name ?? '',
    phone: reseller?.phone ?? '',
    email: reseller?.email ?? '',
    address: reseller?.address ?? '',
    commissionPercent: reseller ? String(Number(reseller.commissionPercent)) : '10',
    isActive: reseller?.isActive ?? true,
  });
  const [tried, setTried] = useState(false);
  const pct = Number(f.commissionPercent);
  const errors = [
    ...(f.name.trim().length < 2 ? ['Enter a name'] : []),
    ...(!(pct >= 0 && pct <= 100) ? ['Commission must be 0 to 100%'] : []),
  ];
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, name: f.name.trim(), commissionPercent: pct, phone: f.phone || null, email: f.email || null, address: f.address || null };
      return reseller ? api.patch(`/resellers/${reseller.id}`, body) : api.post('/resellers', body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['resellers'] });
      onDone();
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!errors.length) save.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {tried && errors.length > 0 && <Alert>{errors.join('. ')}</Alert>}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="rs-name"><Input id="rs-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Phone" htmlFor="rs-phone"><Input id="rs-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Email" htmlFor="rs-email"><Input id="rs-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Address" htmlFor="rs-addr"><Input id="rs-addr" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field label="Commission (%)" htmlFor="rs-pct" hint="Share of each collection the reseller keeps">
          <Input id="rs-pct" type="number" min="0" max="100" step="0.5" value={f.commissionPercent} onChange={(e) => setF({ ...f, commissionPercent: e.target.value })} />
        </Field>
      </div>
      <Checkbox id="rs-active" label="Active (inactive resellers can't sign in)" checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} />
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>{reseller ? 'Save' : 'Add reseller'}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function Wallet({ reseller }: { reseller: ResellerDto }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ amount: '', type: 'TOPUP', note: '' });
  const txns = useQuery({ queryKey: ['reseller-txns', reseller.id], queryFn: () => api.get<ResellerTransactionDto[]>(`/resellers/${reseller.id}/transactions`) });
  const adjust = useMutation({
    mutationFn: () => api.post(`/resellers/${reseller.id}/wallet`, { amount: Number(f.amount), type: f.type, note: f.note || null }),
    onSuccess: () => {
      setF({ ...f, amount: '', note: '' });
      void qc.invalidateQueries({ queryKey: ['resellers'] });
      void qc.invalidateQueries({ queryKey: ['reseller-txns', reseller.id] });
    },
  });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (Number(f.amount)) adjust.mutate();
        }}
        className="space-y-3"
      >
        {adjust.error && <Alert>{errorMessage(adjust.error)}</Alert>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Type" htmlFor="w-type">
            <Select id="w-type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
              <option value="TOPUP">Top-up</option>
              <option value="ADJUSTMENT">Adjustment (+/−)</option>
            </Select>
          </Field>
          <Field label="Amount (NPR)" htmlFor="w-amt"><Input id="w-amt" type="number" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Note" htmlFor="w-note"><Input id="w-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Bank deposit ref" /></Field>
        </div>
        <Button type="submit" size="sm" loading={adjust.isPending}>Apply</Button>
      </form>
      <div className="max-h-64 overflow-auto text-xs">
        <table className="w-full">
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {txns.data?.length === 0 && <tr><td className="py-2 text-slate-500">No wallet activity yet</td></tr>}
            {txns.data?.map((t) => (
              <tr key={t.id}>
                <td className="py-1.5 text-slate-500">{new Date(t.createdAt).toLocaleString()}</td>
                <td className="py-1.5">{t.type.toLowerCase()} {t.note && <span className="text-slate-500">· {t.note}</span>}</td>
                <td className={`py-1.5 text-right tabular-nums ${Number(t.amount) < 0 ? 'text-red-600' : 'text-green-700'}`}>{formatMoney(t.amount)}</td>
                <td className="py-1.5 text-right tabular-nums text-slate-500">{formatMoney(t.balanceAfter)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ResellersPage() {
  const { api } = useStaff();
  const [editing, setEditing] = useState<ResellerDto | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers') });

  return (
    <>
      <PageHeader
        title="Resellers"
        description="Sub-franchises collect cash from their own customers and pay you from a prepaid wallet. Give each one a login on the Staff page with the Reseller role."
        actions={!editing && <Button onClick={() => setEditing('new')}>Add reseller</Button>}
      />
      {editing && (
        <Card title={editing === 'new' ? 'New reseller' : `Edit ${editing.name}`} className="mb-6">
          <ResellerForm key={editing === 'new' ? 'new' : editing.id} reseller={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
        </Card>
      )}
      <Card>
        <Table>
          <THead>
            <Th>Reseller</Th>
            <Th>Commission</Th>
            <Th>Customers</Th>
            <Th>Wallet</Th>
            <Th />
          </THead>
          <TBody>
            {list.data?.length === 0 && <EmptyRow cols={5}>No resellers yet.</EmptyRow>}
            {list.data?.map((r) => [
              <tr key={r.id} className={r.isActive ? '' : 'opacity-60'}>
                <Td>
                  <p className="font-medium">{r.name} {!r.isActive && <Badge>Off</Badge>}</p>
                  <p className="text-xs text-slate-500">{[r.phone, r.email].filter(Boolean).join(' · ')}</p>
                </Td>
                <Td>{Number(r.commissionPercent)}%</Td>
                <Td>
                  <Link to={`/customers?reseller=${r.id}`} className="text-indigo-600 hover:underline dark:text-indigo-400">{r.customerCount}</Link>
                </Td>
                <Td className={`tabular-nums ${Number(r.walletBalance) <= 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{formatMoney(r.walletBalance)}</Td>
                <Td className="space-x-1 whitespace-nowrap text-right">
                  <Button size="sm" variant="secondary" onClick={() => setOpen(open === r.id ? null : r.id)}>Wallet</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>Edit</Button>
                </Td>
              </tr>,
              open === r.id && (
                <tr key={`${r.id}-w`}>
                  <td colSpan={5} className="bg-slate-50 px-5 py-4 dark:bg-slate-950"><Wallet reseller={r} /></td>
                </tr>
              ),
            ])}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
