import { nepalToday, WALLET_TXN_LABELS, type BranchDto, type CloseSummary, type Paginated, type ResellerDto, type WalletDto, type WalletRequestDto, type WalletTxnDto, type WalletTxnType } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Badge, downloadCsv, EmptyRow, npr, Pagination, StatTile, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

type Section = 'balances' | 'ledger' | 'transfer' | 'requests' | 'approvals' | 'close' | 'report';
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const OWNER: Record<string, string> = { ISP: 'ISP', BRANCH: 'Branch', RESELLER: 'Reseller', STAFF: 'Staff cash' };

function useWallets() {
  const { api } = useStaff();
  return useQuery({ queryKey: ['wallets'], queryFn: () => api.get<{ items: WalletDto[]; totals: { balance: string; available: string; wallets: number; waiting: number } }>('/wallets') });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['wallets', 'wallet-ledger', 'wallet-requests', 'wallet-close', 'resellers']) void qc.invalidateQueries({ queryKey: [k] });
  };
}

function WalletRow({ w }: { w: WalletDto }) {
  const { api, can } = useStaff();
  const refresh = useInvalidate();
  const [open, setOpen] = useState<'limits' | 'adjust' | null>(null);
  const [lim, setLim] = useState({ credit: w.creditLimit, alert: w.lowBalanceAlert ?? '' });
  const [adj, setAdj] = useState({ amount: '', note: '' });
  const update = useMutation({ mutationFn: (b: object) => api.patch(`/wallets/${w.id}`, b), onSuccess: () => { setOpen(null); refresh(); } });
  const adjust = useMutation({ mutationFn: () => api.post(`/wallets/${w.id}/adjust`, { amount: Number(adj.amount), note: adj.note }), onSuccess: () => { setOpen(null); setAdj({ amount: '', note: '' }); refresh(); } });
  const admin = can('billing.admin');
  return (
    <Fragment>
      <tr>
        <Td className="min-w-[11rem]">
          <p className="font-medium">{w.name}</p>
          <p className="text-xs text-slate-500">{OWNER[w.ownerType]} · {w.kind === 'cash' ? 'cash to hand over' : 'prepaid float'}</p>
          <div className="mt-1 flex flex-wrap gap-1">{w.status === 'ACTIVE' ? <Badge tone="green">Active</Badge> : <Badge tone="red">Suspended</Badge>}{w.low && <Badge tone="amber">Below alert</Badge>}{w.pendingRequests > 0 && <Badge tone="indigo">{w.pendingRequests} waiting</Badge>}</div>
        </Td>
        <Td className={`text-right tabular-nums ${Number(w.balance) < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{npr(w.balance)}</Td>
        <Td className="text-right tabular-nums">{npr(w.creditLimit)}</Td>
        <Td className="text-right font-medium tabular-nums">{npr(w.available)}</Td>
        <Td className="whitespace-nowrap text-right">
          {admin && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setOpen(open === 'limits' ? null : 'limits')}>Limits</Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(open === 'adjust' ? null : 'adjust')}>{w.ownerType === 'ISP' ? 'Add money' : 'Adjust'}</Button>
              {w.ownerType !== 'ISP' && <Button size="sm" variant="ghost" onClick={() => update.mutate({ status: w.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}>{w.status === 'ACTIVE' ? 'Suspend' : 'Activate'}</Button>}
            </>
          )}
        </Td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5} className="bg-slate-50 px-5 py-3 dark:bg-slate-950">
            {(update.error || adjust.error) && <div className="mb-2"><Alert>{errorMessage(update.error ?? adjust.error)}</Alert></div>}
            {open === 'limits' ? (
              <form onSubmit={(e) => { e.preventDefault(); update.mutate({ creditLimit: Number(lim.credit || 0), lowBalanceAlert: lim.alert === '' ? null : Number(lim.alert) }); }} className="flex flex-wrap items-end gap-2">
                <Field label="Credit limit (may go this far below zero)" htmlFor={`cl-${w.id}`}><Input id={`cl-${w.id}`} type="number" min="0" step="0.01" value={lim.credit} onChange={(e) => setLim({ ...lim, credit: e.target.value })} className="w-40" /></Field>
                <Field label="Alert staff below" htmlFor={`la-${w.id}`} hint="Empty = no alert"><Input id={`la-${w.id}`} type="number" min="0" step="0.01" value={lim.alert} onChange={(e) => setLim({ ...lim, alert: e.target.value })} className="w-40" /></Field>
                <Button size="sm" type="submit" loading={update.isPending}>Save</Button>
              </form>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); if (Number(adj.amount) && adj.note.trim()) adjust.mutate(); }} className="flex flex-wrap items-end gap-2">
                <Field label={w.ownerType === 'ISP' ? 'Amount to add (negative to take out)' : 'Amount (+ adds, − takes out)'} htmlFor={`ad-${w.id}`}><Input id={`ad-${w.id}`} type="number" step="0.01" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} className="w-40" /></Field>
                <Field label="Why" htmlFor={`an-${w.id}`}><Input id={`an-${w.id}`} value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} placeholder={w.ownerType === 'ISP' ? 'Cash deposited' : 'Correction'} className="w-64" /></Field>
                <Button size="sm" type="submit" loading={adjust.isPending} disabled={!Number(adj.amount) || !adj.note.trim()}>Save</Button>
              </form>
            )}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function CreateWallet() {
  const { api } = useStaff();
  const refresh = useInvalidate();
  const [f, setF] = useState({ ownerType: 'STAFF', ownerId: '' });
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.get<{ id: string; name: string; isActive: boolean }[]>('/staff') });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches') });
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers') });
  const create = useMutation({ mutationFn: () => api.post('/wallets', f), onSuccess: () => { setF({ ...f, ownerId: '' }); refresh(); } });
  const owners = f.ownerType === 'STAFF' ? (staff.data ?? []).filter((s) => s.isActive) : f.ownerType === 'BRANCH' ? (branches.data ?? []) : (resellers.data ?? []);
  return (
    <Card title="Create wallet">
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">A staff wallet tracks the cash they collect until the daily close. A branch or reseller wallet is a prepaid float you top up from the ISP wallet.</p>
      {create.error && <div className="mb-3"><Alert>{errorMessage(create.error)}</Alert></div>}
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (f.ownerId) create.mutate(); }} className="flex flex-wrap items-end gap-2">
        <Field label="For" htmlFor="cw-type"><Select id="cw-type" value={f.ownerType} onChange={(e) => setF({ ownerType: e.target.value, ownerId: '' })} className="w-36"><option value="STAFF">Staff</option><option value="BRANCH">Branch</option><option value="RESELLER">Reseller</option></Select></Field>
        <Field label="Who" htmlFor="cw-owner"><Select id="cw-owner" value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })} className="w-56"><option value="">Choose…</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        <Button type="submit" disabled={!f.ownerId} loading={create.isPending}>Create zero-balance wallet</Button>
      </form>
    </Card>
  );
}

function Balances() {
  const { can } = useStaff();
  const w = useWallets();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const d = w.data;
  const rows = (d?.items ?? []).filter((x) => (!q || x.name.toLowerCase().includes(q.toLowerCase()) || OWNER[x.ownerType].toLowerCase().includes(q.toLowerCase())) && (!status || x.status === status));
  return (
    <div className="space-y-6">
      {d && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Total balance" value={npr(d.totals.balance)} hint={`${d.totals.wallets} wallet${d.totals.wallets === 1 ? '' : 's'}`} />
          <StatTile label="Available to spend" value={npr(d.totals.available)} hint="Balance plus credit limits" />
          <StatTile label="Below their alert" value={d.items.filter((x) => x.low).length} tone={d.items.some((x) => x.low) ? 'warn' : undefined} />
          <StatTile label="Waiting for a decision" value={d.totals.waiting} hint={d.totals.waiting ? 'See approval queue' : 'Nothing pending'} />
        </div>
      )}
      <Card
        title="Wallet balances"
        actions={
          <div className="flex gap-2">
            <Input aria-label="Search" placeholder="Owner or type" value={q} onChange={(e) => setQ(e.target.value)} className="w-44" />
            <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-32"><option value="">All statuses</option><option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option></Select>
            <Button size="sm" variant="secondary" className="whitespace-nowrap" onClick={() => downloadCsv('wallets.csv', [['Owner', 'Type', 'Status', 'Balance', 'Credit limit', 'Available'], ...rows.map((x) => [x.name, OWNER[x.ownerType], x.status, x.balance, x.creditLimit, x.available])])}>Export CSV</Button>
          </div>
        }
      >
        {w.error && <Alert>{errorMessage(w.error)}</Alert>}
        <Table>
          <THead><Th>Owner</Th><Th className="text-right">Balance</Th><Th className="text-right">Credit limit</Th><Th className="text-right">Available</Th><Th /></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow cols={5}>No wallets.</EmptyRow>}
            {rows.map((x) => <WalletRow key={x.id} w={x} />)}
          </TBody>
        </Table>
      </Card>
      {can('billing.admin') && <CreateWallet />}
    </div>
  );
}

function Ledger() {
  const { api } = useStaff();
  const w = useWallets();
  const [f, setF] = useState({ walletId: '', type: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const r = useQuery({ queryKey: ['wallet-ledger', f, page], queryFn: () => api.get<Paginated<WalletTxnDto>>('/wallet-ledger', { ...f, page }), placeholderData: keepPreviousData });
  return (
    <Card
      title="Transaction ledger"
      actions={
        <div className="flex flex-wrap gap-2">
          <Select aria-label="Wallet" value={f.walletId} onChange={(e) => { setF({ ...f, walletId: e.target.value }); setPage(1); }} className="w-48"><option value="">All wallets</option>{w.data?.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>
          <Select aria-label="Type" value={f.type} onChange={(e) => { setF({ ...f, type: e.target.value }); setPage(1); }} className="w-40"><option value="">All types</option>{Object.entries(WALLET_TXN_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
          <Input aria-label="From" type="date" value={f.from} onChange={(e) => { setF({ ...f, from: e.target.value }); setPage(1); }} className="w-36" />
          <Input aria-label="To" type="date" value={f.to} onChange={(e) => { setF({ ...f, to: e.target.value }); setPage(1); }} className="w-36" />
          <Button size="sm" variant="secondary" disabled={!r.data?.items.length} onClick={() => downloadCsv('wallet-ledger.csv', [['When', 'Wallet', 'Type', 'Amount', 'Balance after', 'Other wallet', 'Note', 'By'], ...r.data!.items.map((x) => [x.createdAt, x.walletName, WALLET_TXN_LABELS[x.type as WalletTxnType], x.amount, x.balanceAfter, x.counterpartyName, x.note, x.byName])])}>Export page</Button>
        </div>
      }
    >
      <Table>
        <THead><Th>When</Th><Th>Wallet</Th><Th>Type</Th><Th className="text-right">Amount</Th><Th className="text-right">Balance after</Th><Th>Detail</Th></THead>
        <TBody>
          {r.data?.items.length === 0 && <EmptyRow cols={6}>No transactions.</EmptyRow>}
          {r.data?.items.map((x) => (
            <tr key={x.id}>
              <Td className="whitespace-nowrap text-xs">{when(x.createdAt)}</Td>
              <Td>{x.walletName}</Td>
              <Td>{WALLET_TXN_LABELS[x.type as WalletTxnType]}</Td>
              <Td className={`text-right tabular-nums ${Number(x.amount) < 0 ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>{Number(x.amount) > 0 ? '+' : ''}{npr(x.amount)}</Td>
              <Td className="text-right tabular-nums">{npr(x.balanceAfter)}</Td>
              <Td className="text-xs">{x.counterpartyName && <span>{Number(x.amount) < 0 ? 'to' : 'from'} {x.counterpartyName} · </span>}{x.note}{x.byName && <span className="text-slate-500"> · {x.byName}</span>}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
      {r.data && <Pagination page={page} pageSize={r.data.pageSize} total={r.data.total} onPage={setPage} />}
    </Card>
  );
}

function Transfer() {
  const { api } = useStaff();
  const w = useWallets();
  const refresh = useInvalidate();
  const [f, setF] = useState({ fromId: '', toId: '', amount: '', note: '' });
  const go = useMutation({ mutationFn: () => api.post('/wallets/transfer', { ...f, amount: Number(f.amount), note: f.note || null }), onSuccess: () => { setF({ ...f, amount: '', note: '' }); refresh(); } });
  const list = w.data?.items ?? [];
  const from = list.find((x) => x.id === f.fromId);
  return (
    <Card title="Transfer balance">
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Move money between wallets, for example from the ISP wallet to a reseller's float, or from a branch to one of its staff. The sending wallet may go down to minus its credit limit, no further.</p>
      {go.error && <div className="mb-3"><Alert>{errorMessage(go.error)}</Alert></div>}
      {go.isSuccess && <div className="mb-3"><Alert tone="success">Transferred.</Alert></div>}
      <form onSubmit={(e) => { e.preventDefault(); go.mutate(); }} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="From" htmlFor="tr-from" hint={from ? `Available ${npr(from.available)}` : undefined}><Select id="tr-from" value={f.fromId} onChange={(e) => setF({ ...f, fromId: e.target.value })}><option value="">Choose…</option>{list.filter((x) => x.status === 'ACTIVE').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        <Field label="To" htmlFor="tr-to"><Select id="tr-to" value={f.toId} onChange={(e) => setF({ ...f, toId: e.target.value })}><option value="">Choose…</option>{list.filter((x) => x.id !== f.fromId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        <Field label="Amount (NPR)" htmlFor="tr-amt"><Input id="tr-amt" type="number" min="0.01" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Note" htmlFor="tr-note"><Input id="tr-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <div><Button type="submit" loading={go.isPending} disabled={!f.fromId || !f.toId || !(Number(f.amount) > 0)}>Transfer</Button></div>
      </form>
    </Card>
  );
}

function RequestList({ status, admin }: { status: string; admin: boolean }) {
  const { api, user } = useStaff();
  const refresh = useInvalidate();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const r = useQuery({ queryKey: ['wallet-requests', status], queryFn: () => api.get<WalletRequestDto[]>('/wallet-requests', { status }) });
  const decide = useMutation({ mutationFn: (b: { id: string; decision: 'approve' | 'reject' }) => api.post(`/wallet-requests/${b.id}/decide`, { decision: b.decision, note: notes[b.id] || null }), onSuccess: refresh });
  const label = { TOPUP: 'Top-up', CREDIT_LIMIT: 'Credit limit', DAILY_CLOSE: 'Daily close' };
  return (
    <>
      {decide.error && <div className="mb-3"><Alert>{errorMessage(decide.error)}</Alert></div>}
      <Table>
        <THead><Th>When</Th><Th>Wallet</Th><Th>What</Th><Th className="text-right">Amount</Th><Th>Status</Th>{admin && <Th />}</THead>
        <TBody>
          {r.data?.length === 0 && <EmptyRow cols={6}>Nothing here.</EmptyRow>}
          {r.data?.map((x) => (
            <tr key={x.id}>
              <Td className="whitespace-nowrap text-xs">{when(x.createdAt)}<p className="text-slate-500">{x.byName}</p></Td>
              <Td>{x.walletName}</Td>
              <Td className="text-xs">{label[x.kind]}{x.note && <p className="text-slate-500">{x.note}</p>}{x.kind === 'DAILY_CLOSE' && x.expected && <p>expected {npr(x.expected)} · difference <span className={Number(x.difference) < 0 ? 'text-red-600' : ''}>{npr(x.difference)}</span></p>}</Td>
              <Td className="text-right tabular-nums">{npr(x.amount)}</Td>
              <Td className="text-xs"><Badge tone={x.status === 'APPROVED' ? 'green' : x.status === 'REJECTED' ? 'red' : 'amber'}>{x.status.toLowerCase()}</Badge>{x.decidedByName && <p className="text-slate-500">{x.decidedByName}{x.decisionNote && `: ${x.decisionNote}`}</p>}</Td>
              {admin && (
                <Td className="whitespace-nowrap text-right">
                  {x.status === 'PENDING' && x.byName !== user?.name && (
                    <div className="flex items-center justify-end gap-1">
                      <Input aria-label="Note" placeholder="Note" value={notes[x.id] ?? ''} onChange={(e) => setNotes({ ...notes, [x.id]: e.target.value })} className="h-8 w-32 text-xs" />
                      <Button size="sm" onClick={() => decide.mutate({ id: x.id, decision: 'approve' })}>Approve</Button>
                      <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: x.id, decision: 'reject' })}>Reject</Button>
                    </div>
                  )}
                  {x.status === 'PENDING' && x.byName === user?.name && <span className="text-xs text-slate-500">Someone else must decide</span>}
                </Td>
              )}
            </tr>
          ))}
        </TBody>
      </Table>
    </>
  );
}

function Requests() {
  const { api } = useStaff();
  const refresh = useInvalidate();
  const [f, setF] = useState({ kind: 'TOPUP', amount: '', note: '' });
  const ask = useMutation({ mutationFn: () => api.post('/wallet-requests', { kind: f.kind, amount: Number(f.amount), note: f.note || null }), onSuccess: () => { setF({ ...f, amount: '', note: '' }); refresh(); } });
  return (
    <div className="space-y-6">
      <Card title="Credit limit and balance requests">
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Ask for a top-up of your wallet from the ISP, or a different credit limit. A billing admin approves it.</p>
        {ask.error && <div className="mb-3"><Alert>{errorMessage(ask.error)}</Alert></div>}
        {ask.isSuccess && <div className="mb-3"><Alert tone="success">Sent for approval.</Alert></div>}
        <form onSubmit={(e) => { e.preventDefault(); ask.mutate(); }} className="flex flex-wrap items-end gap-2">
          <Field label="I need" htmlFor="rq-kind"><Select id="rq-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} className="w-44"><option value="TOPUP">A top-up of</option><option value="CREDIT_LIMIT">A credit limit of</option></Select></Field>
          <Field label="Amount (NPR)" htmlFor="rq-amt"><Input id="rq-amt" type="number" min="1" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} className="w-36" /></Field>
          <Field label="Note" htmlFor="rq-note"><Input id="rq-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} className="w-64" /></Field>
          <Button type="submit" loading={ask.isPending} disabled={!(Number(f.amount) > 0)}>Send request</Button>
        </form>
      </Card>
      <Card title="My requests"><RequestList status="ALL" admin={false} /></Card>
    </div>
  );
}

function DailyClose() {
  const { api } = useStaff();
  const refresh = useInvalidate();
  const s = useQuery({ queryKey: ['wallet-close'], queryFn: () => api.get<CloseSummary>('/wallets/me/close') });
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const close = useMutation({ mutationFn: () => api.post('/wallet-requests', { kind: 'DAILY_CLOSE', amount: Number(counted), note: note || null }), onSuccess: () => { setCounted(''); setNote(''); refresh(); } });
  const d = s.data;
  if (!d) return <Card><p className="text-sm text-slate-500">{s.error ? errorMessage(s.error) : 'Loading…'}</p></Card>;
  const diff = counted === '' ? null : Number(counted) - Number(d.expected);
  return (
    <div className="space-y-6">
      {!d.walletId ? (
        <Alert tone="info">You have no cash wallet, so there is nothing to close. A billing admin can create one for you under Balances.</Alert>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <StatTile label="Cash expected" value={npr(d.expected)} hint="Everything since your last approved close" />
            <StatTile label="Cash taken today" value={npr(d.cashToday)} hint={`${d.paymentsToday} payment${d.paymentsToday === 1 ? '' : 's'}`} />
            <StatTile label="Last close" value={d.lastClose ? d.lastClose.status.toLowerCase() : '—'} hint={d.lastClose ? `${when(d.lastClose.at)} · counted ${npr(d.lastClose.counted)} of ${npr(d.lastClose.expected)}` : 'Never'} />
          </div>
          <Card title="Close today">
            {close.error && <div className="mb-3"><Alert>{errorMessage(close.error)}</Alert></div>}
            {d.pending ? (
              <p className="text-sm">Your close is waiting for approval. When it is approved, your cash wallet goes back to zero and the cash counts into the ISP wallet.</p>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); if (counted !== '') close.mutate(); }} className="space-y-3">
                <p className="text-sm text-slate-600 dark:text-slate-400">Count the cash you are handing over and enter it. Someone else approves it.</p>
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="Cash counted (NPR)" htmlFor="dc-amt"><Input id="dc-amt" type="number" min="0" step="0.01" value={counted} onChange={(e) => setCounted(e.target.value)} className="w-40" /></Field>
                  <Field label="Note" htmlFor="dc-note"><Input id="dc-note" value={note} onChange={(e) => setNote(e.target.value)} className="w-64" /></Field>
                  <Button type="submit" loading={close.isPending} disabled={counted === ''}>Submit daily close</Button>
                </div>
                {diff !== null && <p className={`text-sm ${diff === 0 ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400'}`}>{diff === 0 ? 'Matches what the system expects.' : `${diff > 0 ? 'More' : 'Less'} than expected by ${npr(Math.abs(diff))}.`}</p>}
              </form>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

interface ReportRow { walletId: string; name: string; ownerType: string; payments: number; collected: string; walletIn: string; walletOut: string; commission: string | null; closed: string }

function Report() {
  const { api } = useStaff();
  const today = nepalToday();
  const [f, setF] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const r = useQuery({ queryKey: ['wallet-report', f], queryFn: () => api.get<{ rows: ReportRow[] }>('/wallets/report', f), placeholderData: keepPreviousData });
  const rows = r.data?.rows ?? [];
  return (
    <Card
      title="Recharge and commission report"
      actions={
        <div className="flex gap-2">
          <Input aria-label="From" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} className="w-36" />
          <Input aria-label="To" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} className="w-36" />
          <Button size="sm" variant="secondary" className="whitespace-nowrap" disabled={!rows.length} onClick={() => downloadCsv(`wallet-report-${f.from}-${f.to}.csv`, [['Wallet', 'Type', 'Payments', 'Collected', 'Into wallet', 'Out of wallet', 'Commission', 'Closed'], ...rows.map((x) => [x.name, OWNER[x.ownerType], x.payments, x.collected, x.walletIn, x.walletOut, x.commission, x.closed])])}>Export CSV</Button>
        </div>
      }
    >
      {r.error && <Alert>{errorMessage(r.error)}</Alert>}
      <Table>
        <THead><Th>Wallet</Th><Th className="text-right">Payments</Th><Th className="text-right">Collected</Th><Th className="text-right">Into wallet</Th><Th className="text-right">Out of wallet</Th><Th className="text-right">Commission</Th><Th className="text-right">Cash closed</Th></THead>
        <TBody>
          {rows.length === 0 && <EmptyRow cols={7}>Nothing in this period.</EmptyRow>}
          {rows.map((x) => (
            <tr key={x.walletId}>
              <Td><p className="font-medium">{x.name}</p><p className="text-xs text-slate-500">{OWNER[x.ownerType]}</p></Td>
              <Td className="text-right tabular-nums">{x.payments}</Td>
              <Td className="text-right tabular-nums">{npr(x.collected)}</Td>
              <Td className="text-right tabular-nums">{npr(x.walletIn)}</Td>
              <Td className="text-right tabular-nums">{npr(x.walletOut)}</Td>
              <Td className="text-right tabular-nums">{x.commission ? npr(x.commission) : '—'}</Td>
              <Td className="text-right tabular-nums">{npr(x.closed)}</Td>
            </tr>
          ))}
        </TBody>
      </Table>
      <p className="mt-3 text-xs text-slate-500">Collected = completed payments the reseller or staff member took. Commission = what a reseller collected minus what came out of their wallet for it. Cash closed = cash handed over at approved daily closes.</p>
    </Card>
  );
}

export function WalletPage() {
  const { can } = useStaff();
  const [section, setSection] = useState<Section>('balances');
  const admin = can('billing.admin');
  const menu: { group: string; items: [Section, string, boolean][] }[] = [
    { group: 'Wallets', items: [['balances', 'Balances', true], ['ledger', 'Transaction ledger', true]] },
    { group: 'Money movement', items: [['transfer', 'Transfer balance', admin], ['requests', 'Credit limit & balance requests', can('billing.write')]] },
    { group: 'Control', items: [['approvals', 'Approval queue', admin], ['close', 'Daily close (staff)', can('billing.write')]] },
    { group: 'Reports', items: [['report', 'Recharge & commission report', can('reports.read')]] },
  ];
  return (
    <>
      <PageHeader title="Wallet & Recharge" description="Float for the ISP, branches and resellers; cash collected by staff; transfers, approvals and daily closes" />
      <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <Select aria-label="Wallet section" className="lg:hidden" value={section} onChange={(e) => setSection(e.target.value as Section)}>
          {menu.map((g) => (
            <optgroup key={g.group} label={g.group}>
              {g.items.filter(([, , ok]) => ok).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </optgroup>
          ))}
        </Select>
        <nav aria-label="Wallet sections" className="hidden h-fit lg:block rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
          {menu.map((g) => (
            <div key={g.group} className="mb-2">
              <p className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{g.group}</p>
              {g.items.filter(([, , ok]) => ok).map(([k, label]) => (
                <button key={k} type="button" onClick={() => setSection(k)} className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm ${section === k ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300' : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800/40'}`}>{label}</button>
              ))}
            </div>
          ))}
        </nav>
        <div>
          {section === 'balances' && <Balances />}
          {section === 'ledger' && <Ledger />}
          {section === 'transfer' && <Transfer />}
          {section === 'requests' && <Requests />}
          {section === 'approvals' && <Card title="Approval queue"><RequestList status="PENDING" admin /><details className="mt-4 text-sm"><summary className="cursor-pointer text-slate-500">Decided requests</summary><div className="mt-2"><RequestList status="ALL" admin={false} /></div></details></Card>}
          {section === 'close' && <DailyClose />}
          {section === 'report' && <Report />}
        </div>
      </div>
    </>
  );
}
