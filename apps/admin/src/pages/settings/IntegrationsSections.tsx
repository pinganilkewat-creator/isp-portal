import { API_SCOPES, WEBHOOK_EVENTS, type ApiKeyDto, type Paginated, type WebhookDeliveryDto, type WebhookEndpointDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Link2 } from 'lucide-react';
import { Fragment, useState, type FormEvent } from 'react';
import { Badge, Checkbox, Pagination, Pills, StatTile, useStaff } from '../../components/ui';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const apiBase = () => `${window.location.origin}/api/v1`;

/** Shows a secret once with a copy button. */
function OnceSecret({ label, value, onDone }: { label: string; value: string; onDone(): void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-800 dark:bg-amber-950/30">
      <p className="font-medium">{label}</p>
      <p>Copy it now. It is stored only as a hash (keys) or encrypted (webhook secrets) and won't be shown again.</p>
      <div className="flex gap-2">
        <code className="flex-1 break-all rounded bg-white px-2 py-1.5 font-mono text-xs dark:bg-slate-900">{value}</code>
        <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard.writeText(value); setCopied(true); }}><Copy size={14} aria-hidden /> {copied ? 'Copied' : 'Copy'}</Button>
      </div>
      <Button size="sm" onClick={onDone}>I've saved it</Button>
    </div>
  );
}

// ───────────────────────── Webhooks ─────────────────────────

function EndpointForm({ endpoint, onDone }: { endpoint: WebhookEndpointDto | null; onDone(secret?: string): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ url: endpoint?.url ?? '', description: endpoint?.description ?? '', events: new Set(endpoint?.events ?? ['payment.completed', 'customer.created']) });
  const all = f.events.has('*');
  const save = useMutation({
    mutationFn: () => {
      const body = { url: f.url, description: f.description || null, events: [...f.events] };
      return endpoint ? api.patch(`/settings/webhooks/${endpoint.id}`, body) : api.post<{ secret: string }>('/settings/webhooks', body);
    },
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['webhooks'] }); onDone((r as { secret?: string }).secret); },
  });
  const toggle = (e: string) => setF((s) => { const n = new Set(s.events); n.delete('*'); if (n.has(e)) n.delete(e); else n.add(e); return { ...s, events: n }; });
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="URL" htmlFor="wh-url" hint="https only (http allowed to localhost for testing)"><Input id="wh-url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://example.com/hooks/isp" /></Field>
        <Field label="Description" htmlFor="wh-desc"><Input id="wh-desc" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Accounting system" /></Field>
      </div>
      <div>
        <Checkbox id="wh-all" label="Every event (including ones added later)" checked={all} onChange={(v) => setF({ ...f, events: new Set(v ? ['*'] : []) })} />
        {!all && (
          <div className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
            {WEBHOOK_EVENTS.map((e) => <Checkbox key={e.event} id={`wh-${e.event}`} label={`${e.label} (${e.event})`} checked={f.events.has(e.event)} onChange={() => toggle(e.event)} />)}
          </div>
        )}
      </div>
      <div className="flex gap-2"><Button type="submit" loading={save.isPending} disabled={!f.url || !f.events.size}>{endpoint ? 'Save' : 'Add endpoint'}</Button><Button type="button" variant="secondary" onClick={() => onDone()}>Cancel</Button></div>
    </form>
  );
}

