import { formatBytes, formatDuration, humanSpeed, type CustomerProfile, type CustomerStatus, type OpticalPoint, type OpticalThresholds, type PortalSummary } from '@isp/shared';
import { AnnouncementBanners } from './MessagesPage';
import { Alert, Button, Card, errorMessage, OpticalChart, OpticalReading, useAuth } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { usePortalDevice } from './WifiPage';

const STATUS_STYLE: Record<CustomerStatus, { label: string; className: string }> = {
  ACTIVE: { label: 'Active', className: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300' },
  SUSPENDED: { label: 'Suspended', className: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' },
  EXPIRED: { label: 'Expired', className: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300' },
  TERMINATED: { label: 'Closed', className: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
};

function daysLeft(iso: string): number {
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

export function HomePage() {
  const { api, user } = useAuth<CustomerProfile>();
  const thresholds = useQuery({
    queryKey: ['optical-thresholds'],
    queryFn: () => api.get<OpticalThresholds>('/settings/optical-thresholds'),
  });
  const summary = useQuery({ queryKey: ['portal-summary'], queryFn: () => api.get<PortalSummary>('/portal/summary'), refetchInterval: 60_000 });
  const s = summary.data;
  const device = usePortalDevice();
  const history = useQuery({ queryKey: ['portal-device-history'], queryFn: () => api.get<OpticalPoint[]>('/portal/device/history', { days: 30 }), enabled: Boolean(device.data?.linked) });
  const status = STATUS_STYLE[s?.status ?? user?.status ?? 'ACTIVE'];
  const capBytes = s?.plan?.dataLimitMb ? s.plan.dataLimitMb * 1_000_000 : null;
  const capPct = capBytes && s ? Math.min(100, Math.round((s.cycleUsageBytes / capBytes) * 100)) : null;
  const left = s?.expiresAt ? daysLeft(s.expiresAt) : null;

  return (
    <>
      <div>
        <p className="text-sm text-slate-500 dark:text-slate-400">Hello,</p>
        <h1 className="text-2xl font-semibold">{user?.fullName}</h1>
      </div>

      {summary.isError && <Alert>Couldn't load your account. Check your connection and reopen the app.</Alert>}
      {s && s.status === 'EXPIRED' && <Alert>Your plan has expired. Ask us to renew it and we'll get you back online.</Alert>}
      <AnnouncementBanners />
      {s && (s.status === 'EXPIRED' || (s.status === 'ACTIVE' && left !== null && left <= 7)) && <AskToRenew />}
      {s && s.status === 'SUSPENDED' && <Alert>Your connection is suspended. Contact support for help.</Alert>}

      <Card title="Connection">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="flex items-center gap-2 text-sm">
              <span className={`h-2 w-2 rounded-full ${s?.online ? 'bg-green-500' : 'bg-slate-300 dark:bg-slate-600'}`} />
              {s?.online ? 'Online' : 'Offline'}
            </p>
            {s?.online && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                IP {s.online.ip ?? '—'} · connected {formatDuration(s.online.uptimeSec)}
              </p>
            )}
            <p className="font-mono text-xs text-slate-500">{user?.pppoeUsername}</p>
          </div>
          <span className={`rounded-full px-3 py-1 text-xs font-medium ${status.className}`}>{status.label}</span>
        </div>
      </Card>

      <Card title="Your plan">
        {s?.plan ? (
          <div className="space-y-3">
            <div>
              <p className="text-lg font-semibold">{s.plan.name}</p>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {humanSpeed(s.plan.downloadKbps)} down · {humanSpeed(s.plan.uploadKbps)} up
              </p>
            </div>
            {s.expiresAt && (
              <p className="text-sm">
                {left !== null && left > 0 ? (
                  <>
                    Renews by <strong>{new Date(s.expiresAt).toLocaleDateString()}</strong>{' '}
                    <span className={left <= 3 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500'}>({left} {left === 1 ? 'day' : 'days'} left)</span>
                  </>
                ) : (
                  <>Expired on {new Date(s.expiresAt).toLocaleDateString()}</>
                )}
              </p>
            )}
            <div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Used this cycle: <strong className="text-slate-900 dark:text-slate-100">{formatBytes(s.cycleUsageBytes)}</strong>
                {capBytes && ` of ${formatBytes(capBytes)}`}
              </p>
              {capPct !== null && (
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className={`h-full ${capPct >= 100 ? 'bg-red-500' : capPct > 80 ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${capPct}%` }} />
                </div>
              )}
              {s.fupActive && (
                <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">You've used your data allowance, so your speed is reduced until your next cycle.</p>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-400">{summary.isLoading ? 'Loading…' : 'No plan on your account yet.'}</p>
        )}
      </Card>

      <Card title="Fiber signal (Rx power)">
        <OpticalReading rx={device.data?.rxPowerDbm ?? null} thresholds={thresholds.data} />
        {device.data?.linked ? (
          <>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              {device.data.opticalAt ? `Measured ${new Date(device.data.opticalAt).toLocaleString()}` : 'Waiting for the first reading from your router'}
            </p>
            {(history.data?.length ?? 0) > 1 && <div className="mt-4"><OpticalChart points={history.data!} thresholds={thresholds.data} height={110} /></div>}
          </>
        ) : (
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Your router isn't linked to this account yet.</p>
        )}
      </Card>
    </>
  );
}

type RenewalRequest = { id: string; status: 'OPEN' | 'SCHEDULED' | 'RENEWED' | 'CLOSED'; scheduledFor: string | null; createdAt: string } | null;

/** "Ask to renew": tells the ISP's staff to call back and renew the line (no payment in the app). */
function AskToRenew() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  const latest = useQuery({ queryKey: ['portal-renewal-request'], queryFn: () => api.get<RenewalRequest>('/portal/renewal-request') });
  const ask = useMutation({
    mutationFn: () => api.post('/portal/renewal-request', { note: note.trim() || null }),
    onSuccess: () => { setOpen(false); void qc.invalidateQueries({ queryKey: ['portal-renewal-request'] }); },
  });
  const r = latest.data;
  const pending = r && (r.status === 'OPEN' || r.status === 'SCHEDULED');
  return (
    <Card title="Renew your plan">
      {pending ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          We got your request on {new Date(r.createdAt).toLocaleDateString()}.{' '}
          {r.status === 'SCHEDULED' && r.scheduledFor ? `We'll contact you on ${new Date(r.scheduledFor).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}.` : 'Our team will contact you soon.'}
        </p>
      ) : open ? (
        <form onSubmit={(e) => { e.preventDefault(); ask.mutate(); }} className="space-y-3">
          {ask.error && <Alert>{errorMessage(ask.error)}</Alert>}
          <textarea aria-label="Message (optional)" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything we should know? e.g. best time to call" className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
          <div className="flex gap-2"><Button type="submit" loading={ask.isPending}>Send request</Button><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button></div>
        </form>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-slate-600 dark:text-slate-400">Tap below and our team will contact you to renew your plan.</p>
          <Button onClick={() => setOpen(true)}>Ask to renew</Button>
        </div>
      )}
    </Card>
  );
}
