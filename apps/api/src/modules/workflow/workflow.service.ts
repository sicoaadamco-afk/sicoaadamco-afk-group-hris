import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import {
  approvalActions,
  approvalRequests,
  departments,
  employeePersonal,
  employees,
  users,
  workflowDefinitions,
  type RequestStep,
  type WorkflowStep,
} from '../../db/tables';
import { AuditService, type AuditActor } from '../../common/audit.service';
import { teamCondition } from '../../common/access.service';
import { hasPermission, type AuthUser } from '../../common/types';
import { paging } from '../../common/util';
import { NotificationsService } from './notifications.service';

/** Fallback when a supervisor or department head cannot be resolved. */
const HR_APPROVERS = 'HR_MANAGER,GROUP_HR_ADMIN';

export type Actor = AuditActor & { user: AuthUser };
export type ApprovalRequest = typeof approvalRequests.$inferSelect;

export interface SubmitInput {
  transactionType: string;
  entityId: string;
  title: string;
  summary?: Record<string, unknown>;
  companyId: string;
  departmentId?: string | null;
  employeeId?: string | null;
  amount?: number | null;
  /** Link shown in notifications, e.g. /leave */
  link?: string;
}

/** Module callbacks run inside the decision's transaction. */
export interface WorkflowHandler {
  onApproved(tx: Tx, req: ApprovalRequest, actor: Actor): Promise<void>;
  onRejected?(tx: Tx, req: ApprovalRequest, actor: Actor): Promise<void>;
  onCancelled?(tx: Tx, req: ApprovalRequest, actor: Actor): Promise<void>;
}

export const TRANSACTION_TYPES: Record<string, string> = {
  MANPOWER_REQUEST: 'Manpower request',
  JOB_OFFER: 'Job offer',
  LEAVE: 'Leave application',
  OVERTIME: 'Overtime request',
  OFFICIAL_BUSINESS: 'Official business',
  ATTENDANCE_CORRECTION: 'Attendance correction',
  PAYROLL_RUN: 'Payroll run',
  LOAN: 'Employee loan',
  SALARY_ADJUSTMENT: 'Salary adjustment',
  MOVEMENT: 'Employee movement',
  TRAINING_REQUEST: 'Training request',
  EVALUATION: 'Performance evaluation',
  DISCIPLINARY_DECISION: 'Disciplinary decision',
  RESIGNATION: 'Resignation',
  FINAL_PAY: 'Final pay',
};

/**
 * Configurable multi-level approvals.
 * - Definitions are chosen per transaction type, company and amount (most specific wins).
 * - Steps name an approver: the subject's immediate supervisor, the department head,
 *   or any holder of a role whose scope covers the request.
 * - Segregation of duties: the requester, the subject employee and anyone who already
 *   decided an earlier step of the same request cannot act on it.
 */
@Injectable()
export class WorkflowService {
  private handlers = new Map<string, WorkflowHandler>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  register(type: string, handler: WorkflowHandler) {
    this.handlers.set(type, handler);
  }

  async definitionFor(tx: Tx, type: string, companyId: string, amount?: number | null) {
    const defs = await tx
      .select()
      .from(workflowDefinitions)
      .where(and(eq(workflowDefinitions.transactionType, type), eq(workflowDefinitions.isActive, true), or(isNull(workflowDefinitions.companyId), eq(workflowDefinitions.companyId, companyId))));
    const fits = defs.filter((d) => d.minAmount === null || (amount ?? 0) >= Number(d.minAmount));
    fits.sort((a, b) => (a.companyId ? 0 : 1) - (b.companyId ? 0 : 1) || Number(b.minAmount ?? -1) - Number(a.minAmount ?? -1));
    return fits[0] ?? null;
  }

  private async userForEmployee(tx: Tx, employeeId: string | null | undefined) {
    if (!employeeId) return null;
    const [u] = await tx.select({ id: users.id }).from(users).where(and(eq(users.employeeId, employeeId), eq(users.isActive, true)));
    return u?.id ?? null;
  }

