import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { TELEGRAM_TASKS, type NotificationRuleDto, type TelegramBotDto, type TelegramOverview } from '@isp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Badge, EmptyRow, Table, TBody, Td, Th, THead, useStaff } from '../../components/ui';

type Result = { ok: boolean; error: string | null };
const MODE: Record<TelegramBotDto['mode'], [string, 'green' | 'indigo' | 'slate']> = {
  webhook: ['Webhook', 'green'],
  polling: ['Polling', 'indigo'],
  off: ['Off', 'slate'],
};

function BotForm({ bot, onDone }: { bot?: TelegramBotDto; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [name, setName] = useState(bot?.name ?? '');
  const [token, setToken] = useState('');
  const save = useMutation({
    mutationFn: () => (bot ? api.patch(`/telegram/bots/${bot.id}`, { name, ...(token ? { token } : {}) }) : api.post('/telegram/bots', { name, token })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['telegram'] }); onDone(); },
  });
  return (
    <div className="mb-4 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="tb-n"><Input id="tb-n" value={name} onChange={(e) => setName(e.target.value)} placeholder="Billing bot" /></Field>
        <Field label="Bot token (from @BotFather)" htmlFor="tb-t" hint={bot ? 'Leave empty to keep the saved token' : 'Checked with Telegram before it is saved. Stored encrypted.'}>
          <Input id="tb-t" type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={bot ? `${bot.tokenMasked} — type to replace` : '123456789:AA…'} />
        </Field>
      </div>
      {save.error && <div className="mt-3"><Alert>{errorMessage(save.error)}</Alert></div>}
      <div className="mt-3 flex gap-2">
        <Button disabled={!name || (!bot && !token)} loading={save.isPending} onClick={() => save.mutate()}>{bot ? 'Save' : 'Add bot'}</Button>
        <Button variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function BotTest({ bot }: { bot: TelegramBotDto }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [chatId, setChatId] = useState('');
  const test = useMutation({
    mutationFn: () => api.post<Result & { username: string | null; sent: boolean }>(`/telegram/bots/${bot.id}/test`, chatId ? { chatId } : {}),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['telegram'] }),
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Test chat ID" value={chatId} onChange={(e) => setChatId(e.target.value)} placeholder="chat ID (optional)" className="w-44" />
      <Button size="sm" variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>Test connection</Button>
      {test.data && (test.data.ok ? <span className="text-xs text-green-700 dark:text-green-400">✓ @{test.data.username}{test.data.sent ? ' · message sent' : ''}</span> : <span className="text-xs text-red-600">{test.data.error}</span>)}
      {test.error && <span className="text-xs text-red-600">{errorMessage(test.error)}</span>}
    </div>
  );
}

