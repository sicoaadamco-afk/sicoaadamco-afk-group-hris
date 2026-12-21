import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import { auditLogs, companies, departments, employees, permissions, rolePermissions, roles, sessions, userRoles, users } from '../../db/schema';
import { AccessService } from '../../common/access.service';
import { AuditService, type AuditActor } from '../../common/audit.service';
import { ALL_PERMISSIONS } from '../../common/permissions';
import type { AuthUser } from '../../common/types';
import { likePattern, paging } from '../../common/util';
import { BCRYPT_ROUNDS } from '../auth/auth.service';
import type { CreateUserDto, RoleAssignmentDto, RoleDto, UpdateRoleDto, UpdateUserDto } from './security.dto';

type Actor = AuditActor & { user: AuthUser };

/** Random temporary password that satisfies the password policy. */
export function temporaryPassword(): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*?'];
  const all = sets.join('');
  const chars = sets.map((s) => s[randomInt(s.length)]);
  while (chars.length < 16) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

@Injectable()
export class SecurityService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  // ── Users ──

  async listUsers(q: Record<string, string | undefined>) {
    const { page, pageSize, offset } = paging(q);
    const where = q.q ? or(ilike(users.email, likePattern(q.q)), ilike(users.displayName, likePattern(q.q))) : undefined;
    const rows = await this.db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        employeeId: users.employeeId,
        employeeNo: employees.employeeNo,
        isActive: users.isActive,
        mustChangePassword: users.mustChangePassword,
        lockedUntil: users.lockedUntil,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .leftJoin(employees, eq(employees.id, users.employeeId))
      .where(where)
      .orderBy(asc(users.displayName))
      .limit(pageSize)
      .offset(offset);
    const [{ total }] = await this.db.select({ total: count() }).from(users).where(where);
    const assignments = rows.length
      ? await this.db
          .select({
            userId: userRoles.userId,
            roleCode: roles.code,
            roleName: roles.name,
            scope: userRoles.scope,
            companyId: userRoles.companyId,
            companyCode: companies.code,
            departmentId: userRoles.departmentId,
            departmentName: departments.name,
          })
          .from(userRoles)
          .innerJoin(roles, eq(roles.id, userRoles.roleId))
          .leftJoin(companies, eq(companies.id, userRoles.companyId))
          .leftJoin(departments, eq(departments.id, userRoles.departmentId))
          .where(inArray(userRoles.userId, rows.map((r) => r.id)))
      : [];
    return {
      items: rows.map((r) => ({ ...r, locked: !!r.lockedUntil && r.lockedUntil > new Date(), roles: assignments.filter((a) => a.userId === r.id) })),
      total,
      page,
      pageSize,
    };
  }

  private async validateAssignments(tx: Tx, list: RoleAssignmentDto[], actor: AuthUser, employeeId: string | null | undefined) {
    const codes = [...new Set(list.map((r) => r.roleCode))];
    const found = codes.length ? await tx.select().from(roles).where(inArray(roles.code, codes)) : [];
    const byCode = new Map(found.map((r) => [r.code, r]));
    const isSuper = actor.grants.some((g) => g.roleCode === 'SUPER_ADMIN');
    const out: { roleId: string; scope: RoleAssignmentDto['scope']; companyId: string | null; departmentId: string | null }[] = [];
    for (const a of list) {
      const role = byCode.get(a.roleCode);
      if (!role) throw new BadRequestException(`Unknown role ${a.roleCode}`);
      if (role.code === 'SUPER_ADMIN' && !isSuper) throw new ForbiddenException('Only a Super Administrator can grant Super Administrator');
      let companyId: string | null = null;
      let departmentId: string | null = null;
      if (a.scope === 'COMPANY') {
        if (!a.companyId) throw new BadRequestException(`${role.name}: company scope needs a company`);
        companyId = a.companyId;
      } else if (a.scope === 'DEPARTMENT') {
        if (!a.departmentId) throw new BadRequestException(`${role.name}: department scope needs a department`);
        const [d] = await tx.select({ companyId: departments.companyId }).from(departments).where(eq(departments.id, a.departmentId));
        if (!d) throw new BadRequestException('Unknown department');
        departmentId = a.departmentId;
        companyId = d.companyId;
      } else if ((a.scope === 'TEAM' || a.scope === 'SELF') && !employeeId) {
        throw new BadRequestException(`${role.name}: ${a.scope.toLowerCase()} scope needs the user to be linked to an employee`);
      }
      out.push({ roleId: role.id, scope: a.scope, companyId, departmentId });
    }
    return out;
  }

  async createUser(dto: CreateUserDto, actor: Actor) {
    const email = dto.email.trim().toLowerCase();
    const temp = temporaryPassword();
    const hash = await bcrypt.hash(temp, BCRYPT_ROUNDS);
    return this.db.transaction(async (tx) => {
      const [exists] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
      if (exists) throw new ConflictException('A user with this email already exists');
      if (dto.employeeId) {
        const [linked] = await tx.select({ id: users.id }).from(users).where(eq(users.employeeId, dto.employeeId));
        if (linked) throw new ConflictException('This employee already has a user account');
      }
      const assignments = await this.validateAssignments(tx, dto.roles, actor.user, dto.employeeId);
      const [u] = await tx.insert(users).values({ email, displayName: dto.displayName, passwordHash: hash, employeeId: dto.employeeId ?? null, mustChangePassword: true }).returning();
      if (assignments.length) await tx.insert(userRoles).values(assignments.map((a) => ({ ...a, userId: u.id, grantedById: actor.user.id })));
      await this.audit.log(actor, { action: 'user.create', entity: 'user', entityId: u.id, after: { email, displayName: dto.displayName, employeeId: dto.employeeId ?? null, roles: dto.roles } }, tx);
      // Shown once to the administrator; the user must change it at first sign-in.
      return { id: u.id, temporaryPassword: temp };
    });
  }

  async updateUser(id: string, dto: UpdateUserDto, actor: Actor) {
    if (id === actor.user.id && dto.isActive === false) throw new ForbiddenException('You cannot deactivate your own account');
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!before) throw new NotFoundException('User not found');
      const [after] = await tx.update(users).set(dto).where(eq(users.id, id)).returning();
      if (dto.isActive === false) await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)));
      await this.audit.log(
        actor,
        {
          action: dto.isActive === false ? 'user.deactivate' : dto.isActive === true && !before.isActive ? 'user.reactivate' : 'user.update',
          entity: 'user',
          entityId: id,
          before: { displayName: before.displayName, isActive: before.isActive, employeeId: before.employeeId },
          after: { displayName: after.displayName, isActive: after.isActive, employeeId: after.employeeId },
        },
        tx,
      );
      return { ok: true };
    });
  }

  async setRoles(id: string, list: RoleAssignmentDto[], actor: Actor) {
    if (id === actor.user.id) throw new ForbiddenException('Segregation of duties: you cannot change your own roles');
    return this.db.transaction(async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!u) throw new NotFoundException('User not found');
      const before = await tx
        .select({ roleCode: roles.code, scope: userRoles.scope, companyId: userRoles.companyId, departmentId: userRoles.departmentId })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId))
        .where(eq(userRoles.userId, id));
      if (before.some((b) => b.roleCode === 'SUPER_ADMIN') && !actor.user.grants.some((g) => g.roleCode === 'SUPER_ADMIN')) {
        throw new ForbiddenException('Only a Super Administrator can change a Super Administrator');
      }
      const assignments = await this.validateAssignments(tx, list, actor.user, u.employeeId);
      await tx.delete(userRoles).where(eq(userRoles.userId, id));
      if (assignments.length) await tx.insert(userRoles).values(assignments.map((a) => ({ ...a, userId: id, grantedById: actor.user.id })));
      await this.audit.log(actor, { action: 'user.roles.update', entity: 'user', entityId: id, before, after: list }, tx);
      return { ok: true };
    });
  }

  async resetPassword(id: string, actor: Actor) {
    if (id === actor.user.id) throw new ForbiddenException('Use Change password for your own account');
    const temp = temporaryPassword();
    const hash = await bcrypt.hash(temp, BCRYPT_ROUNDS);
    return this.db.transaction(async (tx) => {
      const [u] = await tx.update(users).set({ passwordHash: hash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, id)).returning({ id: users.id });
      if (!u) throw new NotFoundException('User not found');
      await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)));
      await this.audit.log(actor, { action: 'user.password.reset', entity: 'user', entityId: id }, tx);
      return { temporaryPassword: temp };
    });
  }

  async unlock(id: string, actor: Actor) {
    await this.db.update(users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, id));
    await this.audit.log(actor, { action: 'user.unlock', entity: 'user', entityId: id });
    return { ok: true };
  }

  // ── Roles ──

  async listRoles() {
    const rs = await this.db.select().from(roles).orderBy(asc(roles.name));
    const rp = await this.db.select().from(rolePermissions);
    const holders = await this.db.select({ roleId: userRoles.roleId, n: count() }).from(userRoles).groupBy(userRoles.roleId);
    return rs.map((r) => ({
      ...r,
      permissions: rp.filter((p) => p.roleId === r.id).map((p) => p.permissionCode).sort(),
      userCount: holders.find((h) => h.roleId === r.id)?.n ?? 0,
    }));
  }

  listPermissions() {
    return this.db.select().from(permissions).orderBy(asc(permissions.module), asc(permissions.code));
  }

  private checkPermissions(list: string[]) {
    const bad = list.filter((p) => !(ALL_PERMISSIONS as string[]).includes(p));
    if (bad.length) throw new BadRequestException(`Unknown permissions: ${bad.join(', ')}`);
  }

  async createRole(dto: RoleDto, actor: Actor) {
    this.checkPermissions(dto.permissions);
    return this.db.transaction(async (tx) => {
      const [exists] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.code, dto.code));
      if (exists) throw new ConflictException('Role code already exists');
      const [r] = await tx.insert(roles).values({ code: dto.code, name: dto.name, description: dto.description ?? null }).returning();
      if (dto.permissions.length) await tx.insert(rolePermissions).values(dto.permissions.map((p) => ({ roleId: r.id, permissionCode: p })));
      await this.audit.log(actor, { action: 'role.create', entity: 'role', entityId: r.id, after: dto }, tx);
      return r;
    });
  }

  async updateRole(id: string, dto: UpdateRoleDto, actor: Actor) {
    this.checkPermissions(dto.permissions);
    return this.db.transaction(async (tx) => {
      const [r] = await tx.select().from(roles).where(eq(roles.id, id)).for('update');
      if (!r) throw new NotFoundException('Role not found');
      if (r.code === 'SUPER_ADMIN') throw new ForbiddenException('The Super Administrator role always has every permission');
      if (actor.user.grants.some((g) => g.roleCode === r.code)) throw new ForbiddenException('Segregation of duties: you cannot edit a role you hold');
      const before = (await tx.select().from(rolePermissions).where(eq(rolePermissions.roleId, id))).map((p) => p.permissionCode).sort();
      await tx.update(roles).set({ name: dto.name ?? r.name, description: dto.description ?? r.description }).where(eq(roles.id, id));
      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
      if (dto.permissions.length) await tx.insert(rolePermissions).values(dto.permissions.map((p) => ({ roleId: id, permissionCode: p })));
      await this.audit.log(actor, { action: 'role.update', entity: 'role', entityId: id, before: { name: r.name, permissions: before }, after: { name: dto.name ?? r.name, permissions: [...dto.permissions].sort() } }, tx);
      return { ok: true };
    });
  }

  // ── Audit trail ──

  async auditLog(user: AuthUser, q: Record<string, string | undefined>) {
    const { page, pageSize, offset } = paging(q);
    const ids = await this.access.companyIds(user, 'audit.read');
    const where = and(
      ids === null ? undefined : ids.length ? inArray(auditLogs.companyId, ids) : sql`false`,
      q.action ? ilike(auditLogs.action, likePattern(q.action)) : undefined,
      q.entity ? eq(auditLogs.entity, q.entity) : undefined,
      q.entityId ? eq(auditLogs.entityId, q.entityId) : undefined,
      q.user ? ilike(auditLogs.userEmail, likePattern(q.user)) : undefined,
      q.from ? gte(auditLogs.occurredAt, new Date(`${q.from}T00:00:00+08:00`)) : undefined,
      q.to ? lte(auditLogs.occurredAt, new Date(`${q.to}T23:59:59.999+08:00`)) : undefined,
    );
    const [items, [{ total }]] = await Promise.all([
      this.db.select().from(auditLogs).where(where).orderBy(desc(auditLogs.id)).limit(pageSize).offset(offset),
      this.db.select({ total: count() }).from(auditLogs).where(where),
    ]);
    return { items, total, page, pageSize };
  }
}
