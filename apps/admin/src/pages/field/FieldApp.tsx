/**
 * Technician app (phone-sized). Opened by the "ISP Field" Android app, or at /field in any phone browser.
 */
import { directionsUrl, haversineM, type FieldFile, type FieldJob, type FieldJobs, type OntLookup, type TicketDetail } from '@isp/shared';
import { Alert, Button, errorMessage, Input, useAuth } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Camera, CheckCircle2, LogOut, MapPin, Navigation, Phone, PenLine, RefreshCw, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Badge, useStaff } from '../../components/ui';
import { FieldEquipment } from '../ops/Equipment';

type Pos = { lat: number; lng: number } | null;

/** Current GPS position, or null after 8 s / if refused. */
function getPosition(): Promise<Pos> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 });
  });
}

function usePosition() {
  const [pos, setPos] = useState<Pos>(null);
  useEffect(() => {
    if (!('geolocation' in navigator)) return;
    const id = navigator.geolocation.watchPosition((p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude }), () => undefined, { enableHighAccuracy: false, maximumAge: 60_000 });
    return () => navigator.geolocation.clearWatch(id);
  }, []);
  return pos;
}

/** Shrinks a camera photo to at most 1600 px (JPEG) so uploads work on weak mobile data. */
async function shrink(file: File): Promise<Blob> {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) return file;
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob((b) => r(b ?? file), 'image/jpeg', 0.8));
}

const fmtDist = (m: number) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);
const STATUS_TONE: Record<string, 'green' | 'amber' | 'indigo' | 'slate'> = { ACCEPTED: 'indigo', ONGOING: 'amber', ASSIGNED: 'slate', OPEN: 'slate', SCHEDULED: 'indigo', SURVEYED: 'slate', INSTALLED: 'green', REQUESTED: 'slate' };

function Shell({ title, back, children }: { title: string; back?: string; children: React.ReactNode }) {
  const { user, signOut } = useAuth();
  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-slate-50 dark:bg-slate-950">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900" style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}>
        {back ? <Link to={back} aria-label="Back" className="rounded-lg p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"><ArrowLeft size={20} /></Link> : null}
        <h1 className="flex-1 truncate text-base font-semibold">{title}</h1>
        {!back && <span className="text-xs text-slate-500">{(user as { name?: string } | null)?.name}</span>}
        {!back && <button type="button" aria-label="Sign out" onClick={() => void signOut()} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><LogOut size={18} /></button>}
      </header>
      <main className="flex-1 space-y-3 p-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>{children}</main>
    </div>
  );
}

