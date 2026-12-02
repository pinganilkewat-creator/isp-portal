import { Body, Controller, ForbiddenException, Get, Header, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { Request, Response } from 'express';

import { Audience, CurrentUser, Public, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { env } from '../config/env';
import { BillingSettingsService } from './billing-settings.service';
import { BillingService } from './billing.service';
import { OnlinePaymentsService, type ReturnOutcome } from './online-payments.service';
import { ResellersService } from './resellers.service';
import { isReseller } from './scope';
import { VouchersService } from './vouchers.service';

// ───────────────────────── DTOs ─────────────────────────

class PageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 25;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsString() customerId?: string;
}
class InvoiceQueryDto extends PageDto {
  @IsOptional() @IsIn(['OPEN', 'OVERDUE', 'CREDIT', 'UNPAID', 'PARTIAL', 'PAID', 'VOID']) status?: string;
}
class PaymentQueryDto extends PageDto {
  @IsOptional() @IsIn(['PENDING', 'COMPLETED', 'FAILED', 'VOID']) status?: string;
  @IsOptional() @IsIn(['CASH', 'BANK', 'ESEWA', 'KHALTI', 'VOUCHER', 'OTHER']) method?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}
class RecordPaymentDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(1_000_000) amount: number;
  @IsIn(['CASH', 'BANK', 'OTHER']) method: 'CASH' | 'BANK' | 'OTHER';
  @IsOptional() @IsString() @MaxLength(100) reference?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
}
class InvoiceLineDto {
  @IsString() @Length(1, 200) description: string;
  @IsInt() @Min(1) @Max(1000) quantity: number;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1_000_000) unitPrice: number;
}
class ManualInvoiceDto {
  @IsString() customerId: string;
  @ValidateNested({ each: true }) @Type(() => InvoiceLineDto) @ArrayMinSize(1) @ArrayMaxSize(20) items: InvoiceLineDto[];
  @IsOptional() @IsISO8601() dueDate?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string | null;
}
class CreditDto {
  @IsOptional() @IsInt() @Min(1) @Max(30) graceDays?: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string | null;
}
class ReasonDto {
  @IsString() @Length(3, 200) reason: string;
}
class VoucherCodeDto {
  @IsString() @Length(12, 20) code: string;
}
class VoucherBatchDto {
  @IsString() @Length(2, 80) name: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(100_000) value: number;
  @IsInt() @Min(1) @Max(5000) count: number;
  @IsOptional() @IsISO8601() expiresAt?: string | null;
}
class BillingSettingsDto {
  @IsOptional() @IsString() @MaxLength(120) companyName?: string;
  @IsOptional() @IsString() @MaxLength(255) address?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(120) email?: string;
  @IsOptional() @IsString() @MaxLength(20) pan?: string;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @IsOptional() @Matches(/^[A-Z]{2,6}$/) invoicePrefix?: string;
  @IsOptional() @Matches(/^[A-Z]{2,6}$/) receiptPrefix?: string;
  @IsOptional() @IsInt() @Min(0) @Max(30) renewalLeadDays?: number;
  @IsOptional() @IsBoolean() autoRenewFromCredit?: boolean;
  @IsOptional() @IsString() @MaxLength(300) invoiceFooter?: string;
  @IsOptional() @IsBoolean() creditRenewalEnabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(30) creditMaxGraceDays?: number;
  @IsOptional() @IsInt() @Min(1) @Max(30) creditGraceDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(60) invoiceDueDays?: number;
}
class ResellerDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string | null;
  @IsOptional() @IsEmail() email?: string | null;
  @IsOptional() @IsString() @MaxLength(255) address?: string | null;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) commissionPercent?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @Matches(/^[A-Za-z0-9-]{1,12}$/, { message: 'Code: up to 12 letters, numbers or dashes' }) code?: string | null;
  @IsOptional() @IsString() branchId?: string | null;
}
class CreateResellerDto extends ResellerDto {
  @IsString() @Length(2, 120) declare name: string;
}
class WalletDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(-1_000_000) @Max(1_000_000) amount: number;
  @IsIn(['TOPUP', 'ADJUSTMENT']) type: 'TOPUP' | 'ADJUSTMENT';
  @IsOptional() @IsString() @MaxLength(255) note?: string | null;
}
class OnlinePayDto {
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(10) @Max(100_000) amount?: number;
}

const ip = (req: Request) => req.ip ?? null;

// ───────────────────────── Staff ─────────────────────────

