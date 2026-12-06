import { IMPORT_COLUMNS, IMPORT_FIELDS, type BranchDto, type ImportCommitResult, type ImportPreview, type ImportRowResult, type PlanDto, type ResellerDto } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, Select } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge, Checkbox, StatTile, useStaff } from '../../components/ui';

const ACTION_TONE = { create: 'green', update: 'indigo', skip: 'slate', error: 'red' } as const;
const ACTION_LABEL = { create: 'Will add', update: 'Will update', skip: 'Skipped (exists)', error: 'Problem' } as const;

function RowsTable({ rows }: { rows: ImportRowResult[] }) {
  if (!rows.length) return <p className="py-4 text-center text-sm text-slate-500">Nothing to show.</p>;
  return (
    <div className="max-h-[32rem] overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
      <table className="w-full text-left text-sm">
        <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500 dark:bg-slate-900">
          <tr><th className="px-3 py-2 font-medium">Line</th><th className="px-3 py-2 font-medium">Username</th><th className="px-3 py-2 font-medium">Name</th><th className="px-3 py-2 font-medium">Package</th><th className="px-3 py-2 font-medium">Ends</th><th className="px-3 py-2 font-medium">Result</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.slice(0, 1000).map((r) => (
            <tr key={r.line} className={r.action === 'error' ? 'bg-red-50/60 dark:bg-red-950/20' : ''}>
              <td className="px-3 py-2 font-mono text-xs">{r.line}</td>
              <td className="px-3 py-2 font-mono text-xs">
                {r.originalUsername ? <><span className="text-slate-400 line-through">{r.originalUsername}</span> {r.pppoeUsername}</> : r.pppoeUsername || '—'}
                {r.existingCustomer && <p className="mt-1 font-sans"><Badge tone="amber">Same username here</Badge></p>}
              </td>
              <td className="px-3 py-2">{r.fullName || '—'}</td>
              <td className="px-3 py-2 text-xs">{r.planName ?? <span className="text-slate-500">{r.packageName || '—'}</span>}</td>
              <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{r.expiresAt ?? 'package length'}</td>
              <td className="px-3 py-2 text-xs">
                <Badge tone={ACTION_TONE[r.action]}>{ACTION_LABEL[r.action]}</Badge>
                {r.errors.map((e, i) => <p key={i} className="mt-1 text-red-700 dark:text-red-300">{e}</p>)}
                {r.warnings.map((w, i) => <p key={`w${i}`} className="mt-1 text-amber-700 dark:text-amber-300">{w}</p>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 1000 && <p className="p-2 text-xs text-slate-500">Showing the first 1,000 of {rows.length}.</p>}
    </div>
  );
}

export function ImportPage() {
  const { api, can, user } = useStaff();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [existing, setExisting] = useState<'skip' | 'update' | 'rename'>('skip');
  const [prefix, setPrefix] = useState('');
  const [prefixAll, setPrefixAll] = useState(false);
  const [packageMap, setPackageMap] = useState<Record<string, string>>({});
  const [defaults, setDefaults] = useState({ branchId: '', resellerId: '' });
  const [show, setShow] = useState<'all' | 'error' | 'warn'>('all');
  const [result, setResult] = useState<ImportCommitResult | null>(null);
  const [dlError, setDlError] = useState<unknown>(null);

  const plans = useQuery({ queryKey: ['plans', 'all'], queryFn: () => api.get<PlanDto[]>('/plans', { all: 1 }) });
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<BranchDto[]>('/branches'), enabled: !user?.branchId });
  const resellers = useQuery({ queryKey: ['resellers'], queryFn: () => api.get<ResellerDto[]>('/resellers'), enabled: can('billing.admin') });

  const form = () => {
    const fd = new FormData();
    fd.append('file', file!);
    fd.append('existing', existing);
    if (prefix.trim()) fd.append('prefix', prefix.trim());
    fd.append('prefixWhen', prefixAll ? 'all' : 'clash');
    fd.append('packageMap', JSON.stringify(packageMap));
    if (defaults.branchId) fd.append('defaultBranchId', defaults.branchId);
    if (defaults.resellerId) fd.append('defaultResellerId', defaults.resellerId);
    return fd;
  };
  const preview = useMutation({ mutationFn: () => api.upload<ImportPreview>('/customers/import/preview', form()) });
  const commit = useMutation({
    mutationFn: () => api.upload<ImportCommitResult>('/customers/import/commit', form()),
    onSuccess: (r) => { setResult(r); for (const k of ['customers', 'customer-counts']) void qc.invalidateQueries({ queryKey: [k] }); },
  });
  const p = preview.data;
  const rerun = () => { setResult(null); preview.mutate(); };
  const pick = (f: File | undefined) => { if (!f) return; setFile(f); setResult(null); setPackageMap({}); preview.reset(); };
  const template = async (format: 'xlsx' | 'csv') => { setDlError(null); try { await api.download('/customers/import/template', { format }); } catch (e) { setDlError(e); } };
  const rows = p ? p.rows.filter((r) => (show === 'error' ? r.action === 'error' : show === 'warn' ? r.warnings.length > 0 : true)) : [];
  const toImport = p ? p.totals.create + p.totals.update : 0;

  return (
    <>
      <Link to="/customers" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"><ArrowLeft size={14} /> Customers</Link>
      <PageHeader title="Import PPPoE users" description="Move customers in from another billing portal, a MikroTik router or a spreadsheet. Nothing is saved until you press Import." />

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Card title="1. Choose the file">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files[0]); }}
              className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 px-4 py-8 text-center dark:border-slate-700"
            >
              <FileSpreadsheet size={28} className="text-slate-400" aria-hidden />
              {file ? <p className="font-medium">{file.name} <span className="text-sm font-normal text-slate-500">({Math.ceil(file.size / 1024)} KB)</span></p> : <p className="text-sm text-slate-600 dark:text-slate-400">Drop a file here, or</p>}
              <Button variant="secondary" onClick={() => input.current?.click()}><Upload size={15} aria-hidden /> {file ? 'Choose another file' : 'Choose file'}</Button>
              <input ref={input} type="file" accept=".xlsx,.csv,.txt,.rsc" className="sr-only" aria-label="Customer file" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
              <p className="text-xs text-slate-500">Excel (.xlsx), CSV, or a MikroTik export (<code>/ppp secret export</code>, .rsc / .txt) · up to 5,000 rows, 5 MB</p>
            </div>
          </Card>

          <Card title="2. Options">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field
                label="Username already here"
                htmlFor="im-ex"
                hint={existing === 'update' ? 'Overwrites name, phone, package, end date and password from the file. Only when it is the same person.' : existing === 'rename' ? 'Imports them as a new customer with the prefix added, e.g. a_ram123' : 'Those rows are left alone'}
              >
                <Select id="im-ex" value={existing} onChange={(e) => setExisting(e.target.value as 'skip' | 'update' | 'rename')}>
                  <option value="skip">Skip it</option>
                  <option value="rename">Import with a prefix (different person)</option>
                  <option value="update">Update it from the file (same person)</option>
                </Select>
              </Field>
              <Field label="Username prefix" htmlFor="im-px" hint={prefixAll ? 'Added to every username in the file' : existing === 'rename' ? 'Added only where the username already exists here' : 'Optional, e.g. a_ for customers from another portal'}>
                <Input id="im-px" value={prefix} maxLength={12} onChange={(e) => setPrefix(e.target.value.trim())} placeholder="a_" />
              </Field>
              <div className="flex items-end pb-2">
                <Checkbox id="im-pxall" label="Add the prefix to every username" checked={prefixAll} onChange={setPrefixAll} />
              </div>
              {!user?.branchId && (
                <Field label="Branch for rows without one" htmlFor="im-br"><Select id="im-br" value={defaults.branchId} onChange={(e) => setDefaults({ ...defaults, branchId: e.target.value })}><option value="">None</option>{branches.data?.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
              )}
              {can('billing.admin') && (
                <Field label="Reseller for rows without one" htmlFor="im-rs"><Select id="im-rs" value={defaults.resellerId} onChange={(e) => setDefaults({ ...defaults, resellerId: e.target.value })}><option value="">Sold by the ISP</option>{resellers.data?.filter((r) => r.isActive).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
              )}
            </div>
            <div className="mt-4"><Button disabled={!file} loading={preview.isPending} onClick={rerun}>Check the file</Button></div>
            {preview.error && <div className="mt-3"><Alert>{errorMessage(preview.error)}</Alert></div>}
          </Card>

          {p && !result && (
            <Card title="3. Preview">
              <div className="mb-4 grid gap-3 sm:grid-cols-4">
                <StatTile label="Rows" value={p.totals.rows} hint={p.format === 'mikrotik' ? 'MikroTik export' : p.format.toUpperCase()} />
                <StatTile label="Will add" value={p.totals.create} tone={p.totals.create ? 'good' : undefined} />
                <StatTile label="Will update / skip" value={`${p.totals.update} / ${p.totals.skip}`} />
                <StatTile label="Problems" value={p.totals.error} tone={p.totals.error ? 'bad' : undefined} hint={p.totals.error ? 'These rows are not imported' : 'None'} />
              </div>
              {p.clashes > 0 && (
                <div className="mb-4">
                  <Alert>
                    {p.clashes} username{p.clashes === 1 ? '' : 's'} in this file already belong{p.clashes === 1 ? 's' : ''} to a customer here (marked "Same username here" below).
                    {existing === 'update' ? ' They will be OVERWRITTEN from the file. Only do this if they are the same people.' : existing === 'rename' ? ' They will be added as new customers with the prefix.' : ' They will be skipped.'} Admins get an alert listing them when you import.
                  </Alert>
                </div>
              )}
              {p.missingRequired.length > 0 && <div className="mb-4"><Alert>The file has no {p.missingRequired.map((f) => `"${IMPORT_COLUMNS[f].header}"`).join(', ')} column. Rename the heading in your file (see the template) and choose it again.</Alert></div>}
              <div className="mb-4 text-sm">
                <p className="mb-1 font-medium">Columns read</p>
                <div className="flex flex-wrap gap-1.5">
                  {IMPORT_FIELDS.filter((f) => p.columns[f]).map((f) => <span key={f} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs dark:bg-slate-800">{IMPORT_COLUMNS[f].header} ← <strong>{p.columns[f]}</strong></span>)}
                  {p.ignoredColumns.map((h) => <span key={h} className="rounded-full px-2 py-0.5 text-xs text-slate-400 line-through ring-1 ring-slate-200 dark:ring-slate-700">{h}</span>)}
                </div>
              </div>

              {p.unknownPackages.length > 0 && (
                <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
                  <p className="mb-2 text-sm font-medium text-amber-900 dark:text-amber-200">Match these package names from the file to your price plans</p>
                  <div className="space-y-2">
                    {p.unknownPackages.map((u) => (
                      <div key={u.name} className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="min-w-56 font-medium">“{u.name}” <span className="font-normal text-slate-500">({u.rows} row{u.rows === 1 ? '' : 's'})</span></span>
                        <span aria-hidden>→</span>
                        <Select aria-label={`Plan for ${u.name}`} value={packageMap[u.name.toLowerCase()] ?? ''} onChange={(e) => setPackageMap({ ...packageMap, [u.name.toLowerCase()]: e.target.value })} className="w-64">
                          <option value="">Choose a plan…</option>
                          {plans.data?.filter((x) => x.isActive).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </Select>
                      </div>
                    ))}
                  </div>
                  <Button size="sm" className="mt-3" loading={preview.isPending} onClick={rerun}>Check again with these matches</Button>
                </div>
              )}

              <div className="mb-3 flex gap-1 text-xs">
                {([['all', `All (${p.rows.length})`], ['error', `Problems (${p.totals.error})`], ['warn', `Notes (${p.rows.filter((r) => r.warnings.length).length})`]] as const).map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setShow(k)} className={`rounded-full px-3 py-1 ${show === k ? 'bg-indigo-600 text-white' : 'ring-1 ring-slate-200 dark:ring-slate-700'}`}>{l}</button>
                ))}
              </div>
              <RowsTable rows={rows} />

              {commit.error && <div className="mt-3"><Alert>{errorMessage(commit.error)}</Alert></div>}
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button disabled={!toImport || p.missingRequired.length > 0} loading={commit.isPending} onClick={() => confirm(`Import ${toImport} customer${toImport === 1 ? '' : 's'} now?`) && commit.mutate()}>
                  Import {toImport} customer{toImport === 1 ? '' : 's'}
                </Button>
                {p.totals.error > 0 && <span className="text-sm text-slate-500">Rows with problems are left out. Fix them in the file and import it again later; existing ones are skipped.</span>}
              </div>
            </Card>
          )}

          {result && (
            <Card title="Done">
              <div className="mb-4 flex items-center gap-2 text-green-700 dark:text-green-400"><CheckCircle2 size={18} aria-hidden /> <span className="font-medium">{result.created} added, {result.updated} updated, {result.skipped} skipped, {result.failed} not imported.</span></div>
              {result.clashes > 0 && <div className="mb-4"><Alert tone="info">{result.clashes} username{result.clashes === 1 ? '' : 's'} already existed here. Admins have been alerted (bell at the top, and Telegram if set up).</Alert></div>}
              {result.rows.length > 0 && <RowsTable rows={result.rows} />}
              <div className="mt-4 flex gap-2">
                <Link to="/customers"><Button>Go to customers</Button></Link>
                <Button variant="secondary" onClick={() => { setFile(null); setResult(null); preview.reset(); }}>Import another file</Button>
              </div>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card title="Excel format">
            <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">Download the template, fill one customer per row and keep the heading row. It also lists your packages, branches and resellers.</p>
            <div className="mb-4 flex gap-2">
              <Button size="sm" onClick={() => void template('xlsx')}><FileSpreadsheet size={14} aria-hidden /> Excel template</Button>
              <Button size="sm" variant="secondary" onClick={() => void template('csv')}>CSV template</Button>
            </div>
            {Boolean(dlError) && <div className="mb-3"><Alert>{errorMessage(dlError)}</Alert></div>}
            <ul className="space-y-1.5 text-xs">
              {IMPORT_FIELDS.map((f) => (
                <li key={f}><span className="font-medium">{IMPORT_COLUMNS[f].header}</span>{IMPORT_COLUMNS[f].required && <span className="text-red-600"> *</span>}{IMPORT_COLUMNS[f].help && <span className="text-slate-500"> — {IMPORT_COLUMNS[f].help}</span>}</li>
              ))}
            </ul>
          </Card>
          <Card title="From another system">
            <ul className="list-disc space-y-1.5 pl-4 text-xs text-slate-600 dark:text-slate-400">
              <li>Export users from the old portal as Excel or CSV. Common headings (Username, Password, Plan, Profile, Mobile, Expiry, Customer ID…) are recognised.</li>
              <li>From a MikroTik: run <code>/ppp secret export file=users</code>, download users.rsc and upload it. Name → username, Comment → customer name, Profile → package.</li>
              <li>Keep the old PPPoE passwords: customers' routers keep working with no visit.</li>
              <li>Dates can be AD (2026-12-31, 31/12/2026) or BS (2083-09-15).</li>
              <li>Export from here (Customers → Export → Excel with PPPoE passwords) gives a file in exactly this format.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