  /** Resolves supervisor and department-head steps to a user now; falls back to HR when nobody qualifies. */
  private async resolveSteps(tx: Tx, steps: WorkflowStep[], input: SubmitInput, requesterId: string): Promise<RequestStep[]> {
    const out: RequestStep[] = [];
    let subjectSupervisor: string | null = null;
    if (input.employeeId) {
      const [e] = await tx.select({ supervisorId: employees.supervisorId }).from(employees).where(eq(employees.id, input.employeeId));
      subjectSupervisor = e?.supervisorId ?? null;
    }
    let deptHead: string | null = null;
    if (input.departmentId) {
      const [d] = await tx.select({ head: departments.headEmployeeId }).from(departments).where(eq(departments.id, input.departmentId));
      deptHead = d?.head ?? null;
    }
    const subjectUser = await this.userForEmployee(tx, input.employeeId);
    const taken = new Set([requesterId, subjectUser].filter(Boolean) as string[]);
    for (const s of steps) {
      if (s.approver.type === 'ROLE') {
        out.push({ ...s, assigneeUserId: null });
        continue;
      }
      const emp = s.approver.type === 'SUPERVISOR' ? subjectSupervisor : deptHead;
      const uid = await this.userForEmployee(tx, emp);
      // The requester is this approver (e.g. a department head filing a manpower request): their filing is their approval.
      if (uid && uid === requesterId) continue;
      if (uid && !taken.has(uid) && !out.some((o) => o.assigneeUserId === uid)) {
        out.push({ ...s, assigneeUserId: uid });
      } else if (s.approver.type === 'SUPERVISOR' && deptHead) {
        const head = await this.userForEmployee(tx, deptHead);
        if (head && !taken.has(head) && !out.some((o) => o.assigneeUserId === head)) out.push({ ...s, name: `${s.name} (department head)`, assigneeUserId: head });
        else out.push({ name: `${s.name} (HR)`, approver: { type: 'ROLE', roleCode: HR_APPROVERS }, assigneeUserId: null });
      } else {
        out.push({ name: `${s.name} (HR)`, approver: { type: 'ROLE', roleCode: HR_APPROVERS }, assigneeUserId: null });
      }
    }
    return out;
  }

  async submit(tx: Tx, input: SubmitInput, actor: Actor) {
    const def = await this.definitionFor(tx, input.transactionType, input.companyId, input.amount);
    if (!def) throw new BadRequestException(`No approval workflow is configured for ${TRANSACTION_TYPES[input.transactionType] ?? input.transactionType}. Ask the HR administrator to set one up.`);
    const steps = await this.resolveSteps(tx, def.steps, input, actor.user.id);
    const prefix = input.transactionType.split('_').map((w) => w[0]).join('').slice(0, 3);
    const [req] = await tx
      .insert(approvalRequests)
      .values({
        referenceNo: `${prefix}-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`,
        transactionType: input.transactionType,
        entityId: input.entityId,
        title: input.title,
        summary: { ...(input.summary ?? {}), link: input.link ?? null },
        companyId: input.companyId,
        departmentId: input.departmentId ?? null,
        employeeId: input.employeeId ?? null,
        amount: input.amount != null ? String(input.amount) : null,
        requestedById: actor.user.id,
        workflowId: def.id,
        steps,
      })
      .returning();
    await tx.insert(approvalActions).values({ requestId: req.id, stepIndex: 0, action: 'SUBMIT', actorId: actor.user.id });
    await this.audit.log(actor, { action: 'approval.submit', entity: 'approval_request', entityId: req.id, companyId: req.companyId, approvalRef: req.referenceNo, after: { type: req.transactionType, title: req.title } }, tx);
    if (!steps.length) {
      // Every step was satisfied by the requester's own authority.
      const [done] = await tx.update(approvalRequests).set({ status: 'APPROVED', completedAt: new Date() }).where(eq(approvalRequests.id, req.id)).returning();
      await this.handlers.get(req.transactionType)?.onApproved(tx, done, actor);
      return done;
    }
    await this.notifyCurrent(tx, req);
    return req;
  }