@Controller()
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly online: OnlinePaymentsService,
    private readonly settings: BillingSettingsService,
    private readonly vouchers: VouchersService,
    private readonly resellers: ResellersService,
  ) {}

  @Get('billing/summary')
  @RequirePermissions('billing.read')
  summary(@CurrentUser() u: AuthUser) {
    return this.billing.summary(u);
  }

  @Get('billing/gateways')
  gateways() {
    return this.settings.gateways();
  }

  // Invoices
  @Get('invoices')
  @RequirePermissions('billing.read')
  invoices(@CurrentUser() u: AuthUser, @Query() q: InvoiceQueryDto) {
    return this.billing.listInvoices(u, q);
  }

  @Get('invoices/:id')
  @RequirePermissions('billing.read')
  invoice(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.billing.getInvoice(u, id);
  }

  @Post('invoices')
  @RequirePermissions('billing.write')
  createInvoice(@CurrentUser() u: AuthUser, @Body() dto: ManualInvoiceDto, @Req() req: Request) {
    return this.billing.createManualInvoice(u, dto, ip(req));
  }

  @Post('invoices/:id/void')
  @HttpCode(200)
  @RequirePermissions('billing.admin')
  voidInvoice(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ReasonDto, @Req() req: Request) {
    return this.billing.voidInvoice(u, id, dto.reason, ip(req));
  }

  // Payments
  @Get('payments')
  @RequirePermissions('billing.read')
  payments(@CurrentUser() u: AuthUser, @Query() q: PaymentQueryDto) {
    return this.billing.listPayments(u, q);
  }

  @Get('payments/:id')
  @RequirePermissions('billing.read')
  payment(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.billing.getPayment(u, id);
  }

  @Post('payments/:id/void')
  @HttpCode(200)
  @RequirePermissions('billing.admin')
  voidPayment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ReasonDto, @Req() req: Request) {
    return this.billing.voidPayment(u, id, dto.reason, ip(req));
  }

  @Post('payments/:id/recheck')
  @HttpCode(200)
  @RequirePermissions('billing.read')
  async recheck(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.billing.getPayment(u, id); // scope check
    const r = await this.online.recheck(id);
    return { status: r.status, payment: await this.billing.getPayment(u, id) };
  }

  // Per customer
  @Get('customers/:id/billing')
  @RequirePermissions('billing.read')
  customerBilling(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.billing.customerBilling(u, id);
  }

  @Post('customers/:id/payments')
  @RequirePermissions('billing.write')
  recordPayment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: RecordPaymentDto, @Req() req: Request) {
    return this.billing.recordPayment(u, id, dto, ip(req));
  }

  @Post('customers/:id/renew-on-credit')
  @HttpCode(200)
  @RequirePermissions('billing.write')
  renewOnCredit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CreditDto, @Req() req: Request) {
    return this.billing.renewOnCredit(u, id, dto, ip(req));
  }

  @Post('customers/:id/renewal-invoice')
  @RequirePermissions('billing.write')
  renewalInvoice(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.billing.createRenewalInvoice(u, id, ip(req));
  }

  @Post('customers/:id/vouchers/redeem')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('billing.write')
  async staffRedeem(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: VoucherCodeDto, @Req() req: Request) {
    await this.billing.findCustomer(u, id);
    return this.vouchers.redeem({ kind: 'staff', id: u.id, label: u.label }, id, dto.code, ip(req));
  }

  // Settings
  @Get('settings/billing')
  @RequirePermissions('billing.read')
  getSettings() {
    return this.settings.get();
  }

  @Put('settings/billing')
  @RequirePermissions('billing.admin')
  setSettings(@CurrentUser() u: AuthUser, @Body() dto: BillingSettingsDto, @Req() req: Request) {
    return this.settings.set(u, dto, ip(req));
  }

  // Recharge cards
  @Get('voucher-batches')
  @RequirePermissions('billing.admin')
  batches() {
    return this.vouchers.listBatches();
  }

  @Post('voucher-batches')
  @RequirePermissions('billing.admin')
  createBatch(@CurrentUser() u: AuthUser, @Body() dto: VoucherBatchDto, @Req() req: Request) {
    return this.vouchers.createBatch(u, dto, ip(req));
  }

  @Get('voucher-batches/:id/codes')
  @RequirePermissions('billing.admin')
  codes(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.vouchers.listCodes(u, id, ip(req));
  }

  @Get('voucher-batches/:id/codes.csv')
  @RequirePermissions('billing.admin')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async codesCsv(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const rows = await this.vouchers.listCodes(u, id, ip(req));
    res.setHeader('Content-Disposition', `attachment; filename="recharge-cards-${id}.csv"`);
    return ['code,value,status', ...rows.map((r) => `${r.code},${r.value},${r.status}`)].join('\n') + '\n';
  }

  @Post('vouchers/:code/disable')
  @HttpCode(204)
  @RequirePermissions('billing.admin')
  disableVoucher(@CurrentUser() u: AuthUser, @Param('code') code: string, @Req() req: Request) {
    return this.vouchers.disable(u, code, ip(req));
  }

  // Resellers
  @Get('resellers')
  @RequirePermissions('billing.admin')
  listResellers() {
    return this.resellers.list();
  }

  /** A reseller login's own wallet and history. */
  @Get('resellers/me')
  @RequirePermissions('billing.read')
  async myReseller(@CurrentUser() u: AuthUser) {
    if (!isReseller(u)) throw new ForbiddenException('Only reseller logins have a wallet');
    return { reseller: await this.resellers.get(u.resellerId!), transactions: await this.resellers.transactions(u.resellerId!) };
  }

  @Post('resellers')
  @RequirePermissions('billing.admin')
  createReseller(@CurrentUser() u: AuthUser, @Body() dto: CreateResellerDto, @Req() req: Request) {
    return this.resellers.create(u, dto, ip(req));
  }

  @Patch('resellers/:id')
  @RequirePermissions('billing.admin')
  updateReseller(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ResellerDto, @Req() req: Request) {
    return this.resellers.update(u, id, dto, ip(req));
  }

  @Post('resellers/:id/wallet')
  @HttpCode(200)
  @RequirePermissions('billing.admin')
  wallet(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: WalletDto, @Req() req: Request) {
    return this.resellers.adjustWallet(u, id, dto, ip(req));
  }

  @Get('resellers/:id/transactions')
  @RequirePermissions('billing.admin')
  resellerTransactions(@Param('id') id: string) {
    return this.resellers.transactions(id);
  }
}

