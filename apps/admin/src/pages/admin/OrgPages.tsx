import { PERMISSION_INFO, PERMISSIONS, type BranchDto, type CustomRoleDto, type Permission, type ResellerDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Badge, Checkbox, downloadCsv, EmptyRow, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

// ───────────────────────── Roles ─────────────────────────

type RolesResponse = { builtIn: CustomRoleDto[]; custom: CustomRoleDto[] };
const GROUPS = [...new Set(Object.values(PERMISSION_INFO).map((p) => p.group))];

export function RolesPage() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<RolesResponse>('/roles') });
  const history = useQuery({ queryKey: ['roles-history'], queryFn: () => api.get<{ id: string; action: string; by: string | null; meta: Record<string, unknown>; at: string }[]>('/roles/history') });
  const all = [...(roles.data?.custom ?? []), ...(roles.data?.builtIn ?? [])];
  const [selected, setSelected] = useState<string | null>(null);
  const role = all.find((r) => r.id === selected) ?? all[0];
  const [draft, setDraft] = useState<Set<Permission>>(new Set());
  const [name, setName] = useState('');
  const [newName, setNewName] = useState('');
  const [preset, setPreset] = useState('SUPPORT');
  const [compare, setCompare] = useState('');
  const [search, setSearch] = useState('');
  const [grantedOnly, setGrantedOnly] = useState(false);
  useEffect(() => {
    if (role) {
      setDraft(new Set(role.permissions));
      setName(role.name);
    }
  }, [role?.id, role?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['roles'] });
    void qc.invalidateQueries({ queryKey: ['roles-history'] });
  };
  const create = useMutation({
    mutationFn: (b: { name: string; permissions: Permission[] }) => api.post<{ id: string }>('/roles', b),
    onSuccess: (r) => { setNewName(''); setSelected(r.id); refresh(); },
  });
  const save = useMutation({ mutationFn: () => api.patch(`/roles/${role!.id}`, { name: name.trim(), permissions: [...draft] }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => api.request(`/roles/${role!.id}`, { method: 'DELETE' }), onSuccess: () => { setSelected(null); refresh(); } });

  const other = all.find((r) => r.id === compare);
  const added = role ? [...draft].filter((p) => !role.permissions.includes(p)) : [];
  const removed = role ? role.permissions.filter((p) => !draft.has(p)) : [];
  const dirty = Boolean(role && !role.builtIn && (added.length || removed.length || name.trim() !== role.name));
  const visible = useMemo(
    () => (PERMISSIONS as readonly Permission[]).filter((p) => (!grantedOnly || draft.has(p)) && (!search.trim() || `${PERMISSION_INFO[p].label} ${PERMISSION_INFO[p].detail} ${p}`.toLowerCase().includes(search.trim().toLowerCase()))),
    [grantedOnly, draft, search],
  );
  const toggle = (p: Permission) => setDraft((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const err = roles.error ?? create.error ?? save.error ?? remove.error;

  return (
    <>
      <PageHeader title="Roles" description="Decide what each kind of staff member may see and do, then pick the role on the Staff page. Saved changes apply at each person's next request." />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <StatTile label="Roles" value={all.length} hint={`${roles.data?.custom.length ?? 0} of your own, ${roles.data?.builtIn.length ?? 0} built in`} />
        <StatTile label="Staff assigned" value={all.reduce((s, r) => s + r.staffCount, 0)} />
        <StatTile label="Permissions" value={PERMISSIONS.length} hint="Grouped by area below" />
      </div>
      {err && <div className="mb-4"><Alert>{errorMessage(err)}</Alert></div>}
      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <div className="space-y-4">
          <Card title="New role">
            <form onSubmit={(e: FormEvent) => { e.preventDefault(); const base = all.find((r) => r.id === preset); create.mutate({ name: newName.trim(), permissions: base?.permissions ?? [] }); }} className="space-y-2">
              <Input aria-label="Role name" placeholder="e.g. Front desk" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <Select aria-label="Start from" value={preset} onChange={(e) => setPreset(e.target.value)}>
                <option value="">Start empty</option>
                {all.map((r) => <option key={r.id} value={r.id}>Start from {r.name}</option>)}
              </Select>
              <Button type="submit" size="sm" disabled={newName.trim().length < 2} loading={create.isPending}>Create role</Button>
            </form>
          </Card>
          <Card>
            <ul className="-my-2 divide-y divide-slate-100 dark:divide-slate-800">
              {all.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setSelected(r.id)} className={`w-full rounded px-2 py-2 text-left ${role?.id === r.id ? 'bg-indigo-50 dark:bg-indigo-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}`}>
                    <p className="flex items-center gap-1 font-medium">{r.builtIn && <Lock size={12} className="text-slate-400" aria-label="Built in" />}{r.name}</p>
                    <p className="text-xs text-slate-500">{r.permissions.length} of {PERMISSIONS.length} permissions · {r.staffCount} staff</p>
                    <div className="mt-1 h-1 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-1 rounded-full bg-indigo-500" style={{ width: `${(r.permissions.length / PERMISSIONS.length) * 100}%` }} /></div>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        {role && (
          <Card
            title={
              role.builtIn ? (
                <span className="flex items-center gap-2">{role.name} <Badge>built in, read-only</Badge></span>
              ) : (
                <Input aria-label="Role name" value={name} onChange={(e) => setName(e.target.value)} className="w-56" />
              )
            }
            actions={
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => create.mutate({ name: `${role.name} copy`, permissions: [...draft] })}>Duplicate</Button>
                <Button size="sm" variant="secondary" onClick={() => downloadCsv(`role-${role.name}.csv`, [['Area', 'Permission', 'Key', 'Granted'], ...(PERMISSIONS as readonly Permission[]).map((p) => [PERMISSION_INFO[p].group, PERMISSION_INFO[p].label, p, draft.has(p) ? 'yes' : 'no'])])}>Export CSV</Button>
                {!role.builtIn && <Button size="sm" variant="ghost" disabled={role.staffCount > 0} title={role.staffCount ? 'Give its staff another role first' : undefined} onClick={() => { if (confirm(`Delete the role ${role.name}?`)) remove.mutate(); }}>Delete</Button>}
              </div>
            }
          >
            <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
              <span className="text-slate-500">{draft.size} of {PERMISSIONS.length} permissions · {role.staffCount} staff on this role</span>
              <Select aria-label="Compare with" value={compare} onChange={(e) => setCompare(e.target.value)} className="w-48">
                <option value="">Compare with…</option>
                {all.filter((r) => r.id !== role.id).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </Select>
              {!role.builtIn && (
                <Select aria-label="Apply a preset" value="" onChange={(e) => { const p = all.find((r) => r.id === e.target.value); if (p) setDraft(new Set(p.permissions)); }} className="w-44">
                  <option value="">Apply a preset…</option>
                  {all.filter((r) => r.builtIn).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </Select>
              )}
            </div>
            {role.staffCount > 0 && dirty && <p className="mb-3 text-sm text-amber-700 dark:text-amber-400">{role.staffCount} staff use this role. Changes reach them at their next request.</p>}
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <Input aria-label="Find a permission" placeholder="Find a permission" value={search} onChange={(e) => setSearch(e.target.value)} className="w-64" />
              <Checkbox id="granted-only" label="Granted only" checked={grantedOnly} onChange={setGrantedOnly} />
            </div>
            <div className="space-y-4">
              {GROUPS.map((g) => {
                const perms = visible.filter((p) => PERMISSION_INFO[p].group === g);
                if (!perms.length) return null;
                return (
                  <div key={g}>
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{g}</p>
                    <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                      {perms.map((p) => {
                        const diff = other ? (other.permissions.includes(p) !== draft.has(p) ? (draft.has(p) ? 'only here' : `only in ${other.name}`) : null) : null;
                        return (
                          <li key={p} className="flex items-center gap-3 px-3 py-2">
                            <input type="checkbox" id={`perm-${p}`} className="h-4 w-4" checked={draft.has(p)} disabled={role.builtIn} onChange={() => toggle(p)} />
                            <label htmlFor={`perm-${p}`} className="flex-1 text-sm">
                              <span className="font-medium">{PERMISSION_INFO[p].label}</span>
                              <span className="block text-xs text-slate-500">{PERMISSION_INFO[p].detail}</span>
                            </label>
                            {diff && <Badge tone="amber">{diff}</Badge>}
                            {added.includes(p) && <Badge tone="green">added</Badge>}
                            {removed.includes(p) && <Badge tone="red">removed</Badge>}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
            {!role.builtIn && (
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save changes</Button>
                <Button variant="secondary" disabled={!dirty} onClick={() => { setDraft(new Set(role.permissions)); setName(role.name); }}>Undo</Button>
                <span className="text-sm text-slate-500">{dirty ? `${added.length} added, ${removed.length} removed${name.trim() !== role.name ? ', renamed' : ''}` : save.isSuccess ? 'All changes saved' : 'No changes'}</span>
              </div>
            )}
          </Card>
        )}
      </div>
      <Card title="History" className="mt-6">
        <Table>
          <THead><Th>When</Th><Th>Who</Th><Th>Change</Th></THead>
          <TBody>
            {history.data?.length === 0 && <EmptyRow cols={3}>No role changes yet.</EmptyRow>}
            {history.data?.map((h) => (
              <tr key={h.id}>
                <Td className="whitespace-nowrap text-xs">{new Date(h.at).toLocaleString()}</Td>
                <Td>{h.by ?? '—'}</Td>
                <Td className="text-xs">
                  {h.action === 'role.create' ? 'Created' : h.action === 'role.delete' ? 'Deleted' : 'Changed'} <strong>{String(h.meta?.name ?? '')}</strong>
                  {Array.isArray(h.meta?.added) && (h.meta.added as string[]).length > 0 && <> · added {(h.meta.added as Permission[]).map((p) => PERMISSION_INFO[p]?.label ?? p).join(', ')}</>}
                  {Array.isArray(h.meta?.removed) && (h.meta.removed as string[]).length > 0 && <> · removed {(h.meta.removed as Permission[]).map((p) => PERMISSION_INFO[p]?.label ?? p).join(', ')}</>}
                  {typeof h.meta?.renamedFrom === 'string' && <> · renamed from {h.meta.renamedFrom}</>}
                </Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}

// ───────────────────────── Branches (and reseller placement) ─────────────────────────

function BranchForm({ branch, onDone }: { branch: BranchDto | null; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: branch?.name ?? '', code: branch?.code ?? '', address: branch?.address ?? '', phone: branch?.phone ?? '', isActive: branch?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name.trim(), code: f.code.trim() || null, address: f.address || null, phone: f.phone || null, isActive: f.isActive };
      return branch ? api.patch(`/branches/${branch.id}`, body) : api.post('/branches', body);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['branches'] }); onDone(); },
  });
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Name" htmlFor="br-name"><Input id="br-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Biratnagar" /></Field>
        <Field label="Code" htmlFor="br-code"><Input id="br-code" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="BRT" /></Field>
        <Field label="Address" htmlFor="br-addr"><Input id="br-addr" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field label="Phone" htmlFor="br-phone"><Input id="br-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      </div>
      {branch && <Checkbox id="br-active" label="Active (new customers and staff can be put in it)" checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} />}
      <div className="flex gap-2"><Button type="submit" size="sm" loading={save.isPending} disabled={f.name.trim().length < 2}>{branch ? 'Save' : 'Add branch'}</Button><Button type="button" size="sm" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

function ResellerPlacement({ r, branches }: { r: ResellerDto; branches: BranchDto[] }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [code, setCode] = useState(r.code ?? '');
  const save = useMutation({ mutationFn: (b: object) => api.patch(`/resellers/${r.id}`, b), onSuccess: () => void qc.invalidateQueries({ queryKey: ['resellers'] }) });
  return (
    <tr>
      <Td><p className="font-medium">{r.name}</p>{save.error && <p className="text-xs text-red-600">{errorMessage(save.error)}</p>}</Td>
      <Td>
        <form onSubmit={(e) => { e.preventDefault(); save.mutate({ code: code.trim() || null }); }} className="flex gap-1">
          <Input aria-label={`Code for ${r.name}`} value={code} onChange={(e) => setCode(e.target.value)} className="h-8 w-24 font-mono" placeholder="—" />
          {code !== (r.code ?? '') && <Button size="sm" type="submit">Save</Button>}
        </form>
      </Td>
      <Td>
        <Select aria-label={`Branch for ${r.name}`} value={r.branchId ?? ''} onChange={(e) => save.mutate({ branchId: e.target.value || null })} className="w-44">
          <option value="">Directly under the ISP</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      </Td>
      <Td>{r.isActive ? <Badge tone="green">Active</Badge> : <Badge>Suspended</Badge>}</Td>
      <Td className="text-right tabular-nums">{r.customerCount}</Td>
      <Td className="text-right tabular-nums">{r.staffCount}</Td>
    </tr>
  );
}

export function BranchesPage() {
  const { api } = useStaff();
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches') });
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers') });
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.get<{ branchId: string | null; resellerId: string | null }[]>('/staff') });
  const [editing, setEditing] = useState<BranchDto | 'new' | null>(null);
  const [q, setQ] = useState('');
  const b = branches.data ?? [];
  const r = resellers.data ?? [];
  const term = q.trim().toLowerCase();
  const match = (name: string, code: string | null) => !term || name.toLowerCase().includes(term) || (code ?? '').toLowerCase().includes(term);
  return (
    <>
      <PageHeader title="Branches" description="Offices or areas. Customers and staff can belong to one; staff in a branch see only its customers, and reports split by it. Resellers can sit under a branch." actions={!editing && <Button onClick={() => setEditing('new')}>Add branch</Button>} />
      <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Branches" value={b.length} hint={`${b.filter((x) => x.isActive).length} active`} />
        <StatTile label="Resellers" value={r.length} hint={`${r.filter((x) => x.isActive).length} active · ${r.filter((x) => !x.isActive).length} suspended`} />
        <StatTile label="Customers under them" value={b.reduce((s, x) => s + x.customers, 0) + r.reduce((s, x) => s + x.customerCount, 0)} hint="Branch or reseller customers" />
        <StatTile label="Scoped staff" value={(staff.data ?? []).filter((s) => s.branchId || s.resellerId).length} hint="Limited to a branch or reseller" />
      </div>
      {editing && <Card title={editing === 'new' ? 'New branch' : `Edit ${editing.name}`} className="mb-6"><BranchForm branch={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /></Card>}
      <div className="mb-4"><Input aria-label="Search" placeholder="Search name or code" value={q} onChange={(e) => setQ(e.target.value)} className="w-64" /></div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card title={`Branches (${b.length})`} actions={<Button size="sm" variant="secondary" onClick={() => downloadCsv('branches.csv', [['Branch', 'Code', 'Customers', 'Staff', 'Resellers', 'Plans', 'Active'], ...b.map((x) => [x.name, x.code, x.customers, x.staff, x.resellers, x.plans, x.isActive ? 'yes' : 'no'])])}>CSV</Button>}>
          <Table>
            <THead><Th>Branch</Th><Th className="text-right">Customers</Th><Th className="text-right">Staff</Th><Th className="text-right">Resellers</Th><Th className="text-right">Plans</Th><Th /></THead>
            <TBody>
              {b.length === 0 && <EmptyRow cols={6}>No branches yet.</EmptyRow>}
              {b.filter((x) => match(x.name, x.code)).map((x) => (
                <tr key={x.id}>
                  <Td><p className="font-medium">{x.name} {!x.isActive && <Badge>inactive</Badge>}</p><p className="font-mono text-xs text-slate-500">{x.code ?? ''}</p></Td>
                  <Td className="text-right tabular-nums">{x.customers}</Td>
                  <Td className="text-right tabular-nums">{x.staff}</Td>
                  <Td className="text-right tabular-nums">{x.resellers}</Td>
                  <Td className="text-right tabular-nums">{x.plans}</Td>
                  <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setEditing(x)}>Edit</Button></Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
        <Card title={`Resellers (${r.length})`} actions={<Button size="sm" variant="secondary" onClick={() => downloadCsv('resellers.csv', [['Reseller', 'Code', 'Branch', 'Status', 'Customers', 'Staff'], ...r.map((x) => [x.name, x.code, x.branchName ?? 'Directly under ISP', x.isActive ? 'active' : 'suspended', x.customerCount, x.staffCount])])}>CSV</Button>}>
          <Table>
            <THead><Th>Reseller</Th><Th>Code</Th><Th>Branch</Th><Th>Status</Th><Th className="text-right">Customers</Th><Th className="text-right">Staff</Th></THead>
            <TBody>
              {r.length === 0 && <EmptyRow cols={6}>No resellers. Add them on the Resellers page.</EmptyRow>}
              {r.filter((x) => match(x.name, x.code)).map((x) => <ResellerPlacement key={x.id} r={x} branches={b} />)}
            </TBody>
          </Table>
          <p className="mt-3 text-xs text-slate-500">Wallets, commission and suspending are on the Resellers page. A reseller can't be deleted (it has wallet history); suspend it instead.</p>
        </Card>
      </div>
    </>
  );
}
