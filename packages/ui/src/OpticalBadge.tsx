import { getOpticalStatus, OPTICAL_STATUS_META, type OpticalThresholds } from '@isp/shared';

const TONE_CLASSES = {
  success: 'bg-green-100 text-green-800 ring-green-600/20 dark:bg-green-950 dark:text-green-300 dark:ring-green-400/30',
  warning: 'bg-amber-100 text-amber-800 ring-amber-600/20 dark:bg-amber-950 dark:text-amber-300 dark:ring-amber-400/30',
  danger: 'bg-red-100 text-red-800 ring-red-600/20 dark:bg-red-950 dark:text-red-300 dark:ring-red-400/30',
  neutral: 'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-400/30',
} as const;

const DOT = {
  success: 'bg-green-500',
  warning: 'bg-amber-500',
  danger: 'bg-red-500',
  neutral: 'bg-slate-400',
} as const;

export function OpticalBadge({ rx, thresholds }: { rx: number | null | undefined; thresholds?: OpticalThresholds }) {
  const status = getOpticalStatus(rx, thresholds);
  const meta = OPTICAL_STATUS_META[status];
  return (
    <span
      title={meta.description}
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE_CLASSES[meta.tone]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${DOT[meta.tone]}`} aria-hidden />
      {meta.label}
    </span>
  );
}

/** Large reading with badge, for the customer portal and device pages. */
export function OpticalReading({ rx, thresholds }: { rx: number | null | undefined; thresholds?: OpticalThresholds }) {
  const status = getOpticalStatus(rx, thresholds);
  return (
    <div className="space-y-2">
      <div className="flex items-baseline gap-1.5">
        <span className="text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
          {rx === null || rx === undefined || !Number.isFinite(rx) ? '—' : rx.toFixed(2)}
        </span>
        <span className="text-sm text-slate-500 dark:text-slate-400">dBm</span>
      </div>
      <OpticalBadge rx={rx} thresholds={thresholds} />
      <p className="text-sm text-slate-600 dark:text-slate-400">{OPTICAL_STATUS_META[status].description}</p>
    </div>
  );
}