// ───────────────────────── Customer portal ─────────────────────────

@Controller('portal')
@Audience('customer')
export class PortalBillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly online: OnlinePaymentsService,
    private readonly settings: BillingSettingsService,
    private readonly vouchers: VouchersService,
  ) {}

  @Get('billing')
  async summary(@CurrentUser() u: AuthUser) {
    const [b, s, c] = await Promise.all([this.billing.customerBilling(undefined, u.id), this.settings.get(), this.billing.findCustomer(undefined, u.id)]);
    return {
      creditBalance: b.creditBalance,
      amountDue: b.amountDue,
      renewalPrice: b.renewalPrice,
      expiresAt: c.expiresAt?.toISOString() ?? null,
      gateways: this.settings.gateways(),
      invoices: b.invoices,
      payments: b.payments,
      company: { companyName: s.companyName, address: s.address, phone: s.phone, email: s.email, pan: s.pan, currency: s.currency, invoiceFooter: s.invoiceFooter },
    };
  }

  @Post('payments/esewa')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  esewa(@CurrentUser() u: AuthUser, @Body() dto: OnlinePayDto) {
    return this.online.startEsewa(u.id, dto.amount);
  }

  @Post('payments/khalti')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  khalti(@CurrentUser() u: AuthUser, @Body() dto: OnlinePayDto) {
    return this.online.startKhalti(u.id, dto.amount);
  }

  @Get('payments/:id')
  async payment(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const p = await this.billing.getPayment(undefined, id);
    if (p.customerId !== u.id) throw new ForbiddenException();
    return p;
  }

  @Post('vouchers/redeem')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  redeem(@CurrentUser() u: AuthUser, @Body() dto: VoucherCodeDto, @Req() req: Request) {
    return this.vouchers.redeem({ kind: 'customer', id: u.id, label: u.label }, u.id, dto.code, ip(req));
  }
}

// ───────────────────────── Gateway return URLs (public; browsers land here) ─────────────────────────

@Controller('payments')
export class GatewayReturnController {
  constructor(private readonly online: OnlinePaymentsService) {}

  private send(res: Response, r: ReturnOutcome) {
    const url = new URL('/bill/result', env().portalUrl);
    url.searchParams.set('status', r.status);
    if (r.paymentId) url.searchParams.set('payment', r.paymentId);
    res.redirect(302, url.toString());
  }

  @Public()
  @Get('esewa/return')
  async esewaReturn(@Query('data') data: string | undefined, @Res() res: Response) {
    this.send(res, await this.online.handleEsewaReturn(data));
  }

  @Public()
  @Get('esewa/failure')
  async esewaFailure(@Query('pid') pid: string | undefined, @Res() res: Response) {
    this.send(res, await this.online.handleEsewaFailure(pid));
  }

  @Public()
  @Get('khalti/return')
  async khaltiReturn(@Query('pidx') pidx: string | undefined, @Res() res: Response) {
    this.send(res, await this.online.handleKhaltiReturn(pidx));
  }
}

