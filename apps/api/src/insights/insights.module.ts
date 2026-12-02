import { Body, Controller, Get, HttpCode, Module, Post, Put, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { InsightsService } from './insights.service';
import { LogsService } from './logs.service';
import { DashboardService } from './dashboard.service';

const MONTH = /^(BS|AD):\d{4}-\d{2}$/;
class MonthQuery {
  @Matches(MONTH) month: string;
}
class TargetDto {
  @IsIn(['ISP', 'BRANCH', 'RESELLER', 'STAFF']) scope: 'ISP' | 'BRANCH' | 'RESELLER' | 'STAFF';
  @IsOptional() @IsString() refId?: string | null;
  @Matches(MONTH) period: string;
  @ValidateIf((_, v) => v !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount: number | null;
}
class MoneyQuery {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) from: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) to: string;
  @IsOptional() @IsString() kind?: string;
  @IsOptional() @IsString() staffId?: string;
}
class IdsDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) customerIds: string[];
}
class AuthLogQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(168) hours = 24;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsIn(['accept', 'reject']) result?: 'accept' | 'reject';
  @IsOptional() @IsString() nas?: string;
  @IsOptional() @IsString() @MaxLength(80) reason?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 25;
}
class AcctLogQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days = 7;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsIn(['active', 'stopped']) status?: 'active' | 'stopped';
  @IsOptional() @IsString() nas?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 25;
}

const ip = (r: Request) => r.ip ?? null;

@Controller()
export class InsightsController {
  constructor(
    private readonly i: InsightsService,
    private readonly logs: LogsService,
    private readonly dash: DashboardService,
  ) {}

  @Get('dashboard/overview') @RequirePermissions('customers.read')
  overview(@CurrentUser() u: AuthUser, @Query('usageDays') usageDays?: string) {
    const d = Number(usageDays);
    return this.dash.overview(u, [1, 7, 30].includes(d) ? d : 7);
  }
  @Get('dashboard/collections') @RequirePermissions('billing.read')
  collections(@CurrentUser() u: AuthUser, @Query() q: MonthQuery) {
    return this.dash.collections(u, q.month);
  }

  @Get('insights/revenue') @RequirePermissions('reports.read')
  revenue(@CurrentUser() u: AuthUser, @Query() q: MonthQuery) {
    return this.i.revenue(u, q.month);
  }
  @Get('insights/staff') @RequirePermissions('reports.read')
  staff(@Query() q: MonthQuery) {
    return this.i.staffActivity(q.month);
  }
  @Put('targets') @HttpCode(204) @RequirePermissions('targets.manage')
  target(@CurrentUser() u: AuthUser, @Body() dto: TargetDto, @Req() r: Request) {
    return this.i.setTarget(u, dto, ip(r));
  }
  @Get('insights/money-changes') @RequirePermissions('reports.read')
  money(@Query() q: MoneyQuery) {
    return this.i.moneyChanges(q);
  }
  @Get('insights/upgrades') @RequirePermissions('reports.read')
  upgrades(@CurrentUser() u: AuthUser) {
    return this.i.upgrades(u);
  }
  @Post('insights/upgrades/offer') @HttpCode(200) @RequirePermissions('followup.write') @Throttle({ default: { limit: 5, ttl: 60_000 } })
  offer(@CurrentUser() u: AuthUser, @Body() dto: IdsDto, @Req() r: Request) {
    return this.i.sendOffers(u, dto.customerIds, ip(r));
  }
  @Get('logs/auth') @RequirePermissions('logs.read')
  authLog(@Query() q: AuthLogQuery) {
    return this.logs.auth(q);
  }
  @Get('logs/sessions') @RequirePermissions('logs.read')
  sessions(@Query() q: AcctLogQuery) {
    return this.logs.sessions(q);
  }
  @Get('audit-stats') @RequirePermissions('audit.read')
  auditStats(@Query('days') days?: string) {
    return this.logs.auditStats(Math.min(365, Math.max(1, Number(days) || 30)));
  }
}

@Module({ controllers: [InsightsController], providers: [InsightsService, LogsService, DashboardService], exports: [LogsService] })
export class InsightsModule {}