function Deliveries({ endpoints }: { endpoints: WebhookEndpointDto[] }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [endpointId, setEndpointId] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const r = useQuery({ queryKey: ['webhook-deliveries', endpointId, status, page], queryFn: () => api.get<Paginated<WebhookDeliveryDto>>('/settings/webhook-deliveries', { endpointId, status, page }), placeholderData: keepPreviousData, refetchInterval: 15_000 });
  const again = useMutation({ mutationFn: (id: string) => api.post(`/settings/webhook-deliveries/${id}/redeliver`), onSuccess: () => void qc.invalidateQueries({ queryKey: ['webhook-deliveries'] }) });
  return (
    <Card
      title="Delivery log"
      actions={
        <div className="flex gap-2">
          <Select aria-label="Endpoint" value={endpointId} onChange={(e) => { setEndpointId(e.target.value); setPage(1); }} className="w-56"><option value="">All endpoints</option>{endpoints.map((e) => <option key={e.id} value={e.id}>{e.description || e.url}</option>)}</Select>
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-32"><option value="">Any status</option><option value="SUCCESS">Delivered</option><option value="PENDING">Retrying</option><option value="FAILED">Failed</option></Select>
        </div>
      }
    >
      {again.error && <Alert>{errorMessage(again.error)}</Alert>}
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">When</th><th className="pb-2 font-medium">Event</th><th className="pb-2 font-medium">Endpoint</th><th className="pb-2 font-medium">Result</th><th /></tr></thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {r.data?.items.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-slate-500">No deliveries yet.</td></tr>}
          {r.data?.items.map((d) => (
            <Fragment key={d.id}>
              <tr>
                <td className="whitespace-nowrap py-2 pr-3 text-xs">{when(d.createdAt)}</td>
                <td className="py-2 pr-3 font-mono text-xs">{d.event}</td>
                <td className="max-w-xs truncate py-2 pr-3 text-xs">{d.endpointUrl}</td>
                <td className="py-2 pr-3 text-xs">
                  <Badge tone={d.status === 'SUCCESS' ? 'green' : d.status === 'FAILED' ? 'red' : 'amber'}>{d.status === 'SUCCESS' ? 'delivered' : d.status === 'FAILED' ? 'failed' : 'retrying'}</Badge>
                  <span className="ml-2 text-slate-500">{d.responseCode ?? ''} {d.error ?? ''} · {d.attempts} attempt{d.attempts === 1 ? '' : 's'}{d.durationMs !== null && ` · ${d.durationMs} ms`}{d.nextAttemptAt && ` · next ${when(d.nextAttemptAt)}`}</span>
                </td>
                <td className="whitespace-nowrap py-2 text-right">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(open === d.id ? null : d.id)}>{open === d.id ? 'Hide' : 'Payload'}</Button>
                  {d.status !== 'SUCCESS' && <Button size="sm" variant="ghost" loading={again.isPending && again.variables === d.id} onClick={() => again.mutate(d.id)}>Send again</Button>}
                </td>
              </tr>
              {open === d.id && <tr><td colSpan={5} className="bg-slate-50 p-3 dark:bg-slate-950"><pre className="overflow-x-auto text-xs">{JSON.stringify(d.payload, null, 2)}</pre></td></tr>}
            </Fragment>
          ))}
        </tbody>
      </table>
      {r.data && <Pagination page={page} pageSize={r.data.pageSize} total={r.data.total} onPage={setPage} />}
    </Card>
  );
}

const VERIFY_EXAMPLE = `// Node.js: check a delivery before trusting it
const crypto = require('crypto');
function verify(req, rawBody, secret) {
  const ts = req.headers['x-webhook-timestamp'];
  const expected = 'v1=' + crypto.createHmac('sha256', secret).update(ts + '.' + rawBody).digest('hex');
  const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-webhook-signature']));
  const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300; // reject replays older than 5 minutes
  return ok && fresh;
}`;

