import { formatMinutes, jobDurations, TICKET_CATEGORIES, WORK_ACTION_LABELS, WORK_STATUS_LABELS, type MyJobs, type TicketDetail, type TicketListItem, type WorkReport, type WorkStatus } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, MapPin, Phone, Play, ThumbsDown, ThumbsUp, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, downloadCsv, EmptyRow, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

export const WORK_TONE: Record<WorkStatus, 'slate' | 'amber' | 'indigo' | 'green'> = { OPEN: 'slate', ASSIGNED: 'amber', ACCEPTED: 'indigo', ONGOING: 'indigo', COMPLETED: 'green' };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

export function WorkBadge({ t }: { t: Pick<TicketListItem, 'workStatus' | 'assignedToName'> }) {
  return <Badge tone={WORK_TONE[t.workStatus]}>{WORK_STATUS_LABELS[t.workStatus]}{t.assignedToName && t.workStatus !== 'OPEN' ? ` · ${t.assignedToName}` : ''}</Badge>;
}

export function useAssignableStaff() {
  const { api, can } = useStaff();
  return useQuery({ queryKey: ['job-staff'], queryFn: () => api.get<{ id: string; name: string; role: string; openJobs: number }[]>('/jobs/staff'), enabled: can('jobs.assign') });
}

type Step = 'accept' | 'decline' | 'start' | 'work-note' | 'complete' | 'reopen';
const STEP: Record<Step, { label: string; need: boolean; placeholder: string }> = {
  accept: { label: 'Accept', need: false, placeholder: 'Optional: when you will go' },
  decline: { label: 'Decline', need: true, placeholder: 'Why you can’t take it' },
  start: { label: 'Start work', need: false, placeholder: 'Optional: e.g. on site' },
  'work-note': { label: 'Add update', need: true, placeholder: 'e.g. waiting for connectors, customer not home' },
  complete: { label: 'Complete', need: true, placeholder: 'What was done (e.g. cable replaced, Rx -19 dBm, customer online)' },
  reopen: { label: 'Reopen', need: true, placeholder: 'Why it needs more work' },
};

