import { FIBER_KIND_LABELS, FIBER_KINDS, FIBER_RATIOS, type FiberKind, type FiberMap, type FiberNodeDetail, type FiberNodeDto, type FiberSearchCustomer, type OutageDto } from '@isp/shared';
import { Alert, Button, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Cable, Crosshair, ExternalLink, MapPin, Phone, Plus, Search, UserX, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Badge, useStaff } from '../../components/ui';

/** Colours by node type (identity) and customer state. Kept few and distinct on a street map. */
const KIND_STYLE: Record<FiberKind, { color: string; r: number; letter: string }> = {
  POP: { color: '#7c3aed', r: 11, letter: 'P' },
  OLT: { color: '#1d4ed8', r: 10, letter: 'O' },
  POLE: { color: '#64748b', r: 5, letter: '' },
  CLOSURE: { color: '#0f766e', r: 7, letter: 'J' },
  SPLITTER: { color: '#c2410c', r: 8, letter: 'S' },
  FDB: { color: '#b45309', r: 8, letter: 'B' },
};
const CUSTOMER_COLOR = (status: string) => (status === 'ACTIVE' ? '#16a34a' : status === 'SUSPENDED' || status === 'EXPIRED' ? '#dc2626' : '#94a3b8');
const KATHMANDU: [number, number] = [27.7172, 85.324];

type Mode = { kind: 'none' } | { kind: 'addNode' } | { kind: 'move'; nodeId: string } | { kind: 'cable'; fromId: string | null; path: [number, number][] } | { kind: 'placeCustomer'; customerId: string; name: string };

function NodeForm({ map, at, node, onDone }: { map: FiberMap; at: [number, number] | null; node?: FiberNodeDto; onDone(id?: string): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [f, setF] = useState({
    kind: (node?.kind ?? 'SPLITTER') as FiberKind,
    name: node?.name ?? '',
    parentId: node?.parentId ?? '',
    parentPort: node?.parentPort ? String(node.parentPort) : '',
    ratio: node?.ratio ? String(node.ratio) : '8',
    oltId: node?.oltId ?? '',
    ponPort: node?.ponPort ?? '',
    note: node?.note ?? '',
  });
  const hasPorts = f.kind === 'SPLITTER' || f.kind === 'FDB';
  const save = useMutation({
    mutationFn: () => {
      const body = {
        kind: f.kind,
        name: f.name,
        parentId: f.parentId || null,
        parentPort: f.parentId && f.parentPort ? Number(f.parentPort) : null,
        ratio: hasPorts ? Number(f.ratio) : null,
        oltId: f.oltId || null,
        ponPort: f.ponPort || null,
        note: f.note || null,
        ...(at ? { lat: at[0], lng: at[1] } : {}),
      };
      return node ? api.patch<FiberNodeDto>(`/fiber/nodes/${node.id}`, body) : api.post<FiberNodeDto>('/fiber/nodes', body);
    },
    onSuccess: (n) => {
      void qc.invalidateQueries({ queryKey: ['fiber-map'] });
      void qc.invalidateQueries({ queryKey: ['fiber-node'] });
      onDone(n.id);
    },
  });
  const parents = map.nodes.filter((n) => n.id !== node?.id);
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
      <p className="text-sm font-semibold">{node ? `Edit ${node.name}` : 'New point'}{at && <span className="ml-1 font-mono text-xs font-normal text-slate-500">{at[0].toFixed(5)}, {at[1].toFixed(5)}</span>}</p>
      <Field label="Type" htmlFor="fn-k"><Select id="fn-k" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as FiberKind })}>{FIBER_KINDS.map((k) => <option key={k} value={k}>{FIBER_KIND_LABELS[k]}</option>)}</Select></Field>
      <Field label="Name" htmlFor="fn-n"><Input id="fn-n" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={f.kind === 'FDB' ? 'FDB-Baneshwor-07' : 'Splitter 1:8 Tinkune'} /></Field>
      {hasPorts && <Field label="Output ports" htmlFor="fn-r"><Select id="fn-r" value={f.ratio} onChange={(e) => setF({ ...f, ratio: e.target.value })}>{FIBER_RATIOS.map((r) => <option key={r} value={r}>1:{r}</option>)}</Select></Field>}
      <Field label="Fed from (upstream)" htmlFor="fn-p">
        <Select id="fn-p" value={f.parentId} onChange={(e) => setF({ ...f, parentId: e.target.value })}>
          <option value="">— none (top of the tree) —</option>
          {parents.map((n) => <option key={n.id} value={n.id}>{n.name} ({FIBER_KIND_LABELS[n.kind]})</option>)}
        </Select>
      </Field>
      {f.parentId && parents.find((p) => p.id === f.parentId)?.ratio && <Field label="On its port" htmlFor="fn-pp"><Input id="fn-pp" type="number" min="1" value={f.parentPort} onChange={(e) => setF({ ...f, parentPort: e.target.value })} placeholder="optional" /></Field>}
      {(f.kind === 'OLT' || f.kind === 'SPLITTER') && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="OLT" htmlFor="fn-o"><Select id="fn-o" value={f.oltId} onChange={(e) => setF({ ...f, oltId: e.target.value })}><option value="">—</option>{map.olts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
          {f.kind === 'SPLITTER' && <Field label="PON port" htmlFor="fn-pon"><Input id="fn-pon" value={f.ponPort} onChange={(e) => setF({ ...f, ponPort: e.target.value.trim() })} placeholder="0/1/3" /></Field>}
        </div>
      )}
      <Field label="Note" htmlFor="fn-note"><Input id="fn-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="optional" /></Field>
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2"><Button type="submit" size="sm" loading={save.isPending} disabled={!f.name.trim()}>Save</Button><Button type="button" size="sm" variant="secondary" onClick={() => onDone()}>Cancel</Button></div>
      {!node && f.parentId && <p className="text-xs text-slate-500">A straight cable from the upstream point is drawn too; add bends with “Draw cable” if it follows a road.</p>}
    </form>
  );
}

