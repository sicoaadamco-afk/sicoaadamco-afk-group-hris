import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import { departments, employeePersonal, employees, onboardingChecklists, onboardingTasks, onboardingTemplates, positions, users, type OnboardingTaskTemplate } from '../../db/tables';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { hasPermission, type AuthUser } from '../../common/types';
import { EmployeesService } from '../employees/employees.service';
import { NotificationsService } from '../workflow/notifications.service';
import type { Actor } from '../workflow/workflow.service';

/** Which roles complete tasks for each owner group. HIRING_DEPT = the new hire's supervisor or department head. */
export const OWNER_ROLES: Record<string, string[]> = {
  HR: ['HR_OFFICER', 'HR_MANAGER', 'GROUP_HR_ADMIN', 'RECRUITMENT_OFFICER'],
  IT: ['IT_SUPPORT', 'SUPER_ADMIN'],
  ADMIN: ['ADMIN_SERVICES'],
  PAYROLL: ['PAYROLL_OFFICER'],
  HIRING_DEPT: ['DEPARTMENT_HEAD', 'DEPARTMENT_SUPERVISOR'],
};

export const DEFAULT_TASKS: OnboardingTaskTemplate[] = [
  { title: 'Collect pre-employment requirements (SSS, PhilHealth, Pag-IBIG, TIN, NBI, medical)', ownerGroup: 'HR', dueDays: -3 },
  { title: 'Sign employment contract', ownerGroup: 'HR', dueDays: 0 },
  { title: 'Employee handbook and company policy acknowledgment', ownerGroup: 'HR', dueDays: 1 },
  { title: 'Create system and email accounts', ownerGroup: 'IT', dueDays: 0 },
  { title: 'Issue laptop or equipment and record accountability', ownerGroup: 'IT', dueDays: 1 },
  { title: 'Issue company ID and uniform', ownerGroup: 'ADMIN', dueDays: 3 },
  { title: 'Department orientation', ownerGroup: 'HIRING_DEPT', dueDays: 1 },
  { title: 'Job-specific training plan', ownerGroup: 'HIRING_DEPT', dueDays: 14 },
  { title: 'Enroll in payroll and statutory contributions', ownerGroup: 'PAYROLL', dueDays: 7 },
];

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

