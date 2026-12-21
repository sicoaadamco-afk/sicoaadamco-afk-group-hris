import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import { env } from '../../config/env';
import { AllowPendingPassword, CurrentUser, Public } from '../../common/decorators';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '../../common/guards/auth.guard';
import { clientInfo, type AuthUser } from '../../common/types';
import { ChangePasswordDto, LoginDto } from './auth.dto';
import { AuthService, type IssuedTokens } from './auth.service';
import { passwordProblems } from './password-policy';

function cookieBase(): CookieOptions {
  return { httpOnly: true, secure: env().cookieSecure, sameSite: 'strict' };
}

function setCookies(res: Response, t: IssuedTokens) {
  res.cookie(ACCESS_COOKIE, t.accessToken, { ...cookieBase(), path: '/', expires: t.accessExpiresAt });
  res.cookie(REFRESH_COOKIE, t.refreshToken, { ...cookieBase(), path: '/api/auth', expires: t.refreshExpiresAt });
}

function clearCookies(res: Response) {
  res.clearCookie(ACCESS_COOKIE, { ...cookieBase(), path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...cookieBase(), path: '/api/auth' });
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT_PER_MINUTE ?? 10), ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { tokens, mustChangePassword } = await this.auth.login(dto.email, dto.password, clientInfo(req));
    setCookies(res, tokens);
    // The access token is also returned for API clients that use bearer auth.
    return { accessToken: tokens.accessToken, expiresAt: tokens.accessExpiresAt, mustChangePassword };
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const t = await this.auth.refresh(req.cookies?.[REFRESH_COOKIE], clientInfo(req));
      setCookies(res, t);
      return { expiresAt: t.accessExpiresAt };
    } catch (e) {
      clearCookies(res);
      throw e;
    }
  }

  @AllowPendingPassword()
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentUser() user: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(user, clientInfo(req));
    clearCookies(res);
  }

  @AllowPendingPassword()
  @Post('change-password')
  @HttpCode(200)
  async changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const t = await this.auth.changePassword(user, dto.currentPassword, dto.newPassword, clientInfo(req));
    setCookies(res, t);
    return { ok: true };
  }

  @Public()
  @Post('password-policy/check')
  @HttpCode(200)
  check(@Body() body: { password?: string; email?: string }) {
    return { problems: passwordProblems(body.password ?? '', body.email) };
  }

  @AllowPendingPassword()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    const permissions = [...new Set(user.grants.flatMap((g) => [...g.permissions]))].sort();
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      employeeId: user.employeeId,
      mustChangePassword: user.mustChangePassword,
      permissions,
      roles: user.grants.map((g) => ({ role: g.roleCode, scope: g.scope, companyId: g.companyId, departmentId: g.departmentId })),
    };
  }

  @Get('sessions')
  sessions(@CurrentUser() user: AuthUser) {
    return this.auth.listSessions(user.id);
  }
}
