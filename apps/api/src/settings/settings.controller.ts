import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { IsNumber } from 'class-validator';
import type { Request } from 'express';
import { Audience, CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { SettingsService } from './settings.service';

class OpticalThresholdsDto {
  @IsNumber() overloadAbove: number;
  @IsNumber() goodMin: number;
  @IsNumber() weakBelow: number;
}

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Read by both apps: the customer portal needs the bands to colour the Rx power badge. */
  @Audience('any')
  @Get('optical-thresholds')
  getOptical() {
    return this.settings.getOpticalThresholds();
  }

  @RequirePermissions('settings.manage')
  @Put('optical-thresholds')
  setOptical(@CurrentUser() user: AuthUser, @Body() dto: OpticalThresholdsDto, @Req() req: Request) {
    return this.settings.setOpticalThresholds(user, dto, req.ip ?? null);
  }
}