/** The buttons a person may press on a job right now, with a remarks box. */
export function JobActions({ t, onDone, compact = false }: { t: TicketListItem; onDone(d?: TicketDetail): void; compact?: boolean }) {
  const { api, can, user } = useStaff();
  const [open, setOpen] = useState<Step | null>(null);
  const [remark, setRemark] = useState('');
  const mine = t.assignedToId === user?.id;
  const boss = can('jobs.assign');
  const run = useMutation({
    mutationFn: (s: Step) => api.post<TicketDetail>(`/tickets/${t.id}/${s}`, { remark: remark.trim() || null }),
    onSuccess: (d) => { setOpen(null); setRemark(''); onDone(d); },
  });
  if (!can('tickets.write')) return null;
  const steps: Step[] = [];
  if (t.workStatus === 'OPEN') steps.push('accept');
  if (t.workStatus === 'ASSIGNED' && mine) steps.push('accept', 'decline');
  if (t.workStatus === 'ACCEPTED' && (mine || boss)) steps.push('start', 'complete', 'work-note');
  if (t.workStatus === 'ONGOING' && (mine || boss)) steps.push('complete', 'work-note');
  if (t.workStatus === 'COMPLETED' && boss) steps.push('reopen');
  if (!steps.length) return null;
  const icon = { accept: <ThumbsUp size={14} />, decline: <ThumbsDown size={14} />, start: <Play size={14} />, complete: <CheckCircle2 size={14} />, 'work-note': null, reopen: <Undo2 size={14} /> };
  const go = (s: Step) => (STEP[s].need || s === 'complete' ? setOpen(s) : run.mutate(s));
  return (
    <div className={compact ? 'mt-3' : ''}>
      {run.error && <div className="mb-2"><Alert>{errorMessage(run.error)}</Alert></div>}
      {open ? (
        <div className="space-y-2">
          <textarea aria-label="Remarks" rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder={STEP[open].placeholder} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" autoFocus />
          <div className="flex gap-2">
            <Button size="sm" variant={open === 'decline' ? 'secondary' : 'primary'} loading={run.isPending} disabled={STEP[open].need && remark.trim().length < 3} onClick={() => run.mutate(open)}>{STEP[open].label}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setOpen(null); setRemark(''); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {steps.map((s, i) => (
            <Button key={s} size="sm" variant={i === 0 && s !== 'work-note' ? 'primary' : 'secondary'} loading={run.isPending && run.variables === s} onClick={() => go(s)}>
              {icon[s]} {s === 'accept' && t.workStatus === 'OPEN' ? 'Take this job' : STEP[s].label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Job panel on the ticket page: who has it, step times, assign (supervisors), actions, and the timeline. */
export function JobPanel({ t, onChange }: { t: TicketDetail; onChange(d: TicketDetail): void }) {
  const { api, can } = useStaff();
  const staff = useAssignableStaff();
  const assign = useMutation({ mutationFn: (assignedToId: string | null) => api.patch<TicketDetail>(`/tickets/${t.id}`, { assignedToId }), onSuccess: onChange });
  const d = jobDurations(t);
  return (
    <Card title="Job">
      <div className="space-y-4 text-sm">
        <div className="flex items-center justify-between"><WorkBadge t={t} /></div>
        {can('jobs.assign') ? (
          <Field label="Given to" htmlFor="job-to" hint={t.workStatus === 'COMPLETED' ? 'Reopen to give it to someone else' : 'They must accept it; choose “Anyone” to let any staff take it'}>
            <Select id="job-to" value={t.assignedToId ?? ''} disabled={t.workStatus === 'COMPLETED' || assign.isPending} onChange={(e) => assign.mutate(e.target.value || null)}>
              <option value="">Anyone (open job)</option>
              {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.openJobs} open</option>)}
            </Select>
          </Field>
        ) : (
          <p>Given to: <strong>{t.assignedToName ?? 'anyone'}</strong></p>
        )}
        {assign.error && <Alert>{errorMessage(assign.error)}</Alert>}
        {(t.site || t.customerPhone) && (
          <div className="space-y-1 text-slate-600 dark:text-slate-400">
            {t.site && <p className="flex items-start gap-1.5"><MapPin size={14} className="mt-0.5 shrink-0" aria-hidden /> {t.site}</p>}
            {t.customerPhone && <p className="flex items-center gap-1.5"><Phone size={14} aria-hidden /> <a href={`tel:${t.customerPhone}`} className="text-indigo-600 hover:underline dark:text-indigo-400">{t.customerPhone}</a></p>}
            {t.scheduledFor && <p className="flex items-center gap-1.5"><Clock size={14} aria-hidden /> Visit {when(t.scheduledFor)}</p>}
          </div>
        )}
        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-950">
          <dt className="text-slate-500">Time to accept</dt><dd className="text-right font-medium tabular-nums">{formatMinutes(d.toAccept)}</dd>
          <dt className="text-slate-500">Accepted → started</dt><dd className="text-right font-medium tabular-nums">{formatMinutes(d.toStart)}</dd>
          <dt className="text-slate-500">Working time</dt><dd className="text-right font-medium tabular-nums">{formatMinutes(d.working)}</dd>
          <dt className="text-slate-500">Opened → completed</dt><dd className="text-right font-semibold tabular-nums">{formatMinutes(d.total)}</dd>
        </dl>
        <JobActions t={t} onDone={(x) => x && onChange(x)} />
        <div>
          <p className="mb-2 font-medium">Timeline</p>
          <ol className="relative space-y-3 border-l border-slate-200 pl-4 dark:border-slate-700">
            {t.workLog.map((w, i) => {
              const prev = i > 0 ? t.workLog[i - 1].at : null;
              const gap = prev ? Math.round((Date.parse(w.at) - Date.parse(prev)) / 60_000) : null;
              const tone = w.action === 'COMPLETED' ? 'bg-green-500' : w.action === 'DECLINED' || w.action === 'REOPENED' ? 'bg-amber-500' : 'bg-indigo-500';
              return (
                <li key={w.id} className="relative">
                  <span className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full ${tone}`} aria-hidden />
                  <p className="text-xs"><span className="font-medium">{WORK_ACTION_LABELS[w.action]}</span>{w.staffName && ` · ${w.staffName}`}</p>
                  <p className="text-xs text-slate-500">{when(w.at)}{gap !== null && gap > 0 && ` · after ${formatMinutes(gap)}`}</p>
                  {w.remark && <p className="mt-0.5 whitespace-pre-line text-xs text-slate-700 dark:text-slate-300">“{w.remark}”</p>}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </Card>
  );
}

function JobCard({ t, onDone }: { t: TicketListItem; onDone(): void }) {
  return (
    <li className={`rounded-xl border bg-white p-4 dark:bg-slate-900 ${t.priority === 'URGENT' || t.priority === 'HIGH' ? 'border-amber-300 dark:border-amber-800' : 'border-slate-200 dark:border-slate-800'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <Link to={`/tickets/${t.id}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{t.subject}</Link>
          <p className="text-xs text-slate-500"><span className="font-mono">{t.number}</span> · {TICKET_CATEGORIES[t.category]}{t.priority !== 'NORMAL' && ` · ${t.priority.toLowerCase()} priority`}</p>
        </div>
        <WorkBadge t={t} />
      </div>
      <div className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-400">
        {t.customerName && <p>{t.customerName}{t.customerPhone && <> · <a href={`tel:${t.customerPhone}`} className="text-indigo-600 dark:text-indigo-400">{t.customerPhone}</a></>}</p>}
        {t.site && <p className="flex items-start gap-1"><MapPin size={14} className="mt-0.5 shrink-0" aria-hidden /> {t.site}</p>}
        {t.scheduledFor && <p className="flex items-center gap-1"><Clock size={14} aria-hidden /> Visit {when(t.scheduledFor)}</p>}
        {t.workStatus === 'COMPLETED' && <p className="text-xs">Completed {when(t.completedAt)} · took {formatMinutes(jobDurations(t).total)}</p>}
      </div>
      <JobActions t={t} onDone={onDone} compact />
    </li>
  );
}

function Section({ title, hint, items, onDone, empty }: { title: string; hint: string; items: TicketListItem[]; onDone(): void; empty: string }) {
  return (
    <section>
      <h2 className="text-base font-semibold">{title} <span className="text-sm font-normal text-slate-500">({items.length})</span></h2>
      <p className="mb-3 text-sm text-slate-500">{hint}</p>
      {items.length ? <ul className="grid gap-3 md:grid-cols-2">{items.map((t) => <JobCard key={t.id} t={t} onDone={onDone} />)}</ul> : <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-sm text-slate-500 dark:border-slate-800">{empty}</p>}
    </section>
  );
}

/** Staff: jobs given to me, what I'm working on, jobs anyone can take, and what I finished. */
export function MyJobsPage() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const r = useQuery({ queryKey: ['my-jobs'], queryFn: () => api.get<MyJobs>('/jobs/mine'), refetchInterval: 30_000 });
  const refresh = () => { for (const k of ['my-jobs', 'tickets']) void qc.invalidateQueries({ queryKey: [k] }); };
  if (!r.data) return <>{r.error ? <Alert>{errorMessage(r.error)}</Alert> : <p className="text-sm text-slate-500">Loading…</p>}</>;
  const d = r.data;
  return (
    <>
      <PageHeader title="My jobs" description="Accept the jobs given to you, start them, and complete them with remarks. Your supervisor sees every step and its time." />
      <div className="space-y-8">
        <Section title="For you to accept" hint="Given to you. Accept, or decline with a reason so it can go to someone else." items={d.offered} onDone={refresh} empty="Nothing waiting for you." />
        <Section title="Working on" hint="Accepted by you. Press Start when you begin, add updates, and Complete with what was done." items={d.active} onDone={refresh} empty="No job in progress." />
        <Section title="Open jobs — anyone can take" hint="Not given to anyone yet. The first person to take one gets it." items={d.pool} onDone={refresh} empty="No open jobs." />
        <Section title="Done in the last 30 days" hint="" items={d.done} onDone={refresh} empty="Nothing completed yet." />
      </div>
    </>
  );
}

/** Supervisor: per-staff figures and every completed job with its times and remarks. */
export function WorkReportPage() {
  const { api } = useStaff();
  const staff = useAssignableStaff();
  const today = new Date(Date.now() + 345 * 60_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ from: new Date(Date.now() + 345 * 60_000 - 30 * 86_400_000).toISOString().slice(0, 10), to: today, staffId: '' });
  const r = useQuery({ queryKey: ['work-report', f], queryFn: () => api.get<WorkReport>('/jobs/report', { ...f, staffId: f.staffId || undefined }) });
  const d = r.data;
  const totals = d ? { completed: d.staff.reduce((s, x) => s + x.completed, 0), open: d.staff.reduce((s, x) => s + x.open, 0), declined: d.staff.reduce((s, x) => s + x.declined, 0) } : null;
  return (
    <>
      <PageHeader title="Staff work report" description="Who accepted and completed which jobs, how long each step took, and their remarks" />
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <Field label="From" htmlFor="wr-f"><Input id="wr-f" type="date" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="To" htmlFor="wr-t"><Input id="wr-t" type="date" value={f.to} max={today} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        <Field label="Staff" htmlFor="wr-s"><Select id="wr-s" value={f.staffId} onChange={(e) => setF({ ...f, staffId: e.target.value })} className="w-52"><option value="">Everyone</option>{staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Button variant="secondary" disabled={!d?.jobs.length} onClick={() => downloadCsv(`work-report-${f.from}-${f.to}.csv`, [['Ticket', 'Subject', 'Kind', 'Customer', 'Staff', 'Opened', 'Accepted', 'Started', 'Completed', 'Time to accept (min)', 'Working (min)', 'Total (min)', 'Remarks'], ...d!.jobs.map((j) => { const t = jobDurations(j); return [j.number, j.subject, TICKET_CATEGORIES[j.category], j.customerName, j.assignedToName, j.createdAt, j.acceptedAt, j.startedAt, j.completedAt, t.toAccept, t.working, t.total, j.completedRemark]; })])}>CSV</Button>
      </div>
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      {totals && (
        <div className="mb-6 grid gap-4 sm:grid-cols-3">
          <StatTile label="Completed" value={totals.completed} tone="good" />
          <StatTile label="Open now (given to staff)" value={totals.open} />
          <StatTile label="Declined" value={totals.declined} tone={totals.declined ? 'warn' : undefined} />
        </div>
      )}
      <Card title="By staff" className="mb-6">
        <Table>
          <THead><Th>Staff</Th><Th className="text-right">Accepted</Th><Th className="text-right">Declined</Th><Th className="text-right">Completed</Th><Th className="text-right">Open now</Th><Th className="text-right">Avg. to accept</Th><Th className="text-right">Avg. working</Th><Th className="text-right">Avg. total</Th></THead>
          <TBody>
            {d?.staff.length === 0 && <EmptyRow cols={8}>No job activity in this period.</EmptyRow>}
            {d?.staff.map((s) => (
              <tr key={s.staffId}>
                <Td className="font-medium">{s.name}</Td>
                <Td className="text-right tabular-nums">{s.accepted}</Td>
                <Td className={`text-right tabular-nums ${s.declined ? 'text-amber-700' : ''}`}>{s.declined}</Td>
                <Td className="text-right font-semibold tabular-nums">{s.completed}</Td>
                <Td className="text-right tabular-nums">{s.open}</Td>
                <Td className="text-right tabular-nums">{formatMinutes(s.avgToAccept)}</Td>
                <Td className="text-right tabular-nums">{formatMinutes(s.avgWorking)}</Td>
                <Td className="text-right tabular-nums">{formatMinutes(s.avgTotal)}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
      <Card title="Completed jobs">
        <Table>
          <THead><Th>Job</Th><Th>Staff</Th><Th>Accepted</Th><Th>Completed</Th><Th className="text-right">To accept</Th><Th className="text-right">Working</Th><Th className="text-right">Total</Th><Th>Remarks</Th></THead>
          <TBody>
            {d?.jobs.length === 0 && <EmptyRow cols={8}>No completed jobs in this period.</EmptyRow>}
            {d?.jobs.map((j) => {
              const t = jobDurations(j);
              return (
                <tr key={j.id}>
                  <Td><Link to={`/tickets/${j.id}`} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">{j.subject}</Link><p className="text-xs text-slate-500"><span className="font-mono">{j.number}</span> · {TICKET_CATEGORIES[j.category]}{j.customerName && ` · ${j.customerName}`}</p></Td>
                  <Td>{j.assignedToName}</Td>
                  <Td className="whitespace-nowrap text-xs">{when(j.acceptedAt)}</Td>
                  <Td className="whitespace-nowrap text-xs">{when(j.completedAt)}</Td>
                  <Td className="text-right text-xs tabular-nums">{formatMinutes(t.toAccept)}</Td>
                  <Td className="text-right text-xs tabular-nums">{formatMinutes(t.working)}</Td>
                  <Td className="text-right text-xs font-medium tabular-nums">{formatMinutes(t.total)}</Td>
                  <Td className="max-w-xs text-xs">{j.completedRemark}</Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
