import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/client';
import { departments, employees, roles, rolePermissions, userRoles } from '../db/schema';
import type { PermissionCode } from './permissions';
import type { AuthUser, Grant, Scope } from './types';

/**
 * Resolves what a user may see. Every role assignment carries a scope:
 *   GROUP      all companies
 *   COMPANY    one legal entity
 *   DEPARTMENT one department
 *   TEAM       the user's direct and indirect reports
 *   SELF       the user's own employee record
 * A user's reach for a permission is the union of the scopes of the
 * assignments whose role carries that permission.
 */
@Injectable()
export class AccessService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async loadGrants(userId: string): Promise<Grant[]> {
    const rows = await this.db
      .select({
        assignmentId: userRoles.id,
        roleCode: roles.code,
        scope: userRoles.scope,
        companyId: userRoles.companyId,
        departmentId: userRoles.departmentId,
        permission: rolePermissions.permissionCode,
      })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
      .where(eq(userRoles.userId, userId));
    const byAssignment = new Map<string, Grant>();
    for (const r of rows) {
      let g = byAssignment.get(r.assignmentId);
      if (!g) {
        g = { roleCode: r.roleCode, scope: r.scope as Scope, companyId: r.companyId, departmentId: r.departmentId, permissions: new Set() };
        byAssignment.set(r.assignmentId, g);
      }
      if (r.permission) g.permissions.add(r.permission as PermissionCode);
    }
    return [...byAssignment.values()];
  }

  private grantsFor(user: AuthUser, perm: PermissionCode) {
    return user.grants.filter((g) => g.permissions.has(perm));
  }

  /**
   * SQL condition on the employees table for the employees this user may act
   * on with `perm`. Returns undefined when unrestricted.
   */
  employeeCondition(user: AuthUser, perm: PermissionCode): SQL | undefined {
    const grants = this.grantsFor(user, perm);
    if (grants.some((g) => g.scope === 'GROUP')) return undefined;
    const parts: SQL[] = [];
    for (const g of grants) {
      if (g.scope === 'COMPANY' && g.companyId) parts.push(eq(employees.companyId, g.companyId));
      else if (g.scope === 'DEPARTMENT' && g.departmentId) parts.push(eq(employees.departmentId, g.departmentId));
      else if (g.scope === 'TEAM' && user.employeeId) parts.push(teamCondition(user.employeeId));
      else if (g.scope === 'SELF' && user.employeeId) parts.push(eq(employees.id, user.employeeId));
    }
    if (parts.length === 0) return sql`false`;
    return parts.length === 1 ? parts[0] : or(...parts);
  }

  /** Company ids reachable with `perm`; null means every company. */
  async companyIds(user: AuthUser, perm: PermissionCode): Promise<string[] | null> {
    const grants = this.grantsFor(user, perm);
    if (grants.some((g) => g.scope === 'GROUP')) return null;
    const ids = new Set<string>();
    const deptIds: string[] = [];
    for (const g of grants) {
      if (g.companyId) ids.add(g.companyId);
      if (g.departmentId) deptIds.push(g.departmentId);
    }
    if (deptIds.length) {
      const ds = await this.db.select({ companyId: departments.companyId }).from(departments).where(inArray(departments.id, deptIds));
      ds.forEach((d) => ids.add(d.companyId));
    }
    if (grants.some((g) => g.scope === 'TEAM' || g.scope === 'SELF') && user.employeeId) {
      const [me] = await this.db.select({ companyId: employees.companyId }).from(employees).where(eq(employees.id, user.employeeId));
      if (me) ids.add(me.companyId);
    }
    return [...ids];
  }

  /**
   * Condition for organization-level records (requisitions, vacancies, payroll runs, …)
   * that carry a company and optionally a department. TEAM and SELF grants do not reach them.
   */
  orgCondition(user: AuthUser, perm: PermissionCode, companyCol: Parameters<typeof eq>[0], departmentCol?: Parameters<typeof eq>[0]): SQL | undefined {
    const grants = this.grantsFor(user, perm);
    if (grants.some((g) => g.scope === 'GROUP')) return undefined;
    const parts: SQL[] = [];
    for (const g of grants) {
      if (g.scope === 'COMPANY' && g.companyId) parts.push(eq(companyCol, g.companyId));
      else if (g.scope === 'DEPARTMENT' && g.departmentId && departmentCol) parts.push(eq(departmentCol, g.departmentId));
    }
    if (!parts.length) return sql`false`;
    return parts.length === 1 ? parts[0] : or(...parts);
  }

  /** Whether the user holds `perm` over this company/department. */
  coversOrg(user: AuthUser, perm: PermissionCode, companyId: string, departmentId?: string | null): boolean {
    return this.grantsFor(user, perm).some(
      (g) => g.scope === 'GROUP' || (g.scope === 'COMPANY' && g.companyId === companyId) || (g.scope === 'DEPARTMENT' && !!departmentId && g.departmentId === departmentId),
    );
  }

  assertOrg(user: AuthUser, perm: PermissionCode, companyId: string, departmentId?: string | null) {
    if (!this.coversOrg(user, perm, companyId, departmentId)) throw new ForbiddenException('This company or department is outside your access scope');
  }

  async canAccessEmployee(user: AuthUser, perm: PermissionCode, employeeId: string): Promise<boolean> {
    const cond = this.employeeCondition(user, perm);
    const [row] = await this.db
      .select({ id: employees.id })
      .from(employees)
      .where(cond ? and(eq(employees.id, employeeId), cond) : eq(employees.id, employeeId))
      .limit(1);
    return !!row;
  }

  /** Throws 404 (not 403) for out-of-scope records so their existence is not disclosed. */
  async assertEmployee(user: AuthUser, perm: PermissionCode, employeeId: string) {
    if (!(await this.canAccessEmployee(user, perm, employeeId))) throw new NotFoundException('Employee not found');
  }

  async assertCompany(user: AuthUser, perm: PermissionCode, companyId: string) {
    const ids = await this.companyIds(user, perm);
    if (ids && !ids.includes(companyId)) throw new ForbiddenException('This company is outside your access scope');
  }
}

/** Employees reporting to `managerId`, directly or indirectly. */
export function teamCondition(managerId: string): SQL {
  return sql`${employees.id} in (
    with recursive team as (
      select id from employees where supervisor_id = ${managerId}
      union
      select e.id from employees e join team t on e.supervisor_id = t.id
    ) select id from team)`;
}