export function WebhooksSection() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'endpoints' | 'log'>('endpoints');
  const [editing, setEditing] = useState<WebhookEndpointDto | 'new' | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [example, setExample] = useState(false);
  const list = useQuery({ queryKey: ['webhooks'], queryFn: () => api.get<WebhookEndpointDto[]>('/settings/webhooks') });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['webhooks'] });
  const update = useMutation({ mutationFn: (b: { id: string; isActive: boolean }) => api.patch(`/settings/webhooks/${b.id}`, { isActive: b.isActive }), onSuccess: refresh });
  const rotate = useMutation({ mutationFn: (id: string) => api.post<{ secret: string }>(`/settings/webhooks/${id}/rotate-secret`), onSuccess: (r) => setSecret(r.secret) });
  const test = useMutation({ mutationFn: (id: string) => api.post<WebhookDeliveryDto>(`/settings/webhooks/${id}/test`), onSuccess: () => { refresh(); void qc.invalidateQueries({ queryKey: ['webhook-deliveries'] }); } });
  const remove = useMutation({ mutationFn: (id: string) => api.request(`/settings/webhooks/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const eps = list.data ?? [];
  const err = list.error ?? update.error ?? rotate.error ?? test.error ?? remove.error;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-600 dark:text-slate-400">Send events (for example a new customer or a payment) to your own systems as signed JSON over HTTPS. Delivery is at-least-once and failed deliveries are retried for about 8 hours.</p>
        {!editing && <Button onClick={() => setEditing('new')} disabled={eps.length >= 10}>Add endpoint</Button>}
      </div>
      <Pills value={tab} onChange={setTab} options={[['endpoints', 'Endpoints'], ['log', 'Delivery log']]} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Endpoints" value={`${eps.length} / 10`} />
        <StatTile label="Active" value={eps.filter((e) => e.isActive).length} tone="good" />
        <StatTile label="Failing now" value={eps.filter((e) => e.failing > 0).length} tone={eps.some((e) => e.failing > 0) ? 'bad' : undefined} />
        <StatTile label="Event types" value={WEBHOOK_EVENTS.length} />
      </div>
      {err && <Alert>{errorMessage(err)}</Alert>}
      {secret && <OnceSecret label="Signing secret" value={secret} onDone={() => setSecret(null)} />}
      {test.data && <Alert tone={test.data.status === 'SUCCESS' ? 'success' : 'info'}>Test delivery: {test.data.status === 'SUCCESS' ? `delivered (${test.data.responseCode})` : `not delivered (${test.data.error ?? test.data.responseCode}); it will be retried`}.</Alert>}
      {editing && <Card title={editing === 'new' ? 'New endpoint' : 'Edit endpoint'}><EndpointForm endpoint={editing === 'new' ? null : editing} onDone={(s) => { setEditing(null); if (s) setSecret(s); }} /></Card>}
      {tab === 'endpoints' ? (
        eps.length === 0 ? (
          <Card><div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-slate-500"><Link2 size={28} aria-hidden /><p className="font-medium text-slate-700 dark:text-slate-300">No webhook endpoint yet</p><p>Add a URL to receive signed JSON for the events you choose.</p></div></Card>
        ) : (
          <Card>
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {eps.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{e.description || e.url}</p>
                    <p className="truncate font-mono text-xs text-slate-500">{e.url}</p>
                    <p className="text-xs text-slate-500">{e.events.includes('*') ? 'Every event' : `${e.events.length} event${e.events.length === 1 ? '' : 's'}`} · last 24 h: {e.delivered24h} delivered, {e.failed24h} failed{e.lastStatus && ` · last: ${e.lastStatus} ${when(e.lastDeliveryAt)}`}</p>
                  </div>
                  {e.failing > 0 && <Badge tone="red">{e.failing} failing</Badge>}
                  {e.isActive ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
                  <Button size="sm" variant="secondary" loading={test.isPending && test.variables === e.id} onClick={() => test.mutate(e.id)}>Send test</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(e)}>Edit</Button>
                  <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: e.id, isActive: !e.isActive })}>{e.isActive ? 'Turn off' : 'Turn on'}</Button>
                  <Button size="sm" variant="ghost" onClick={() => { if (confirm('Make a new signing secret? The old one stops working at once.')) rotate.mutate(e.id); }}>New secret</Button>
                  <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Delete ${e.url}?`)) remove.mutate(e.id); }}>Delete</Button>
                </li>
              ))}
            </ul>
          </Card>
        )
      ) : (
        <Deliveries endpoints={eps} />
      )}
      <Card title="Verify a delivery" actions={<button type="button" className="text-sm text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setExample(!example)}>{example ? 'Hide example' : 'Show example'}</button>}>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Every request carries <code className="font-mono text-xs">X-Webhook-Signature</code> (<code className="font-mono text-xs">v1=</code> + HMAC-SHA256 of <code className="font-mono text-xs">{'<X-Webhook-Timestamp>.<raw body>'}</code> with the endpoint secret), plus <code className="font-mono text-xs">X-Webhook-Event</code> and <code className="font-mono text-xs">X-Webhook-Id</code> (the same id on retries, so you can ignore repeats).
        </p>
        {example && <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{VERIFY_EXAMPLE}</pre>}
      </Card>
    </div>
  );
}

