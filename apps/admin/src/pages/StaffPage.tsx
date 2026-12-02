import { STAFF_ROLE_LABELS, STAFF_ROLES, type BranchDto, type CustomRoleDto, type ResellerDto, type StaffProfile, type StaffRole } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Badge, downloadCsv, EmptyRow, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../components/ui';

type StaffRow = StaffProfile & { isActive: boolean; createdAt: string };

function useLists() {
  const { api } = useStaff();
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers') });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<{ builtIn: CustomRoleDto[]; custom: CustomRoleDto[] }>('/roles') });
  return { resellers: resellers.data ?? [], branches: branches.data ?? [], custom: roles.data?.custom ?? [] };
}

/** "Role" choice: a built-in role, or a custom role layered on a base role. */
const roleValue = (s: { role: StaffRole; customRoleId: string | null }) => (s.customRoleId ? `custom:${s.customRoleId}` : s.role);

function CreateStaffForm({ onDone }: { onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const { resellers, branches, custom } = useLists();
  const [form, setForm] = useState({ name: '', email: '', role: 'SUPPORT', password: '', resellerId: '', branchId: '' });
  const isCustom = form.role.startsWith('custom:');
  const base = (isCustom ? 'SUPPORT' : form.role) as StaffRole;
  const create = useMutation({
    mutationFn: () =>
      api.post('/staff', {
        name: form.name,
        email: form.email,
        password: form.password,
        role: base,
        customRoleId: isCustom ? form.role.slice(7) : null,
        resellerId: base === 'RESELLER' ? form.resellerId : null,
        branchId: base === 'RESELLER' ? null : form.branchId || null,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff'] });
      onDone();
    },
  });
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }} className="grid gap-4 sm:grid-cols-3">
      {create.error && <div className="sm:col-span-3"><Alert>{errorMessage(create.error)}</Alert></div>}
      <Field label="Full name" htmlFor="s-name"><Input id="s-name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
      <Field label="Email (sign-in)" htmlFor="s-email"><Input id="s-email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
      <Field label="Temporary password" htmlFor="s-pass" hint="At least 10 characters"><Input id="s-pass" type="password" autoComplete="new-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
      <Field label="Role" htmlFor="s-role">
        <Select id="s-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
          <optgroup label="Built-in">{STAFF_ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>)}</optgroup>
          {custom.length > 0 && <optgroup label="Your roles">{custom.map((r) => <option key={r.id} value={`custom:${r.id}`}>{r.name}</option>)}</optgroup>}
        </Select>
      </Field>
      {base === 'RESELLER' ? (
        <Field label="Reseller" htmlFor="s-reseller" hint="Sees only this reseller's customers">
          <Select id="s-reseller" value={form.resellerId} onChange={(e) => setForm({ ...form, resellerId: e.target.value })}>
            <option value="">Choose a reseller</option>
            {resellers.filter((r) => r.isActive).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
      ) : (
        <Field label="Scope" htmlFor="s-branch" hint="A branch limits them to that branch's customers">
          <Select id="s-branch" value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
            <option value="">Entire ISP</option>
            {branches.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>Branch: {b.name}</option>)}
          </Select>
        </Field>
      )}
      <div className="flex items-end gap-2">
        <Button type="submit" loading={create.isPending}>Add staff member</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function SignIns({ id }: { id: string }) {
  const { api } = useStaff();
  const r = useQuery({ queryKey: ['sign-ins', id], queryFn: () => api.get<{ at: string; action: string; ip: string | null }[]>(`/staff/${id}/sign-ins`) });
  if (!r.data) return <p className="text-xs text-slate-500">Loading…</p>;
  if (!r.data.length) return <p className="text-xs text-slate-500">No sign-ins on record.</p>;
  return (
    <ul className="grid gap-1 text-xs sm:grid-cols-2">
      {r.data.map((x, i) => <li key={i} className={x.action === 'auth.login' ? '' : 'text-red-600'}>{new Date(x.at).toLocaleString()} · {x.action === 'auth.login' ? 'signed in' : 'wrong 2FA code'} · <span className="font-mono">{x.ip ?? '—'}</span></li>)}
    </ul>
  );
}

