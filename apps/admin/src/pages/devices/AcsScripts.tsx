import type { AcsPresetDto, AcsProvisionDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, EmptyRow, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

const EXAMPLE_PROVISION = `// Runs inside GenieACS when a preset calls it.
// Example: set PPPoE from the tag "pppoe:<user>" and Wi-Fi defaults on first contact.
const now = Date.now();
declare("InternetGatewayDevice.ManagementServer.PeriodicInformInterval", {value: now}, {value: 300});
declare("InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.X_HW_VLAN", {value: now}, {value: 100});
`;

const textarea = 'block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-600 dark:bg-slate-900';

function ProvisionEditor({ p, onDone }: { p?: AcsProvisionDto; onDone(): void }) {
  const { api } = useStaff();
  const [name, setName] = useState(p?.name ?? '');
  const [script, setScript] = useState(p?.script ?? EXAMPLE_PROVISION);
  const save = useMutation({ mutationFn: () => api.put(`/acs/provisions/${encodeURIComponent(name)}`, { script }), onSuccess: onDone });
  return (
    <div className="mb-4 space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
      <Field label="Provision name" htmlFor="pv-n"><Input id="pv-n" value={name} disabled={Boolean(p)} onChange={(e) => setName(e.target.value.trim())} placeholder="auto-pppoe" className="w-64 font-mono" /></Field>
      <Field label="Script (JavaScript, GenieACS provision API: declare, ext, log…)" htmlFor="pv-s"><textarea id="pv-s" rows={12} value={script} onChange={(e) => setScript(e.target.value)} className={textarea} spellCheck={false} /></Field>
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2"><Button disabled={!name || !script.trim()} loading={save.isPending} onClick={() => save.mutate()}>Save to GenieACS</Button><Button variant="secondary" onClick={onDone}>Cancel</Button></div>
    </div>
  );
}

function PresetEditor({ p, provisions, onDone }: { p?: AcsPresetDto; provisions: string[]; onDone(): void }) {
  const { api } = useStaff();
  const [f, setF] = useState({
    name: p?.name ?? '',
    weight: String(p?.weight ?? 0),
    events: Object.keys(p?.events ?? { '0 BOOTSTRAP': true }).join(', '),
    precondition: p?.precondition ?? '{"_tags":{"$ne":"Provisioned"}}',
    configurations: JSON.stringify(p?.configurations ?? [{ type: 'provision', name: provisions[0] ?? 'auto-pppoe', args: null }, { type: 'add_tag', tag: 'Provisioned' }], null, 2),
  });
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      let configurations: unknown[];
      try {
        configurations = JSON.parse(f.configurations);
        if (!Array.isArray(configurations)) throw new Error();
      } catch {
        throw new Error('Configurations must be a JSON list');
      }
      const events = Object.fromEntries(f.events.split(',').map((s) => s.trim()).filter(Boolean).map((e) => [e, true]));
      return api.put(`/acs/presets/${encodeURIComponent(f.name)}`, { weight: Number(f.weight), events, precondition: f.precondition.trim(), configurations });
    },
    onSuccess: onDone,
    onError: (e) => setErr(errorMessage(e)),
  });
  return (
    <div className="mb-4 space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Preset name" htmlFor="ps-n"><Input id="ps-n" value={f.name} disabled={Boolean(p)} onChange={(e) => setF({ ...f, name: e.target.value.trim() })} className="font-mono" /></Field>
        <Field label="Weight (higher runs later)" htmlFor="ps-w"><Input id="ps-w" type="number" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} /></Field>
        <Field label="Events (comma separated)" htmlFor="ps-e" hint="0 BOOTSTRAP, 1 BOOT, 2 PERIODIC, 6 CONNECTION REQUEST"><Input id="ps-e" value={f.events} onChange={(e) => setF({ ...f, events: e.target.value })} /></Field>
      </div>
      <Field label="Precondition (GenieACS query, JSON; empty = every device)" htmlFor="ps-p"><Input id="ps-p" value={f.precondition} onChange={(e) => setF({ ...f, precondition: e.target.value })} className="font-mono text-xs" /></Field>
      <Field label="Configurations (JSON list)" htmlFor="ps-c" hint={`Provisions in GenieACS: ${provisions.join(', ') || 'none'}`}><textarea id="ps-c" rows={7} value={f.configurations} onChange={(e) => setF({ ...f, configurations: e.target.value })} className={textarea} spellCheck={false} /></Field>
      {err && <Alert>{err}</Alert>}
      <div className="flex gap-2"><Button disabled={!f.name} loading={save.isPending} onClick={() => { setErr(null); save.mutate(); }}>Save to GenieACS</Button><Button variant="secondary" onClick={onDone}>Cancel</Button></div>
    </div>
  );
}