  /** Can this user act on the current step? */
  async canAct(user: AuthUser, req: ApprovalRequest, tx: Tx = this.db): Promise<boolean> {
    if (req.status !== 'PENDING') return false;
    if (req.requestedById === user.id) return false;
    if (req.employeeId && req.employeeId === user.employeeId) return false;
    if (req.steps.some((s, i) => i < req.currentStep && s.decidedById === user.id)) return false;
    const step = req.steps[req.currentStep];
    if (!step) return false;
    if (step.assigneeUserId) return step.assigneeUserId === user.id;
    const codes = (step.approver.roleCode ?? '').split(',');
    for (const g of user.grants.filter((x) => codes.includes(x.roleCode))) {
      if (g.scope === 'GROUP') return true;
      if (g.scope === 'COMPANY' && g.companyId === req.companyId) return true;
      if (g.scope === 'DEPARTMENT' && g.departmentId && g.departmentId === req.departmentId) return true;
      if (g.scope === 'TEAM' && user.employeeId && req.employeeId) {
        const [r] = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.id, req.employeeId), teamCondition(user.employeeId)));
        if (r) return true;
      }
    }
    return false;
  }

  private async notifyCurrent(tx: Tx, req: ApprovalRequest) {
    const step = req.steps[req.currentStep];
    if (!step) return;
    let recipients: string[] = [];
    if (step.assigneeUserId) recipients = [step.assigneeUserId];
    else if (step.approver.roleCode) recipients = await this.notifications.roleHolders(step.approver.roleCode.split(','), req.companyId, req.departmentId, tx);
    recipients = recipients.filter((u) => u !== req.requestedById);
    await this.notifications.notify(
      recipients,
      { type: 'approval.pending', title: `Approval needed: ${req.title}`, body: `${TRANSACTION_TYPES[req.transactionType] ?? req.transactionType} ${req.referenceNo}, step ${req.currentStep + 1}: ${step.name}`, link: `/approvals?ref=${req.referenceNo}` },
      tx,
    );
  }

  async decide(id: string, decision: 'APPROVE' | 'REJECT', remarks: string | undefined, actor: Actor) {
    if (decision === 'REJECT' && (!remarks || remarks.trim().length < 3)) throw new BadRequestException('Give a reason for rejecting');
    return this.db.transaction(async (tx) => {
      const [req] = await tx.select().from(approvalRequests).where(eq(approvalRequests.id, id)).for('update');
      if (!req) throw new NotFoundException('Request not found');
      if (req.status !== 'PENDING') throw new ConflictException(`This request is already ${req.status.toLowerCase()}`);
      if (!(await this.canAct(actor.user, req, tx))) {
        if (req.requestedById === actor.user.id || req.employeeId === actor.user.employeeId) throw new ForbiddenException('Segregation of duties: you cannot decide on your own request or your own record');
        throw new ForbiddenException('You are not an approver for the current step');
      }
      const steps = [...req.steps];
      steps[req.currentStep] = { ...steps[req.currentStep], decidedById: actor.user.id, decidedAt: new Date().toISOString(), decision: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' };
      const last = req.currentStep >= steps.length - 1;
      const status = decision === 'REJECT' ? 'REJECTED' : last ? 'APPROVED' : 'PENDING';
      const [updated] = await tx
        .update(approvalRequests)
        .set({ steps, status, currentStep: decision === 'APPROVE' && !last ? req.currentStep + 1 : req.currentStep, completedAt: status === 'PENDING' ? null : new Date() })
        .where(eq(approvalRequests.id, id))
        .returning();
      await tx.insert(approvalActions).values({ requestId: id, stepIndex: req.currentStep, action: decision, actorId: actor.user.id, remarks: remarks ?? null });
      await this.audit.log(actor, { action: `approval.${decision.toLowerCase()}`, entity: 'approval_request', entityId: id, companyId: req.companyId, approvalRef: req.referenceNo, remarks, after: { step: req.currentStep + 1, status } }, tx);

      const handler = this.handlers.get(req.transactionType);
      if (status === 'APPROVED') await handler?.onApproved(tx, updated, actor);
      if (status === 'REJECTED') await handler?.onRejected?.(tx, updated, actor);
      if (status === 'PENDING') await this.notifyCurrent(tx, updated);
      else
        await this.notifications.notify(
          [req.requestedById],
          { type: 'approval.decided', title: `${status === 'APPROVED' ? 'Approved' : 'Rejected'}: ${req.title}`, body: remarks ?? undefined, link: (req.summary?.link as string) ?? '/approvals' },
          tx,
        );
      return { status, currentStep: updated.currentStep };
    });
  }

  /** The requester withdraws a pending request. */
  async cancel(id: string, actor: Actor, tx?: Tx) {
    const run = async (t: Tx) => {
      const [req] = await t.select().from(approvalRequests).where(eq(approvalRequests.id, id)).for('update');
      if (!req || req.requestedById !== actor.user.id) throw new NotFoundException('Request not found');
      if (req.status !== 'PENDING') throw new ConflictException('Only pending requests can be withdrawn');
      const [updated] = await t.update(approvalRequests).set({ status: 'CANCELLED', completedAt: new Date() }).where(eq(approvalRequests.id, id)).returning();
      await t.insert(approvalActions).values({ requestId: id, stepIndex: req.currentStep, action: 'CANCEL', actorId: actor.user.id });
      await this.audit.log(actor, { action: 'approval.cancel', entity: 'approval_request', entityId: id, companyId: req.companyId, approvalRef: req.referenceNo }, t);
      await this.handlers.get(req.transactionType)?.onCancelled?.(t, updated, actor);
      return { status: 'CANCELLED' };
    };
    return tx ? run(tx) : this.db.transaction(run);
  }

  /** Cancels the pending request attached to an entity (used when a module withdraws a record). */
  async cancelForEntity(tx: Tx, type: string, entityId: string, actor: Actor) {
    const [req] = await tx.select().from(approvalRequests).where(and(eq(approvalRequests.transactionType, type), eq(approvalRequests.entityId, entityId), eq(approvalRequests.status, 'PENDING')));
    if (req) await this.cancel(req.id, actor, tx);
  }

  async reassign(id: string, toUserId: string, remarks: string | undefined, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [req] = await tx.select().from(approvalRequests).where(eq(approvalRequests.id, id)).for('update');
      if (!req || req.status !== 'PENDING') throw new NotFoundException('Pending request not found');
      const admin = hasPermission(actor.user, 'workflow.manage');
      if (!admin && !(await this.canAct(actor.user, req, tx))) throw new ForbiddenException('Only the current approver or a workflow administrator can reassign');
      const [target] = await tx.select({ id: users.id, employeeId: users.employeeId, isActive: users.isActive }).from(users).where(eq(users.id, toUserId));
      if (!target?.isActive) throw new BadRequestException('Choose an active user');
      if (target.id === req.requestedById || (req.employeeId && target.employeeId === req.employeeId)) throw new BadRequestException('The requester or the employee concerned cannot approve this request');
      const steps = [...req.steps];
      steps[req.currentStep] = { ...steps[req.currentStep], assigneeUserId: toUserId };
      const [updated] = await tx.update(approvalRequests).set({ steps }).where(eq(approvalRequests.id, id)).returning();
      await tx.insert(approvalActions).values({ requestId: id, stepIndex: req.currentStep, action: 'REASSIGN', actorId: actor.user.id, reassignedToId: toUserId, remarks: remarks ?? null });
      await this.audit.log(actor, { action: 'approval.reassign', entity: 'approval_request', entityId: id, companyId: req.companyId, approvalRef: req.referenceNo, after: { toUserId }, remarks }, tx);
      await this.notifyCurrent(tx, updated);
      return { ok: true };
    });
  }

  private async decorate(rows: ApprovalRequest[], user: AuthUser) {
    if (!rows.length) return [];
    const reqIds = rows.map((r) => r.requestedById);
    const empIds = rows.map((r) => r.employeeId).filter(Boolean) as string[];
    const [people, subjects] = await Promise.all([
      this.db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, reqIds)),
      empIds.length
        ? this.db.select({ id: employees.id, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName }).from(employees).innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id)).where(inArray(employees.id, empIds))
        : Promise.resolve([]),
    ]);
    return Promise.all(
      rows.map(async (r) => {
        const s = subjects.find((x) => x.id === r.employeeId);
        return {
          ...r,
          typeLabel: TRANSACTION_TYPES[r.transactionType] ?? r.transactionType,
          requestedBy: people.find((p) => p.id === r.requestedById)?.name ?? '',
          employee: s ? { id: s.id, employeeNo: s.employeeNo, name: `${s.last}, ${s.first}` } : null,
          canAct: await this.canAct(user, r),
          canCancel: r.status === 'PENDING' && r.requestedById === user.id,
        };
      }),
    );
  }

  /** Requests waiting for this user's decision. */
  async inbox(user: AuthUser) {
    const companies = new Set(user.grants.map((g) => g.companyId).filter(Boolean));
    const group = user.grants.some((g) => g.scope === 'GROUP');
    const rows = await this.db
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.status, 'PENDING'),
          group
            ? undefined
            : or(
                sql`${approvalRequests.steps} -> ${approvalRequests.currentStep} ->> 'assigneeUserId' = ${user.id}`,
                companies.size ? inArray(approvalRequests.companyId, [...companies] as string[]) : sql`false`,
                user.employeeId ? teamSubject(user.employeeId) : sql`false`,
              ),
        ),
      )
      .orderBy(asc(approvalRequests.createdAt))
      .limit(500);
    const out = await this.decorate(rows, user);
    return out.filter((r) => r.canAct);
  }

  async list(user: AuthUser, q: Record<string, string | undefined>) {
    const { page, pageSize, offset } = paging(q);
    const mine = q.mine === 'true' || !hasPermission(user, 'workflow.manage');
    const where = and(
      mine ? eq(approvalRequests.requestedById, user.id) : undefined,
      q.status ? inArray(approvalRequests.status, q.status.split(',') as never) : undefined,
      q.type ? eq(approvalRequests.transactionType, q.type) : undefined,
      q.ref ? eq(approvalRequests.referenceNo, q.ref) : undefined,
    );
    const rows = await this.db.select().from(approvalRequests).where(where).orderBy(desc(approvalRequests.createdAt)).limit(pageSize).offset(offset);
    const [{ n }] = await this.db.select({ n: sql<number>`count(*)::int` }).from(approvalRequests).where(where);
    return { items: await this.decorate(rows, user), total: n, page, pageSize };
  }

  async detail(id: string, user: AuthUser) {
    const [req] = await this.db.select().from(approvalRequests).where(eq(approvalRequests.id, id));
    if (!req) throw new NotFoundException('Request not found');
    const [d] = await this.decorate([req], user);
    const visible = d.canAct || req.requestedById === user.id || hasPermission(user, 'workflow.manage') || req.steps.some((s) => s.decidedById === user.id || s.assigneeUserId === user.id);
    if (!visible) throw new NotFoundException('Request not found');
    const actions = await this.db
      .select({ id: approvalActions.id, stepIndex: approvalActions.stepIndex, action: approvalActions.action, remarks: approvalActions.remarks, createdAt: approvalActions.createdAt, actor: users.displayName, reassignedToId: approvalActions.reassignedToId })
      .from(approvalActions)
      .innerJoin(users, eq(users.id, approvalActions.actorId))
      .where(eq(approvalActions.requestId, id))
      .orderBy(asc(approvalActions.createdAt));
    return { ...d, actions };
  }

  /** Latest request for an entity, for module screens. */
  async forEntity(type: string, entityId: string) {
    const [r] = await this.db.select().from(approvalRequests).where(and(eq(approvalRequests.transactionType, type), eq(approvalRequests.entityId, entityId))).orderBy(desc(approvalRequests.createdAt)).limit(1);
    return r ?? null;
  }

  // ── definitions ──
  listDefinitions() {
    return this.db.select().from(workflowDefinitions).orderBy(asc(workflowDefinitions.transactionType), asc(workflowDefinitions.minAmount));
  }

  async saveDefinition(id: string | null, dto: { transactionType: string; name: string; companyId?: string | null; minAmount?: string | null; steps: WorkflowStep[]; isActive?: boolean }, actor: Actor) {
    if (!TRANSACTION_TYPES[dto.transactionType]) throw new BadRequestException('Unknown transaction type');
    if (!dto.steps.length || dto.steps.length > 8) throw new BadRequestException('A workflow needs 1 to 8 steps');
    for (const s of dto.steps) {
      if (!['SUPERVISOR', 'DEPARTMENT_HEAD', 'ROLE'].includes(s.approver?.type)) throw new BadRequestException('Each step needs an approver type');
      if (s.approver.type === 'ROLE' && !s.approver.roleCode) throw new BadRequestException(`Step "${s.name}" needs a role`);
    }
    return this.db.transaction(async (tx) => {
      const values = { transactionType: dto.transactionType, name: dto.name, companyId: dto.companyId || null, minAmount: dto.minAmount || null, steps: dto.steps, isActive: dto.isActive ?? true };
      const [before] = id ? await tx.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, id)) : [undefined];
      if (id && !before) throw new NotFoundException('Workflow not found');
      const [row] = id ? await tx.update(workflowDefinitions).set(values).where(eq(workflowDefinitions.id, id)).returning() : await tx.insert(workflowDefinitions).values(values).returning();
      await this.audit.log(actor, { action: id ? 'workflow.update' : 'workflow.create', entity: 'workflow_definition', entityId: row.id, before: before ?? null, after: row }, tx);
      return row;
    });
  }
}

/** Requests whose subject employee is in this manager's reporting line. */
function teamSubject(managerId: string) {
  return sql`${approvalRequests.employeeId} in (
    with recursive team as (
      select id from employees where supervisor_id = ${managerId}
      union select e.id from employees e join team t on e.supervisor_id = t.id
    ) select id from team)`;
}
