import { formatMoney, PAYMENT_METHOD_LABELS, type BillingSettings, type InvoiceDto, type PaymentDto } from '@isp/shared';
import type { ReactNode } from 'react';

type Company = Pick<BillingSettings, 'companyName' | 'address' | 'phone' | 'email' | 'pan' | 'currency' | 'invoiceFooter'>;

const date = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';

function Sheet({ company, title, number, children }: { company: Company; title: string; number: string; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-2xl bg-white p-8 text-sm text-slate-900 print:max-w-none print:p-0">
      <header className="flex items-start justify-between gap-6 border-b border-slate-200 pb-5">
        <div>
          <p className="text-lg font-semibold">{company.companyName}</p>
          {company.address && <p className="text-slate-600">{company.address}</p>}
          <p className="text-slate-600">{[company.phone, company.email].filter(Boolean).join(' · ')}</p>
          {company.pan && <p className="text-slate-600">PAN {company.pan}</p>}
        </div>
        <div className="text-right">
          <p className="text-xl font-semibold uppercase tracking-wide text-slate-700">{title}</p>
          <p className="font-mono">{number}</p>
        </div>
      </header>
      {children}
      {company.invoiceFooter && <p className="mt-10 border-t border-slate-200 pt-4 text-center text-xs text-slate-500">{company.invoiceFooter}</p>}
    </article>
  );
}

const STATUS_STAMP: Record<string, string> = {
  PAID: 'border-green-600 text-green-700',
  PARTIAL: 'border-amber-600 text-amber-700',
  UNPAID: 'border-red-600 text-red-700',
  VOID: 'border-slate-500 text-slate-500',
};

export function InvoiceDocument({ invoice: i, company }: { invoice: InvoiceDto; company: Company }) {
  const money = (v: string) => formatMoney(v, company.currency);
  return (
    <Sheet company={company} title="Invoice" number={i.number}>
      <div className="mt-5 flex justify-between gap-6">
        <div>
          <p className="text-xs uppercase text-slate-500">Billed to</p>
          <p className="font-medium">{i.customerName}</p>
          <p className="text-slate-600">Account {i.customerCode}</p>
        </div>
        <div className="text-right">
          <p>Issued {date(i.issuedAt)}</p>
          {i.dueDate && <p>Due {date(i.dueDate)}</p>}
          {i.periodStart && i.periodEnd && (
            <p className="text-slate-600">
              Service {date(i.periodStart)} to {date(i.periodEnd)}
            </p>
          )}
          <span className={`mt-2 inline-block rounded border-2 px-2 py-0.5 text-xs font-bold uppercase ${STATUS_STAMP[i.status]}`}>{i.status}</span>
        </div>
      </div>
      <table className="mt-6 w-full">
        <thead className="border-b border-slate-300 text-left text-xs uppercase text-slate-500">
          <tr>
            <th className="py-2 font-medium">Description</th>
            <th className="py-2 text-right font-medium">Qty</th>
            <th className="py-2 text-right font-medium">Rate</th>
            <th className="py-2 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {i.items.map((it, n) => (
            <tr key={n}>
              <td className="py-2">{it.description}</td>
              <td className="py-2 text-right">{it.quantity}</td>
              <td className="py-2 text-right">{money(it.unitPrice)}</td>
              <td className="py-2 text-right">{money(it.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="ml-auto mt-4 w-64 space-y-1">
        <div className="flex justify-between font-semibold">
          <dt>Total</dt>
          <dd>{money(i.total)}</dd>
        </div>
        <div className="flex justify-between text-slate-600">
          <dt>Paid</dt>
          <dd>{money(i.amountPaid)}</dd>
        </div>
        <div className="flex justify-between border-t border-slate-300 pt-1 font-semibold">
          <dt>Balance due</dt>
          <dd>{money(i.balanceDue)}</dd>
        </div>
      </dl>
      {i.voidReason && <p className="mt-4 text-slate-600">Voided: {i.voidReason}</p>}
      {i.notes && <p className="mt-4 text-slate-600">{i.notes}</p>}
    </Sheet>
  );
}

export function ReceiptDocument({ payment: p, company }: { payment: PaymentDto; company: Company }) {
  return (
    <Sheet company={company} title="Receipt" number={p.receiptNo ?? 'Pending'}>
      <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3">
        <div>
          <dt className="text-xs uppercase text-slate-500">Received from</dt>
          <dd className="font-medium">{p.customerName}</dd>
          <dd className="text-slate-600">Account {p.customerCode}</dd>
        </div>
        <div className="text-right">
          <dt className="text-xs uppercase text-slate-500">Date</dt>
          <dd>{date(p.completedAt ?? p.createdAt)}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-slate-500">Method</dt>
          <dd>{PAYMENT_METHOD_LABELS[p.method]}</dd>
          {p.reference && <dd className="font-mono text-xs text-slate-600">Ref {p.reference}</dd>}
        </div>
        <div className="text-right">
          <dt className="text-xs uppercase text-slate-500">Amount</dt>
          <dd className="text-2xl font-semibold">{formatMoney(p.amount, company.currency)}</dd>
        </div>
      </dl>
      {p.status !== 'COMPLETED' && <p className="mt-6 font-semibold uppercase text-red-700">{p.status}</p>}
      {p.receivedBy && <p className="mt-6 text-slate-600">Received by {p.receivedBy}</p>}
      {p.notes && <p className="mt-2 text-slate-600">{p.notes}</p>}
    </Sheet>
  );
}
