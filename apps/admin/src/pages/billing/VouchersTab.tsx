import { formatMoney, type VoucherBatchDto, type VoucherDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Badge, EmptyRow, endOfDayIso, formatDate, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

function BatchForm({ onDone }: { onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', value: '', count: '50', expiresAt: '' });
  const [tried, setTried] = useState(false);
  const value = Number(f.value);
  const count = Number(f.count);
  const errors: string[] = [];
  if (f.name.trim().length < 2) errors.push('Name the batch');
  if (!(value >= 1)) errors.push('Card value must be at least NPR 1');
  if (!Number.isInteger(count) || count < 1 || count > 5000) errors.push('Make 1 to 5,000 cards at a time');
  const create = useMutation({
    mutationFn: () => api.post('/voucher-batches', { name: f.name.trim(), value, count, expiresAt: endOfDayIso(f.expiresAt) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['voucher-batches'] });
      onDone();
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!errors.length) create.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {tried && errors.length > 0 && <Alert>{errors.join('. ')}</Alert>}
      {create.error && <Alert>{errorMessage(create.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Batch name" htmlFor="b-name"><Input id="b-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Dashain 2026" /></Field>
        <Field label="Value of each card (NPR)" htmlFor="b-value"><Input id="b-value" type="number" min="1" step="1" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></Field>
        <Field label="Number of cards" htmlFor="b-count"><Input id="b-count" type="number" min="1" max="5000" value={f.count} onChange={(e) => setF({ ...f, count: e.target.value })} /></Field>
        <Field label="Use by (optional)" htmlFor="b-exp"><Input id="b-exp" type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></Field>
      </div>
      <div className="flex gap-2">
        <Button type="submit" loading={create.isPending}>Generate cards</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function Codes({ batch }: { batch: VoucherBatchDto }) {
  const { api } = useStaff();
  const codes = useQuery({ queryKey: ['voucher-codes', batch.id], queryFn: () => api.get<VoucherDto[]>(`/voucher-batches/${batch.id}/codes`) });
  if (codes.isError) return <Alert>{errorMessage(codes.error)}</Alert>;
  if (!codes.data) return <p className="text-sm text-slate-500">Loading…</p>;
  const download = () => {
    const csv = ['code,value,status', ...codes.data.map((c) => `${c.code},${c.value},${c.status}`)].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `recharge-cards-${batch.name.replace(/\W+/g, '-')}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-600 dark:text-slate-400">Treat these codes like cash. Viewing them is recorded in the audit log.</p>
        <Button size="sm" variant="secondary" onClick={download}>Download CSV</Button>
      </div>
      <div className="grid max-h-72 grid-cols-2 gap-2 overflow-auto sm:grid-cols-4">
        {codes.data.map((c) => (
          <div key={c.code} className={`rounded-lg border px-3 py-2 font-mono text-xs ${c.status === 'UNUSED' ? 'border-slate-200 dark:border-slate-700' : 'border-transparent bg-slate-100 text-slate-400 line-through dark:bg-slate-800'}`}>
            {c.code}
          </div>
        ))}
      </div>
    </div>
  );
}

export function VouchersTab() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [disableCode, setDisableCode] = useState('');
  const batches = useQuery({ queryKey: ['voucher-batches'], queryFn: () => api.get<VoucherBatchDto[]>('/voucher-batches') });
  const disable = useMutation({
    mutationFn: () => api.post(`/vouchers/${encodeURIComponent(disableCode.trim())}/disable`),
    onSuccess: () => {
      setDisableCode('');
      void qc.invalidateQueries({ queryKey: ['voucher-batches'] });
      void qc.invalidateQueries({ queryKey: ['voucher-codes'] });
    },
  });

  return (
    <div className="space-y-6">
      {adding && <Card title="New recharge cards"><BatchForm onDone={() => setAdding(false)} /></Card>}
      <Card
        title="Recharge card batches"
        actions={!adding && <Button size="sm" onClick={() => setAdding(true)}>New batch</Button>}
      >
        <Table>
          <THead>
            <Th>Batch</Th>
            <Th>Value</Th>
            <Th>Used</Th>
            <Th>Use by</Th>
            <Th />
          </THead>
          <TBody>
            {batches.data?.length === 0 && <EmptyRow cols={5}>No recharge cards yet.</EmptyRow>}
            {batches.data?.map((b) => [
              <tr key={b.id}>
                <Td>
                  <p className="font-medium">{b.name}</p>
                  <p className="text-xs text-slate-500">Made {formatDate(b.createdAt)}</p>
                </Td>
                <Td className="tabular-nums">{formatMoney(b.value)}</Td>
                <Td className="tabular-nums">
                  {b.used} / {b.count} {b.disabled > 0 && <Badge>{b.disabled} disabled</Badge>}
                </Td>
                <Td>{b.expiresAt ? formatDate(b.expiresAt) : 'No limit'}</Td>
                <Td className="text-right">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? 'Hide codes' : 'Show codes'}</Button>
                </Td>
              </tr>,
              open === b.id && (
                <tr key={`${b.id}-codes`}>
                  <td colSpan={5} className="bg-slate-50 px-5 py-4 dark:bg-slate-950"><Codes batch={b} /></td>
                </tr>
              ),
            ])}
          </TBody>
        </Table>
      </Card>
      <Card title="Disable a lost or stolen card">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (disableCode.trim()) disable.mutate();
          }}
          className="flex max-w-md items-end gap-2"
        >
          <div className="flex-1">
            <Field label="Card code" htmlFor="dis-code"><Input id="dis-code" className="font-mono" value={disableCode} onChange={(e) => setDisableCode(e.target.value)} placeholder="ABCD-EFGH-JKMN" /></Field>
          </div>
          <Button type="submit" variant="secondary" loading={disable.isPending}>Disable</Button>
        </form>
        {disable.error && <div className="mt-3"><Alert>{errorMessage(disable.error)}</Alert></div>}
        {disable.isSuccess && <div className="mt-3"><Alert tone="success">Card disabled</Alert></div>}
      </Card>
    </div>
  );
}
