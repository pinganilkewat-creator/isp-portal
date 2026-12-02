import type { ProvisionTemplateDto, TemplateParam } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge, Checkbox, formatDate, useStaff } from '../../components/ui';

const TYPES: TemplateParam['type'][] = ['xsd:string', 'xsd:unsignedInt', 'xsd:int', 'xsd:boolean', 'xsd:dateTime'];

function TemplateForm({ tpl, onDone }: { tpl: ProvisionTemplateDto | null; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: tpl?.name ?? '',
    description: tpl?.description ?? '',
    manufacturerPattern: tpl?.manufacturerPattern ?? '',
    productClassPattern: tpl?.productClassPattern ?? '',
    trigger: tpl?.trigger ?? 'BOOTSTRAP',
    enabled: tpl?.enabled ?? true,
  });
  const [params, setParams] = useState<TemplateParam[]>(tpl?.parameters ?? [{ path: 'InternetGatewayDevice.ManagementServer.PeriodicInformInterval', value: '3600', type: 'xsd:unsignedInt' }]);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, description: f.description || null, manufacturerPattern: f.manufacturerPattern || null, productClassPattern: f.productClassPattern || null, parameters: params };
      return tpl ? api.put(`/provision-templates/${tpl.id}`, body) : api.post('/provision-templates', body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['templates'] });
      onDone();
    },
  });
  const setParam = (i: number, p: Partial<TemplateParam>) => setParams(params.map((x, n) => (n === i ? { ...x, ...p } : x)));
  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="tp-name"><Input id="tp-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Inform every hour" /></Field>
        <Field label="Description" htmlFor="tp-desc"><Input id="tp-desc" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="Manufacturer matches (regex, optional)" htmlFor="tp-man"><Input id="tp-man" className="font-mono" value={f.manufacturerPattern} onChange={(e) => setF({ ...f, manufacturerPattern: e.target.value })} placeholder="All ONTs" /></Field>
        <Field label="Model matches (regex, optional)" htmlFor="tp-pc"><Input id="tp-pc" className="font-mono" value={f.productClassPattern} onChange={(e) => setF({ ...f, productClassPattern: e.target.value })} /></Field>
        <Field label="When" htmlFor="tp-when">
          <Select id="tp-when" value={f.trigger} onChange={(e) => setF({ ...f, trigger: e.target.value as 'BOOTSTRAP' | 'ALWAYS' })}>
            <option value="BOOTSTRAP">First contact and after a factory reset</option>
            <option value="ALWAYS">Every session (keeps the value enforced)</option>
          </Select>
        </Field>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Parameters to set</p>
        {params.map((p, i) => (
          <div key={i} className="flex flex-wrap gap-2">
            <Input aria-label="Path" className="min-w-64 flex-1 font-mono text-xs" value={p.path} onChange={(e) => setParam(i, { path: e.target.value.trim() })} />
            <Input aria-label="Value" className="w-40" value={p.value} onChange={(e) => setParam(i, { value: e.target.value })} />
            <Select aria-label="Type" className="w-40" value={p.type} onChange={(e) => setParam(i, { type: e.target.value as TemplateParam['type'] })}>
              {TYPES.map((t) => <option key={t} value={t}>{t.replace('xsd:', '')}</option>)}
            </Select>
            <Button type="button" variant="ghost" aria-label="Remove" onClick={() => setParams(params.filter((_, n) => n !== i))} disabled={params.length === 1}><Trash2 size={16} /></Button>
          </div>
        ))}
        <Button type="button" size="sm" variant="secondary" onClick={() => setParams([...params, { path: '', value: '', type: 'xsd:string' }])}><Plus size={14} /> Add parameter</Button>
      </div>
      <Checkbox id="tp-en" label="Enabled (pushed to GenieACS)" checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} />
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>{tpl ? 'Save and push' : 'Create and push'}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

export function TemplatesTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<ProvisionTemplateDto | 'new' | null>(null);
  const list = useQuery({ queryKey: ['templates'], queryFn: () => api.get<ProvisionTemplateDto[]>('/provision-templates') });
  const remove = useMutation({ mutationFn: (id: string) => api.request(`/provision-templates/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }) });
  const writable = can('devices.write');

  return (
    <div className="space-y-6">
      {editing && <Card title={editing === 'new' ? 'New provisioning template' : `Edit ${editing.name}`}><TemplateForm key={editing === 'new' ? 'new' : editing.id} tpl={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /></Card>}
      <Card title="Provisioning templates" actions={writable && !editing && <Button size="sm" onClick={() => setEditing('new')}>New template</Button>}>
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">Settings GenieACS applies to matching ONTs, such as the inform interval, NTP server or TR-069 credentials.</p>
        {remove.error && <div className="mb-4"><Alert>{errorMessage(remove.error)}</Alert></div>}
        <div className="space-y-3">
          {list.data?.length === 0 && <p className="text-sm text-slate-500">No templates yet.</p>}
          {list.data?.map((t) => (
            <div key={t.id} className="rounded-lg border border-slate-200 p-4 text-sm dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {t.name} {!t.enabled && <Badge>Off</Badge>} <Badge tone="indigo">{t.trigger === 'ALWAYS' ? 'Every session' : 'First contact'}</Badge>
                  {t.pushError ? <Badge tone="red">Not in GenieACS</Badge> : t.pushedAt && <Badge tone="green">In GenieACS</Badge>}
                </p>
                {writable && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="secondary" onClick={() => setEditing(t)}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => confirm(`Delete ${t.name}? GenieACS stops applying it.`) && remove.mutate(t.id)}>Delete</Button>
                  </div>
                )}
              </div>
              {t.pushError && <p className="mt-1 text-xs text-red-600">{t.pushError}</p>}
              <p className="mt-1 text-xs text-slate-500">{t.manufacturerPattern ? `Manufacturer /${t.manufacturerPattern}/i` : 'All ONTs'}{t.pushedAt && ` · pushed ${formatDate(t.pushedAt)}`}</p>
              <ul className="mt-2 space-y-0.5 font-mono text-xs text-slate-600 dark:text-slate-400">
                {t.parameters.map((p) => <li key={p.path}>{p.path} = {p.value}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
