import type { IncidentDto, RouterDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { Badge, useStaff } from '../../components/ui';

const SEVERITY_TONE: Record<string, 'red' | 'amber' | 'slate'> = { critical: 'red', major: 'amber', minor: 'slate' };
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} days`;
};

/** Open network incidents from LibreNMS/Zabbix (or added by hand), with outage SMS to affected customers. */
export function IncidentsCard() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['incidents', 'OPEN'], queryFn: () => api.get<IncidentDto[]>('/incidents', { state: 'OPEN' }), refetchInterval: 30_000 });
  const routers = useQuery({ queryKey: ['routers'], queryFn: () => api.get<RouterDto[]>('/routers'), enabled: can('network.write') });
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ title: '', routerId: '', severity: 'major' });
  const [area, setArea] = useState<Record<string, string>>({});
  const [notified, setNotified] = useState<Record<string, string>>({});
  const refresh = () => void qc.invalidateQueries({ queryKey: ['incidents'] });
  const create = useMutation({ mutationFn: () => api.post('/incidents', { title: f.title, routerId: f.routerId || null, severity: f.severity }), onSuccess: () => { setAdding(false); setF({ title: '', routerId: '', severity: 'major' }); refresh(); } });
  const resolve = useMutation({ mutationFn: (id: string) => api.post(`/incidents/${id}/resolve`), onSuccess: refresh });
  const notify = useMutation({
    mutationFn: (id: string) => api.post<{ affected: number; sent: number }>(`/incidents/${id}/notify`, { area: area[id] || null }),
    onSuccess: (r, id) => { setNotified((n) => ({ ...n, [id]: `Sent ${r.sent} of ${r.affected} customers.` })); refresh(); },
  });
  const writable = can('network.write');
  const items = list.data ?? [];

  return (
    <Card
      title={<span className="flex items-center gap-2">{items.length > 0 && <AlertTriangle size={16} className="text-amber-500" aria-hidden />}Network incidents</span>}
      actions={writable && !adding && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>Report outage</Button>}
    >
      {(list.error || create.error || resolve.error || notify.error) && <div className="mb-3"><Alert>{errorMessage(list.error ?? create.error ?? resolve.error ?? notify.error)}</Alert></div>}
      {adding && (
        <form onSubmit={(e) => { e.preventDefault(); if (f.title.trim().length >= 3) create.mutate(); }} className="mb-4 flex flex-wrap items-end gap-2">
          <Input aria-label="What is down" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Fibre cut near Baneshwor" className="min-w-56 flex-1" />
          <Select aria-label="Router" value={f.routerId} onChange={(e) => setF({ ...f, routerId: e.target.value })} className="w-44">
            <option value="">No router (general)</option>
            {routers.data?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
          <Select aria-label="Severity" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })} className="w-28">
            <option value="critical">Critical</option><option value="major">Major</option><option value="minor">Minor</option>
          </Select>
          <Button type="submit" size="sm" loading={create.isPending}>Add</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
        </form>
      )}
      {list.isLoading ? <p className="text-sm text-slate-500">Loading…</p> : items.length === 0 ? (
        <p className="text-sm text-slate-500">No open incidents. Alerts from LibreNMS or Zabbix show up here.</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {items.map((i) => (
            <li key={i.id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{i.title} <Badge tone={SEVERITY_TONE[i.severity] ?? 'slate'}>{i.severity}</Badge></p>
                  <p className="text-xs text-slate-500">
                    {i.source === 'manual' ? 'Reported by staff' : `From ${i.source}`}{i.host && ` · ${i.host}`}{i.routerName && ` · router ${i.routerName}`} · down {ago(i.startedAt)} · {i.affectedCustomers} customers on this router
                    {i.notifiedAt && ` · SMS sent to ${i.notifiedCount}`}
                  </p>
                  {notified[i.id] && <p className="mt-1 text-xs text-green-700 dark:text-green-400">{notified[i.id]}</p>}
                </div>
                {writable && (
                  <div className="flex flex-wrap items-center gap-2">
                    {i.routerId && i.affectedCustomers > 0 && (
                      <>
                        <Input aria-label="Area name for the SMS" value={area[i.id] ?? ''} onChange={(e) => setArea({ ...area, [i.id]: e.target.value })} placeholder="Area in SMS" className="h-8 w-32 text-xs" />
                        <Button size="sm" variant="secondary" loading={notify.isPending && notify.variables === i.id} onClick={() => { if (confirm(`Send an outage SMS to up to ${i.affectedCustomers} customers?`)) notify.mutate(i.id); }}>{i.notifiedAt ? 'SMS new customers' : 'SMS customers'}</Button>
                      </>
                    )}
                    <Button size="sm" variant="ghost" loading={resolve.isPending && resolve.variables === i.id} onClick={() => resolve.mutate(i.id)}>Resolved</Button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
