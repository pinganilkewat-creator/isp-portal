import type { CampaignDto, FirmwareFile } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Badge, EmptyRow, formatDate, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

interface Target {
  id: string;
  status: string;
  attempts: number;
  message: string | null;
  device: { serialNumber: string; productClass: string; softwareVersion: string | null };
}

const TONE = { DRAFT: 'slate', RUNNING: 'indigo', PAUSED: 'amber', DONE: 'green', CANCELLED: 'slate' } as const;

function CampaignForm({ files, onDone }: { files: FirmwareFile[]; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', fileId: '', targetVersion: '', manufacturerPattern: '', productClassPattern: '', batchSize: '10' });
  const create = useMutation({
    mutationFn: () => api.post('/firmware/campaigns', { ...f, batchSize: Number(f.batchSize), productClassPattern: f.productClassPattern || null }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      onDone();
    },
  });
  function pickFile(id: string) {
    const file = files.find((x) => x.id === id);
    setF({ ...f, fileId: id, targetVersion: file?.version ?? f.targetVersion, productClassPattern: file?.productClass ? `^${file.productClass}$` : f.productClassPattern });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (f.name && f.fileId && f.targetVersion && f.manufacturerPattern) create.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {create.error && <Alert>{errorMessage(create.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Campaign name" htmlFor="fc-name"><Input id="fc-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Firmware file (in GenieACS)" htmlFor="fc-file">
          <Select id="fc-file" value={f.fileId} onChange={(e) => pickFile(e.target.value)}>
            <option value="">Choose a file</option>
            {files.map((x) => <option key={x.id} value={x.id}>{x.id}{x.version ? ` (${x.version})` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Version after upgrade" htmlFor="fc-ver" hint="Success is confirmed when the ONT reports this SoftwareVersion">
          <Input id="fc-ver" value={f.targetVersion} onChange={(e) => setF({ ...f, targetVersion: e.target.value })} />
        </Field>
        <Field label="Manufacturer matches (regex)" htmlFor="fc-man"><Input id="fc-man" className="font-mono" value={f.manufacturerPattern} onChange={(e) => setF({ ...f, manufacturerPattern: e.target.value })} placeholder="huawei" /></Field>
        <Field label="Model matches (regex)" htmlFor="fc-pc"><Input id="fc-pc" className="font-mono" value={f.productClassPattern} onChange={(e) => setF({ ...f, productClassPattern: e.target.value })} placeholder="^HG8245H$" /></Field>
        <Field label="ONTs at a time" htmlFor="fc-batch"><Input id="fc-batch" type="number" min="1" max="500" value={f.batchSize} onChange={(e) => setF({ ...f, batchSize: e.target.value })} /></Field>
      </div>
      <p className="text-xs text-slate-500">The campaign is created as a draft listing every matching ONT. Nothing is sent until you start it.</p>
      <div className="flex gap-2">
        <Button type="submit" loading={create.isPending}>Create draft</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function Targets({ id }: { id: string }) {
  const { api } = useStaff();
  const t = useQuery({ queryKey: ['campaign-targets', id], queryFn: () => api.get<Target[]>(`/firmware/campaigns/${id}/targets`), refetchInterval: 15_000 });
  return (
    <ul className="max-h-60 divide-y divide-slate-100 overflow-auto text-xs dark:divide-slate-800">
      {t.data?.map((x) => (
        <li key={x.id} className="flex gap-3 py-1.5">
          <span className="w-20 font-medium">{x.status.toLowerCase()}</span>
          <span className="font-mono">{x.device.serialNumber}</span>
          <span className="text-slate-500">{x.device.productClass} · {x.device.softwareVersion ?? '?'}</span>
          <span className="flex-1 text-right text-slate-500">{x.message}</span>
        </li>
      ))}
    </ul>
  );
}

export function FirmwareTab() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const files = useQuery({ queryKey: ['fw-files'], queryFn: () => api.get<FirmwareFile[]>('/firmware/files') });
  const campaigns = useQuery({ queryKey: ['campaigns'], queryFn: () => api.get<CampaignDto[]>('/firmware/campaigns'), refetchInterval: 15_000 });
  const status = useMutation({
    mutationFn: ({ id, s }: { id: string; s: string }) => api.post(`/firmware/campaigns/${id}/status`, { status: s }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }),
  });
  const writable = can('devices.write');

  return (
    <div className="space-y-6">
      {(status.error || files.error) && <Alert>{errorMessage(status.error ?? files.error)}</Alert>}
      {adding && <Card title="New firmware campaign"><CampaignForm files={files.data ?? []} onDone={() => setAdding(false)} /></Card>}
      <Card title="Campaigns" actions={writable && !adding && <Button size="sm" onClick={() => setAdding(true)} disabled={!files.data?.length}>New campaign</Button>}>
        <Table>
          <THead>
            <Th>Campaign</Th>
            <Th>Progress</Th>
            <Th>Status</Th>
            <Th />
          </THead>
          <TBody>
            {campaigns.data?.length === 0 && <EmptyRow cols={4}>No campaigns yet.</EmptyRow>}
            {campaigns.data?.map((c) => [
              <tr key={c.id}>
                <Td>
                  <p className="font-medium">{c.name}</p>
                  <p className="font-mono text-xs text-slate-500">{c.fileId} → {c.targetVersion}</p>
                </Td>
                <Td className="text-xs tabular-nums">
                  {c.counts.SUCCESS} upgraded · {c.counts.QUEUED} in progress · {c.counts.PENDING} waiting
                  {c.counts.FAILED > 0 && <span className="text-red-600"> · {c.counts.FAILED} failed</span>}
                  {c.counts.SKIPPED > 0 && <span className="text-slate-500"> · {c.counts.SKIPPED} skipped</span>}
                </Td>
                <Td><Badge tone={TONE[c.status]}>{c.status.toLowerCase()}</Badge></Td>
                <Td className="space-x-1 whitespace-nowrap text-right">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(open === c.id ? null : c.id)}>ONTs</Button>
                  {writable && (c.status === 'DRAFT' || c.status === 'PAUSED') && (
                    <Button size="sm" onClick={() => confirm(`Start sending ${c.fileId} to ${c.counts.PENDING} ONTs, ${c.batchSize} at a time?`) && status.mutate({ id: c.id, s: 'RUNNING' })}>Start</Button>
                  )}
                  {writable && c.status === 'RUNNING' && <Button size="sm" variant="secondary" onClick={() => status.mutate({ id: c.id, s: 'PAUSED' })}>Pause</Button>}
                  {writable && !['DONE', 'CANCELLED'].includes(c.status) && <Button size="sm" variant="ghost" onClick={() => confirm('Cancel this campaign?') && status.mutate({ id: c.id, s: 'CANCELLED' })}>Cancel</Button>}
                </Td>
              </tr>,
              open === c.id && (
                <tr key={`${c.id}-t`}>
                  <td colSpan={4} className="bg-slate-50 px-5 py-3 dark:bg-slate-950"><Targets id={c.id} /></td>
                </tr>
              ),
            ])}
          </TBody>
        </Table>
      </Card>
      <Card title="Firmware files in GenieACS">
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Upload firmware to GenieACS (its UI, or a PUT to the NBI /files endpoint) with file type "1 Firmware Upgrade Image" and a version.</p>
        <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {files.data?.length === 0 && <li className="py-2 text-slate-500">No files yet</li>}
          {files.data?.map((x) => (
            <li key={x.id} className="flex justify-between gap-3 py-2">
              <span className="font-mono text-xs">{x.id}</span>
              <span className="text-xs text-slate-500">{[x.productClass, x.version, `${Math.round(x.length / 1024)} KB`, x.uploadDate && formatDate(x.uploadDate)].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
