import { validateSsid, validateWifiPassword, type ConnectedClient, type DeviceTaskDto, type PortalDevice, type WifiBand, type WifiBandState, type WifiClient } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select, useAuth } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EyeOff, Laptop, Router, Smartphone, Wifi, WifiOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';

export function usePortalDevice() {
  const { api } = useAuth();
  return useQuery({ queryKey: ['portal-device'], queryFn: () => api.get<PortalDevice>('/portal/device') });
}

function taskText(t: DeviceTaskDto, what: string) {
  if (t.status === 'DONE') return { tone: 'success' as const, text: `${what} Your router applied it.` };
  if (t.status === 'QUEUED') return { tone: 'success' as const, text: `${what} Your router will apply it the next time it checks in (usually within a few minutes).` };
  return { tone: 'danger' as const, text: `Your router couldn't apply this. Please try again or contact support.` };
}

const CHANNELS: Record<WifiBand, number[]> = { '2.4': [1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13], '5': [36, 40, 44, 48, 149, 153, 157, 161, 165] };

function BandForm({ band, ssid, state, onResult }: { band: WifiBand; ssid: string | null; state?: WifiBandState; onResult(r: { tone: 'success' | 'danger'; text: string }): void }) {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [sec, setSec] = useState('');
  const [ch, setCh] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (body: { enabled?: boolean; broadcast?: boolean }) => api.post<DeviceTaskDto>('/portal/device/wifi', { band, ...body }),
    onSuccess: (t, body) => {
      onResult(taskText(t, body.enabled === false ? `Wi-Fi ${band} GHz switched off.` : body.enabled ? `Wi-Fi ${band} GHz switched on.` : body.broadcast === false ? 'Your Wi-Fi name is now hidden: type it by hand to connect new devices.' : 'Your Wi-Fi name is visible again.'));
      void qc.invalidateQueries({ queryKey: ['portal-wifi'] });
    },
    onError: (e) => onResult({ tone: 'danger', text: errorMessage(e) }),
  });
  const save = useMutation({
    mutationFn: () => api.post<DeviceTaskDto>('/portal/device/wifi', { band, ...(name ? { ssid: name } : {}), ...(pw ? { password: pw } : {}), ...(sec ? { security: sec } : {}), ...(ch !== '' ? { channel: Number(ch) } : {}) }),
    onSuccess: (t) => {
      onResult(taskText(t, `Wi-Fi ${band} GHz updated.${pw ? ' Reconnect your devices with the new password.' : ''}`));
      setOpen(false);
      setName('');
      setPw('');
      setSec('');
      setCh('');
      void qc.invalidateQueries({ queryKey: ['portal-device'] });
      void qc.invalidateQueries({ queryKey: ['portal-wifi'] });
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!name && !pw && !sec && ch === '') return setErr('Change at least one setting');
    const problem = (name && validateSsid(name)) || (pw && validateWifiPassword(pw));
    if (problem) return setErr(problem);
    save.mutate();
  }
  return (
    <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">{band} GHz{state?.associated != null ? ` · ${state.associated} connected` : ''}{state?.autoChannel ? ' · auto channel' : state?.channel ? ` · channel ${state.channel}` : ''}</p>
          <p className="flex items-center gap-1.5 font-medium">{state?.enabled === false ? <WifiOff size={15} className="text-red-500" aria-hidden /> : null}{state?.ssid ?? ssid ?? '—'}{state?.broadcast === false && <EyeOff size={14} className="text-slate-400" aria-label="hidden" />}</p>
        </div>
        {!open && <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Change</Button>}
      </div>
      {state?.available && (
        <div className="mt-3 flex flex-wrap gap-2">
          {state.enabled !== null && (
            <Button size="sm" variant={state.enabled ? 'ghost' : 'primary'} loading={toggle.isPending && toggle.variables?.enabled !== undefined} onClick={() => (state.enabled ? confirm(`Switch off ${band} GHz Wi-Fi? Devices on it disconnect.`) : true) && toggle.mutate({ enabled: !state.enabled })}>
              {state.enabled ? 'Turn Wi-Fi off' : 'Turn Wi-Fi on'}
            </Button>
          )}
          {state.broadcast !== null && (
            <Button size="sm" variant="ghost" loading={toggle.isPending && toggle.variables?.broadcast !== undefined} onClick={() => toggle.mutate({ broadcast: !state.broadcast })}>
              {state.broadcast ? 'Hide Wi-Fi name' : 'Show Wi-Fi name'}
            </Button>
          )}
        </div>
      )}
      {open && (
        <form onSubmit={submit} className="mt-3 space-y-3">
          {err && <Alert>{err}</Alert>}
          <Field label="New Wi-Fi name" htmlFor={`n${band}`} hint="Leave empty to keep the current name">
            <Input id={`n${band}`} value={name} onChange={(e) => setName(e.target.value)} placeholder={ssid ?? ''} />
          </Field>
          <Field label="New Wi-Fi password" htmlFor={`p${band}`} hint="8 to 63 characters. Leave empty to keep it.">
            <Input id={`p${band}`} type="text" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Security" htmlFor={`s${band}`}>
              <Select id={`s${band}`} value={sec} onChange={(e) => setSec(e.target.value)}>
                <option value="">Keep{state?.security ? ` (${state.security === 'wpa2' ? 'WPA2' : state.security === 'wpa-wpa2' ? 'WPA/WPA2' : state.security})` : ''}</option>
                <option value="wpa2">WPA2 (recommended)</option>
                <option value="wpa-wpa2">WPA/WPA2 (older devices)</option>
              </Select>
            </Field>
            <Field label="Channel" htmlFor={`c${band}`}>
              <Select id={`c${band}`} value={ch} onChange={(e) => setCh(e.target.value)}>
                <option value="">Keep</option>
                <option value="0">Auto (best)</option>
                {CHANNELS[band].map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </Field>
          </div>
          <p className="text-xs text-amber-600">Devices on this Wi-Fi disconnect briefly while the router applies the change.</p>
          <div className="flex gap-2">
            <Button type="submit" loading={save.isPending}>Save</Button>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </div>
  );
}

function Clients() {
  const { api } = useAuth();
  const [n, setN] = useState(0);
  const c = useQuery({
    queryKey: ['portal-clients', n],
    queryFn: () => api.get<{ clients: ConnectedClient[]; at: string | null }>('/portal/device/clients', { refresh: n ? '1' : undefined }),
    retry: false,
  });
  const sig = useQuery({ queryKey: ['portal-wifi-clients', n], queryFn: () => api.get<{ clients: WifiClient[] }>('/portal/device/wifi-clients', { refresh: n ? '1' : undefined }), retry: false });
  const signal = (mac: string | null) => (mac ? sig.data?.clients.find((w) => w.mac?.toLowerCase() === mac.toLowerCase()) : undefined);
  const bars = (rssi: number) => (rssi >= -60 ? 4 : rssi >= -67 ? 3 : rssi >= -75 ? 2 : 1);
  const icon = (x: ConnectedClient) => (x.interface === 'lan' ? Laptop : /phone|android|galaxy|redmi/i.test(x.hostName ?? '') ? Smartphone : Wifi);
  return (
    <Card title="Connected devices">
      {c.error && <Alert>{errorMessage(c.error)}</Alert>}
      <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
        {c.data?.clients.length === 0 && <li className="py-2 text-slate-500">Nothing connected right now</li>}
        {c.data?.clients.map((x) => {
          const Icon = icon(x);
          return (
            <li key={`${x.mac}${x.ip}`} className="flex items-center gap-3 py-2.5">
              <Icon size={18} className="text-slate-400" aria-hidden />
              <span className="flex-1">
                <span className="block">{x.hostName ?? 'Unknown device'}</span>
                <span className="text-xs text-slate-500">{x.interface === 'lan' ? 'Cable' : `Wi-Fi${signal(x.mac) ? ` ${signal(x.mac)!.band} GHz` : ''}`} · {x.ip}</span>
              </span>
              {signal(x.mac)?.rssi != null && (
                <span className="flex items-end gap-0.5" title={`${signal(x.mac)!.rssi} dBm`} aria-label={`Signal ${bars(signal(x.mac)!.rssi!)} of 4`}>
                  {[1, 2, 3, 4].map((b) => <span key={b} className={`w-1 rounded-sm ${b <= bars(signal(x.mac)!.rssi!) ? (bars(signal(x.mac)!.rssi!) <= 1 ? 'bg-red-500' : 'bg-green-500') : 'bg-slate-200 dark:bg-slate-700'}`} style={{ height: `${b * 4}px` }} />)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {sig.data?.clients.some((w) => w.rssi !== null && w.rssi < -75) && <p className="mt-2 text-xs text-amber-600">A device has weak Wi-Fi. Move it closer to the router, or use 2.4 GHz for far rooms.</p>}
      <Button size="sm" variant="ghost" className="mt-2" loading={c.isFetching} onClick={() => setN(n + 1)}>Refresh</Button>
    </Card>
  );
}

export function WifiPage() {
  const { api } = useAuth();
  const d = usePortalDevice();
  const wifiState = useQuery({ queryKey: ['portal-wifi'], queryFn: () => api.get<WifiBandState[]>('/portal/device/wifi'), enabled: Boolean(d.data?.linked), retry: false });
  const [msg, setMsgState] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const setMsg = (m: typeof msg) => {
    setMsgState(m);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const reboot = useMutation({
    mutationFn: () => api.post<DeviceTaskDto>('/portal/device/reboot'),
    onSuccess: (t) => setMsg(taskText(t, 'Restarting your router. Internet comes back in about 2 minutes.')),
    onError: (e) => setMsg({ tone: 'danger', text: errorMessage(e) }),
  });

  if (d.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (d.isError || !d.data) return <Alert>{errorMessage(d.error)}</Alert>;
  const x = d.data;

  return (
    <>
      <h1 className="text-xl font-semibold">Wi-Fi and router</h1>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {!x.linked ? (
        <Card>
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <Router size={32} className="text-slate-400" aria-hidden />
            <p className="text-sm text-slate-600 dark:text-slate-400">Your router isn't connected to your account yet. Contact support and we'll link it for you.</p>
          </div>
        </Card>
      ) : (
        <>
          <Card title="Your router">
            <p className="flex items-center gap-2 text-sm">
              <span className={`h-2 w-2 rounded-full ${x.online ? 'bg-green-500' : 'bg-slate-300'}`} /> {x.model} · {x.online ? 'Online' : 'Not reachable'}
            </p>
            <p className="mt-1 font-mono text-xs text-slate-500">{x.serialNumber}</p>
            <Button
              size="sm"
              variant="secondary"
              className="mt-3"
              loading={reboot.isPending}
              onClick={() => confirm('Restart your router? Internet stops for about 2 minutes.') && reboot.mutate()}
            >
              Restart router
            </Button>
          </Card>
          <Card title="Wi-Fi">
            <div className="space-y-3">
              {x.wifi.length === 0 && <p className="text-sm text-slate-500">Wi-Fi settings aren't available for this router.</p>}
              {x.wifi.map((w) => (w.canChange ? <BandForm key={w.band} band={w.band} ssid={w.ssid} state={wifiState.data?.find((s) => s.band === w.band)} onResult={setMsg} /> : null))}
            </div>
          </Card>
          {x.canListClients && <Clients />}
        </>
      )}
    </>
  );
}
