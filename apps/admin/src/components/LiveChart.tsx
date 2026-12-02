import { formatBps } from '@isp/shared';
import { useMemo, useState } from 'react';

export interface Series {
  name: string;
  color: string;
  values: number[];
}

/** Rolling line chart (bits per second). Thin lines, recessive grid, hover readout; legend with live values. */
export function LiveChart({ series, times, height = 160 }: { series: Series[]; times: string[]; height?: number }) {
  const W = 640;
  const H = height;
  const pad = { l: 56, r: 8, t: 8, b: 20 };
  const [hover, setHover] = useState<number | null>(null);
  const n = times.length;
  const max = useMemo(() => {
    const m = Math.max(1, ...series.flatMap((s) => s.values));
    const step = [1e3, 1e4, 1e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7, 1e8, 2e8, 5e8, 1e9, 2e9, 5e9, 1e10].find((x) => x * 4 >= m) ?? m / 4;
    return step * 4;
  }, [series]);
  const x = (i: number) => pad.l + (n <= 1 ? 0 : (i / (n - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const hi = hover ?? n - 1;
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-4 text-sm">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-2">
            <span className="inline-block h-0.5 w-4 rounded" style={{ background: s.color }} aria-hidden />
            <span className="text-slate-600 dark:text-slate-300">{s.name}</span>
            <span className="font-semibold tabular-nums">{n ? formatBps(s.values[hi] ?? 0) : '—'}</span>
          </span>
        ))}
        {hover !== null && times[hover] && <span className="text-xs text-slate-500">at {new Date(times[hover]).toLocaleTimeString()}</span>}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none select-none"
        role="img"
        aria-label={series.map((s) => `${s.name} ${formatBps(s.values[n - 1] ?? 0)}`).join(', ')}
        onPointerMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          if (n < 2 || px < pad.l) return setHover(null);
          setHover(Math.max(0, Math.min(n - 1, Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (n - 1)))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="stroke-slate-200 dark:stroke-slate-800" strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" className="fill-slate-400 text-[10px]">{formatBps(t)}</text>
          </g>
        ))}
        {series.map((s) => (
          <polyline key={s.name} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
        ))}
        {n > 0 && (
          <>
            <line x1={x(hi)} x2={x(hi)} y1={pad.t} y2={H - pad.b} className="stroke-slate-300 dark:stroke-slate-600" strokeWidth={1} strokeDasharray={hover === null ? '2 3' : undefined} />
            {series.map((s) => <circle key={s.name} cx={x(hi)} cy={y(s.values[hi] ?? 0)} r={4} fill={s.color} className="stroke-white dark:stroke-slate-900" strokeWidth={2} />)}
          </>
        )}
        {n > 1 && <text x={pad.l} y={H - 4} className="fill-slate-400 text-[10px]">{new Date(times[0]).toLocaleTimeString()}</text>}
        {n > 1 && <text x={W - pad.r} y={H - 4} textAnchor="end" className="fill-slate-400 text-[10px]">now</text>}
      </svg>
    </div>
  );
}
