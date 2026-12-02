import type { BillingSettings, InvoiceDto, PaymentDto } from '@isp/shared';
import { Alert, Button, errorMessage, InvoiceDocument, ReceiptDocument } from '@isp/ui';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { useParams } from 'react-router';
import { useStaff } from '../../components/ui';

/** Standalone printable invoice or receipt (opens in a new tab, no navigation). */
export function PrintPage({ kind }: { kind: 'invoice' | 'receipt' }) {
  const { id = '' } = useParams();
  const { api } = useStaff();
  const settings = useQuery({ queryKey: ['billing-settings'], queryFn: () => api.get<BillingSettings>('/settings/billing') });
  const doc = useQuery<InvoiceDto | PaymentDto>({
    queryKey: [kind, id],
    queryFn: () => (kind === 'invoice' ? api.get<InvoiceDto>(`/invoices/${id}`) : api.get<PaymentDto>(`/payments/${id}`)),
  });
  const error = settings.error ?? doc.error;

  return (
    <div className="min-h-screen bg-slate-100 py-8 print:bg-white print:py-0">
      <div className="mx-auto mb-4 flex max-w-2xl justify-end print:hidden">
        <Button onClick={() => window.print()}>
          <Printer size={16} aria-hidden /> Print
        </Button>
      </div>
      {error ? (
        <div className="mx-auto max-w-2xl"><Alert>{errorMessage(error)}</Alert></div>
      ) : !settings.data || !doc.data ? (
        <p className="text-center text-sm text-slate-500">Loading…</p>
      ) : kind === 'invoice' ? (
        <InvoiceDocument invoice={doc.data as InvoiceDto} company={settings.data} />
      ) : (
        <ReceiptDocument payment={doc.data as PaymentDto} company={settings.data} />
      )}
    </div>
  );
}
