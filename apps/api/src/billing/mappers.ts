import type { Customer, Invoice, InvoiceItem, Payment } from '@prisma/client';
import type { InvoiceDto, PaymentDto } from '@isp/shared';
import { fmt } from './money';

type InvoiceRow = Invoice & { items: InvoiceItem[]; customer: Pick<Customer, 'fullName' | 'code'> };
type PaymentRow = Payment & { customer: Pick<Customer, 'fullName' | 'code'> };

export const invoiceInclude = { items: true, customer: { select: { fullName: true, code: true } } } as const;
export const paymentInclude = { customer: { select: { fullName: true, code: true } } } as const;

export function toInvoiceDto(i: InvoiceRow): InvoiceDto {
  return {
    id: i.id,
    number: i.number,
    customerId: i.customerId,
    customerName: i.customer.fullName,
    customerCode: i.customer.code,
    kind: i.kind,
    status: i.status,
    planName: i.planName,
    periodDays: i.periodDays,
    periodStart: i.periodStart?.toISOString() ?? null,
    periodEnd: i.periodEnd?.toISOString() ?? null,
    total: fmt(i.total),
    amountPaid: fmt(i.amountPaid),
    balanceDue: i.status === 'VOID' ? '0.00' : fmt(i.total.minus(i.amountPaid)),
    dueDate: i.dueDate?.toISOString() ?? null,
    issuedAt: i.issuedAt.toISOString(),
    paidAt: i.paidAt?.toISOString() ?? null,
    voidReason: i.voidReason,
    creditGivenAt: i.creditGivenAt?.toISOString() ?? null,
    creditGraceDays: i.creditGraceDays,
    overdue: (i.status === 'UNPAID' || i.status === 'PARTIAL') && Boolean(i.dueDate && i.dueDate < new Date()),
    notes: i.notes,
    items: i.items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: fmt(it.unitPrice), amount: fmt(it.amount) })),
  };
}

export function toPaymentDto(p: PaymentRow, receivedBy: string | null = null): PaymentDto {
  return {
    id: p.id,
    receiptNo: p.receiptNo,
    customerId: p.customerId,
    customerName: p.customer.fullName,
    customerCode: p.customer.code,
    amount: fmt(p.amount),
    method: p.method,
    status: p.status,
    reference: p.reference,
    failedReason: p.failedReason,
    receivedBy,
    notes: p.notes,
    createdAt: p.createdAt.toISOString(),
    completedAt: p.completedAt?.toISOString() ?? null,
  };
}
