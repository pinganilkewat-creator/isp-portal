import { monthOf, monthRange, nepalToday, shiftMonth, type CalendarKind, type CustomerStatus, type Permission, type SessionActionResult, type StaffProfile } from '@isp/shared';
import { Alert, Button, useAuth } from '@isp/ui';
import { Check, Copy } from 'lucide-react';
import { useState, type ReactNode, type ThHTMLAttributes, type TdHTMLAttributes } from 'react';

/** Signed-in staff member, API client and a permission check. */
export function useStaff() {
  const { api, user } = useAuth<StaffProfile>();
  return { api, user, can: (p: Permission) => userCan(user, p) };
}

/** Permissions come from the server (custom role or built-in role). */
export function userCan(user: StaffProfile | null | undefined, p: Permission): boolean {
  return Boolean(user?.permissions?.includes(p));
}

export const npr = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : `NPR\u00a0${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Saves rows as a CSV file (quotes every cell; first row is the header). */
export function downloadCsv(filename: string, rows: (string | number | null | undefined)[][]) {
  const text = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  URL.revokeObjectURL(url);
}

/** A headline number. Clickable tiles act as filters. */
export function StatTile({ label, value, hint, tone, active, onClick }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'warn' | 'bad'; active?: boolean; onClick?: () => void }) {
  const toneCls = tone === 'good' ? 'text-green-700 dark:text-green-400' : tone === 'warn' ? 'text-amber-600 dark:text-amber-400' : tone === 'bad' ? 'text-red-600 dark:text-red-400' : '';
  const cls = `rounded-xl border bg-white p-4 text-left dark:bg-slate-900 ${active ? 'border-indigo-400 ring-1 ring-indigo-300 dark:border-indigo-500' : 'border-slate-200 dark:border-slate-800'} ${onClick ? 'hover:border-slate-300 dark:hover:border-slate-700' : ''}`;
  const body = (
    <>
      <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${toneCls}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
    </>
  );
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} aria-pressed={active}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** Row of pill buttons used as a single-choice filter. */
export function Pills<T extends string | number>({ value, options, onChange }: { value: T; options: [NoInfer<T>, string][]; onChange(v: NoInfer<T>): void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map(([k, label]) => (
        <button
          key={String(k)}
          type="button"
          onClick={() => onChange(k)}
          className={`rounded-full px-3 py-1 text-sm ${value === k ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const CAL_KEY = 'isp.calendar';
/** Month picker with a Nepali (BS) / English (AD) toggle. BS is the default; the choice is remembered. */
export function useMonth() {
  const [kind, setKindState] = useState<CalendarKind>(() => (localStorage.getItem(CAL_KEY) === 'AD' ? 'AD' : 'BS'));
  const [month, setMonth] = useState<string>(() => monthOf(kind, nepalToday()));
  const setKind = (k: CalendarKind) => {
    localStorage.setItem(CAL_KEY, k);
    setKindState(k);
    // Keep roughly the same time: switch to the month containing the start of the current one.
    setMonth(monthOf(k, monthRange(month).from));
  };
  return { kind, month, setKind, setMonth };
}

export function MonthPicker({ m }: { m: ReturnType<typeof useMonth> }) {
  const r = monthRange(m.month);
  const current = monthOf(m.kind, nepalToday());
  const today = nepalToday();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="inline-flex rounded-lg ring-1 ring-slate-200 dark:ring-slate-700">
        {(['BS', 'AD'] as const).map((k) => (
          <button key={k} type="button" onClick={() => m.setKind(k)} className={`px-3 py-1 text-sm first:rounded-l-lg last:rounded-r-lg ${m.kind === k ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}>
            {k === 'BS' ? 'Nepali (BS)' : 'English (AD)'}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" aria-label="Previous month" onClick={() => m.setMonth(shiftMonth(m.month, -1))}>‹</Button>
        <span className="min-w-32 text-center font-medium">{r.label}</span>
        <Button size="sm" variant="ghost" aria-label="Next month" disabled={m.month === current} onClick={() => m.setMonth(shiftMonth(m.month, 1))}>›</Button>
      </div>
      <span className="text-xs text-slate-500">{r.from} to {r.to}{r.to >= today && r.from <= today ? ' (so far)' : ''}</span>
    </div>
  );
}

export function Table({ children }: { children: ReactNode }) {
  return (
    <div className="-m-5 overflow-x-auto">
      <table className="w-full text-left text-sm">{children}</table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return (
    <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
      <tr>{children}</tr>
    </thead>
  );
}

export function Th({ className = '', ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return <th {...rest} className={`whitespace-nowrap px-5 py-3 font-medium ${className}`} />;
}

export function TBody({ children }: { children: ReactNode }) {
  return <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{children}</tbody>;
}

export function Td({ className = '', ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td {...rest} className={`px-5 py-3 align-top ${className}`} />;
}

export function EmptyRow({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={cols} className="px-5 py-10 text-center text-slate-500">
        {children}
      </td>
    </tr>
  );
}

const TONES = {
  green: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  red: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  slate: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  indigo: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300',
} as const;

export function Badge({ tone = 'slate', children }: { tone?: keyof typeof TONES; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}>{children}</span>;
}

const STATUS: Record<CustomerStatus, [keyof typeof TONES, string]> = {
  ACTIVE: ['green', 'Active'],
  SUSPENDED: ['amber', 'Suspended'],
  EXPIRED: ['red', 'Expired'],
  TERMINATED: ['slate', 'Closed'],
};

export function StatusBadge({ status }: { status: CustomerStatus }) {
  const [tone, label] = STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function OnlineDot({ online }: { online: boolean }) {
  return (
    <span
      title={online ? 'Online' : 'Offline'}
      className={`inline-block h-2 w-2 rounded-full ${online ? 'bg-green-500' : 'bg-slate-300 dark:bg-slate-600'}`}
    />
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage(p: number): void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="mt-8 flex items-center justify-between text-sm">
      <span className="text-slate-500">
        {total.toLocaleString()} total · page {page} of {pages}
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

/** Shows what happened to each live session after a disconnect or speed change. */
export function ActionResults({ results }: { results: SessionActionResult[] | undefined }) {
  if (!results) return null;
  if (!results.length) return <Alert tone="info">The customer isn't online, so there was nothing to change live.</Alert>;
  return (
    <div className="space-y-2">
      {results.map((r) => (
        <Alert key={r.sessionId} tone={r.ok ? 'success' : 'danger'}>
          {r.nasIp}: {r.message}
        </Alert>
      ))}
    </div>
  );
}

export function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 pr-12 text-xs leading-relaxed text-slate-100">{text}</pre>
      <button
        type="button"
        aria-label="Copy"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="absolute right-2 top-2 rounded-md p-1.5 text-slate-300 hover:bg-slate-700"
      >
        {copied ? <Check size={16} /> : <Copy size={16} />}
      </button>
    </div>
  );
}

export function KeyValue({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt className="text-slate-500 dark:text-slate-400">{k}</dt>
          <dd className="mt-0.5 font-medium">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Checkbox({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange(v: boolean): void }) {
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-sm">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 rounded border-slate-300 accent-indigo-600" />
      {label}
    </label>
  );
}

/** Mbps text field value -> kbps integer, or null for blank. */
export function mbpsToKbps(v: string): number | null {
  if (v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 1000) : NaN;
}

export function kbpsToMbps(v: number | null | undefined): string {
  return v === null || v === undefined ? '' : String(v / 1000);
}

/** <input type="date"> value -> ISO string at the end of that local day. */
export function endOfDayIso(date: string): string | null {
  return date ? new Date(`${date}T23:59:59`).toISOString() : null;
}

export function toDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDate(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
}