/** GenieACS presets and provision scripts, edited directly (the templates above make simple ones for you). */
export function AcsScriptsCard() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const admin = can('settings.manage') && can('devices.write');
  const [edit, setEdit] = useState<{ kind: 'preset' | 'provision'; name?: string } | null>(null);
  const presets = useQuery({ queryKey: ['acs-presets'], queryFn: () => api.get<AcsPresetDto[]>('/acs/presets'), retry: false });
  const provisions = useQuery({ queryKey: ['acs-provisions'], queryFn: () => api.get<AcsProvisionDto[]>('/acs/provisions'), retry: false });
  const remove = useMutation({
    mutationFn: ({ kind, name }: { kind: 'preset' | 'provision'; name: string }) => api.request(`/acs/${kind}s/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['acs-presets'] }).then(() => qc.invalidateQueries({ queryKey: ['acs-provisions'] })),
  });
  const done = () => { setEdit(null); void qc.invalidateQueries({ queryKey: ['acs-presets'] }); void qc.invalidateQueries({ queryKey: ['acs-provisions'] }); };
  const provNames = provisions.data?.map((p) => p.name) ?? [];
  return (
    <>
      <Card title="GenieACS presets" actions={admin && <Button size="sm" onClick={() => setEdit({ kind: 'preset' })}>New preset</Button>}>
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">A preset decides when provisions run: on which events, for which devices. Example: on first contact (0 BOOTSTRAP) of an ONT not tagged Provisioned, run your provision and add the tag.</p>
        {edit?.kind === 'preset' && <PresetEditor p={presets.data?.find((x) => x.name === edit.name)} provisions={provNames} onDone={done} />}
        {(presets.error || remove.error) && <div className="mb-3"><Alert>{errorMessage(presets.error ?? remove.error)}</Alert></div>}
        <Table>
          <THead><Th>Name</Th><Th>Events</Th><Th>Precondition</Th><Th>Runs</Th><Th className="text-right">Weight</Th><Th /></THead>
          <TBody>
            {presets.data?.length === 0 && <EmptyRow cols={6}>No presets</EmptyRow>}
            {presets.data?.map((p) => (
              <tr key={p.name} className="align-top">
                <Td className="font-mono text-xs">{p.name} {p.managed && <Badge tone="slate">portal</Badge>}</Td>
                <Td className="text-xs">{Object.keys(p.events).join(', ') || '—'}</Td>
                <Td className="max-w-56 break-all font-mono text-xs">{p.precondition || '—'}</Td>
                <Td className="text-xs">{(p.configurations as { type?: string; name?: string; tag?: string }[]).map((c) => `${c.type}${c.name ? ` ${c.name}` : ''}${c.tag ? ` ${c.tag}` : ''}`).join(', ')}</Td>
                <Td className="text-right">{p.weight}</Td>
                <Td className="whitespace-nowrap">{admin && !p.managed && <><Button size="sm" variant="ghost" onClick={() => setEdit({ kind: 'preset', name: p.name })}>Edit</Button><Button size="sm" variant="ghost" onClick={() => confirm(`Delete preset ${p.name}?`) && remove.mutate({ kind: 'preset', name: p.name })}>Delete</Button></>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
      <Card title="GenieACS provision scripts" actions={admin && <Button size="sm" onClick={() => setEdit({ kind: 'provision' })}>New provision</Button>}>
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Scripts run inside GenieACS on the ONT's session. Ones marked "portal" are written by vendor profiles and provisioning templates; change them there.</p>
        {edit?.kind === 'provision' && <ProvisionEditor p={provisions.data?.find((x) => x.name === edit.name)} onDone={done} />}
        {provisions.error && <div className="mb-3"><Alert>{errorMessage(provisions.error)}</Alert></div>}
        <Table>
          <THead><Th>Name</Th><Th>Script</Th><Th /></THead>
          <TBody>
            {provisions.data?.length === 0 && <EmptyRow cols={3}>No provisions</EmptyRow>}
            {provisions.data?.map((p) => (
              <tr key={p.name} className="align-top">
                <Td className="font-mono text-xs">{p.name} {p.managed && <Badge tone="slate">portal</Badge>}</Td>
                <Td><pre className="max-h-24 max-w-xl overflow-auto whitespace-pre-wrap text-xs text-slate-600 dark:text-slate-400">{p.script.slice(0, 600)}</pre></Td>
                <Td className="whitespace-nowrap">{admin && !p.managed && <><Button size="sm" variant="ghost" onClick={() => setEdit({ kind: 'provision', name: p.name })}>Edit</Button><Button size="sm" variant="ghost" onClick={() => confirm(`Delete provision ${p.name}?`) && remove.mutate({ kind: 'provision', name: p.name })}>Delete</Button></>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