@Injectable()
export class OnboardingService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly employees: EmployeesService,
  ) {}

  onModuleInit() {
    // Every new employee gets a checklist.
    this.employees.onCreated(async (tx, employeeId, actor) => void (await this.createChecklist(tx, employeeId, actor)));
  }

  async createChecklist(tx: Tx, employeeId: string, actor: Actor) {
    const [e] = await tx.select().from(employees).where(eq(employees.id, employeeId));
    const templates = await tx.select().from(onboardingTemplates).where(and(eq(onboardingTemplates.isActive, true), or(isNull(onboardingTemplates.companyId), eq(onboardingTemplates.companyId, e.companyId))));
    const tpl = templates.find((t) => t.companyId === e.companyId) ?? templates[0];
    const tasks = tpl?.tasks ?? DEFAULT_TASKS;
    const [c] = await tx.insert(onboardingChecklists).values({ employeeId, templateId: tpl?.id ?? null, coordinatorUserId: actor.user.id, startDate: e.dateHired }).returning();
    await tx.insert(onboardingTasks).values(tasks.map((t, i) => ({ checklistId: c.id, title: t.title, ownerGroup: t.ownerGroup, dueDate: addDays(e.dateHired, t.dueDays), sortOrder: i })));
    for (const group of [...new Set(tasks.map((t) => t.ownerGroup))]) {
      if (group === 'HIRING_DEPT') continue;
      const holders = await this.notifications.roleHolders(OWNER_ROLES[group] ?? [], e.companyId, e.departmentId, tx);
      await this.notifications.notify(holders, { type: 'onboarding.task', title: 'New hire onboarding tasks assigned to your team', link: '/onboarding' }, tx);
    }
    return c;
  }

  /** Can the user complete tasks of this owner group for this employee? */
  private async canDo(user: AuthUser, group: string, e: typeof employees.$inferSelect) {
    if (hasPermission(user, 'onboarding.manage') && this.access.coversOrg(user, 'onboarding.manage', e.companyId, e.departmentId)) return true;
    if (!hasPermission(user, 'onboarding.task')) return false;
    if (group === 'HIRING_DEPT') {
      if (user.employeeId && e.supervisorId === user.employeeId) return true;
      const [d] = await this.db.select({ head: departments.headEmployeeId }).from(departments).where(eq(departments.id, e.departmentId));
      return !!user.employeeId && d?.head === user.employeeId;
    }
    const roles = OWNER_ROLES[group] ?? [];
    return user.grants.some((g) => roles.includes(g.roleCode) && (g.scope === 'GROUP' || (g.scope === 'COMPANY' && g.companyId === e.companyId) || (g.scope === 'DEPARTMENT' && g.departmentId === e.departmentId)));
  }

  async list(user: AuthUser, q: { status?: string }) {
    const rows = await this.db
      .select({ c: onboardingChecklists, e: employees, first: employeePersonal.firstName, last: employeePersonal.lastName, position: positions.title, department: departments.name })
      .from(onboardingChecklists)
      .innerJoin(employees, eq(employees.id, onboardingChecklists.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(positions, eq(positions.id, employees.positionId))
      .where(q.status ? eq(onboardingChecklists.status, q.status) : eq(onboardingChecklists.status, 'IN_PROGRESS'))
      .orderBy(desc(onboardingChecklists.startDate))
      .limit(200);
    const ids = rows.map((r) => r.c.id);
    const tasks = ids.length ? await this.db.select().from(onboardingTasks).where(inArray(onboardingTasks.checklistId, ids)).orderBy(asc(onboardingTasks.sortOrder)) : [];
    const out = [];
    for (const r of rows) {
      const mine = tasks.filter((t) => t.checklistId === r.c.id);
      const allowedGroups = new Set<string>();
      for (const g of [...new Set(mine.map((t) => t.ownerGroup))]) if (await this.canDo(user, g, r.e)) allowedGroups.add(g);
      const canSee = allowedGroups.size > 0 || (hasPermission(user, 'employee.read') && (await this.access.canAccessEmployee(user, 'employee.read', r.e.id)));
      if (!canSee) continue;
      out.push({
        id: r.c.id,
        status: r.c.status,
        startDate: r.c.startDate,
        employee: { id: r.e.id, employeeNo: r.e.employeeNo, name: `${r.last}, ${r.first}`, position: r.position, department: r.department },
        done: mine.filter((t) => t.status !== 'PENDING').length,
        total: mine.length,
        tasks: mine.map((t) => ({ ...t, canComplete: allowedGroups.has(t.ownerGroup) && r.c.status !== 'COMPLETED', overdue: t.status === 'PENDING' && t.dueDate < new Date().toISOString().slice(0, 10) })),
      });
    }
    return out;
  }

  async completeTask(user: AuthUser, taskId: string, status: 'DONE' | 'NOT_APPLICABLE' | 'PENDING', remarks: string | undefined, actor: Actor) {
    const [t] = await this.db.select({ t: onboardingTasks, c: onboardingChecklists, e: employees }).from(onboardingTasks).innerJoin(onboardingChecklists, eq(onboardingChecklists.id, onboardingTasks.checklistId)).innerJoin(employees, eq(employees.id, onboardingChecklists.employeeId)).where(eq(onboardingTasks.id, taskId));
    if (!t) throw new NotFoundException('Task not found');
    if (!(await this.canDo(user, t.t.ownerGroup, t.e))) throw new ForbiddenException('This task belongs to another team');
    if (t.e.id === user.employeeId) throw new ForbiddenException('You cannot complete onboarding tasks for yourself');
    return this.db.transaction(async (tx) => {
      await tx.update(onboardingTasks).set({ status, remarks: remarks ?? null, completedById: status === 'PENDING' ? null : user.id, completedAt: status === 'PENDING' ? null : new Date() }).where(eq(onboardingTasks.id, taskId));
      const [{ open }] = await tx.select({ open: sql<number>`count(*) filter (where ${onboardingTasks.status} = 'PENDING')::int` }).from(onboardingTasks).where(eq(onboardingTasks.checklistId, t.c.id));
      await tx.update(onboardingChecklists).set({ status: open ? 'IN_PROGRESS' : 'COMPLETED', completedAt: open ? null : new Date() }).where(eq(onboardingChecklists.id, t.c.id));
      await this.audit.log(actor, { action: 'onboarding.task', entity: 'onboarding_task', entityId: taskId, companyId: t.e.companyId, before: { status: t.t.status }, after: { status }, remarks }, tx);
      return { checklistStatus: open ? 'IN_PROGRESS' : 'COMPLETED' };
    });
  }

  /** Onboarding completion report. */
  async report(user: AuthUser) {
    const all = [...(await this.list(user, { status: 'IN_PROGRESS' })), ...(await this.list(user, { status: 'COMPLETED' }))];
    const today = new Date().toISOString().slice(0, 10);
    const byGroup: Record<string, { total: number; done: number; overdue: number }> = {};
    for (const c of all) for (const t of c.tasks) {
      const g = (byGroup[t.ownerGroup] ??= { total: 0, done: 0, overdue: 0 });
      g.total++;
      if (t.status !== 'PENDING') g.done++;
      else if (t.dueDate < today) g.overdue++;
    }
    return { checklists: all.length, completed: all.filter((c) => c.status === 'COMPLETED').length, byGroup };
  }

  listTemplates() {
    return this.db.select().from(onboardingTemplates).orderBy(asc(onboardingTemplates.name));
  }

  async saveTemplate(id: string | null, dto: { name: string; companyId?: string | null; tasks: OnboardingTaskTemplate[]; isActive?: boolean }, actor: Actor) {
    for (const t of dto.tasks) if (!OWNER_ROLES[t.ownerGroup]) throw new BadRequestException(`Unknown owner group ${t.ownerGroup}`);
    if (!dto.tasks.length) throw new BadRequestException('Add at least one task');
    const values = { name: dto.name, companyId: dto.companyId || null, tasks: dto.tasks, isActive: dto.isActive ?? true };
    const [row] = id ? await this.db.update(onboardingTemplates).set(values).where(eq(onboardingTemplates.id, id)).returning() : await this.db.insert(onboardingTemplates).values(values).returning();
    if (!row) throw new NotFoundException('Template not found');
    await this.audit.log(actor, { action: id ? 'onboarding.template.update' : 'onboarding.template.create', entity: 'onboarding_template', entityId: row.id, after: row });
    return row;
  }

  /** Users who could coordinate (for pickers). */
  coordinators() {
    return this.db.select({ id: users.id, name: users.displayName }).from(users).where(eq(users.isActive, true)).orderBy(asc(users.displayName)).limit(500);
  }
}