// ───────────────────────── API keys ─────────────────────────

function KeyForm({ onDone }: { onDone(key?: string): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', scopes: new Set<string>(['customers:read']), ips: '', rate: '60', expires: '' });
  const save = useMutation({
    mutationFn: () => api.post<{ key: string }>('/settings/api-keys', { name: f.name, scopes: [...f.scopes], allowedIps: f.ips.split(/[\s,]+/).filter(Boolean), rateLimitPerMin: Number(f.rate), expiresAt: f.expires ? new Date(`${f.expires}T23:59:59+05:45`).toISOString() : null }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['api-keys'] }); onDone(r.key); },
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Name" htmlFor="ak-name"><Input id="ak-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Accounting sync" /></Field>
        <Field label="Requests per minute" htmlFor="ak-rate"><Input id="ak-rate" type="number" min="1" max="600" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></Field>
        <Field label="Only from these addresses" htmlFor="ak-ips" hint="IPv4 or range like 203.0.113.0/24; empty = any"><Input id="ak-ips" value={f.ips} onChange={(e) => setF({ ...f, ips: e.target.value })} placeholder="203.0.113.10" /></Field>
        <Field label="Expires" htmlFor="ak-exp" hint="Empty = never"><Input id="ak-exp" type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} /></Field>
      </div>
      <div className="flex flex-wrap gap-4">{API_SCOPES.map((s) => <Checkbox key={s.scope} id={`ak-${s.scope}`} label={`${s.label} (${s.scope})`} checked={f.scopes.has(s.scope)} onChange={(v) => setF((x) => { const n = new Set(x.scopes); if (v) n.add(s.scope); else n.delete(s.scope); return { ...x, scopes: n }; })} />)}</div>
      <div className="flex gap-2"><Button type="submit" loading={save.isPending} disabled={f.name.trim().length < 2 || !f.scopes.size}>Create key</Button><Button type="button" variant="secondary" onClick={() => onDone()}>Cancel</Button></div>
    </form>
  );
}

const ROUTES: [string, string, string][] = [
  ['/me', 'any key', 'This key: name, scopes, limit'],
  ['/customers', 'customers:read', 'List customers (filters: status, plan_id, q, page, limit)'],
  ['/customers/:id', 'customers:read', 'One customer (id or account number)'],
  ['/invoices', 'invoices:read', 'List invoices (filters: status, customer_id, from, to)'],
  ['/invoices/:id', 'invoices:read', 'One invoice (id or number)'],
  ['/payments', 'payments:read', 'Completed payments (filters: customer_id, from, to)'],
];

