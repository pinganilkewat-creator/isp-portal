import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { SubjectKind } from '@isp/shared';
import { env } from '../config/env';
import { requestMeta } from '../common/request-meta';
import { AuthService, type IssuedSession } from './auth.service';
import { Audience, CurrentUser, Public } from './decorators';
import { ChangePasswordDto, CustomerCodeRequestDto, CustomerLoginDto, CustomerSetPasswordDto, MfaVerifyDto, StaffLoginDto, TotpCodeDto } from './dto';
import type { AuthUser } from './types';

const COOKIE: Record<SubjectKind, string> = { staff: 'isp_staff_rt', customer: 'isp_customer_rt' };
const LOGIN_LIMIT = { default: { limit: 5, ttl: 60_000 } };

function setRefreshCookie(res: Response, kind: SubjectKind, token: string, expires: Date) {
  res.cookie(COOKIE[kind], token, {
    httpOnly: true,
    secure: env().isProd,
    sameSite: 'strict',
    path: `/api/auth/${kind}`,
    expires,
  });
}

function clearRefreshCookie(res: Response, kind: SubjectKind) {
  res.clearCookie(COOKIE[kind], { path: `/api/auth/${kind}` });
}

/** Sends the refresh token as a cookie and only the access token + user in the body. */
function respond<T>(res: Response, kind: SubjectKind, s: IssuedSession<T>) {
  setRefreshCookie(res, kind, s.refreshToken, s.refreshExpiresAt);
  return { accessToken: s.accessToken, user: s.user };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  // ───────────── Staff ─────────────

  @Public()
  @Throttle(LOGIN_LIMIT)
  @Post('staff/login')
  @HttpCode(200)
  async staffLogin(@Body() dto: StaffLoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.staffLogin(dto, requestMeta(req));
    if ('requires2fa' in result) return result;
    return respond(res, 'staff', result);
  }

  @Public()
  @Throttle(LOGIN_LIMIT)
  @Post('staff/2fa/verify')
  @HttpCode(200)
  async staffMfa(@Body() dto: MfaVerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return respond(res, 'staff', await this.auth.verifyStaffMfa(dto.challengeToken, dto.code, requestMeta(req)));
  }

  @Public()
  @Post('staff/refresh')
  @HttpCode(200)
  async staffRefresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const raw = req.cookies?.[COOKIE.staff];
    if (!raw) throw new UnauthorizedException('Sign in to continue');
    try {
      return respond(res, 'staff', await this.auth.refreshStaff(raw, requestMeta(req)));
    } catch (e) {
      clearRefreshCookie(res, 'staff');
      throw e;
    }
  }

  @Public()
  @Post('staff/logout')
  @HttpCode(204)
  async staffLogout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[COOKIE.staff]);
    clearRefreshCookie(res, 'staff');
  }

  @Get('staff/me')
  staffMe(@CurrentUser() user: AuthUser) {
    return this.auth.staffProfile(user.id);
  }

  @Post('staff/2fa/setup')
  @HttpCode(200)
  totpSetup(@CurrentUser() user: AuthUser) {
    return this.auth.beginTotpSetup(user);
  }

  @Post('staff/2fa/enable')
  @HttpCode(200)
  totpEnable(@CurrentUser() user: AuthUser, @Body() dto: TotpCodeDto, @Req() req: Request) {
    return this.auth.enableTotp(user, dto.code, requestMeta(req));
  }

  @Post('staff/2fa/disable')
  @HttpCode(200)
  totpDisable(@CurrentUser() user: AuthUser, @Body() dto: TotpCodeDto, @Req() req: Request) {
    return this.auth.disableTotp(user, dto.code, requestMeta(req));
  }

  @Throttle(LOGIN_LIMIT)
  @Post('staff/password')
  @HttpCode(200)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return respond(res, 'staff', await this.auth.changeStaffPassword(user, dto, requestMeta(req)));
  }

  // ───────────── Customers ─────────────

  @Public()
  @Throttle(LOGIN_LIMIT)
  @Post('customer/login')
  @HttpCode(200)
  async customerLogin(@Body() dto: CustomerLoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return respond(res, 'customer', await this.auth.customerLogin(dto, requestMeta(req)));
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('customer/code')
  @HttpCode(200)
  customerCode(@Body() dto: CustomerCodeRequestDto, @Req() req: Request) {
    return this.auth.requestCustomerCode(dto.username, requestMeta(req));
  }

  @Public()
  @Throttle(LOGIN_LIMIT)
  @Post('customer/set-password')
  @HttpCode(200)
  async customerSetPassword(@Body() dto: CustomerSetPasswordDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return respond(res, 'customer', await this.auth.setCustomerPassword(dto, requestMeta(req)));
  }

  @Public()
  @Post('customer/refresh')
  @HttpCode(200)
  async customerRefresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const raw = req.cookies?.[COOKIE.customer];
    if (!raw) throw new UnauthorizedException('Sign in to continue');
    try {
      return respond(res, 'customer', await this.auth.refreshCustomer(raw, requestMeta(req)));
    } catch (e) {
      clearRefreshCookie(res, 'customer');
      throw e;
    }
  }

  @Public()
  @Post('customer/logout')
  @HttpCode(204)
  async customerLogout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[COOKIE.customer]);
    clearRefreshCookie(res, 'customer');
  }

  @Audience('customer')
  @Get('customer/me')
  customerMe(@CurrentUser() user: AuthUser) {
    return this.auth.customerProfile(user.id);
  }
}