export function FieldJobsPage() {
  const { api } = useStaff();
  const pos = usePosition();
  const [tab, setTab] = useState<FieldJob['group']>('active');
  const q = useQuery({ queryKey: ['field-jobs'], queryFn: () => api.get<FieldJobs>('/field/jobs'), refetchInterval: 60_000 });
  const jobs = (q.data?.jobs ?? []).filter((j) => j.group === tab);
  const count = (g: FieldJob['group']) => q.data?.jobs.filter((j) => j.group === g).length ?? 0;
  if (pos) jobs.sort((a, b) => (a.lat !== null && b.lat !== null ? haversineM([pos.lat, pos.lng], [a.lat, a.lng!]) - haversineM([pos.lat, pos.lng], [b.lat, b.lng!]) : 0));
  return (
    <Shell title="My jobs">
      <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/70 p-1 text-sm dark:bg-slate-800">
        {(['active', 'offered', 'pool'] as const).map((g) => (
          <button key={g} type="button" onClick={() => setTab(g)} className={`rounded-lg py-2 font-medium ${tab === g ? 'bg-white shadow-sm dark:bg-slate-900' : 'text-slate-600 dark:text-slate-400'}`}>
            {g === 'active' ? 'To do' : g === 'offered' ? 'Given to me' : 'Open pool'} <span className="tabular-nums">{count(g)}</span>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{q.data ? `${q.data.doneLast30} done in the last 30 days` : ''}</span>
        <button type="button" onClick={() => void q.refetch()} className="inline-flex items-center gap-1"><RefreshCw size={12} className={q.isFetching ? 'animate-spin' : ''} /> Refresh</button>
      </div>
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      {q.data && jobs.length === 0 && <p className="py-10 text-center text-sm text-slate-500">Nothing here.</p>}
      {jobs.map((j) => (
        <Link key={`${j.kind}${j.id}`} to={`/field/${j.kind}/${j.id}`} className="block rounded-xl border border-slate-200 bg-white p-3 active:bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-medium">{j.title}</p>
              <p className="truncate text-sm text-slate-600 dark:text-slate-300">{j.customerName ?? 'No customer'}</p>
              <p className="truncate text-xs text-slate-500">{j.address ?? '—'}</p>
            </div>
            <div className="shrink-0 text-right">
              <Badge tone={STATUS_TONE[j.workStatus] ?? 'slate'}>{j.workStatus.toLowerCase()}</Badge>
              {j.priority === 'URGENT' || j.priority === 'HIGH' ? <p className="mt-1 text-xs font-medium text-red-600">{j.priority.toLowerCase()}</p> : null}
              {pos && j.lat !== null && <p className="mt-1 text-xs text-slate-500">{fmtDist(haversineM([pos.lat, pos.lng], [j.lat, j.lng!]))}</p>}
            </div>
          </div>
          <p className="mt-1 text-xs text-slate-400">{j.number}{j.scheduledFor ? ` · ${new Date(j.scheduledFor).toLocaleString()}` : ''}{j.files ? ` · ${j.files} photos` : ''}</p>
        </Link>
      ))}
    </Shell>
  );
}

function Photo({ f }: { f: FieldFile }) {
  const { api } = useStaff();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    void api.request<{ blob: Blob }>(f.url.replace(/^\/api/, ''), { responseType: 'blob' }).then((r) => { url = URL.createObjectURL(r.blob); setSrc(url); }).catch(() => undefined);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [api, f.url]);
  return (
    <a href={src ?? undefined} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800">
      {src ? <img src={src} alt={f.caption ?? f.kind.toLowerCase()} className={`h-24 w-full ${f.kind === 'SIGNATURE' ? 'object-contain' : 'object-cover'}`} /> : <div className="h-24 animate-pulse bg-slate-100 dark:bg-slate-800" />}
      <p className="truncate px-1.5 py-0.5 text-[11px] text-slate-500">{f.kind === 'SIGNATURE' ? 'Signature' : (f.caption ?? 'Photo')}</p>
    </a>
  );
}

function SignaturePad({ onSave, saving }: { onSave(b: Blob): void; saving: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  useEffect(() => {
    const c = ref.current!;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const ctx = c.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#0f172a';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
  }, []);
  const at = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  const clear = () => { const c = ref.current!; const ctx = c.getContext('2d')!; ctx.fillRect(0, 0, c.width, c.height); setEmpty(true); };
  return (
    <div className="space-y-2">
      <canvas
        ref={ref}
        className="h-40 w-full touch-none rounded-lg border border-slate-300 bg-white"
        onPointerDown={(e) => { drawing.current = true; const ctx = ref.current!.getContext('2d')!; const [x, y] = at(e); ctx.beginPath(); ctx.moveTo(x, y); (e.target as HTMLElement).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (!drawing.current) return; const ctx = ref.current!.getContext('2d')!; const [x, y] = at(e); ctx.lineTo(x, y); ctx.stroke(); setEmpty(false); }}
        onPointerUp={() => { drawing.current = false; }}
      />
      <div className="flex gap-2">
        <Button size="sm" disabled={empty} loading={saving} onClick={() => ref.current!.toBlob((b) => b && onSave(b), 'image/png')}>Save signature</Button>
        <Button size="sm" variant="secondary" onClick={clear}>Clear</Button>
      </div>
    </div>
  );
}

/** Camera scanning where the WebView supports BarcodeDetector; typing always works. */
function OntScanner({ kind, id }: { kind: string; id: string }) {
  const { api } = useStaff();
  const qc = useQueryClient();
  const [serial, setSerial] = useState('');
  const [scanning, setScanning] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const lookup = useMutation({ mutationFn: (s: string) => api.get<OntLookup>('/field/ont', { serial: s }) });
  const assign = useMutation({ mutationFn: () => api.post<{ done: string[] }>(`/field/${kind}/${id}/ont`, { serial }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['field-jobs'] }) });
  const canScan = typeof window !== 'undefined' && 'BarcodeDetector' in window;
  useEffect(() => {
    if (!scanning) return;
    let stream: MediaStream | null = null;
    let stop = false;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.current!.srcObject = stream;
        await video.current!.play();
        const Detector = (window as unknown as { BarcodeDetector: new (o: object) => { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        const det = new Detector({ formats: ['code_128', 'code_39', 'qr_code', 'ean_13', 'data_matrix'] });
        while (!stop) {
          const codes = await det.detect(video.current!).catch(() => []);
          const hit = codes.map((c) => c.rawValue.trim().toUpperCase()).find((v) => /^[A-Z0-9-]{8,32}$/.test(v));
          if (hit) { setSerial(hit); setScanning(false); lookup.mutate(hit); break; }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        setScanning(false);
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);
  const l = lookup.data;
  return (
    <div className="space-y-2">
      {scanning && <video ref={video} className="h-48 w-full rounded-lg bg-black object-cover" muted playsInline />}
      <div className="flex gap-2">
        <Input aria-label="ONT serial" value={serial} onChange={(e) => setSerial(e.target.value.trim().toUpperCase())} placeholder="HWTC1A2B3C4D or 48575443…" className="font-mono" />
        {canScan && <Button size="sm" variant="secondary" onClick={() => setScanning(!scanning)}><ScanLine size={16} aria-hidden /></Button>}
        <Button size="sm" variant="secondary" disabled={serial.length < 6} loading={lookup.isPending} onClick={() => lookup.mutate(serial)}>Check</Button>
      </div>
      {lookup.error && <Alert>{errorMessage(lookup.error)}</Alert>}
      {l && (
        <div className="rounded-lg border border-slate-200 bg-white p-2 text-sm dark:border-slate-800 dark:bg-slate-900">
          <p>Stock: {l.stock ? <><strong>{l.stock.item}</strong> · {l.stock.status.toLowerCase().replace('_', ' ')}</> : <span className="text-slate-500">not in stock records</span>}</p>
          <p>GenieACS: {l.device ? <><strong>{l.device.model}</strong> · {l.device.rxPowerDbm !== null ? `${l.device.rxPowerDbm.toFixed(2)} dBm` : 'no reading'}{l.device.lastInformAt ? ` · seen ${new Date(l.device.lastInformAt).toLocaleTimeString()}` : ''}</> : <span className="text-slate-500">not seen yet (power it on and wait a minute)</span>}</p>
          {(l.stock?.status === 'IN_STOCK' || l.device) && <Button size="sm" className="mt-2" loading={assign.isPending} onClick={() => assign.mutate()}>Assign to this customer</Button>}
        </div>
      )}
      {assign.error && <Alert>{errorMessage(assign.error)}</Alert>}
      {assign.data && <Alert tone="success">{assign.data.done.join('; ')}.</Alert>}
    </div>
  );
}

export function FieldJobPage() {
  const { kind = 'ticket', id = '' } = useParams();
  const { api } = useStaff();
  const qc = useQueryClient();
  const nav = useNavigate();
  const pos = usePosition();
  const jobs = useQuery({ queryKey: ['field-jobs'], queryFn: () => api.get<FieldJobs>('/field/jobs') });
  const job = jobs.data?.jobs.find((j) => j.kind === kind && j.id === id);
  const ticket = useQuery({ queryKey: ['ticket', id], queryFn: () => api.get<TicketDetail>(`/tickets/${id}`), enabled: kind === 'ticket' });
  const files = useQuery({ queryKey: ['field-files', kind, id], queryFn: () => api.get<FieldFile[]>(`/field/${kind}/${id}/files`) });
  const [remark, setRemark] = useState('');
  const [caption, setCaption] = useState('');
  const [sign, setSign] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['field-jobs'] }); void qc.invalidateQueries({ queryKey: ['ticket', id] }); };
  const step = useMutation({
    mutationFn: async (action: string) => {
      const p = await getPosition();
      if (kind === 'ticket') return api.post(`/field/tickets/${id}/${action}`, { remark: remark || undefined, ...(p ?? {}) });
      return api.post(`/field/installs/${id}/status`, { status: action, note: remark || undefined, ...(p ?? {}) });
    },
    onSuccess: (_, action) => { setRemark(''); refresh(); if (action === 'complete' || action === 'decline') nav('/field'); },
  });
  const here = useMutation({
    mutationFn: async () => {
      const p = await getPosition();
      if (!p) throw new Error('Could not get your location. Turn on GPS and allow location for this app.');
      return api.post(`/field/${kind}/${id}/location`, p);
    },
    onSuccess: refresh,
  });
  const upload = useMutation({
    mutationFn: async ({ blob, k, name }: { blob: Blob; k: 'PHOTO' | 'SIGNATURE'; name: string }) => {
      const p = await getPosition();
      const form = new FormData();
      form.set('file', blob, name);
      form.set('kind', k);
      if (caption) form.set('caption', caption);
      if (p) { form.set('lat', String(p.lat)); form.set('lng', String(p.lng)); }
      return api.upload<FieldFile>(`/field/${kind}/${id}/files`, form);
    },
    onSuccess: () => { setCaption(''); setSign(false); void qc.invalidateQueries({ queryKey: ['field-files', kind, id] }); },
  });
  if (!jobs.data) return <Shell title="Job" back="/field">{jobs.error ? <Alert>{errorMessage(jobs.error)}</Alert> : <p className="text-sm text-slate-500">Loading…</p>}</Shell>;
  if (!job) return <Shell title="Job" back="/field"><Alert>This job is no longer in your list.</Alert></Shell>;
  const w = job.workStatus;
  const actions: [string, string, 'primary' | 'secondary' | 'danger'][] =
    kind === 'ticket'
      ? w === 'OPEN' || w === 'ASSIGNED'
        ? [['accept', 'Accept job', 'primary'], ...(w === 'ASSIGNED' ? ([['decline', 'Decline', 'secondary']] as [string, string, 'secondary'][]) : [])]
        : w === 'ACCEPTED'
          ? [['start', 'Start work (I’m on site)', 'primary'], ['note', 'Add update', 'secondary']]
          : [['complete', 'Complete job', 'primary'], ['note', 'Add update', 'secondary']]
      : w === 'REQUESTED'
        ? [['SURVEYED', 'Site surveyed', 'primary'], ['SCHEDULED', 'Scheduled', 'secondary']]
        : w === 'SURVEYED'
          ? [['SCHEDULED', 'Scheduled', 'primary'], ['INSTALLED', 'Installed', 'secondary']]
          : w === 'SCHEDULED'
            ? [['INSTALLED', 'Installed', 'primary']]
            : [];
  const needsRemark = (a: string) => a === 'complete' || a === 'decline' || a === 'note';
  const description = ticket.data?.messages?.find((m) => !m.internal)?.body;
  return (
    <Shell title={`${job.number} · ${job.title}`} back="/field">
      <section className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="font-semibold">{job.customerName ?? 'No customer'}</p>
            {job.username && <p className="font-mono text-xs text-slate-500">{job.username}</p>}
            <p className="text-sm text-slate-600 dark:text-slate-300">{job.address ?? '—'}</p>
          </div>
          <Badge tone={STATUS_TONE[w] ?? 'slate'}>{w.toLowerCase()}</Badge>
        </div>
        {description && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-2 text-sm dark:bg-slate-800">{description}</p>}
        <div className="mt-3 grid grid-cols-3 gap-2">
          {job.phone ? <a href={`tel:${job.phone}`} className="flex flex-col items-center gap-1 rounded-lg bg-green-50 py-2 text-xs font-medium text-green-700 dark:bg-green-950 dark:text-green-300"><Phone size={18} />Call</a> : <span />}
          <a href={job.lat !== null ? directionsUrl(job.lat, job.lng!) : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.address ?? '')}`} target="_blank" rel="noreferrer" className="flex flex-col items-center gap-1 rounded-lg bg-indigo-50 py-2 text-xs font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
            <Navigation size={18} />{job.lat !== null ? `Navigate${pos ? ` · ${fmtDist(haversineM([pos.lat, pos.lng], [job.lat, job.lng!]))}` : ''}` : 'Find address'}
          </a>
          <button type="button" onClick={() => confirm('Save your current GPS position as this customer’s house?') && here.mutate()} className="flex flex-col items-center gap-1 rounded-lg bg-amber-50 py-2 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            <MapPin size={18} />{here.isPending ? 'Getting GPS…' : job.lat !== null ? 'Update house pin' : 'Save house pin'}
          </button>
        </div>
        {here.error && <div className="mt-2"><Alert>{errorMessage(here.error)}</Alert></div>}
        {here.isSuccess && <p className="mt-2 text-xs text-green-700">House location saved (shows on the fibre map).</p>}
      </section>

      {actions.length > 0 && (
        <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <textarea value={remark} onChange={(e) => setRemark(e.target.value)} rows={3} placeholder={kind === 'ticket' ? 'Remarks: what you found / did (needed to complete)' : 'Note (optional)'} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-950" />
          <div className="flex flex-wrap gap-2">
            {actions.map(([a, label, variant]) => (
              <Button key={a} variant={variant} loading={step.isPending && step.variables === a} disabled={needsRemark(a) && remark.trim().length < 3} onClick={() => step.mutate(a)}>
                {a === 'complete' && <CheckCircle2 size={16} aria-hidden />} {label}
              </Button>
            ))}
          </div>
          <p className="text-xs text-slate-500">Each step records your GPS position.</p>
          {step.error && <Alert>{errorMessage(step.error)}</Alert>}
        </section>
      )}

      {kind === 'ticket' && ticket.data?.category === 'RECOVERY' && <FieldEquipment ticketId={id} />}

      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <p className="font-medium">Photos and signature</p>
        <div className="grid grid-cols-3 gap-2">{files.data?.map((f) => <Photo key={f.id} f={f} />)}</div>
        <Input aria-label="Photo caption" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Caption (e.g. ONT installed, FDB port 5)" />
        <div className="flex flex-wrap gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white">
            <Camera size={16} aria-hidden /> {upload.isPending ? 'Uploading…' : 'Take photo'}
            <input type="file" accept="image/*" capture="environment" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload.mutate({ blob: await shrink(f), k: 'PHOTO', name: 'photo.jpg' }); }} />
          </label>
          <Button variant="secondary" onClick={() => setSign(!sign)}><PenLine size={16} aria-hidden /> Customer signature</Button>
        </div>
        {sign && <SignaturePad saving={upload.isPending} onSave={(b) => upload.mutate({ blob: b, k: 'SIGNATURE', name: 'signature.png' })} />}
        {upload.error && <Alert>{errorMessage(upload.error)}</Alert>}
      </section>

      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <p className="font-medium">ONT</p>
        <p className="text-xs text-slate-500">Scan or type the serial on the ONT label. It is taken out of stock and linked to this customer.</p>
        <OntScanner kind={kind} id={id} />
      </section>
    </Shell>
  );
}
