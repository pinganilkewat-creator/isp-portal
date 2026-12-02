import { Body, Controller, Get, HttpCode, Module, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { Audience, CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { FollowupService } from './followup.service';

class ContactDto {
  @IsIn(['CALL', 'SMS', 'VISIT', 'OTHER']) channel: 'CALL' | 'SMS' | 'VISIT' | 'OTHER';
  @IsIn(['REACHED', 'NO_ANSWER', 'PROMISED', 'REFUSED', 'WRONG_NUMBER']) outcome: 'REACHED' | 'NO_ANSWER' | 'PROMISED' | 'REFUSED' | 'WRONG_NUMBER';
  @IsOptional() @IsString() @MaxLength(500) note?: string | null;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) promiseDate?: string | null;
  @IsOptional() @Type(() => Number) @Min(0.01) @Max(10_000_000) promiseAmount?: number | null;
  @IsOptional() @IsString() invoiceId?: string | null;
}
class PromiseDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) date: string;
  @IsOptional() @Type(() => Number) @Min(0.01) @Max(10_000_000) amount?: number | null;
  @IsOptional() @IsIn(['CALL', 'SMS', 'VISIT', 'OTHER']) channel?: 'CALL' | 'SMS' | 'VISIT' | 'OTHER';
  @IsOptional() @IsString() @MaxLength(500) note?: string | null;
}
class CancelPromiseDto {
  @IsOptional() @IsString() @MaxLength(200) reason?: string | null;
}
class FlagsQuery {
  @IsOptional() @IsString() @MaxLength(6000) ids?: string;
}
class PromisesQuery {
  @IsOptional() @IsIn(['open', 'today', 'broken', 'kept', 'all']) filter: 'open' | 'today' | 'broken' | 'kept' | 'all' = 'open';
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}
class DnrQuery {
  @IsOptional() @Type(() => Number) @IsIn([7, 14, 30, 60, 90]) days = 30;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsString() resellerId?: string;
  @IsOptional() @IsIn(['1']) broken?: string;
}
class RemindDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) customerIds: string[];
}
class SettingsDto {
  @IsBoolean() promiseReminderSms: boolean;
}
class RequestUpdateDto {
  @IsIn(['OPEN', 'SCHEDULED', 'CLOSED']) status: 'OPEN' | 'SCHEDULED' | 'CLOSED';
  @IsOptional() @IsISO8601() scheduledFor?: string | null;
  @IsOptional() @IsString() @MaxLength(500) staffNote?: string | null;
}
class OutstandingQuery {
  @IsOptional() @IsIn(['all', 'not_due', 'd0_7', 'd8_30', 'd31_60', 'd60']) bucket?: string;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}
class ForecastQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days = 30;
}
class PortalRequestDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string | null;
}

const ip = (r: Request) => r.ip ?? null;

@Controller()
export class FollowupController {
  constructor(private readonly f: FollowupService) {}

  @Get('customers/:id/contacts') @RequirePermissions('billing.read')
  contacts(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.f.contacts(u, id);
  }
  @Post('customers/:id/contacts') @RequirePermissions('followup.write')
  logContact(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ContactDto, @Req() r: Request) {
    return this.f.logContact(u, id, dto, ip(r));
  }
  @Get('customers/:id/ledger') @RequirePermissions('billing.read')
  ledger(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.f.ledger(u, id);
  }
  /** What each listed customer owes and their most pressing promise (for the customers list). */
  @Get('followup/money-flags') @RequirePermissions('customers.read')
  async moneyFlags(@CurrentUser() u: AuthUser, @Query() q: FlagsQuery) {
    const ids = (q.ids ?? '').split(',').filter(Boolean).slice(0, 200);
    return Object.fromEntries(await this.f.moneyFlags(await this.f.visibleCustomerIds(u, ids)));
  }
  @Get('customers/:id/promises') @RequirePermissions('billing.read')
  promises(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.f.customerPromises(u, id);
  }
  @Post('customers/:id/promises') @RequirePermissions('followup.write')
  addPromise(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: PromiseDto, @Req() r: Request) {
    return this.f
      .logContact(u, id, { channel: dto.channel ?? 'CALL', outcome: 'PROMISED', note: dto.note, promiseDate: dto.date, promiseAmount: dto.amount ?? null }, ip(r))
      .then(() => this.f.customerPromises(u, id));
  }
  @Post('promises/:id/cancel') @HttpCode(200) @RequirePermissions('followup.write')
  cancelPromise(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CancelPromiseDto, @Req() r: Request) {
    return this.f.cancelPromise(u, id, dto.reason ?? null, ip(r));
  }
  @Get('followup/promises') @RequirePermissions('billing.read')
  promisesReport(@CurrentUser() u: AuthUser, @Query() q: PromisesQuery) {
    return this.f.promisesReport(u, q);
  }
  @Get('followup/did-not-renew') @RequirePermissions('reports.read')
  dnr(@CurrentUser() u: AuthUser, @Query() q: DnrQuery) {
    return this.f.didNotRenew(u, { ...q, broken: q.broken === '1' });
  }
  @Post('followup/remind') @HttpCode(200) @RequirePermissions('followup.write') @Throttle({ default: { limit: 10, ttl: 60_000 } })
  remind(@CurrentUser() u: AuthUser, @Body() dto: RemindDto, @Req() r: Request) {
    return this.f.remind(u, dto.customerIds, ip(r));
  }
  @Get('followup/settings') @RequirePermissions('reports.read')
  settings() {
    return this.f.getSettings();
  }
  @Put('followup/settings') @RequirePermissions('followup.write')
  setSettings(@CurrentUser() u: AuthUser, @Body() dto: SettingsDto) {
    return this.f.setSettings(u, { promiseReminderSms: dto.promiseReminderSms });
  }
  @Get('renewal-requests') @RequirePermissions('reports.read')
  requests(@CurrentUser() u: AuthUser, @Query('status') status?: string) {
    return this.f.requests(u, status);
  }
  @Patch('renewal-requests/:id') @HttpCode(204) @RequirePermissions('followup.write')
  updateRequest(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: RequestUpdateDto, @Req() r: Request) {
    return this.f.updateRequest(u, id, dto, ip(r));
  }
  @Get('followup/outstanding') @RequirePermissions('reports.read')
  outstanding(@CurrentUser() u: AuthUser, @Query() q: OutstandingQuery) {
    return this.f.outstanding(u, q);
  }
  @Get('followup/forecast') @RequirePermissions('reports.read')
  forecast(@CurrentUser() u: AuthUser, @Query() q: ForecastQuery) {
    return this.f.forecast(u, q.days);
  }
}

@Controller('portal/renewal-request')
@Audience('customer')
export class PortalRenewalController {
  constructor(private readonly f: FollowupService) {}

  @Get() latest(@CurrentUser() u: AuthUser) {
    return this.f.customerLatestRequest(u.id);
  }
  @Post() @Throttle({ default: { limit: 3, ttl: 3_600_000 } })
  create(@CurrentUser() u: AuthUser, @Body() dto: PortalRequestDto) {
    return this.f.customerRequest(u.id, dto.note ?? null);
  }
}

@Module({ controllers: [FollowupController, PortalRenewalController], providers: [FollowupService], exports: [FollowupService] })
export class FollowupModule {}
