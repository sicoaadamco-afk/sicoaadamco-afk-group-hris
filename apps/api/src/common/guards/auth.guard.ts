import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { sessions, users } from '../../db/schema';
import { AccessService } from '../access.service';
import { ALLOW_PENDING_PASSWORD, IS_PUBLIC } from '../decorators';
import type { AuthRequest } from '../types';

export const ACCESS_COOKIE = 'hris_at';
export const REFRESH_COOKIE = 'hris_rt';
export const CSRF_HEADER = 'x-hris-csrf';

interface AccessPayload {
  sub: string;
  sid: string;
}

/**
 * Global authentication guard.
 * - Accepts the access token from the httpOnly cookie or an Authorization bearer header.
 * - Re-checks the user and session in the database on every request, so a
 *   deactivated user or revoked session loses access immediately.
 * - Cookie-authenticated writes must carry the CSRF header (blocked cross-site by CORS).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly access: AccessService,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    const header = req.headers.authorization;
    const fromHeader = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const token = fromHeader ?? req.cookies?.[ACCESS_COOKIE];
    if (!token) throw new UnauthorizedException('Not signed in');

    if (!fromHeader && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers[CSRF_HEADER] !== '1') {
      throw new ForbiddenException('Missing CSRF header');
    }

    let payload: AccessPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessPayload>(token);
    } catch {
      throw new UnauthorizedException('Session expired');
    }

    const [row] = await this.db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        employeeId: users.employeeId,
        isActive: users.isActive,
        mustChangePassword: users.mustChangePassword,
      })
      .from(users)
      .innerJoin(sessions, eq(sessions.userId, users.id))
      .where(and(eq(users.id, payload.sub), eq(sessions.id, payload.sid), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .limit(1);
    if (!row || !row.isActive) throw new UnauthorizedException('Session is no longer valid');

    req.user = {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      employeeId: row.employeeId,
      mustChangePassword: row.mustChangePassword,
      sessionId: payload.sid,
      grants: await this.access.loadGrants(row.id),
    };

    if (row.mustChangePassword) {
      const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_PASSWORD, [ctx.getHandler(), ctx.getClass()]);
      if (!allowed) throw new ForbiddenException({ message: 'Password change required', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    return true;
  }
}