export function ApiKeysSection() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api.get<ApiKeyDto[]>('/settings/api-keys') });
  const revoke = useMutation({ mutationFn: (id: string) => api.post(`/settings/api-keys/${id}/revoke`), onSuccess: () => void qc.invalidateQueries({ queryKey: ['api-keys'] }) });
  const k = keys.data ?? [];
  const active = k.filter((x) => !x.revokedAt && !(x.expiresAt && new Date(x.expiresAt) <= new Date()));
  const curl = `curl -H "Authorization: Bearer <your key>" ${apiBase()}/me`;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-600 dark:text-slate-400">Let your own systems read customers, invoices and payments through <code className="font-mono text-xs">/api/v1</code>. Send the key as <code className="font-mono text-xs">Authorization: Bearer &lt;key&gt;</code>. A key is read-only, limited to the scopes you pick and to its requests per minute, can be locked to your server's address, and can be revoked at any time. Treat it like a password.</p>
        {!adding && <Button onClick={() => setAdding(true)} disabled={active.length >= 20}><KeyRound size={14} aria-hidden /> Create key</Button>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Active keys" value={`${active.length} / 20`} />
        <StatTile label="Expiring in 14 days" value={active.filter((x) => x.expiresAt && new Date(x.expiresAt).getTime() - Date.now() < 14 * 86_400_000).length} />
        <StatTile label="Locked to addresses" value={active.filter((x) => x.allowedIps.length).length} />
        <StatTile label="Never used" value={active.filter((x) => !x.lastUsedAt).length} />
      </div>
      {revoke.error && <Alert>{errorMessage(revoke.error)}</Alert>}
      {newKey && <OnceSecret label="Your new API key" value={newKey} onDone={() => setNewKey(null)} />}
      {adding && <Card title="New API key"><KeyForm onDone={(key) => { setAdding(false); if (key) setNewKey(key); }} /></Card>}
      <Card>
        {k.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-slate-500"><KeyRound size={28} aria-hidden /><p className="font-medium text-slate-700 dark:text-slate-300">No API key yet</p><p>Create a key to let your own systems read customers and invoices.</p></div>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">Key</th><th className="pb-2 font-medium">Scopes</th><th className="pb-2 font-medium">Limits</th><th className="pb-2 font-medium">Last used</th><th /></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {k.map((x) => {
                const dead = Boolean(x.revokedAt) || Boolean(x.expiresAt && new Date(x.expiresAt) <= new Date());
                return (
                  <tr key={x.id} className={dead ? 'opacity-60' : ''}>
                    <td className="py-2 pr-3"><p className="font-medium">{x.name} {x.revokedAt ? <Badge tone="red">revoked</Badge> : dead ? <Badge>expired</Badge> : null}</p><p className="font-mono text-xs text-slate-500">isp_{x.prefix}_••••</p></td>
                    <td className="py-2 pr-3 font-mono text-xs">{x.scopes.join(', ')}</td>
                    <td className="py-2 pr-3 text-xs">{x.rateLimitPerMin}/min{x.allowedIps.length ? ` · ${x.allowedIps.join(', ')}` : ' · any address'}{x.expiresAt && ` · until ${x.expiresAt.slice(0, 10)}`}</td>
                    <td className="py-2 pr-3 text-xs">{x.lastUsedAt ? `${when(x.lastUsedAt)} from ${x.lastUsedIp}` : 'Never'}</td>
                    <td className="py-2 text-right">{!x.revokedAt && <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Revoke ${x.name}? Systems using it stop working at once.`)) revoke.mutate(x.id); }}>Revoke</Button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      <Card title="Quick start">
        <p className="text-sm">Base address: <code className="font-mono text-xs">{apiBase()}</code>. Read-only. Dates are ISO 8601.</p>
        <div className="mt-2 flex gap-2"><code className="flex-1 overflow-x-auto rounded bg-slate-100 px-2 py-1.5 font-mono text-xs dark:bg-slate-800">{curl}</code><Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(curl)}><Copy size={14} aria-hidden /> Copy</Button></div>
        <table className="mt-4 w-full text-sm">
          <thead className="text-left text-xs text-slate-500"><tr><th className="pb-2 font-medium">Method</th><th className="pb-2 font-medium">Path</th><th className="pb-2 font-medium">Scope</th><th className="pb-2 font-medium">What it returns</th></tr></thead>
          <tbody className="divide-y divide-slate-100 font-mono text-xs dark:divide-slate-800">{ROUTES.map(([p, s, w]) => <tr key={p}><td className="py-1.5">GET</td><td className="py-1.5">{p}</td><td className="py-1.5">{s}</td><td className="py-1.5 font-sans">{w}</td></tr>)}</tbody>
        </table>
        <p className="mt-3 text-xs text-slate-500">Errors come as <code className="font-mono">{'{ "error": { "code", "message", "request_id" } }'}</code>: invalid_api_key (401), ip_not_allowed and insufficient_scope (403), not_found (404), rate_limited (429, with Retry-After).</p>
      </Card>
    </div>
  );
}
