import { DEFAULT_OPTICAL_THRESHOLDS, type OpticalPoint, type OpticalThresholds } from '@isp/shared';

/** Rx power over time, drawn over the good / maintenance / weak bands. */
export function OpticalChart({ points, thresholds = DEFAULT_OPTICAL_THRESHOLDS, height = 140 }: { points: OpticalPoint[]; thresholds?: OpticalThresholds; height?: number }) {
  if (points.length === 0) return <p className="text-sm text-slate-500 dark:text-slate-400">No readings yet.</p>;
  const W = 600;
  const H = height;
  const lo = Math.min(thresholds.weakBelow - 3, ...points.map((p) => p.rxDbm)) - 0.5;
  const hi = Math.max(thresholds.overloadAbove, ...points.map((p) => p.rxDbm)) + 0.5;
  const y = (dbm: number) => ((hi - dbm) / (hi - lo)) * H;
  const t0 = new Date(points[0].at).getTime();
  const t1 = Math.max(new Date(points[points.length - 1].at).getTime(), t0 + 1);
  const x = (iso: string) => ((new Date(iso).getTime() - t0) / (t1 - t0)) * W;
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${points.length === 1 ? W / 2 : x(p.at).toFixed(1)},${y(p.rxDbm).toFixed(1)}`).join(' ');
  const band = (from: number, to: number, cls: string) => <rect x={0} width={W} y={y(from)} height={Math.max(0, y(to) - y(from))} className={cls} />;
  const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full" style={{ height }} role="img" aria-label="Fiber signal history">
        {band(hi, thresholds.overloadAbove, 'fill-amber-100 dark:fill-amber-950/40')}
        {band(thresholds.overloadAbove, thresholds.goodMin, 'fill-green-50 dark:fill-green-950/30')}
        {band(thresholds.goodMin, thresholds.weakBelow, 'fill-amber-50 dark:fill-amber-950/30')}
        {band(thresholds.weakBelow, lo, 'fill-red-50 dark:fill-red-950/30')}
        <path d={path} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" className="stroke-indigo-600 dark:stroke-indigo-400" />
        {points.map((p) => (
          <circle key={p.at} cx={points.length === 1 ? W / 2 : x(p.at)} cy={y(p.rxDbm)} r={3} className="fill-indigo-600 dark:fill-indigo-400">
            <title>{`${new Date(p.at).toLocaleString()}: ${p.rxDbm.toFixed(2)} dBm`}</title>
          </circle>
        ))}
      </svg>
      <div className="mt-1 flex justify-between text-xs text-slate-500">
        <span>{date(points[0].at)}</span>
        <span>
          Good above {thresholds.goodMin} dBm · weak below {thresholds.weakBelow} dBm
        </span>
        <span>{date(points[points.length - 1].at)}</span>
      </div>
    </div>
  );
}
