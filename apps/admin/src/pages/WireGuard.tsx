import type { RouterDto, WireGuardHubDto, WireGuardScript } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Badge, CopyBlock, useStaff } from '../components/ui';

export function useWireGuardHub() {
  const { api } = useStaff();
  return useQuery({ queryKey: ['wireguard-hub'], queryFn: () => api.get<WireGuardHubDto>('/wireguard') });
}

/** The server side: where MikroTiks dial in, the tunnel network, and the config to install on the server. */
export function WireGuardHubCard() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const hub = useWireGuardHub();
  const writable = can('network.write');
  const [edit, setEdit] = useState(false);
  const [showConfig, setShowConfig] = useState(false);

  const config = useQuery({
    queryKey: ['wireguard-server-config'],
    queryFn: () => api.get<{ config: string; path: string | null }>('/wireguard/server-config'),
    enabled: showConfig,
  });

  if (!hub.data) return hub.isError ? <Alert>{errorMessage(hub.error)}</Alert> : null;
  const h = hub.data;
  const editing = edit || (!h.configured && writable);

  return (
    <Card title="WireGuard VPN server" className="mb-6">
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          MikroTiks at other sites connect to this server through a WireGuard tunnel. Each router gets a fixed tunnel
          address that it uses for RADIUS, and the portal reaches its API and CoA through the tunnel. The branch
          routers need no public IP; only this server's UDP port has to be reachable.
        </p>
        {editing ? (
          <HubForm hub={h} onDone={() => { setEdit(false); void qc.invalidateQueries({ queryKey: ['wireguard-server-config'] }); }} />
        ) : h.configured ? (
          <>
            <dl className="grid gap-3 text-sm sm:grid-cols-4">
              <div><dt className="text-xs text-slate-500">Routers dial</dt><dd className="font-mono">{h.endpoint}:{h.port}</dd></div>
              <div><dt className="text-xs text-slate-500">Tunnel network</dt><dd className="font-mono">{h.subnet}</dd></div>
              <div><dt className="text-xs text-slate-500">Server tunnel address</dt><dd className="font-mono">{h.serverIp}</dd></div>
              <div><dt className="text-xs text-slate-500">Routers on the tunnel</dt><dd className="tabular-nums">{h.peers}</dd></div>
              <div className="sm:col-span-4"><dt className="text-xs text-slate-500">Server public key</dt><dd className="break-all font-mono text-xs">{h.publicKey}</dd></div>
            </dl>
            {writable && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => setShowConfig((v) => !v)}>{showConfig ? 'Hide server config' : 'Server config'}</Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit(true)}>Change</Button>
              </div>
            )}
            {showConfig && (config.isError ? <Alert>{errorMessage(config.error)}</Alert> : config.data ? <ServerConfig hub={h} config={config.data.config} path={config.data.path} /> : <p className="text-sm text-slate-500">Loading…</p>)}
          </>
        ) : (
          <p className="text-sm text-slate-500">Not set up yet. Someone with network permissions can set it up here.</p>
        )}
      </div>
    </Card>
  );
}

