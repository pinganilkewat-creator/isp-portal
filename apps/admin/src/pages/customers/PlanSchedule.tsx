import type { PlanDto, ScheduledPlanChangeDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { useState } from 'react';
import { Badge, useStaff } from '../../components/ui';

const TONE = { PENDING: 'amber', APPLIED: 'green', CANCELLED: 'slate', FAILED: 'red' } as const;

/** Upgrade or downgrade later: on a date, or when the current period ends. */
export function PlanScheduleCard({ customerId, planId, expiresAt }: { customerId: string; planId: string | null; expiresAt: string | null }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['plan-changes', customerId], queryFn: () => api.get<ScheduledPlanChangeDto[]>(`/plan-changes/customer/${customerId}`) });
  const plans = useQuery({ queryKey: ['plans', 'active'], queryFn: () => api.get<PlanDto[]>('/plans'), enabled: can('customers.write') });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ toPlanId: '', when: expiresAt ? 'expiry' : 'date', applyAt: '', note: '' });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['plan-changes', customerId] });
  const add = useMutation({
    mutationFn: () => api.post<ScheduledPlanChangeDto>(`/plan-changes/customer/${customerId}`, { toPlanId: f.toPlanId, when: f.when, ...(f.when === 'date' ? { applyAt: new Date(f.applyAt).toISOString() } : {}), note: f.note || undefined }),
    onSuccess: () => { setOpen(false); setF({ ...f, toPlanId: '', note: '' }); refresh(); },
  });
  const cancel = useMutation({ mutationFn: (id: string) => api.post(`/plan-changes/${id}/cancel`), onSuccess: refresh });
  const pending = list.data?.find((r) => r.status === 'PENDING');
  const rows = list.data ?? [];
  return (
    <Card title="Scheduled plan change" actions={can('customers.write') && !pending && <Button size="sm" variant="secondary" onClick={() => setOpen(!open)}><CalendarClock size={14} aria-hidden /> Schedule</Button>}>
      {pending && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40">
          <span>Moves to <strong>{pending.toPlan}</strong> {pending.atExpiry ? 'when the current period ends' : 'on'} <strong>{new Date(pending.applyAt).toLocaleString()}</strong>{pending.note ? ` · ${pending.note}` : ''}</span>
          {can('customers.write') && <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(pending.id)}>Cancel it</Button>}
        </div>
      )}
      {open && (
        <div className="mb-3 space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="New plan" htmlFor="ps-plan">
              <Select id="ps-plan" value={f.toPlanId} onChange={(e) => setF({ ...f, toPlanId: e.target.value })}>
                <option value="">Choose…</option>
                {plans.data?.filter((p) => p.id !== planId).map((p) => <option key={p.id} value={p.id}>{p.name} · NPR {p.price}</option>)}
              </Select>
            </Field>
            <Field label="When" htmlFor="ps-when">
              <Select id="ps-when" value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })}>
                {expiresAt && <option value="expiry">At expiry ({new Date(expiresAt).toLocaleDateString()})</option>}
                <option value="date">On a date</option>
              </Select>
            </Field>
            {f.when === 'date' && <Field label="Date and time" htmlFor="ps-at"><Input id="ps-at" type="datetime-local" value={f.applyAt} onChange={(e) => setF({ ...f, applyAt: e.target.value })} /></Field>}
          </div>
          <Field label="Note (optional)" htmlFor="ps-note"><Input id="ps-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Customer asked to upgrade after exams" /></Field>
          {add.error && <Alert>{errorMessage(add.error)}</Alert>}
          <div className="flex gap-2">
            <Button size="sm" disabled={!f.toPlanId || (f.when === 'date' && !f.applyAt)} loading={add.isPending} onClick={() => add.mutate()}>Schedule</Button>
            <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
          <p className="text-xs text-slate-500">Applied automatically (checked every 5 minutes). Online sessions get the new speed straight away, like a manual change.</p>
        </div>
      )}
      {rows.filter((r) => r !== pending).length > 0 ? (
        <ul className="space-y-1 text-sm">
          {rows.filter((r) => r !== pending).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={TONE[r.status]}>{r.status.toLowerCase()}</Badge>
              <span>{r.fromPlan ?? '—'} → {r.toPlan}</span>
              <span className="text-xs text-slate-500">{new Date(r.appliedAt ?? r.applyAt).toLocaleString()}{r.createdBy ? ` · by ${r.createdBy}` : ''}</span>
              {r.error && <span className="text-xs text-red-600">{r.error}</span>}
            </li>
          ))}
        </ul>
      ) : !pending && !open ? (
        <p className="text-sm text-slate-500">None. Use Schedule to change the plan later, e.g. at renewal.</p>
      ) : null}
    </Card>
  );
}
