import { Body, Controller, Get, Global, HttpCode, Module, Post, Put, Query, Req } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import type { Request } from 'express';
import type { SmsSettings } from '@isp/shared';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { NotificationsService } from './notifications.service';

class SmsSettingsDto {
  @IsOptional() @IsObject() templates?: SmsSettings['templates'];
  @IsOptional() @IsInt() @Min(1) @Max(15) reminderDays?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) adminPhones?: string[];
  @IsOptional() @IsInt() @Min(0) @Max(23) quietStart?: number;
  @IsOptional() @IsInt() @Min(0) @Max(23) quietEnd?: number;
  @IsOptional() @IsArray() alertContacts?: SmsSettings['alertContacts'];
  @IsOptional() @IsObject() alerts?: SmsSettings['alerts'];
  @IsOptional() @IsInt() @Min(0) @Max(500) alertDailyLimit?: number;
  @IsOptional() @IsString() @MaxLength(60) signature?: string;
  @IsOptional() @IsBoolean() manualAllowed?: boolean;
  @IsOptional() @IsArray() quickMessages?: SmsSettings['quickMessages'];
}
class LogQueryDto {
  @IsOptional() @IsString() purpose?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 50;
}
class RuleDaysDto {
  @IsBoolean() enabled: boolean;
  @IsInt() @Min(1) @Max(30) days: number;
}
class RuleAfterDto {
  @IsBoolean() enabled: boolean;
  @IsInt() @Min(0) @Max(30) days: number;
}
class RuleDto {
  @IsBoolean() enabled: boolean;
}
class AutomationDto {
  @ValidateNested() @Type(() => RuleDaysDto) remindBefore: RuleDaysDto;
  @ValidateNested() @Type(() => RuleAfterDto) remindAfter: RuleAfterDto;
  @ValidateNested() @Type(() => RuleDto) autoExpire: RuleDto;
}
class TestDto {
  @IsString() @MaxLength(20) to: string;
}

@Controller('sms')
@RequirePermissions('settings.manage')
export class NotificationsController {
  constructor(private readonly n: NotificationsService) {}

  @Get('settings') settings() { return this.n.getSettings(); }
  @Put('settings') save(@CurrentUser() u: AuthUser, @Body() dto: SmsSettingsDto, @Req() r: Request) { return this.n.setSettings(u, dto, r.ip ?? null); }
  @Get('status') status() { return this.n.status(); }
  @Get('log') log(@Query() q: LogQueryDto) { return this.n.log(q); }
  @Get('/automation') automation() { return this.n.automationPreview(); }
  @Put('/automation') setAutomation(@CurrentUser() u: AuthUser, @Body() dto: AutomationDto, @Req() r: Request) { return this.n.setAutomation(u, dto, r.ip ?? null); }
  @Post('test') @HttpCode(200) test(@CurrentUser() u: AuthUser, @Body() dto: TestDto, @Req() r: Request) { return this.n.test(u, dto.to, r.ip ?? null); }
}

/** Global so billing, tickets and incidents can send messages without importing this module. */
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
