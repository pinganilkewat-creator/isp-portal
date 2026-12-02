import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { WalletsService } from './wallets.service';

class CreateWalletDto {
  @IsIn(['BRANCH', 'RESELLER', 'STAFF']) ownerType: 'BRANCH' | 'RESELLER' | 'STAFF';
  @IsString() ownerId: string;
}
class UpdateWalletDto {
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED']) status?: 'ACTIVE' | 'SUSPENDED';
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) creditLimit?: number;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) lowBalanceAlert?: number | null;
}
class TransferDto {
  @IsString() fromId: string;
  @IsString() toId: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string | null;
}
class AdjustDto {
  @IsNumber({ maxDecimalPlaces: 2 }) amount: number;
  @IsString() @MaxLength(200) note: string;
}
class LedgerQuery {
  @IsOptional() @IsString() walletId?: string;
  @IsOptional() @IsString() type?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 50;
}
class RequestDto {
  @IsIn(['TOPUP', 'CREDIT_LIMIT', 'DAILY_CLOSE']) kind: 'TOPUP' | 'CREDIT_LIMIT' | 'DAILY_CLOSE';
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string | null;
}
class DecideDto {
  @IsIn(['approve', 'reject']) decision: 'approve' | 'reject';
  @IsOptional() @IsString() @MaxLength(200) note?: string | null;
}
class ReportQuery {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) from: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) to: string;
}

const ip = (r: Request) => r.ip ?? null;

@Controller()
export class WalletsController {
  constructor(private readonly wallets: WalletsService) {}

  @Get('wallets') @RequirePermissions('billing.read')
  list(@CurrentUser() u: AuthUser) {
    return this.wallets.list(u);
  }
  @Post('wallets') @RequirePermissions('billing.admin')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateWalletDto, @Req() r: Request) {
    return this.wallets.create(u, dto.ownerType, dto.ownerId, ip(r));
  }
  @Patch('wallets/:id') @RequirePermissions('billing.admin')
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdateWalletDto, @Req() r: Request) {
    return this.wallets.update(u, id, dto, ip(r));
  }
  @Post('wallets/transfer') @HttpCode(200) @RequirePermissions('billing.admin')
  transfer(@CurrentUser() u: AuthUser, @Body() dto: TransferDto, @Req() r: Request) {
    return this.wallets.transfer(u, dto, ip(r));
  }
  @Post('wallets/:id/adjust') @HttpCode(204) @RequirePermissions('billing.admin')
  adjust(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: AdjustDto, @Req() r: Request) {
    return this.wallets.adjust(u, id, dto.amount, dto.note, ip(r));
  }
  @Get('wallet-ledger') @RequirePermissions('billing.read')
  ledger(@CurrentUser() u: AuthUser, @Query() q: LedgerQuery) {
    return this.wallets.ledger(u, q);
  }
  @Get('wallet-requests') @RequirePermissions('billing.read')
  requests(@CurrentUser() u: AuthUser, @Query('status') status?: string) {
    return this.wallets.requests({ status }, u);
  }
  @Post('wallet-requests') @RequirePermissions('billing.write')
  request(@CurrentUser() u: AuthUser, @Body() dto: RequestDto, @Req() r: Request) {
    return this.wallets.request(u, dto, ip(r));
  }
  @Post('wallet-requests/:id/decide') @HttpCode(200) @RequirePermissions('billing.admin')
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: DecideDto, @Req() r: Request) {
    return this.wallets.decide(u, id, dto.decision === 'approve', dto.note ?? null, ip(r));
  }
  @Get('wallets/me/close') @RequirePermissions('billing.write')
  closeSummary(@CurrentUser() u: AuthUser) {
    return this.wallets.closeSummary(u);
  }
  @Get('wallets/report') @RequirePermissions('reports.read')
  report(@Query() q: ReportQuery) {
    return this.wallets.report(q.from, q.to);
  }
}