function RuleRow({ rule, bots }: { rule: NotificationRuleDto; bots: TelegramBotDto[] }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const task = TELEGRAM_TASKS.find((t) => t.key === rule.taskKey)!;
  const [d, setD] = useState({ botId: rule.botId ?? '', chatId: rule.chatId, threadId: rule.threadId ? String(rule.threadId) : '', scheduleTime: rule.scheduleTime ?? '', power: String(rule.powerThresholdDbm) });
  const dirty = d.botId !== (rule.botId ?? '') || d.chatId !== rule.chatId || d.threadId !== (rule.threadId ? String(rule.threadId) : '') || d.scheduleTime !== (rule.scheduleTime ?? '') || Number(d.power) !== rule.powerThresholdDbm;
  const body = (extra: Partial<{ isEnabled: boolean }> = {}) => ({
    botId: d.botId || null,
    chatId: d.chatId.trim(),
    threadId: d.threadId ? Number(d.threadId) : null,
    scheduleTime: d.scheduleTime || null,
    ...(rule.taskKey === 'power_high_users' ? { powerThresholdDbm: Number(d.power) } : {}),
    ...extra,
  });
  const save = useMutation({ mutationFn: (extra: Partial<{ isEnabled: boolean }>) => api.put(`/telegram/rules/${rule.taskKey}`, body(extra)), onSuccess: () => void qc.invalidateQueries({ queryKey: ['telegram'] }) });
  const trigger = useMutation({ mutationFn: () => api.post<Result>(`/telegram/rules/${rule.taskKey}/trigger`), onSettled: () => void qc.invalidateQueries({ queryKey: ['telegram'] }) });
  const err = save.error ?? trigger.error;
  return (
    <tr className="align-top">
      <Td>
        <p className="font-medium">{rule.taskLabel}</p>
        <p className="max-w-56 text-xs text-slate-500">{task.hint}</p>
        {task.command && <p className="mt-1 font-mono text-xs text-indigo-700 dark:text-indigo-300">{task.command}</p>}
      </Td>
      <Td>
        <Select aria-label="Bot" value={d.botId} onChange={(e) => setD({ ...d, botId: e.target.value })} className="w-40">
          <option value="">— no bot —</option>
          {bots.map((b) => <option key={b.id} value={b.id}>{b.name}{b.isActive ? '' : ' (off)'}</option>)}
        </Select>
      </Td>
      <Td>
        <Input aria-label="Chat ID" value={d.chatId} onChange={(e) => setD({ ...d, chatId: e.target.value })} placeholder="-1001234567890" className="w-40 font-mono text-xs" />
        <Input aria-label="Topic (thread) ID" type="number" min="1" value={d.threadId} onChange={(e) => setD({ ...d, threadId: e.target.value })} placeholder="topic ID (optional)" className="mt-1 w-40 text-xs" />
      </Td>
      <Td>
        {task.scheduled ? <Input aria-label="Daily at" type="time" value={d.scheduleTime} onChange={(e) => setD({ ...d, scheduleTime: e.target.value })} className="w-28" /> : <span className="text-xs text-slate-500">On events</span>}
        {rule.taskKey === 'power_high_users' && (
          <label className="mt-1 flex items-center gap-1 text-xs">≤ <Input aria-label="RX threshold dBm" type="number" step="0.01" max="-5" min="-50" value={d.power} onChange={(e) => setD({ ...d, power: e.target.value })} className="w-24" /> dBm</label>
        )}
        {rule.lastRunAt && <p className="mt-1 text-xs text-slate-500">last {new Date(rule.lastRunAt).toLocaleString()}</p>}
      </Td>
      <Td>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" role="switch" checked={rule.isEnabled} disabled={save.isPending} onChange={(e) => save.mutate({ isEnabled: e.target.checked })} className="h-4 w-4 rounded" />
          {rule.isEnabled ? 'On' : 'Off'}
        </label>
      </Td>
      <Td className="whitespace-nowrap">
        <div className="flex flex-col items-start gap-1">
          <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate({})}>Save</Button>
          <Button size="sm" variant="secondary" disabled={dirty || !rule.botId || !rule.chatId} loading={trigger.isPending} onClick={() => trigger.mutate()}>Send now</Button>
        </div>
        {trigger.data && <p className={`mt-1 max-w-40 text-xs ${trigger.data.ok ? 'text-green-700 dark:text-green-400' : 'text-red-600'}`}>{trigger.data.ok ? 'Sent ✓' : trigger.data.error}</p>}
        {err && <p className="mt-1 max-w-40 text-xs text-red-600">{errorMessage(err)}</p>}
      </Td>
    </tr>
  );
}