function HubForm({ hub, onDone }: { hub: WireGuardHubDto; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({ endpoint: hub.endpoint, port: String(hub.port), subnet: hub.subnet });
  const save = useMutation({
    mutationFn: () => api.put<WireGuardHubDto>('/wireguard', { endpoint: f.endpoint.trim(), port: Number(f.port), subnet: f.subnet.trim() }),
    onSuccess: (d) => { qc.setQueryData(['wireguard-hub'], d); onDone(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  return (
    <form onSubmit={submit} className="space-y-4">
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Public address of this server" htmlFor="wg-end" hint="Host name or public IP the MikroTiks can reach">
          <Input id="wg-end" value={f.endpoint} onChange={(e) => setF({ ...f, endpoint: e.target.value.trim() })} placeholder="vpn.example.com" />
        </Field>
        <Field label="UDP port" htmlFor="wg-port" hint="Forward this port to the server if it's behind a router">
          <Input id="wg-port" type="number" value={f.port} onChange={(e) => setF({ ...f, port: e.target.value })} />
        </Field>
        <Field label="Tunnel network" htmlFor="wg-net" hint={hub.peers ? "Can't change while routers use it" : 'Private range not used anywhere else'}>
          <Input id="wg-net" value={f.subnet} disabled={hub.peers > 0} onChange={(e) => setF({ ...f, subnet: e.target.value.trim() })} />
        </Field>
      </div>
      {!hub.configured && <p className="text-xs text-slate-500">Saving creates the server's WireGuard key. The private key stays encrypted in the database.</p>}
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>{hub.configured ? 'Save' : 'Set up WireGuard server'}</Button>
        {hub.configured && <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>}
      </div>
    </form>
  );
}

function ServerConfig({ hub, config, path }: { hub: WireGuardHubDto; config: string; path: string | null }) {
  const file = `/etc/wireguard/${hub.interfaceName}.conf`;
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-800">
      {path ? (
        <Alert tone="info">
          The portal writes this file to <span className="font-mono">{path}</span> whenever a router is added or removed,
          and the server reloads WireGuard from it. You don't need to copy it by hand.
        </Alert>
      ) : (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Contains the server's private key: treat it like a password. Copy it again after adding or removing a tunnel,
          or set <span className="font-mono">WIREGUARD_CONFIG_PATH</span> so the portal keeps it up to date (see the install guide).
        </p>
      )}
      <p className="text-xs font-medium text-slate-500">{file}</p>
      <CopyBlock text={config} />
      {!path && (
        <>
          <p className="text-xs font-medium text-slate-500">On the Linux server, once</p>
          <CopyBlock
            text={[
              'sudo apt install -y wireguard',
              `sudo nano ${file}          # paste the config above, save`,
              `sudo chmod 600 ${file}`,
              `sudo systemctl enable --now wg-quick@${hub.interfaceName}`,
              `sudo ufw allow ${hub.port}/udp`,
              `sudo ufw allow in on ${hub.interfaceName} to any port 1812:1813 proto udp`,
            ].join('\n')}
          />
          <p className="text-xs font-medium text-slate-500">After each change (paste the new config first; connected routers stay up)</p>
          <CopyBlock text={`sudo bash -c 'wg syncconf ${hub.interfaceName} <(wg-quick strip ${hub.interfaceName})'`} />
        </>
      )}
    </div>
  );
}

/** One router's tunnel: set it up, paste the script, check it connects, then move RADIUS onto it. */
export function RouterVpnPanel({ router }: { router: RouterDto }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const hub = useWireGuardHub();
  const writable = can('network.write');
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['routers'] }); void qc.invalidateQueries({ queryKey: ['wireguard-hub'] }); void qc.invalidateQueries({ queryKey: ['wg-script', router.id] }); };

  const enable = useMutation({ mutationFn: () => api.post<RouterDto>(`/routers/${router.id}/wireguard`), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => api.request(`/routers/${router.id}/wireguard`, { method: 'DELETE' }), onSuccess: refresh });
  const check = useMutation({ mutationFn: () => api.post<{ ok: boolean; message: string }>(`/routers/${router.id}/wireguard/check`) });
  const switchOver = useMutation({ mutationFn: () => api.post<RouterDto>(`/routers/${router.id}/wireguard/switch`), onSuccess: refresh });
  const script = useQuery({
    queryKey: ['wg-script', router.id, router.wgInUse],
    queryFn: () => api.get<WireGuardScript>(`/routers/${router.id}/wireguard/script`),
    enabled: Boolean(router.wgTunnelIp) && writable,
    staleTime: Infinity,
  });
  const radiusScript = useQuery({
    queryKey: ['wg-script', router.id, 'radius'],
    queryFn: () => api.get<WireGuardScript>(`/routers/${router.id}/wireguard/script?phase=radius`),
    enabled: switchOver.isSuccess,
    staleTime: Infinity,
  });
  const err = enable.error ?? remove.error ?? switchOver.error ?? check.error;

  if (!router.wgTunnelIp) {
    const h = hub.data;
    return (
      <div className="space-y-3 text-sm">
        {err && <Alert>{errorMessage(err)}</Alert>}
        <p className="text-slate-600 dark:text-slate-400">
          Connect this router to the server through WireGuard. Use it for routers at other sites, or any router the
          server can't reach directly. It keeps working on its current address ({router.nasIp}) until you switch over.
        </p>
        {!h?.configured ? (
          <Alert tone="info">Set up the WireGuard VPN server further down this page first.</Alert>
        ) : router.routerosVersion !== '7' ? (
          <Alert tone="info">WireGuard needs RouterOS 7. If this router already runs v7, edit it and set the version to v7.</Alert>
        ) : writable ? (
          <Button size="sm" loading={enable.isPending} onClick={() => enable.mutate()}>Set up WireGuard tunnel</Button>
        ) : null}
      </div>
    );
  }

  const checkResult = check.data && (
    <Alert tone={check.data.ok ? 'success' : 'danger'}>{check.data.message}</Alert>
  );

  return (
    <div className="space-y-4 text-sm">
      {err && <Alert>{errorMessage(err)}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <span>Tunnel address <span className="font-mono">{router.wgTunnelIp}</span></span>
        {router.wgInUse ? <Badge tone="green">RADIUS uses the tunnel</Badge> : <Badge tone="amber">RADIUS still on {router.nasIp}</Badge>}
      </div>

      {!writable ? (
        <p className="text-slate-500">You need network permissions to see the router script.</p>
      ) : router.wgInUse ? (
        <>
          <Step n={1} title="Router script">
            <p className="text-slate-600 dark:text-slate-400">
              Paste into the MikroTik terminal (new router, or to redo the setup). It contains the router's private key and RADIUS secret, so treat it like a password.
            </p>
            {script.data ? <CopyBlock text={script.data.script} /> : script.isError ? <Alert>{errorMessage(script.error)}</Alert> : <p className="text-slate-500">Loading…</p>}
          </Step>
          <Step n={2} title="Check it connected">
            <p className="text-slate-600 dark:text-slate-400">Make sure the server has the latest WireGuard config (WireGuard VPN server → Server config), then:</p>
            <Button size="sm" variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>Check tunnel</Button>
            {checkResult}
          </Step>
          <Step n={3} title="Restart FreeRADIUS">
            <p className="text-slate-600 dark:text-slate-400">FreeRADIUS reads routers when it starts, so restart it once after adding this router or switching it to the tunnel.</p>
          </Step>
          <Button size="sm" variant="ghost" disabled title="Edit the router's NAS IP back to its direct address first">Remove tunnel</Button>
        </>
      ) : (
        <>
          <Step n={1} title="Paste the tunnel script">
            <p className="text-slate-600 dark:text-slate-400">
              This only builds the tunnel and the portal's API login. Customers keep logging in on the router's current address while you test. It contains the router's private key, so treat it like a password.
            </p>
            {script.data ? <CopyBlock text={script.data.script} /> : script.isError ? <Alert>{errorMessage(script.error)}</Alert> : <p className="text-slate-500">Loading…</p>}
          </Step>
          <Step n={2} title="Check it connected">
            <p className="text-slate-600 dark:text-slate-400">Make sure the server has the latest WireGuard config (WireGuard VPN server → Server config), then:</p>
            <Button size="sm" variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>Check tunnel</Button>
            {checkResult}
          </Step>
          <Step n={3} title="Move RADIUS onto the tunnel">
            <p className="text-slate-600 dark:text-slate-400">
              Changes this router's NAS IP and API address to {router.wgTunnelIp}. Then paste the RADIUS commands it shows and restart FreeRADIUS.
            </p>
            <Button
              size="sm"
              loading={switchOver.isPending}
              disabled={!check.data?.ok}
              title={check.data?.ok ? undefined : 'Check the tunnel first'}
              onClick={() => confirm(`Switch ${router.name} to ${router.wgTunnelIp}? Logins from its old address stop working until you paste the RADIUS commands.`) && switchOver.mutate()}
            >
              Use the tunnel address
            </Button>
          </Step>
          <Button size="sm" variant="ghost" loading={remove.isPending} onClick={() => confirm(`Remove the tunnel for ${router.name}? Its key stops working.`) && remove.mutate()}>
            Remove tunnel
          </Button>
        </>
      )}
      {radiusScript.data && (
        <Step n={4} title="Paste the RADIUS commands">
          <CopyBlock text={radiusScript.data.script} />
        </Step>
      )}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">{n}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="font-medium">{title}</p>
        {children}
      </div>
    </div>
  );
}
