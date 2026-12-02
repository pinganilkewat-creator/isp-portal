import { formatBps, isValidIPv4, mikrotikOption43Script, validateOption43, type LiveRouterSession, type RouterCheckResult, type RouterDto, type RouterTraffic } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { LiveChart } from '../components/LiveChart';
import { PageHeader } from '../components/PageHeader';
import { Badge, Checkbox, CopyBlock, EmptyRow, Table, TBody, Td, Th, THead, useStaff } from '../components/ui';
import { RouterVpnPanel, useWireGuardHub, WireGuardHubCard } from './WireGuard';

function RouterForm({ router, onDone }: { router: RouterDto | null; onDone(saved?: RouterDto): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const hub = useWireGuardHub();
  const hubReady = Boolean(hub.data?.configured);
  const [f, setF] = useState({
    name: router?.name ?? '',
    nasIp: router?.nasIp ?? '',
    radiusSecret: '',
    coaPort: String(router?.coaPort ?? 3799),
    routerosVersion: router?.routerosVersion ?? '7',
    location: router?.location ?? '',
    apiHost: router?.apiHost ?? '',
    apiPort: String(router?.apiPort ?? 8728),
    apiTls: router?.apiTls ?? false,
    apiUsername: router?.apiUsername ?? '',
    apiPassword: '',
    isActive: router?.isActive ?? true,
    wireguard: false,
  });
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  const errors: string[] = [];
  if (f.name.trim().length < 2) errors.push('Enter a router name');
  if (!f.wireguard && !isValidIPv4(f.nasIp)) errors.push('Enter the NAS IP address');
  if (f.wireguard && f.routerosVersion !== '7') errors.push('WireGuard needs RouterOS 7');
  if (!router && f.radiusSecret.length < 6) errors.push('Enter a RADIUS secret of at least 6 characters');
  if (f.radiusSecret && /\s/.test(f.radiusSecret)) errors.push("The RADIUS secret can't contain spaces");

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        name: f.name.trim(),
        ...(f.wireguard ? { wireguard: true } : { nasIp: f.nasIp }),
        coaPort: Number(f.coaPort),
        routerosVersion: f.routerosVersion,
        location: f.location || null,
        apiHost: f.apiHost || null,
        apiPort: Number(f.apiPort),
        apiTls: f.apiTls,
        apiUsername: f.apiUsername || null,
        isActive: f.isActive,
      };
      if (f.radiusSecret) body.radiusSecret = f.radiusSecret;
      if (f.apiPassword) body.apiPassword = f.apiPassword;
      return router ? api.patch<RouterDto>(`/routers/${router.id}`, body) : api.post<RouterDto>('/routers', body);
    },
    onSuccess: (saved) => {
      void qc.invalidateQueries({ queryKey: ['routers'] });
      void qc.invalidateQueries({ queryKey: ['wireguard-hub'] });
      onDone(saved);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!errors.length) save.mutate();
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      {tried && errors.length > 0 && <Alert>{errors.join('. ')}</Alert>}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      {!router && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">How does this router reach the server?</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              [false, 'Direct', 'Same network as the server, or a route already exists. Enter the address its RADIUS packets come from.'],
              [true, 'WireGuard tunnel', hubReady ? 'For routers at other sites. The portal assigns a fixed tunnel address and gives you a script to paste. RouterOS 7.' : 'Set up the WireGuard VPN server on this page first.'],
            ] as const).map(([wg, title, text]) => (
              <label
                key={title}
                className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm ${f.wireguard === wg ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-800'} ${wg && !hubReady ? 'cursor-not-allowed opacity-60' : ''}`}
              >
                <input type="radio" name="r-conn" className="mt-0.5" checked={f.wireguard === wg} disabled={wg && !hubReady} onChange={() => set('wireguard', wg)} />
                <span>
                  <span className="block font-medium">{title}</span>
                  <span className="text-slate-600 dark:text-slate-400">{text}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="r-name">
          <Input id="r-name" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="Core-BNG-1" />
        </Field>
        {f.wireguard ? (
          <Field label="NAS IP" htmlFor="r-ip" hint="The router's tunnel address, assigned when you save">
            <Input id="r-ip" value="Assigned automatically" disabled />
          </Field>
        ) : (
          <Field label="NAS IP" htmlFor="r-ip" hint={router?.wgInUse ? 'Currently the tunnel address' : 'The address RADIUS packets come from'}>
            <Input id="r-ip" value={f.nasIp} onChange={(e) => set('nasIp', e.target.value.trim())} placeholder="10.0.0.1" />
          </Field>
        )}
        <Field label="RADIUS secret" htmlFor="r-secret" hint={router ? 'Leave empty to keep the current secret' : 'Same secret as in /radius on the router'}>
          <Input id="r-secret" type="password" autoComplete="new-password" value={f.radiusSecret} onChange={(e) => set('radiusSecret', e.target.value)} />
        </Field>
        <Field label="CoA port" htmlFor="r-coa">
          <Input id="r-coa" type="number" value={f.coaPort} onChange={(e) => set('coaPort', e.target.value)} />
        </Field>
        <Field label="RouterOS version" htmlFor="r-ver">
          <Select id="r-ver" value={f.routerosVersion} onChange={(e) => set('routerosVersion', e.target.value as '6' | '7')}>
            <option value="7">v7</option>
            <option value="6">v6</option>
          </Select>
        </Field>
        <Field label="Location" htmlFor="r-loc">
          <Input id="r-loc" value={f.location} onChange={(e) => set('location', e.target.value)} />
        </Field>
      </div>

      {f.wireguard ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          The portal also creates an <span className="font-mono">isp-portal</span> API login for this router (the script adds it), so live users, traffic and disconnects work through the tunnel.
        </p>
      ) : (
      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">
          API login (optional). Used to test the router, list live users, and as a fallback when a RADIUS disconnect fails.
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="API host" htmlFor="r-host">
            <Input id="r-host" value={f.apiHost} onChange={(e) => set('apiHost', e.target.value.trim())} placeholder="10.0.0.1" />
          </Field>
          <Field label="API port" htmlFor="r-port">
            <Input id="r-port" type="number" value={f.apiPort} onChange={(e) => set('apiPort', e.target.value)} />
          </Field>
          <div className="flex items-end pb-2">
            <Checkbox
              id="r-tls"
              label="Use TLS (api-ssl)"
              checked={f.apiTls}
              onChange={(v) => setF((s) => ({ ...s, apiTls: v, apiPort: s.apiPort === '8728' && v ? '8729' : s.apiPort === '8729' && !v ? '8728' : s.apiPort }))}
            />
          </div>
          <Field label="API username" htmlFor="r-user">
            <Input id="r-user" autoComplete="off" value={f.apiUsername} onChange={(e) => set('apiUsername', e.target.value)} />
          </Field>
          <Field label="API password" htmlFor="r-pass" hint={router?.hasApiPassword ? 'Leave empty to keep the saved password' : undefined}>
            <Input id="r-pass" type="password" autoComplete="new-password" value={f.apiPassword} onChange={(e) => set('apiPassword', e.target.value)} />
          </Field>
        </div>
      </div>
      )}

      <Checkbox id="r-active" label="Active" checked={f.isActive} onChange={(v) => set('isActive', v)} />
      {!router && (
        <Alert tone="info">
          {f.wireguard ? 'After saving, the router\'s VPN tunnel steps open below: paste the script, update the server\'s WireGuard config, then restart FreeRADIUS.' : 'After adding a router, restart FreeRADIUS so it loads the new RADIUS client.'}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>
          {router ? 'Save router' : 'Add router'}
        </Button>
        <Button type="button" variant="secondary" onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Every graphable interface on the router, read live every 3 s (up to 5 minutes). */
function RouterTrafficPanel({ router }: { router: RouterDto }) {
  const { api } = useStaff();
  const [hist, setHist] = useState<RouterTraffic[]>([]);
  const [pick, setPick] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const start = Date.now();
    const tick = async () => {
      if (stop || Date.now() - start > 5 * 60_000) return;
      try {
        const t = await api.get<RouterTraffic>(`/traffic/router/${router.id}`);
        setErr(null);
        setHist((h) => [...h, t].slice(-60));
      } catch (e) {
        setErr(errorMessage(e));
        return;
      }
      setTimeout(tick, 3000);
    };
    void tick();
    return () => { stop = true; };
  }, [api, router.id]);
  const last = hist.at(-1);
  const name = pick ?? last?.interfaces.slice().sort((a, b) => b.rxBps + b.txBps - (a.rxBps + a.txBps))[0]?.name ?? null;
  if (err) return <Alert>{err}</Alert>;
  if (!last) return <p className="text-sm text-slate-500">Reading interfaces…</p>;
  const peak = Math.max(1, ...last.interfaces.map((i) => Math.max(i.rxBps, i.txBps)));
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600 dark:text-slate-400">{last.pppoeActive} PPPoE sessions online · click an interface to graph it</p>
      {name && (
        <LiveChart
          times={hist.map((h) => h.at)}
          series={[
            { name: `${name} in (rx)`, color: '#4f46e5', values: hist.map((h) => h.interfaces.find((i) => i.name === name)?.rxBps ?? 0) },
            { name: `${name} out (tx)`, color: '#0d9488', values: hist.map((h) => h.interfaces.find((i) => i.name === name)?.txBps ?? 0) },
          ]}
        />
      )}
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 font-medium">Interface</th><th className="font-medium">In (rx)</th><th className="font-medium">Out (tx)</th></tr></thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {last.interfaces.map((i) => (
            <tr key={i.name} onClick={() => setPick(i.name)} className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 ${i.name === name ? 'bg-indigo-50/60 dark:bg-indigo-950/30' : ''}`}>
              <td className="py-1.5"><span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${i.running ? 'bg-green-500' : 'bg-slate-300'}`} />{i.name} <span className="text-xs text-slate-400">{i.type}</span></td>
              {[i.rxBps, i.txBps].map((v, k) => (
                <td key={k} className="w-[38%] pr-3">
                  <div className="flex items-center gap-2"><div className="h-1.5 flex-1 rounded-full bg-slate-100 dark:bg-slate-800"><div className={`h-full rounded-full ${k ? 'bg-teal-600' : 'bg-indigo-600'}`} style={{ width: `${(v / peak) * 100}%` }} /></div><span className="w-20 text-right text-xs tabular-nums">{formatBps(v)}</span></div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-slate-400">Stops after 5 minutes; close and reopen to read again.</p>
    </div>
  );
}

function RouterPanel({ router, mode }: { router: RouterDto; mode: 'live' | 'script' | 'traffic' | 'vpn' }) {
  const { api } = useStaff();
  const live = useQuery({
    queryKey: ['router-live', router.id],
    queryFn: () => api.get<LiveRouterSession[]>(`/routers/${router.id}/live`),
    enabled: mode === 'live',
  });
  const script = useQuery({
    queryKey: ['router-script', router.id],
    queryFn: () => api.get<{ script: string }>(`/routers/${router.id}/setup-script`),
    enabled: mode === 'script',
    staleTime: Infinity,
  });

  if (mode === 'traffic') return <RouterTrafficPanel router={router} />;
  if (mode === 'vpn') return <RouterVpnPanel router={router} />;
  if (mode === 'script') {
    if (script.isError) return <Alert>{errorMessage(script.error)}</Alert>;
    return script.data ? (
      <div className="space-y-2">
        <p className="text-sm text-slate-600 dark:text-slate-400">Paste into the router terminal. It contains the RADIUS secret, so treat it like a password.</p>
        <CopyBlock text={script.data.script} />
      </div>
    ) : (
      <p className="text-sm text-slate-500">Loading…</p>
    );
  }
  if (live.isLoading) return <p className="text-sm text-slate-500">Asking the router…</p>;
  if (live.isError) return <Alert>{errorMessage(live.error)}</Alert>;
  return (
    <div className="max-h-80 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-slate-50 text-slate-500 dark:bg-slate-900">
          <tr>
            <th className="px-3 py-2 font-medium">User</th>
            <th className="px-3 py-2 font-medium">Service</th>
            <th className="px-3 py-2 font-medium">Address</th>
            <th className="px-3 py-2 font-medium">Caller</th>
            <th className="px-3 py-2 font-medium">Uptime</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 font-mono dark:divide-slate-800">
          {live.data?.length === 0 && (
            <tr>
              <td colSpan={5} className="px-3 py-4 text-center font-sans text-slate-500">
                Nobody is connected to this router.
              </td>
            </tr>
          )}
          {live.data?.map((s) => (
            <tr key={`${s.service}${s.id}`}>
              <td className="px-3 py-1.5">{s.username}</td>
              <td className="px-3 py-1.5">{s.service}</td>
              <td className="px-3 py-1.5">{s.address}</td>
              <td className="px-3 py-1.5">{s.callerId}</td>
              <td className="px-3 py-1.5">{s.uptime}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Option43Helper() {
  const [acsUrl, setAcsUrl] = useState('http://acs.example.com:7547');
  const [code, setCode] = useState('');
  const [network, setNetwork] = useState('');
  const input = { acsUrl, provisioningCode: code || undefined, network: network || undefined };
  const errors = validateOption43(input);
  return (
    <Card title="DHCP option 43 helper (TR-069 ACS URL)">
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          ONTs that get their management address by DHCP can learn the GenieACS address from option 43. This builds the
          RouterOS commands (the same on v6 and v7).
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="ACS URL" htmlFor="o-url" hint="GenieACS CWMP address, usually port 7547">
            <Input id="o-url" value={acsUrl} onChange={(e) => setAcsUrl(e.target.value.trim())} />
          </Field>
          <Field label="Provisioning code" htmlFor="o-code" hint="Optional">
            <Input id="o-code" value={code} onChange={(e) => setCode(e.target.value.trim())} />
          </Field>
          <Field label="DHCP network" htmlFor="o-net" hint="Optional, e.g. 10.10.0.0/16">
            <Input id="o-net" value={network} onChange={(e) => setNetwork(e.target.value.trim())} />
          </Field>
        </div>
        {errors.length ? <Alert>{errors.join('. ')}</Alert> : <CopyBlock text={mikrotikOption43Script(input)} />}
      </div>
    </Card>
  );
}

export function RoutersPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<RouterDto | 'new' | null>(null);
  const [open, setOpen] = useState<{ id: string; mode: 'live' | 'script' | 'traffic' | 'vpn' } | null>(null);
  const [checks, setChecks] = useState<Record<string, RouterCheckResult>>({});
  const routers = useQuery({ queryKey: ['routers'], queryFn: () => api.get<RouterDto[]>('/routers') });
  const check = useMutation({
    mutationFn: (id: string) => api.post<RouterCheckResult>(`/routers/${id}/check`),
    onSuccess: (r, id) => {
      setChecks((c) => ({ ...c, [id]: r }));
      void qc.invalidateQueries({ queryKey: ['routers'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.request(`/routers/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['routers'] }),
  });
  const writable = can('network.write');
  const toggle = (id: string, mode: 'live' | 'script' | 'traffic' | 'vpn') => setOpen((o) => (o?.id === id && o.mode === mode ? null : { id, mode }));

  return (
    <>
      <PageHeader
        title="Routers (NAS)"
        description="MikroTik routers that send PPPoE and hotspot logins to FreeRADIUS"
        actions={writable && !editing && <Button onClick={() => setEditing('new')}>Add router</Button>}
      />
      {remove.error && (
        <div className="mb-4">
          <Alert>{errorMessage(remove.error)}</Alert>
        </div>
      )}
      {editing && (
        <Card title={editing === 'new' ? 'New router' : `Edit ${editing.name}`} className="mb-6">
          <RouterForm
            key={editing === 'new' ? 'new' : editing.id}
            router={editing === 'new' ? null : editing}
            onDone={(saved) => {
              if (editing === 'new' && saved?.wgTunnelIp) setOpen({ id: saved.id, mode: 'vpn' });
              setEditing(null);
            }}
          />
        </Card>
      )}
      <Card className="mb-6">
        <Table>
          <THead>
            <Th>Router</Th>
            <Th>NAS IP</Th>
            <Th>Online</Th>
            <Th>Last check</Th>
            <Th />
          </THead>
          <TBody>
            {routers.isLoading && <EmptyRow cols={5}>Loading…</EmptyRow>}
            {routers.data?.length === 0 && <EmptyRow cols={5}>No routers yet. Add your first MikroTik.</EmptyRow>}
            {routers.data?.map((r) => {
              const result = checks[r.id];
              return [
                <tr key={r.id} className={r.isActive ? '' : 'opacity-60'}>
                  <Td className="min-w-36">
                    <p className="font-medium">
                      {r.name} <Badge>v{r.routerosVersion}</Badge> {!r.isActive && <Badge>Off</Badge>}
                    </p>
                    {r.location && <p className="text-xs text-slate-500">{r.location}</p>}
                    {r.wgTunnelIp && (
                      <p className="mt-1">
                        <Badge tone={r.wgInUse ? 'green' : 'amber'}>{r.wgInUse ? 'WireGuard' : 'WireGuard: not switched'}</Badge>
                      </p>
                    )}
                  </Td>
                  <Td className="font-mono text-xs">
                    {r.nasIp}
                    <p className="text-slate-500">CoA :{r.coaPort}</p>
                  </Td>
                  <Td className="tabular-nums">{r.onlineSessions}</Td>
                  <Td className="w-56 text-xs">
                    {result ? (
                      <span className={result.ok ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>
                        {result.ok ? `${result.identity ?? ''} ${result.boardName ?? ''} RouterOS ${result.version ?? ''}, up ${result.uptime ?? '?'}` : result.message}
                      </span>
                    ) : r.lastCheckAt ? (
                      <>
                        <Badge tone={r.lastCheckOk ? 'green' : 'red'}>{r.lastCheckOk ? 'OK' : 'Failed'}</Badge>
                        <p className="mt-1 text-slate-500">{r.lastCheckMessage}</p>
                        <p className="text-slate-400">{new Date(r.lastCheckAt).toLocaleString()}</p>
                      </>
                    ) : (
                      <span className="text-slate-400">Never</span>
                    )}
                  </Td>
                  <Td>
                    <div className="flex flex-wrap justify-end gap-1">
                    <Button size="sm" variant="secondary" loading={check.isPending && check.variables === r.id} onClick={() => check.mutate(r.id)}>
                      Test
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => toggle(r.id, 'live')}>
                      Live users
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => toggle(r.id, 'traffic')}>
                      Traffic
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => toggle(r.id, 'vpn')}>
                      VPN tunnel
                    </Button>
                    {writable && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => toggle(r.id, 'script')}>
                          Setup script
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${r.name}? FreeRADIUS will stop accepting it after a restart.`) && remove.mutate(r.id)}>
                          Remove
                        </Button>
                      </>
                    )}
                    </div>
                  </Td>
                </tr>,
                open?.id === r.id && (
                  <tr key={`${r.id}-panel`}>
                    <td colSpan={5} className="bg-slate-50 px-5 py-4 dark:bg-slate-950">
                      <RouterPanel router={r} mode={open.mode} />
                    </td>
                  </tr>
                ),
              ];
            })}
          </TBody>
        </Table>
      </Card>
      <WireGuardHubCard />
      <Option43Helper />
    </>
  );
}
