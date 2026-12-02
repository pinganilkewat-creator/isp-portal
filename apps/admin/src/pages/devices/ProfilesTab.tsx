import { RX_UNIT_LABELS, type DeviceProfileFields, type RxUnit } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Badge, useStaff } from '../../components/ui';

type Profile = DeviceProfileFields & { id: string; builtIn: boolean };

const PATHS: [keyof DeviceProfileFields, string][] = [
  ['rxPowerPath', 'Rx power'],
  ['txPowerPath', 'Tx power'],
  ['wifi24SsidPath', '2.4 GHz Wi-Fi name'],
  ['wifi24PasswordPath', '2.4 GHz Wi-Fi password'],
  ['wifi5SsidPath', '5 GHz Wi-Fi name'],
  ['wifi5PasswordPath', '5 GHz Wi-Fi password'],
  ['hostsPath', 'Connected devices table'],
  ['pppUsernamePath', 'PPPoE username'],
  ['wanIpPath', 'WAN IP'],
  ['pppPasswordPath', 'PPPoE password (write-only)'],
  ['wanVlanPath', 'WAN VLAN ID'],
  ['uptimePath', 'Uptime'],
  ['temperaturePath', 'Optical temperature (°C)'],
];

function ProfileForm({ profile, onDone }: { profile: Profile | null; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState<DeviceProfileFields>(
    profile ?? {
      name: '',
      manufacturerPattern: '',
      productClassPattern: null,
      dataModel: 'TR098',
      rxPowerPath: null,
      txPowerPath: null,
      rxUnit: 'dbm',
      wifi24SsidPath: null,
      wifi24PasswordPath: null,
      wifi5SsidPath: null,
      wifi5PasswordPath: null,
      hostsPath: null,
      pppUsernamePath: null,
      wanIpPath: null,
      pppPasswordPath: null,
      wanVlanPath: null,
      uptimePath: null,
      temperaturePath: null,
      priority: 20,
    },
  );
  const set = <K extends keyof DeviceProfileFields>(k: K, v: DeviceProfileFields[K]) => setF({ ...f, [k]: v });
  const save = useMutation({
    mutationFn: () => {
      const { ...body } = f as Profile;
      delete (body as Partial<Profile>).id;
      delete (body as Partial<Profile>).builtIn;
      for (const k of Object.keys(body) as (keyof typeof body)[]) if (body[k] === '') (body as Record<string, unknown>)[k] = null;
      return profile ? api.patch(`/device-profiles/${profile.id}`, body) : api.post('/device-profiles', body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['device-profiles'] });
      onDone();
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (f.name.trim() && f.manufacturerPattern.trim()) save.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="pf-name"><Input id="pf-name" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Manufacturer matches (regex)" htmlFor="pf-man" hint="Compared with DeviceID.Manufacturer">
          <Input id="pf-man" className="font-mono" value={f.manufacturerPattern} onChange={(e) => set('manufacturerPattern', e.target.value)} placeholder="huawei" />
        </Field>
        <Field label="Model matches (optional regex)" htmlFor="pf-pc" hint="Compared with ProductClass">
          <Input id="pf-pc" className="font-mono" value={f.productClassPattern ?? ''} onChange={(e) => set('productClassPattern', e.target.value || null)} placeholder="HG8546M" />
        </Field>
        <Field label="Data model" htmlFor="pf-dm">
          <Select id="pf-dm" value={f.dataModel} onChange={(e) => set('dataModel', e.target.value as 'TR098' | 'TR181')}>
            <option value="TR098">TR-098 (InternetGatewayDevice.*)</option>
            <option value="TR181">TR-181 (Device.*)</option>
          </Select>
        </Field>
        <Field label="Rx/Tx unit" htmlFor="pf-unit">
          <Select id="pf-unit" value={f.rxUnit} onChange={(e) => set('rxUnit', e.target.value as RxUnit)}>
            {Object.entries(RX_UNIT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Priority" htmlFor="pf-pri" hint="Higher wins when several profiles match">
          <Input id="pf-pri" type="number" value={f.priority} onChange={(e) => set('priority', Number(e.target.value))} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {PATHS.map(([k, label]) => (
          <Field key={k} label={label} htmlFor={`pf-${k}`}>
            <Input id={`pf-${k}`} className="font-mono text-xs" value={(f[k] as string | null) ?? ''} onChange={(e) => set(k, (e.target.value || null) as never)} placeholder="Path; * matches any instance" />
          </Field>
        ))}
      </div>
      <p className="text-xs text-slate-500">Saving updates the GenieACS refresh provision so ONTs report these values at most an hour old.</p>
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>{profile ? 'Save profile' : 'Add profile'}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

export function ProfilesTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Profile | 'new' | null>(null);
  const list = useQuery({ queryKey: ['device-profiles'], queryFn: () => api.get<Profile[]>('/device-profiles') });
  const install = useMutation({ mutationFn: () => api.post<{ profiles: number }>('/device-profiles/install-refresh') });
  const remove = useMutation({ mutationFn: (id: string) => api.request(`/device-profiles/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['device-profiles'] }) });
  const writable = can('devices.write');

  return (
    <div className="space-y-6">
      <Alert tone="info">
        Vendors move parameters between models and firmware. If an ONT shows no Rx power or Wi-Fi, open it, use the parameter browser to find the right path, and
        add a profile for that model with a higher priority.
      </Alert>
      {editing && <Card title={editing === 'new' ? 'New profile' : `Edit ${editing.name}`}><ProfileForm key={editing === 'new' ? 'new' : editing.id} profile={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /></Card>}
      <Card
        title="Vendor profiles"
        actions={
          writable && (
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" loading={install.isPending} onClick={() => install.mutate()}>Reinstall GenieACS provision</Button>
              {!editing && <Button size="sm" onClick={() => setEditing('new')}>New profile</Button>}
            </div>
          )
        }
      >
        {install.data && <div className="mb-4"><Alert tone="success">Refresh provision installed for {install.data.profiles} profiles.</Alert></div>}
        {(install.error || remove.error) && <div className="mb-4"><Alert>{errorMessage(install.error ?? remove.error)}</Alert></div>}
        <div className="space-y-3">
          {list.data?.map((p) => (
            <div key={p.id} className="rounded-lg border border-slate-200 p-4 text-sm dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {p.name} {p.builtIn && <Badge>Built in</Badge>} <Badge tone="indigo">{p.dataModel === 'TR181' ? 'TR-181' : 'TR-098'}</Badge>
                </p>
                {writable && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="secondary" onClick={() => setEditing(p)}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => confirm(`Delete profile ${p.name}?`) && remove.mutate(p.id)}>Delete</Button>
                  </div>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Manufacturer <code className="font-mono">/{p.manufacturerPattern}/i</code>
                {p.productClassPattern && <> · model <code className="font-mono">/{p.productClassPattern}/i</code></>} · Rx in {RX_UNIT_LABELS[p.rxUnit]} · priority {p.priority}
              </p>
              <p className="mt-1 break-all font-mono text-xs text-slate-600 dark:text-slate-400">{p.rxPowerPath ?? 'No Rx path'}</p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