export function TelegramTab() {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [form, setForm] = useState<'new' | string | null>(null);
  const [logFilter, setLogFilter] = useState('');
  const o = useQuery({ queryKey: ['telegram'], queryFn: () => api.get<TelegramOverview>('/telegram'), refetchInterval: 20_000 });
  const toggle = useMutation({ mutationFn: (b: TelegramBotDto) => api.patch(`/telegram/bots/${b.id}`, { isActive: !b.isActive }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['telegram'] }) });
  const remove = useMutation({ mutationFn: (id: string) => api.request(`/telegram/bots/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['telegram'] }) });
  if (!o.data) return <Card>{o.error ? <Alert>{errorMessage(o.error)}</Alert> : 'Loading…'}</Card>;
  const { bots, rules, logs, webhookBase } = o.data;
  const shownLogs = logFilter ? logs.filter((l) => l.status === logFilter) : logs;
  return (
    <div className="space-y-6">
      <Card title="Bots" actions={<Button size="sm" onClick={() => setForm(form === 'new' ? null : 'new')}><Plus size={14} aria-hidden /> Add bot</Button>}>
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">
          Create each bot with @BotFather, add it to your staff group, and send any message in the group. To get the group's chat ID, add @RawDataBot for a moment, or forward a group message to @userinfobot.{' '}
          {webhookBase ? <>Telegram delivers commands to <code className="text-xs">{webhookBase}/api/webhooks/telegram/…</code>.</> : <>There is no public HTTPS address (PUBLIC_API_URL), so the server asks Telegram for new commands itself (long polling). This works behind NAT.</>}
        </p>
        {form === 'new' && <BotForm onDone={() => setForm(null)} />}
        {(toggle.error || remove.error) && <div className="mb-3"><Alert>{errorMessage(toggle.error ?? remove.error)}</Alert></div>}
        <Table>
          <THead><Th>Bot</Th><Th>Token</Th><Th>Commands by</Th><Th>Tasks</Th><Th>Active</Th><Th /></THead>
          <TBody>
            {bots.length === 0 && <EmptyRow cols={6}>No bots yet.</EmptyRow>}
            {bots.map((b) => (
              <tr key={b.id} className="align-top">
                <Td><p className="font-medium">{b.name}</p>{b.botUsername && <p className="text-xs text-slate-500">@{b.botUsername}</p>}{b.lastError && <p className="mt-1 max-w-64 text-xs text-red-600">{b.lastError}</p>}</Td>
                <Td className="font-mono text-xs">{b.tokenMasked}</Td>
                <Td><Badge tone={MODE[b.mode][1]}>{MODE[b.mode][0]}</Badge></Td>
                <Td>{b.rules}</Td>
                <Td><label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" role="switch" checked={b.isActive} onChange={() => toggle.mutate(b)} className="h-4 w-4 rounded" />{b.isActive ? 'On' : 'Off'}</label></Td>
                <Td className="space-y-2">
                  <BotTest bot={b} />
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setForm(form === b.id ? null : b.id)}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${b.name}? Its tasks will be switched off.`) && remove.mutate(b.id)}>Remove</Button>
                  </div>
                  {form === b.id && <BotForm bot={b} onDone={() => setForm(null)} />}
                </Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>

      <Card title="What goes where">
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-400">
          Each task posts to one group (and optionally one forum topic). Daily digests go out at the time set (Nepal time); long lists send the top rows and the full list as a CSV file. A task sends only while both the task and its bot are on. Staff in a configured group can also type the command shown. Messages never include passwords or tokens.
        </p>
        <Table>
          <THead><Th>Task</Th><Th>Bot</Th><Th>Group chat / topic</Th><Th>Daily at</Th><Th>On</Th><Th /></THead>
          <TBody>{rules.map((r) => <RuleRow key={`${r.taskKey}${r.botId}${r.chatId}${r.threadId}${r.scheduleTime}${r.powerThresholdDbm}`} rule={r} bots={bots} />)}</TBody>
        </Table>
      </Card>

      <Card title="Last 50 messages" actions={<div className="flex gap-2"><Select aria-label="Status" value={logFilter} onChange={(e) => setLogFilter(e.target.value)} className="w-32"><option value="">All</option><option value="sent">Sent</option><option value="failed">Failed</option><option value="ignored">Ignored</option></Select><Button size="sm" variant="secondary" onClick={() => void o.refetch()}><RefreshCw size={14} aria-hidden /></Button></div>}>
        <Table>
          <THead><Th>When</Th><Th>Task</Th><Th>Direction</Th><Th>Bot → chat</Th><Th>Message</Th><Th>Status</Th></THead>
          <TBody>
            {shownLogs.length === 0 && <EmptyRow cols={6}>Nothing yet.</EmptyRow>}
            {shownLogs.map((l) => (
              <tr key={l.id} className="align-top">
                <Td className="whitespace-nowrap text-xs">{new Date(l.createdAt).toLocaleString()}</Td>
                <Td className="text-xs">{TELEGRAM_TASKS.find((t) => t.key === l.taskKey)?.label ?? l.taskKey}</Td>
                <Td className="text-xs">{l.direction === 'inbound_command' ? '⬅ command' : '➡ sent'}</Td>
                <Td className="text-xs">{l.botName ?? '—'}<p className="font-mono text-slate-500">{l.chatId}</p></Td>
                <Td className="max-w-md text-xs text-slate-600 dark:text-slate-400">{l.messageSummary}</Td>
                <Td><Badge tone={l.status === 'sent' ? 'green' : l.status === 'failed' ? 'red' : 'slate'}>{l.status}</Badge>{l.errorMessage && <p className="mt-1 max-w-48 text-xs text-red-600">{l.errorMessage}</p>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}
