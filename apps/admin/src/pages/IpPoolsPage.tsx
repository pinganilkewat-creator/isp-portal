import { isValidIPv4, ipToInt, rangeSize, type IpPoolDto, type PoolPurpose } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Badge, EmptyRow, Table, TBody, Td, Th, THead, useStaff } from '../components/ui';

function PoolForm({ pool, onDone }: { pool: IpPoolDto | null; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: pool?.name ?? '',
    purpose: (pool?.purpose ?? 'DYNAMIC') as PoolPurpose,
    rangeStart: pool?.rangeStart ?? '',
    rangeEnd: pool?.rangeEnd ?? '',
    description: pool?.description ?? '',
  });
  const [tried, setTried] = useState(false);

  const errors: string[] = [];
  if (!/^[\w.-]+$/.test(f.name)) errors.push('Enter the pool name exactly as on the router (letters, numbers, dots, dashes, underscores)');
  if (!isValidIPv4(f.rangeStart) || !isValidIPv4(f.rangeEnd)) errors.push('Enter valid start and end addresses');
  else if (ipToInt(f.rangeStart) > ipToInt(f.rangeEnd)) errors.push('The range must start before it ends');

  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, description: f.description || null };
      if (!pool) return api.post('/ip-pools', body);
      const { purpose: _purpose, ...rest } = body;
      return api.patch(`/ip-pools/${pool.id}`, rest);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ip-pools'] });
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
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="ip-name" hint="For dynamic pools, the exact /ip pool name on your routers">
          <Input id="ip-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="pppoe-pool-1" />
        </Field>
        <Field label="Type" htmlFor="ip-purpose">
          <Select id="ip-purpose" value={f.purpose} disabled={Boolean(pool)} onChange={(e) => setF({ ...f, purpose: e.target.value as PoolPurpose })}>
            <option value="DYNAMIC">Dynamic: routers hand out addresses (Framed-Pool)</option>
            <option value="STATIC">Static: fixed addresses assigned per customer</option>
          </Select>
        </Field>
        <Field label="First address" htmlFor="ip-start">
          <Input id="ip-start" value={f.rangeStart} onChange={(e) => setF({ ...f, rangeStart: e.target.value.trim() })} placeholder="10.20.0.2" />
        </Field>
        <Field
          label="Last address"
          htmlFor="ip-end"
          hint={isValidIPv4(f.rangeStart) && isValidIPv4(f.rangeEnd) && ipToInt(f.rangeStart) <= ipToInt(f.rangeEnd) ? `${rangeSize(f.rangeStart, f.rangeEnd).toLocaleString()} addresses` : undefined}
        >
          <Input id="ip-end" value={f.rangeEnd} onChange={(e) => setF({ ...f, rangeEnd: e.target.value.trim() })} placeholder="10.20.3.254" />
        </Field>
      </div>
      <Field label="Description" htmlFor="ip-desc">
        <Input id="ip-desc" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>
          {pool ? 'Save pool' : 'Add pool'}
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function IpPoolsPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<IpPoolDto | 'new' | null>(null);
  const pools = useQuery({ queryKey: ['ip-pools'], queryFn: () => api.get<IpPoolDto[]>('/ip-pools') });
  const remove = useMutation({
    mutationFn: (id: string) => api.request(`/ip-pools/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ip-pools'] }),
  });
  const writable = can('network.write');

  return (
    <>
      <PageHeader
        title="IP pools"
        description="Dynamic pools mirror the /ip pool entries on your routers. Static ranges are where fixed customer IPs come from."
        actions={writable && !editing && <Button onClick={() => setEditing('new')}>Add pool</Button>}
      />
      {remove.error && (
        <div className="mb-4">
          <Alert>{errorMessage(remove.error)}</Alert>
        </div>
      )}
      {editing && (
        <Card title={editing === 'new' ? 'New pool' : `Edit ${editing.name}`} className="mb-6">
          <PoolForm key={editing === 'new' ? 'new' : editing.id} pool={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
        </Card>
      )}
      <Card>
        <Table>
          <THead>
            <Th>Pool</Th>
            <Th>Range</Th>
            <Th>In use</Th>
            <Th />
          </THead>
          <TBody>
            {pools.isLoading && <EmptyRow cols={4}>Loading…</EmptyRow>}
            {pools.data?.length === 0 && <EmptyRow cols={4}>No pools yet.</EmptyRow>}
            {pools.data?.map((p) => {
              const pct = p.size ? Math.min(100, Math.round((p.used / p.size) * 100)) : 0;
              return (
                <tr key={p.id}>
                  <Td>
                    <p className="whitespace-nowrap font-medium">
                      {p.name} <Badge tone={p.purpose === 'STATIC' ? 'indigo' : 'slate'}>{p.purpose === 'STATIC' ? 'Static' : 'Dynamic'}</Badge>
                    </p>
                    {p.description && <p className="text-xs text-slate-500">{p.description}</p>}
                  </Td>
                  <Td className="whitespace-nowrap font-mono text-xs">
                    {p.rangeStart} – {p.rangeEnd}
                  </Td>
                  <Td className="w-56">
                    <div className="flex items-center gap-2">
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div className={`h-full ${pct > 90 ? 'bg-red-500' : pct > 75 ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${pct}%` }} />
                      </div>
                      <span className="whitespace-nowrap text-xs tabular-nums text-slate-500">
                        {p.used.toLocaleString()} / {p.size.toLocaleString()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">{p.purpose === 'STATIC' ? 'Assigned to customers' : 'Online sessions'}</p>
                  </Td>
                  <Td className="space-x-1 whitespace-nowrap text-right">
                    {writable && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => setEditing(p)}>
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => confirm(`Delete pool ${p.name}?`) && remove.mutate(p.id)}>
                          Delete
                        </Button>
                      </>
                    )}
                  </Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
