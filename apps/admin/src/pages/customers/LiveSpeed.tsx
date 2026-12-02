import type { LiveRate } from '@isp/shared';
import { Alert, Button, errorMessage } from '@isp/ui';
import { Activity, Pause } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { LiveChart } from '../../components/LiveChart';
import { useStaff } from '../../components/ui';

const POINTS = 60;
const EVERY_MS = 3000;
/** Stop after 5 minutes so an open tab doesn't keep asking the router. */
const MAX_MS = 5 * 60_000;

export function LiveSpeed({ customerId, online }: { customerId: string; online: boolean }) {
  const { api } = useStaff();
  const [running, setRunning] = useState(false);
  const [pts, setPts] = useState<LiveRate[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const started = useRef(0);
  useEffect(() => {
    if (!running) return;
    started.current = Date.now();
    let stop = false;
    const tick = async () => {
      if (stop) return;
      if (Date.now() - started.current > MAX_MS) return setRunning(false);
      try {
        const r = await api.get<LiveRate>(`/traffic/customer/${customerId}`);
        setErr(null);
        setPts((p) => [...p, r].slice(-POINTS));
      } catch (e) {
        setErr(errorMessage(e));
        setRunning(false);
        return;
      }
      setTimeout(tick, EVERY_MS);
    };
    void tick();
    return () => { stop = true; };
  }, [running, api, customerId]);
  const last = pts.at(-1);
  return (
    <div className="mb-6 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Live speed</p>
          <p className="text-xs text-slate-500">{last ? `${last.router} · ${last.interface}` : 'Read from the router every 3 seconds while running (stops after 5 minutes).'}</p>
        </div>
        <Button size="sm" variant={running ? 'secondary' : 'primary'} disabled={!online && !running} onClick={() => { if (!running) setPts([]); setRunning(!running); }}>
          {running ? <><Pause size={14} aria-hidden /> Stop</> : <><Activity size={14} aria-hidden /> {online ? 'Start' : 'Offline'}</>}
        </Button>
      </div>
      {err && <Alert>{err}</Alert>}
      {pts.length > 0 && (
        <LiveChart
          times={pts.map((p) => p.at)}
          series={[
            { name: 'Download', color: '#4f46e5', values: pts.map((p) => p.downloadBps) },
            { name: 'Upload', color: '#0d9488', values: pts.map((p) => p.uploadBps) },
          ]}
        />
      )}
    </div>
  );
}
