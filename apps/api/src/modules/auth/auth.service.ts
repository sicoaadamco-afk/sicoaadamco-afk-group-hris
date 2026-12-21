import { BadRequestException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { env } from '../../config/env';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { passwordHistory, sessions, users } from '../../db/schema';
import { AuditService, type AuditActor } from '../../common/audit.service';
import { CryptoService } from '../../common/crypto.service';
import type { AuthUser } from '../../common/types';
import { assertPasswordPolicy, PASSWORD_HISTORY_DEPTH } from './password-policy';

export const BCRYPT_ROUNDS = 12;
// Compared against when the email is unknown, so timing does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', BCRYPT_ROUNDS);

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async login(email: string, password: string, actor: AuditActor) {
    const e = env();
    const normalized = email.trim().toLowerCase();
    const [user] = await this.db.select().from(users).where(eq(users.email, normalized)).limit(1);

    const fail = async (reason: string) => {
      await this.audit.log({ ...actor, email: normalized }, { action: 'auth.login.failed', entity: 'user', entityId: user?.id ?? null, remarks: reason });
      throw new UnauthorizedException('Invalid email or password');
    };

    if (!user) {
      await bcrypt.compare(password, DUMMY_HASH);
      return fail('unknown email');
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await this.audit.log({ ...actor, email: normalized }, { action: 'auth.login.locked', entity: 'user', entityId: user.id });
      throw new UnauthorizedException(`Account locked after repeated failed sign-ins. Try again after ${user.lockedUntil.toISOString()}.`);
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok || !user.isActive) {
      if (!ok) {
        const count = user.failedLoginCount + 1;
        const lock = count >= e.loginMaxAttempts;
        await this.db
          .update(users)
          .set({ failedLoginCount: lock ? 0 : count, lockedUntil: lock ? new Date(Date.now() + e.loginLockMinutes * 60_000) : user.lockedUntil })
          .where(eq(users.id, user.id));
        if (lock) await this.audit.log({ ...actor, email: normalized }, { action: 'auth.account.locked', entity: 'user', entityId: user.id });
      }
      return fail(ok ? 'inactive account' : 'wrong password');
    }

    await this.db.update(users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const tokens = await this.issue(user.id, actor);
    await this.audit.log({ ...actor, user }, { action: 'auth.login', entity: 'user', entityId: user.id, after: { sessionId: tokens.sessionId } });
    return { tokens, mustChangePassword: user.mustChangePassword };
  }

  private async issue(userId: string, actor: AuditActor): Promise<IssuedTokens> {
    const e = env();
    const refreshToken = randomBytes(48).toString('base64url');
    const refreshExpiresAt = new Date(Date.now() + e.sessionAbsoluteHours * 3_600_000);
    const [s] = await this.db
      .insert(sessions)
      .values({
        userId,
        refreshHash: CryptoService.sha256(refreshToken),
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        expiresAt: refreshExpiresAt,
      })
      .returning({ id: sessions.id });
    return { ...this.signAccess(userId, s.id), refreshToken, sessionId: s.id, refreshExpiresAt };
  }

  private signAccess(userId: string, sessionId: string) {
    const minutes = env().accessTokenMinutes;
    return {
      accessToken: this.jwt.sign({ sub: userId, sid: sessionId }, { expiresIn: `${minutes}m` }),
      accessExpiresAt: new Date(Date.now() + minutes * 60_000),
    };
  }

  /** Rotates the refresh token. Idle sessions (no refresh within the idle window) are ended. */
  async refresh(refreshToken: string | undefined, actor: AuditActor): Promise<IssuedTokens> {
    if (!refreshToken) throw new UnauthorizedException('Not signed in');
    const hash = CryptoService.sha256(refreshToken);
    const [s] = await this.db
      .select({ id: sessions.id, userId: sessions.userId, lastUsedAt: sessions.lastUsedAt, expiresAt: sessions.expiresAt, isActive: users.isActive })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.refreshHash, hash), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .limit(1);
    if (!s || !s.isActive) throw new UnauthorizedException('Session expired');
    const idleMs = env().sessionIdleMinutes * 60_000;
    if (Date.now() - s.lastUsedAt.getTime() > idleMs) {
      await this.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, s.id));
      await this.audit.log(actor, { action: 'auth.session.idle_timeout', entity: 'session', entityId: s.id });
      throw new UnauthorizedException('Session timed out');
    }
    const newRefresh = randomBytes(48).toString('base64url');
    await this.db
      .update(sessions)
      .set({ refreshHash: CryptoService.sha256(newRefresh), lastUsedAt: new Date(), ipAddress: actor.ipAddress ?? null })
      .where(eq(sessions.id, s.id));
    return { ...this.signAccess(s.userId, s.id), refreshToken: newRefresh, sessionId: s.id, refreshExpiresAt: s.expiresAt };
  }

  async logout(user: AuthUser, actor: AuditActor) {
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, user.sessionId));
    await this.audit.log({ ...actor, user }, { action: 'auth.logout', entity: 'session', entityId: user.sessionId });
  }

  async changePassword(user: AuthUser, current: string, next: string, actor: AuditActor) {
    const [row] = await this.db.select().from(users).where(eq(users.id, user.id)).limit(1);
    if (!row || !(await bcrypt.compare(current, row.passwordHash))) throw new BadRequestException('Current password is incorrect');
    assertPasswordPolicy(next, row.email);
    const history = await this.db
      .select({ hash: passwordHistory.passwordHash })
      .from(passwordHistory)
      .where(eq(passwordHistory.userId, user.id))
      .orderBy(desc(passwordHistory.createdAt))
      .limit(PASSWORD_HISTORY_DEPTH);
    for (const h of [{ hash: row.passwordHash }, ...history]) {
      if (await bcrypt.compare(next, h.hash)) throw new BadRequestException(`Password must differ from your last ${PASSWORD_HISTORY_DEPTH} passwords`);
    }
    const hash = await bcrypt.hash(next, BCRYPT_ROUNDS);
    await this.db.transaction(async (tx) => {
      await tx.insert(passwordHistory).values({ userId: user.id, passwordHash: row.passwordHash });
      await tx.update(users).set({ passwordHash: hash, mustChangePassword: false, passwordChangedAt: new Date() }).where(eq(users.id, user.id));
      // Sign out every other session after a password change.
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
      await this.audit.log({ ...actor, user }, { action: 'auth.password.changed', entity: 'user', entityId: user.id }, tx);
    });
    return this.issue(user.id, actor);
  }

  async listSessions(userId: string) {
    return this.db
      .select({ id: sessions.id, ipAddress: sessions.ipAddress, userAgent: sessions.userAgent, createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastUsedAt));
  }
}
