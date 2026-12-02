import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { CreateStaffDto, ResetPasswordDto, UpdateStaffDto } from './staff.dto';
import { StaffService } from './staff.service';

@Controller('staff')
@RequirePermissions('staff.manage')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  list() {
    return this.staff.list();
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateStaffDto, @Req() req: Request) {
    return this.staff.create(user, dto, req.ip ?? null);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateStaffDto, @Req() req: Request) {
    return this.staff.update(user, id, dto, req.ip ?? null);
  }

  @Get(':id/sign-ins')
  signIns(@Param('id') id: string) {
    return this.staff.signIns(id);
  }

  @Post(':id/reset-password')
  @HttpCode(204)
  resetPassword(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.staff.resetPassword(user, id, dto.password, req.ip ?? null);
  }

  @Post(':id/reset-2fa')
  @HttpCode(204)
  resetTwoFactor(@CurrentUser() user: AuthUser, @Param('id') id: string, @Req() req: Request) {
    return this.staff.resetTwoFactor(user, id, req.ip ?? null);
  }
}
