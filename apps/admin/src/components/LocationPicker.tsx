import { FIBER_KIND_LABELS, haversineM, type FiberMap, type FiberNodeDetail } from '@isp/shared';
import { Button, Field, Input, Select } from '@isp/ui';
import { useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, MapPin } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStaff } from './ui';

export interface Placement {
  lat: string;
  lng: string;
  fiberNodeId: string;
  fiberPort: string;
}

const KATHMANDU: [number, number] = [27.7172, 85.324];

/** "27.70, 85.32", a Google Maps link (…/@27.70,85.32,17z or ?q=27.70,85.32) or "27°42'N…" is not supported. */
export function parseLatLng(text: string): [number, number] | null {
  const t = decodeURIComponent(text.trim());
  const m = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(t) ?? /[?&](?:q|query|ll|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/.exec(t) ?? /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(t);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
}

export function placementError(p: Placement): string | null {
  if (!p.lat && !p.lng) return null;
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (!p.lat || !p.lng || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return 'Location: enter both latitude and longitude (decimal), or leave both empty';
  return null;
}

/** Location of the customer's house (map click, drag, GPS or pasted link) and the splitter/box port they hang from. */
export function LocationPicker({ value, onChange, customerId }: { value: Placement; onChange(p: Placement): void; customerId?: string }) {
  const { api, can } = useStaff();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pin = useRef<L.Marker | null>(null);
  const boxesLayer = useRef<L.LayerGroup | null>(null);
  const [open, setOpen] = useState(Boolean(value.lat));
  const [paste, setPaste] = useState('');
  const [gpsMsg, setGpsMsg] = useState<string | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const fiber = useQuery({ queryKey: ['fiber-map'], queryFn: () => api.get<FiberMap>('/fiber/map'), enabled: can('network.read') && open, staleTime: 60_000 });
  const node = useQuery({ queryKey: ['fiber-node', value.fiberNodeId], queryFn: () => api.get<FiberNodeDetail>(`/fiber/nodes/${value.fiberNodeId}`), enabled: Boolean(value.fiberNodeId) && can('network.read') });
  const here: [number, number] | null = value.lat && value.lng && Number.isFinite(Number(value.lat)) && Number.isFinite(Number(value.lng)) ? [Number(value.lat), Number(value.lng)] : null;

  const setPoint = (lat: number, lng: number) => onChange({ ...valueRef.current, lat: lat.toFixed(6), lng: lng.toFixed(6) });

  useEffect(() => {
    if (!open || !el.current || map.current) return;
    const m = L.map(el.current, { preferCanvas: true }).setView(here ?? KATHMANDU, here ? 18 : 13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    boxesLayer.current = L.layerGroup().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => setPoint(e.latlng.lat, e.latlng.lng));
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      pin.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The pin follows the value (typed, pasted, GPS or clicked)
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!here) {
      pin.current?.remove();
      pin.current = null;
      return;
    }
    if (!pin.current) {
      pin.current = L.marker(here, { draggable: true, icon: L.divIcon({ className: '', html: '<div style="width:22px;height:22px;border-radius:50% 50% 50% 0;background:#dc2626;border:3px solid #fff;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>', iconSize: [22, 22], iconAnchor: [11, 22] }) }).addTo(m);
      pin.current.on('dragend', () => { const p = pin.current!.getLatLng(); setPoint(p.lat, p.lng); });
      m.setView(here, Math.max(m.getZoom(), 17));
    } else pin.current.setLatLng(here);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.lat, value.lng, open]);

  // Boxes with free ports nearby, clickable
  useEffect(() => {
    const g = boxesLayer.current;
    if (!g || !fiber.data) return;
    g.clearLayers();
    for (const n of fiber.data.nodes.filter((x) => x.ratio)) {
      L.circleMarker([n.lat, n.lng], { radius: 7, color: '#fff', weight: 2, fillColor: n.id === value.fiberNodeId ? '#dc2626' : '#b45309', fillOpacity: 1 })
        .bindTooltip(`${n.name} (1:${n.ratio})`)
        .on('click', (e) => { L.DomEvent.stopPropagation(e); onChange({ ...valueRef.current, fiberNodeId: n.id, fiberPort: '' }); })
        .addTo(g);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiber.data, value.fiberNodeId]);

  const boxes = useMemo(
    () =>
      (fiber.data?.nodes ?? [])
        .filter((n) => n.ratio)
        .map((n) => ({ n, d: here ? haversineM(here, [n.lat, n.lng]) : null }))
        .sort((a, b) => (a.d ?? 0) - (b.d ?? 0)),
    [fiber.data, here],
  );
  const freePorts = node.data?.ports.filter((p) => !p.node && (!p.customer || p.customer.id === customerId)).map((p) => p.port) ?? [];

  function gps() {
    setGpsMsg('Getting your location…');
    if (!('geolocation' in navigator)) return setGpsMsg('This browser has no GPS');
    navigator.geolocation.getCurrentPosition(
      (p) => { setPoint(p.coords.latitude, p.coords.longitude); setGpsMsg(`Accurate to about ${Math.round(p.coords.accuracy)} m`); setOpen(true); },
      () => setGpsMsg('Location not allowed or not available (it needs https or localhost)'),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">Location on the fibre map <span className="font-normal text-slate-500">(optional)</span></p>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={gps}><Crosshair size={14} aria-hidden /> Use my location</Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(!open)}><MapPin size={14} aria-hidden /> {open ? 'Hide map' : 'Pick on map'}</Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Latitude" htmlFor="loc-lat"><Input id="loc-lat" inputMode="decimal" value={value.lat} onChange={(e) => onChange({ ...value, lat: e.target.value.trim() })} placeholder="27.706200" className="font-mono" /></Field>
        <Field label="Longitude" htmlFor="loc-lng"><Input id="loc-lng" inputMode="decimal" value={value.lng} onChange={(e) => onChange({ ...value, lng: e.target.value.trim() })} placeholder="85.326200" className="font-mono" /></Field>
        <Field label="Or paste a Google Maps link / “lat, lng”" htmlFor="loc-paste" hint={paste && !parseLatLng(paste) ? 'No coordinates found in that' : undefined}>
          <Input id="loc-paste" value={paste} onChange={(e) => { setPaste(e.target.value); const p = parseLatLng(e.target.value); if (p) { setPoint(p[0], p[1]); setOpen(true); } }} placeholder="https://maps.google.com/…@27.70,85.32" />
        </Field>
      </div>
      {gpsMsg && <p className="text-xs text-slate-500">{gpsMsg}</p>}
      {open && (
        <>
          <div ref={el} className="h-72 w-full overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700" />
          <p className="text-xs text-slate-500">Click the house to drop the pin, or drag it. Orange dots are splitters and boxes: click one to connect the customer to it.</p>
        </>
      )}
      {can('network.read') && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Connected to (splitter / box)" htmlFor="loc-node">
            <Select id="loc-node" value={value.fiberNodeId} onChange={(e) => onChange({ ...value, fiberNodeId: e.target.value, fiberPort: '' })} onFocus={() => !fiber.data && setOpen((o) => o)}>
              <option value="">— not set —</option>
              {boxes.map(({ n, d }) => <option key={n.id} value={n.id}>{n.name} · {FIBER_KIND_LABELS[n.kind]} 1:{n.ratio}{d !== null ? ` · ${d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`}` : ''}</option>)}
              {!fiber.data && value.fiberNodeId && <option value={value.fiberNodeId}>{node.data?.node.name ?? 'Current box'}</option>}
            </Select>
          </Field>
          {value.fiberNodeId && (
            <Field label="Port" htmlFor="loc-port" hint={node.data ? `${freePorts.length} free` : undefined}>
              <Select id="loc-port" value={value.fiberPort} onChange={(e) => onChange({ ...value, fiberPort: e.target.value })}>
                <option value="">— not set —</option>
                {freePorts.map((p) => <option key={p} value={p}>Port {p}</option>)}
                {value.fiberPort && !freePorts.includes(Number(value.fiberPort)) && <option value={value.fiberPort}>Port {value.fiberPort}</option>}
              </Select>
            </Field>
          )}
          {!fiber.data && !open && <p className="text-xs text-slate-500 sm:col-span-2">Open “Pick on map” to list boxes by distance.</p>}
        </div>
      )}
    </div>
  );
}