export function StaffPage() {
  const { api, user } = useStaff();
  const qc = useQueryClient();
  const { resellers, branches, custom } = useLists();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [tile, setTile] = useState<'all' | 'active' | 'disabled' | 'no2fa' | 'scoped' | 'never'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.get<StaffRow[]>('/staff') });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) => api.patch(`/staff/${id}`, body),
    onSettled: () => qc.invalidateQueries({ queryKey: ['staff'] }),
  });
  const reset2fa = useMutation({ mutationFn: (id: string) => api.post(`/staff/${id}/reset-2fa`), onSettled: () => qc.invalidateQueries({ queryKey: ['staff'] }) });

  const all = staff.data ?? [];
  const others = all.filter((s) => s.id !== user?.id);
  const roleName = (s: StaffRow) => s.customRoleName ?? STAFF_ROLE_LABELS[s.role];
  const scopeName = (s: StaffRow) => (s.resellerId ? `Reseller: ${resellers.find((r) => r.id === s.resellerId)?.name ?? '?'}` : s.branchId ? `Branch: ${branches.find((b) => b.id === s.branchId)?.name ?? '?'}` : 'Entire ISP');
  const term = q.trim().toLowerCase();
  const rows = all.filter(
    (s) =>
      (!term || [s.name, s.email].some((v) => v.toLowerCase().includes(term))) &&
      (!roleFilter || roleValue(s) === roleFilter) &&
      (!scopeFilter || (scopeFilter === 'isp' ? !s.resellerId && !s.branchId : scopeFilter === 'branch' ? Boolean(s.branchId) : Boolean(s.resellerId))) &&
      (tile === 'all' || (tile === 'active' && s.isActive) || (tile === 'disabled' && !s.isActive) || (tile === 'no2fa' && !s.totpEnabled) || (tile === 'scoped' && Boolean(s.branchId || s.resellerId)) || (tile === 'never' && s.isActive && !s.lastLoginAt)),
  );

  return (
    <>
      <PageHeader title="Staff" description="The people who sign in to run this ISP. Disable an account instead of deleting it to keep its history." actions={!adding && <Button onClick={() => setAdding(true)}>Add staff member</Button>} />
      {adding && <Card title="New staff member" className="mb-6"><CreateStaffForm onDone={() => setAdding(false)} /></Card>}
      <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label="All staff" value={others.length} hint="Other than you" active={tile === 'all'} onClick={() => setTile('all')} />
        <StatTile label="Active" value={all.filter((s) => s.isActive).length} tone="good" hint="Can sign in" active={tile === 'active'} onClick={() => setTile('active')} />
        <StatTile label="Disabled" value={all.filter((s) => !s.isActive).length} hint="Cannot sign in" active={tile === 'disabled'} onClick={() => setTile('disabled')} />
        <StatTile label="Two-factor on" value={all.filter((s) => s.totpEnabled).length} hint={`${all.filter((s) => !s.totpEnabled).length} without`} active={tile === 'no2fa'} onClick={() => setTile('no2fa')} />
        <StatTile label="Branch / reseller" value={all.filter((s) => s.branchId || s.resellerId).length} hint="Limited to their own customers" active={tile === 'scoped'} onClick={() => setTile('scoped')} />
        <StatTile label="Never signed in" value={all.filter((s) => s.isActive && !s.lastLoginAt).length} hint="Active, no sign-in yet" active={tile === 'never'} onClick={() => setTile('never')} />
      </div>
      {(update.error || reset2fa.error || staff.error) && <div className="mb-4"><Alert>{errorMessage(update.error ?? reset2fa.error ?? staff.error)}</Alert></div>}
      <Card
        actions={
          <div className="flex flex-wrap gap-2">
            <Input aria-label="Search" placeholder="Name or e-mail" value={q} onChange={(e) => setQ(e.target.value)} className="w-48" />
            <Select aria-label="Role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="w-36">
              <option value="">All roles</option>
              {STAFF_ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>)}
              {custom.map((r) => <option key={r.id} value={`custom:${r.id}`}>{r.name}</option>)}
            </Select>
            <Select aria-label="Scope" value={scopeFilter} onChange={(e) => setScopeFilter(e.target.value)} className="w-32">
              <option value="">Any scope</option><option value="isp">Entire ISP</option><option value="branch">A branch</option><option value="reseller">A reseller</option>
            </Select>
            <Button size="sm" variant="secondary" onClick={() => downloadCsv('staff.csv', [['Name', 'E-mail', 'Role', 'Scope', 'Two-factor', 'Last sign-in', 'Status'], ...rows.map((s) => [s.name, s.email, roleName(s), scopeName(s), s.totpEnabled ? 'on' : 'off', s.lastLoginAt ?? 'never', s.isActive ? 'active' : 'disabled'])])}>CSV</Button>
          </div>
        }
      >
        <Table>
          <THead><Th>Name</Th><Th>Role</Th><Th>Scope</Th><Th>2FA</Th><Th>Last sign-in</Th><Th>Status</Th><Th /></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow cols={7}>Nobody matches.</EmptyRow>}
            {rows.map((s) => {
              const self = s.id === user?.id;
              const reseller = s.role === 'RESELLER';
              return (
                <Fragment key={s.id}>
                  <tr>
                    <Td><p className="font-medium">{s.name} {self && <span className="text-xs font-normal text-slate-500">(you)</span>}</p><p className="text-xs text-slate-500">{s.email}</p></Td>
                    <Td>
                      <Select
                        aria-label={`Role for ${s.name}`}
                        value={roleValue(s)}
                        disabled={self || update.isPending}
                        onChange={(e) => {
                          const v = e.target.value;
                          update.mutate(v.startsWith('custom:') ? { id: s.id, customRoleId: v.slice(7) } : { id: s.id, role: v, customRoleId: null });
                        }}
                        className="w-40"
                      >
                        {STAFF_ROLES.filter((r) => (r === 'RESELLER') === reseller).map((r) => <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>)}
                        {custom.map((r) => <option key={r.id} value={`custom:${r.id}`}>{r.name}</option>)}
                      </Select>
                    </Td>
                    <Td>
                      {reseller ? (
                        <span className="text-sm">{scopeName(s)}</span>
                      ) : (
                        <Select aria-label={`Scope for ${s.name}`} value={s.branchId ?? ''} disabled={self || update.isPending} onChange={(e) => update.mutate({ id: s.id, branchId: e.target.value || null })} className="w-40">
                          <option value="">Entire ISP</option>
                          {branches.map((b) => <option key={b.id} value={b.id}>Branch: {b.name}</option>)}
                        </Select>
                      )}
                    </Td>
                    <Td>{s.totpEnabled ? <Badge tone="green">On</Badge> : <span className="text-slate-400">Off</span>}</Td>
                    <Td className="whitespace-nowrap text-xs text-slate-600 dark:text-slate-400">{s.lastLoginAt ? new Date(s.lastLoginAt).toLocaleString() : 'Never'}</Td>
                    <Td>{s.isActive ? <Badge tone="green">Active</Badge> : <Badge>Disabled</Badge>}</Td>
                    <Td className="space-x-1 whitespace-nowrap text-right">
                      <Button size="sm" variant="ghost" onClick={() => setOpen(open === s.id ? null : s.id)}>Sign-ins</Button>
                      {!self && s.totpEnabled && <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Reset 2FA for ${s.name}? They will be signed out and must set it up again.`)) reset2fa.mutate(s.id); }}>Reset 2FA</Button>}
                      {!self && <Button size="sm" variant="secondary" onClick={() => update.mutate({ id: s.id, isActive: !s.isActive })}>{s.isActive ? 'Disable' : 'Enable'}</Button>}
                    </Td>
                  </tr>
                  {open === s.id && <tr><td colSpan={7} className="bg-slate-50 px-5 py-3 dark:bg-slate-950"><SignIns id={s.id} /></td></tr>}
                </Fragment>
              );
            })}
          </TBody>
        </Table>
        <p className="mt-3 text-xs text-slate-500">{rows.length} of {all.length} staff. Changes to role or scope apply at their next request.</p>
      </Card>
    </>
  );
}