function NodePanel({ id, map, onEdit, onMove, onClose }: { id: string; map: FiberMap; onEdit(): void; onMove(): void; onClose(): void }) {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const d = useQuery({ queryKey: ['fiber-node', id], queryFn: () => api.get<FiberNodeDetail>(`/fiber/nodes/${id}`) });
  const [msg, setMsg] = useState('');
  const remove = useMutation({ mutationFn: () => api.request(`/fiber/nodes/${id}`, { method: 'DELETE' }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['fiber-map'] }); onClose(); } });
  const notify = useMutation({
    mutationFn: () => api.post('/notifications/broadcasts', { title: `Outage: ${d.data!.node.name}`, text: msg, language: 'en', channels: ['SMS', 'INAPP'], audience: { customerIds: d.data!.affected.map((c) => c.id) }, respectQuietHours: false }),
  });
  if (!d.data) return <p className="text-sm text-slate-500">{d.error ? errorMessage(d.error) : 'Loading…'}</p>;
  const { node, ports, affected, upstream } = d.data;
  const free = ports.filter((p) => !p.node && !p.customer).length;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-base font-semibold">{node.name}</p>
          <p className="text-xs text-slate-500">{FIBER_KIND_LABELS[node.kind]}{node.ratio ? ` · 1:${node.ratio}` : ''}{d.data.oltName ? ` · ${d.data.oltName}` : ''}{node.ponPort ? ` PON ${node.ponPort}` : ''}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"><X size={16} /></button>
      </div>
      {upstream.length > 0 && <p className="text-xs text-slate-600 dark:text-slate-400">Fed from: {[...upstream].reverse().map((u) => u.name).join(' → ')} → <strong>{node.name}</strong>{node.parentPort ? ` (port ${node.parentPort})` : ''}</p>}
      {node.note && <p className="text-xs text-slate-500">{node.note}</p>}
      {ports.length > 0 && (
        <div>
          <p className="mb-1 font-medium">Ports <span className="font-normal text-slate-500">{ports.length - free} used · {free} free</span></p>
          <div className="grid grid-cols-4 gap-1">
            {ports.map((p) => (
              <div key={p.port} title={p.customer ? `${p.customer.name} (${p.customer.code})` : p.node ? p.node.name : 'Free'} className={`truncate rounded border px-1.5 py-1 text-xs ${p.customer ? 'border-green-300 bg-green-50 dark:border-green-900 dark:bg-green-950/40' : p.node ? 'border-orange-300 bg-orange-50 dark:border-orange-900 dark:bg-orange-950/40' : 'border-dashed border-slate-300 text-slate-400 dark:border-slate-700'}`}>
                <span className="font-semibold">{p.port}</span> {p.customer ? p.customer.code : p.node ? p.node.name : 'free'}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="rounded-lg border border-red-200 bg-red-50/60 p-3 dark:border-red-900 dark:bg-red-950/30">
        <p className="font-medium">If this point fails: <span className="text-red-700 dark:text-red-400">{affected.length} customers</span> affected{d.data.downstreamNodes ? `, ${d.data.downstreamNodes} points downstream` : ''}</p>
        {affected.length > 0 && (
          <ul className="mt-2 max-h-40 space-y-0.5 overflow-auto text-xs">
            {affected.slice(0, 200).map((c) => <li key={c.id}><Link to={`/customers/${c.id}`} className="text-indigo-600 hover:underline dark:text-indigo-400">{c.name}</Link> <span className="text-slate-500">{c.code}{c.phone ? ` · ${c.phone}` : ''}</span></li>)}
          </ul>
        )}
        {affected.length > 0 && can('messages.send') && (
          <div className="mt-3 space-y-2">
            <textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={3} placeholder="Dear {name}, a fibre cut near your area is being repaired. Service should be back by 5 PM. Sorry for the trouble." className="block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-900" />
            <Button size="sm" disabled={msg.trim().length < 10} loading={notify.isPending} onClick={() => confirm(`Send this SMS and app message to ${affected.length} customers?`) && notify.mutate()}>Message affected customers</Button>
            {notify.isSuccess && <Alert tone="success">Queued for {affected.length} customers (see Notifications → Messages).</Alert>}
            {notify.error && <Alert>{errorMessage(notify.error)}</Alert>}
          </div>
        )}
      </div>
      {can('network.write') && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={onEdit}>Edit</Button>
          <Button size="sm" variant="secondary" onClick={onMove}><Crosshair size={14} aria-hidden /> Move</Button>
          <Button size="sm" variant="ghost" onClick={() => confirm(`Delete ${node.name}? Points below it move up to its parent; its cables are deleted.`) && remove.mutate()}>Delete</Button>
        </div>
      )}
      {remove.error && <Alert>{errorMessage(remove.error)}</Alert>}
      <p className="text-xs text-slate-400">{map.links.filter((l) => l.fromId === id || l.toId === id).length} cables connected</p>
    </div>
  );
}

function PlaceCustomerForm({ map, customerId, name, at, onDone }: { map: FiberMap; customerId: string; name: string; at: [number, number] | null; onDone(): void }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const cur = map.customers.find((c) => c.id === customerId);
  const boxes = useMemo(() => {
    const p = at ?? (cur ? [cur.lat, cur.lng] : null);
    return map.nodes
      .filter((n) => n.ratio)
      .map((n) => ({ n, dist: p ? Math.hypot(n.lat - p[0], (n.lng - p[1]) * Math.cos((p[0] * Math.PI) / 180)) * 111_000 : 0 }))
      .sort((a, b) => a.dist - b.dist);
  }, [map, at, cur]);
  const [nodeId, setNodeId] = useState(cur?.nodeId ?? boxes[0]?.n.id ?? '');
  const [port, setPort] = useState(cur?.port ? String(cur.port) : '');
  const save = useMutation({
    mutationFn: () => api.patch(`/fiber/customers/${customerId}`, { ...(at ? { lat: at[0], lng: at[1] } : {}), nodeId: nodeId || null, port: nodeId && port ? Number(port) : null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['fiber-map'] }); void qc.invalidateQueries({ queryKey: ['fiber-node'] }); onDone(); },
  });
  return (
    <div className="space-y-3 text-sm">
      <p className="font-semibold">Place {name}</p>
      {!at && !cur && <Alert tone="info">Click the map where the customer's house is.</Alert>}
      {at && <p className="font-mono text-xs text-slate-500">{at[0].toFixed(5)}, {at[1].toFixed(5)}</p>}
      <Field label="Connected to (splitter / box)" htmlFor="pc-n">
        <Select id="pc-n" value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
          <option value="">— not set —</option>
          {boxes.map(({ n, dist }) => <option key={n.id} value={n.id}>{n.name} (1:{n.ratio}){dist ? ` · ${dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(1)} km`}` : ''}</option>)}
        </Select>
      </Field>
      {nodeId && <Field label="Port" htmlFor="pc-p"><Input id="pc-p" type="number" min="1" value={port} onChange={(e) => setPort(e.target.value)} placeholder="optional" /></Field>}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2"><Button size="sm" loading={save.isPending} disabled={!at && !cur} onClick={() => save.mutate()}>Save</Button><Button size="sm" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </div>
  );
}

type Cust = Omit<FiberSearchCustomer, 'lat' | 'lng'> & { lat: number | null; lng: number | null };

function CustomerPanel({ c, map, onMove, onClose }: { c: Cust; map: FiberMap; onMove(): void; onClose(): void }) {
  const { can } = useStaff();
  const box = c.nodeId ? map.nodes.find((n) => n.id === c.nodeId) : null;
  const [editBox, setEditBox] = useState(false);
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-base font-semibold">{c.name}</p>
          <p className="font-mono text-xs text-slate-500">{c.username} · {c.code}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"><X size={16} /></button>
      </div>
      <p><Badge tone={c.status === 'ACTIVE' ? 'green' : c.status === 'SUSPENDED' || c.status === 'EXPIRED' ? 'red' : 'slate'}>{c.status.toLowerCase()}</Badge></p>
      {c.address && <p className="text-slate-600 dark:text-slate-300">{c.address}</p>}
      {c.phone && <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400"><Phone size={13} aria-hidden /> {c.phone}</a>}
      <p className="text-xs text-slate-500">{c.lat !== null ? <>Location <span className="font-mono">{c.lat.toFixed(6)}, {c.lng!.toFixed(6)}</span></> : <span className="text-amber-700 dark:text-amber-400">Not on the map yet</span>}</p>
      <p className="text-xs">{box ? <>On <strong>{box.name}</strong>{c.port ? ` port ${c.port}` : ''}</> : <span className="text-slate-500">Not connected to a splitter/box on the map</span>}</p>
      <div className="flex flex-wrap gap-2">
        <Link to={`/customers/${c.id}`} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"><ExternalLink size={13} aria-hidden /> Profile</Link>
        {can('network.write') && <Button size="sm" variant={c.lat === null ? 'primary' : 'secondary'} onClick={onMove}><MapPin size={14} aria-hidden /> {c.lat === null ? 'Place on map' : 'Move pin'}</Button>}
        {can('network.write') && <Button size="sm" variant="secondary" onClick={() => setEditBox(!editBox)}>Box / port</Button>}
      </div>
      {editBox && <PlaceCustomerForm map={map} customerId={c.id} name={c.name} at={null} onDone={() => setEditBox(false)} />}
    </div>
  );
}

function UnplacedList({ onPick, onClose }: { onPick(c: Cust): void; onClose(): void }) {
  const { api } = useStaff();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const r = useQuery({ queryKey: ['fiber-unplaced', q, page], queryFn: () => api.get<{ total: number; items: FiberSearchCustomer[] }>('/fiber/unplaced', { q: q || undefined, page }) });
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center justify-between">
        <p className="font-semibold">Not on the map {r.data && <span className="font-normal text-slate-500">({r.data.total})</span>}</p>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"><X size={16} /></button>
      </div>
      <Input aria-label="Filter" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Username, name or address" />
      <p className="text-xs text-slate-500">Pick a customer, then click their house on the map. Technicians can also save the pin on site from the field app.</p>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {r.data?.items.map((c) => (
          <li key={c.id}><button type="button" onClick={() => onPick(c)} className="w-full py-1.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800"><span className="font-medium">{c.username}</span> <span className="text-slate-500">{c.name}</span>{c.address && <span className="block truncate text-xs text-slate-400">{c.address}</span>}</button></li>
        ))}
      </ul>
      {r.data && r.data.total > page * 50 && <Button size="sm" variant="ghost" onClick={() => setPage(page + 1)}>Next 50</Button>}
      {page > 1 && <Button size="sm" variant="ghost" onClick={() => setPage(page - 1)}>Previous</Button>}
    </div>
  );
}

export function FiberMapPage() {
  const { api, can } = useStaff();
  const qc = useQueryClient();
  const m = useQuery({ queryKey: ['fiber-map'], queryFn: () => api.get<FiberMap>('/fiber/map') });
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layers = useRef<{ links: L.LayerGroup; nodes: L.LayerGroup; customers: L.LayerGroup; drops: L.LayerGroup; draft: L.LayerGroup } | null>(null);
  const fitted = useRef(false);
  const [mode, setMode] = useState<Mode>({ kind: 'none' });
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [clicked, setClicked] = useState<[number, number] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [cust, setCust] = useState<Cust | null>(null);
  const [unplaced, setUnplaced] = useState(false);
  const [editing, setEditing] = useState(false);
  const [show, setShow] = useState({ customers: true, drops: false, cables: true });
  const [q, setQ] = useState('');
  const [cores, setCores] = useState('12');
  const outages = useQuery({ queryKey: ['outages'], queryFn: () => api.get<OutageDto[]>('/outages'), refetchInterval: 60_000 });
  const highlight = useQuery({ queryKey: ['fiber-node', selected], queryFn: () => api.get<FiberNodeDetail>(`/fiber/nodes/${selected}`), enabled: Boolean(selected) });
  const found = useQuery({ queryKey: ['fiber-search', q], queryFn: () => api.get<{ customers: FiberSearchCustomer[]; nodes: FiberNodeDto[] }>('/fiber/search', { q }), enabled: q.trim().length >= 2 });
  const addLink = useMutation({
    mutationFn: (b: { fromId: string; toId: string; path: [number, number][] }) => api.post('/fiber/links', { ...b, cores: Number(cores) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['fiber-map'] }); setMode({ kind: 'none' }); },
  });
  const removeLink = useMutation({ mutationFn: (id: string) => api.request(`/fiber/links/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['fiber-map'] }) });
  const moveNode = useMutation({
    mutationFn: (b: { id: string; lat: number; lng: number }) => api.patch(`/fiber/nodes/${b.id}`, { lat: b.lat, lng: b.lng }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['fiber-map'] }); setMode({ kind: 'none' }); },
  });
  const writable = can('network.write');

  // Create the map once
  useEffect(() => {
    if (!el.current || mapRef.current) return;
    const map = L.map(el.current, { preferCanvas: true, zoomControl: true }).setView(KATHMANDU, 13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
    layers.current = { links: L.layerGroup().addTo(map), drops: L.layerGroup().addTo(map), customers: L.layerGroup().addTo(map), nodes: L.layerGroup().addTo(map), draft: L.layerGroup().addTo(map) };
    map.on('click', (e: L.LeafletMouseEvent) => {
      const at: [number, number] = [e.latlng.lat, e.latlng.lng];
      const md = modeRef.current;
      if (md.kind === 'addNode' || md.kind === 'placeCustomer') setClicked(at);
      else if (md.kind === 'move') moveNode.mutate({ id: md.nodeId, lat: at[0], lng: at[1] });
      else if (md.kind === 'cable' && md.fromId) setMode({ ...md, path: [...md.path, at] });
    });
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Draw the data
  useEffect(() => {
    const map = mapRef.current;
    const lg = layers.current;
    const data = m.data;
    if (!map || !lg || !data) return;
    Object.values(lg).forEach((g) => g.clearLayers());
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const hot = new Set(highlight.data && selected ? [selected, ...highlight.data.children.map((c) => c.id)] : []);
    const affected = new Set(highlight.data && selected ? highlight.data.affected.map((c) => c.id) : []);
    if (show.cables) {
      for (const l of data.links) {
        const a = byId.get(l.fromId);
        const b = byId.get(l.toId);
        if (!a || !b) continue;
        const pts: L.LatLngExpression[] = [[a.lat, a.lng], ...l.path, [b.lat, b.lng]];
        const line = L.polyline(pts, { color: hot.has(l.fromId) || hot.has(l.toId) ? '#dc2626' : '#2563eb', weight: l.cores >= 24 ? 4 : l.cores >= 12 ? 3 : 2, opacity: 0.85 });
        line.bindTooltip(`${l.label ? `${l.label} · ` : ''}${l.cores} core${l.lengthM ? ` · ${l.lengthM < 1000 ? `${Math.round(l.lengthM)} m` : `${(l.lengthM / 1000).toFixed(2)} km`}` : ''}<br>${a.name} → ${b.name}`, { sticky: true });
        if (writable) line.on('contextmenu', () => confirm(`Delete the cable ${a.name} → ${b.name}?`) && removeLink.mutate(l.id));
        line.addTo(lg.links);
      }
    }
    for (const n of data.nodes) {
      const st = KIND_STYLE[n.kind];
      const mk = L.circleMarker([n.lat, n.lng], { radius: st.r, color: '#fff', weight: 2, fillColor: n.id === selected ? '#dc2626' : st.color, fillOpacity: 1 });
      mk.bindTooltip(`<b>${n.name.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]!)}</b><br>${FIBER_KIND_LABELS[n.kind]}${n.ratio ? ` 1:${n.ratio}` : ''}`, { direction: 'top' });
      mk.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        const md = modeRef.current;
        if (md.kind === 'cable') {
          if (!md.fromId) setMode({ kind: 'cable', fromId: n.id, path: [] });
          else if (md.fromId !== n.id) addLink.mutate({ fromId: md.fromId, toId: n.id, path: md.path });
          return;
        }
        setEditing(false);
        setCust(null);
        setUnplaced(false);
        setSelected(n.id);
      });
      mk.addTo(lg.nodes);
    }
    for (const o of outages.data ?? []) {
      const n = o.nodeId ? byId.get(o.nodeId) : null;
      if (!n) continue;
      L.circle([n.lat, n.lng], { radius: 90, color: '#dc2626', weight: 2, dashArray: '6 5', fillColor: '#dc2626', fillOpacity: 0.12 }).bindTooltip(`<b>Outage</b><br>${o.customers} customers down since ${new Date(o.startedAt).toLocaleTimeString()}`).addTo(lg.draft);
    }
    if (show.customers) {
      for (const c of data.customers) {
        const isSel = cust?.id === c.id;
        const dot = L.circleMarker([c.lat, c.lng], { radius: isSel ? 10 : affected.has(c.id) ? 8 : 6, color: isSel ? '#dc2626' : affected.has(c.id) ? '#f97316' : '#fff', weight: isSel || affected.has(c.id) ? 3 : 1.5, fillColor: CUSTOMER_COLOR(c.status), fillOpacity: 0.95 });
        const esc = (x: string) => x.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
        dot.bindTooltip(`<b>${esc(c.username)}</b> · ${esc(c.name)}<br>${c.status.toLowerCase()}${c.address ? `<br>${esc(c.address)}` : ''}${c.nodeId ? `<br>on ${esc(byId.get(c.nodeId)?.name ?? '?')}${c.port ? ` port ${c.port}` : ''}` : ''}`);
        dot.on('click', (e) => { L.DomEvent.stopPropagation(e); setSelected(null); setEditing(false); setClicked(null); setUnplaced(false); setMode({ kind: 'none' }); setCust(c); });
        dot.addTo(lg.customers);
        if (show.drops && c.nodeId && byId.get(c.nodeId)) {
          const n = byId.get(c.nodeId)!;
          L.polyline([[n.lat, n.lng], [c.lat, c.lng]], { color: '#94a3b8', weight: 1, dashArray: '3 4' }).addTo(lg.drops);
        }
      }
    }
    if (mode.kind === 'cable' && mode.fromId && byId.get(mode.fromId)) {
      const a = byId.get(mode.fromId)!;
      L.polyline([[a.lat, a.lng], ...mode.path], { color: '#dc2626', weight: 3, dashArray: '6 6' }).addTo(lg.draft);
    }
    if (clicked && (mode.kind === 'addNode' || mode.kind === 'placeCustomer')) L.circleMarker(clicked, { radius: 7, color: '#dc2626', weight: 3, fillOpacity: 0 }).addTo(lg.draft);
    if (!fitted.current) {
      const pts: L.LatLngExpression[] = [...data.nodes.map((n) => [n.lat, n.lng] as [number, number]), ...data.customers.map((c) => [c.lat, c.lng] as [number, number])];
      if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 17 });
      fitted.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.data, show, selected, highlight.data, mode, clicked, cust, outages.data]);

  useEffect(() => {
    const c = mapRef.current?.getContainer();
    if (c) c.style.cursor = mode.kind === 'none' ? '' : 'crosshair';
  }, [mode]);

  const flyTo = (lat: number | null, lng: number | null) => { if (lat !== null && lng !== null) mapRef.current?.flyTo([lat, lng], 18); };
  const counts = m.data ? { nodes: m.data.nodes.length, cables: m.data.links.length, customers: m.data.customers.length, km: m.data.links.reduce((s, l) => s + (l.lengthM ?? 0), 0) / 1000 } : null;
  const reset = () => { setMode({ kind: 'none' }); setClicked(null); setEditing(false); };

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="mr-2 text-lg font-semibold">Fibre map</h1>
        {counts && <span className="text-xs text-slate-500">{counts.nodes} points · {counts.cables} cables ({counts.km.toFixed(1)} km) · {counts.customers} customers placed</span>}
        <div className="relative ml-auto">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" aria-hidden />
          <Input aria-label="Search the map" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Username, name, phone, box…" className="w-64 pl-8" onKeyDown={(e) => { const c = found.data?.customers[0]; if (e.key === 'Enter' && c) { setQ(''); setSelected(null); setMode({ kind: 'none' }); setCust(c); if (c.lat !== null) flyTo(c.lat, c.lng); } }} />
          {q.trim().length >= 2 && found.data && (
            <div className="absolute right-0 z-[1000] mt-1 max-h-80 w-80 overflow-auto rounded-lg border border-slate-200 bg-white p-1 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900">
              {found.data.nodes.map((n) => <button key={n.id} type="button" className="block w-full rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => { setSelected(n.id); flyTo(n.lat, n.lng); setQ(''); }}>{n.name} <span className="text-xs text-slate-500">{FIBER_KIND_LABELS[n.kind]}</span></button>)}
              {found.data.customers.map((c) => (
                <button key={c.id} type="button" className="block w-full rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => { setQ(''); setSelected(null); setClicked(null); setUnplaced(false); setMode({ kind: 'none' }); setCust(c); if (c.lat !== null) flyTo(c.lat, c.lng); }}>
                  <span className="font-medium">{c.username}</span> <span className="text-xs text-slate-500">{c.name} · {c.code}</span> {c.lat === null && <Badge tone="amber">not on map</Badge>}
                </button>
              ))}
              {!found.data.nodes.length && !found.data.customers.length && <p className="px-2 py-1 text-slate-500">Nothing found</p>}
            </div>
          )}
        </div>
        <Button size="sm" variant={unplaced ? 'primary' : 'secondary'} onClick={() => { setUnplaced(!unplaced); setSelected(null); setCust(null); }}><UserX size={14} aria-hidden /> Not on map</Button>
        {writable && (
          <>
            <Button size="sm" variant={mode.kind === 'addNode' ? 'primary' : 'secondary'} onClick={() => { reset(); setSelected(null); setMode({ kind: 'addNode' }); }}><Plus size={14} aria-hidden /> Add point</Button>
            <Button size="sm" variant={mode.kind === 'cable' ? 'primary' : 'secondary'} onClick={() => { reset(); setMode({ kind: 'cable', fromId: null, path: [] }); }}><Cable size={14} aria-hidden /> Draw cable</Button>
          </>
        )}
      </div>
      {(outages.data?.length ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-red-200 bg-red-50 px-4 py-1.5 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          <span className="font-semibold">Outage now:</span>
          {outages.data!.map((o) => (
            <button key={o.id} type="button" className="underline-offset-2 hover:underline" onClick={() => { const n = o.nodeId ? m.data?.nodes.find((x) => x.id === o.nodeId) : null; if (n) { setCust(null); setSelected(n.id); flyTo(n.lat, n.lng); } }}>
              {o.place ?? o.title} · {o.customers} down · since {new Date(o.startedAt).toLocaleTimeString()}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          <div ref={el} className="absolute inset-0 z-0" />
          {mode.kind !== 'none' && (
            <div className="absolute left-1/2 top-3 z-[1000] flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900/90 px-4 py-1.5 text-xs text-white shadow">
              {mode.kind === 'addNode' && 'Click the map where the point is'}
              {mode.kind === 'move' && 'Click the new location'}
              {mode.kind === 'placeCustomer' && `Click the house of ${mode.name}`}
              {mode.kind === 'cable' && (mode.fromId ? `Click the road bends, then the far end point (${mode.path.length} bends)` : 'Click the point where the cable starts')}
              {mode.kind === 'cable' && <Select aria-label="Cores" value={cores} onChange={(e) => setCores(e.target.value)} className="h-6 w-24 py-0 text-xs text-slate-900">{[2, 4, 6, 12, 24, 48, 96].map((c) => <option key={c} value={c}>{c} core</option>)}</Select>}
              {mode.kind === 'cable' && mode.path.length > 0 && <button type="button" className="underline" onClick={() => setMode({ ...mode, path: mode.path.slice(0, -1) })}>undo bend</button>}
              <button type="button" className="underline" onClick={reset}>cancel</button>
            </div>
          )}
          <div className="absolute bottom-3 left-3 z-[1000] rounded-lg bg-white/95 p-2 text-xs shadow dark:bg-slate-900/95">
            {FIBER_KINDS.map((k) => <div key={k} className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: KIND_STYLE[k].color }} />{FIBER_KIND_LABELS[k]}</div>)}
            <div className="mt-1 flex items-center gap-1.5 border-t border-slate-200 pt-1 dark:border-slate-700"><span className="inline-block h-2 w-2 rounded-full bg-green-600" />Active customer</div>
            <div className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-red-600" />Expired / suspended</div>
            <div className="mt-1 space-y-0.5 border-t border-slate-200 pt-1 dark:border-slate-700">
              {(['customers', 'drops', 'cables'] as const).map((k) => <label key={k} className="flex items-center gap-1.5"><input type="checkbox" checked={show[k]} onChange={(e) => setShow({ ...show, [k]: e.target.checked })} />{k === 'drops' ? 'Drop lines' : k === 'customers' ? 'Customers' : 'Cables'}</label>)}
            </div>
            {writable && <p className="mt-1 max-w-40 text-[11px] text-slate-500">Right-click a cable to delete it.</p>}
          </div>
        </div>
        {(selected || cust || unplaced || mode.kind === 'addNode' || mode.kind === 'placeCustomer' || addLink.error || moveNode.error) && m.data && (
          <aside className="w-80 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            {(addLink.error || moveNode.error) && <div className="mb-3"><Alert>{errorMessage(addLink.error ?? moveNode.error)}</Alert></div>}
            {mode.kind === 'addNode' && (clicked ? <NodeForm key={clicked.join()} map={m.data} at={clicked} onDone={(id) => { reset(); if (id) setSelected(id); }} /> : <p className="text-sm text-slate-500"><MapPin size={14} className="inline" aria-hidden /> Click the map where the new point is.</p>)}
            {mode.kind === 'placeCustomer' && <PlaceCustomerForm key={`${mode.customerId}${clicked?.join()}`} map={m.data} customerId={mode.customerId} name={mode.name} at={clicked} onDone={() => { const id = mode.customerId; reset(); const pin = m.data?.customers.find((x) => x.id === id); setCust((c) => (c && c.id === id ? { ...c, ...(pin ?? {}), ...(clicked ? { lat: clicked[0], lng: clicked[1] } : {}) } : c)); }} />}
            {cust && mode.kind !== 'placeCustomer' && <CustomerPanel key={cust.id} c={m.data.customers.find((x) => x.id === cust.id) ?? cust} map={m.data} onMove={() => { setClicked(null); setMode({ kind: 'placeCustomer', customerId: cust.id, name: cust.name }); }} onClose={() => setCust(null)} />}
            {unplaced && !cust && mode.kind !== 'placeCustomer' && <UnplacedList onPick={(c) => { setUnplaced(false); setCust(c); setClicked(null); setMode({ kind: 'placeCustomer', customerId: c.id, name: c.name }); }} onClose={() => setUnplaced(false)} />}
            {selected && mode.kind !== 'addNode' && mode.kind !== 'placeCustomer' && (editing ? (
              <NodeForm map={m.data} at={null} node={m.data.nodes.find((n) => n.id === selected)} onDone={() => setEditing(false)} />
            ) : (
              <NodePanel id={selected} map={m.data} onEdit={() => setEditing(true)} onMove={() => setMode({ kind: 'move', nodeId: selected })} onClose={() => setSelected(null)} />
            ))}
          </aside>
        )}
      </div>
      {m.error && <div className="p-4"><Alert>{errorMessage(m.error)}</Alert></div>}
    </div>
  );
}
