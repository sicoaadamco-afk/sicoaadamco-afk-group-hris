import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, or, gte, sql } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { benefitEnrollments, benefitPlans, employeePersonal, employees, loanPayments, loans } from '../../db/tables';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { hasPermission, type AuthUser } from '../../common/types';
import { today } from '../../common/util';
import { WorkflowService, type Actor } from '../workflow/workflow.service';
import { r2 } from './payroll-calc';

const n = (v: unknown) => Number(v ?? 0);
/** Government loans are entered from the agency's approval; company loans and cash advances go through LOAN approval. */
const GOVERNMENT = ['SSS_SALARY', 'SSS_CALAMITY', 'PAGIBIG_MPL', 'PAGIBIG_CALAMITY'];
const KINDS = [...GOVERNMENT, 'COMPANY', 'CASH_ADVANCE'];

@Injectable()
export class LoansBenefitsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly workflow: WorkflowService,
  ) {}

  onModuleInit() {
    this.workflow.register('LOAN', {
      onApproved: async (tx, req) => void (await tx.update(loans).set({ status: 'ACTIVE' }).where(eq(loans.id, req.entityId))),
      onRejected: async (tx, req) => void (await tx.update(loans).set({ status: 'REJECTED' }).where(eq(loans.id, req.entityId))),
      onCancelled: async (tx, req) => void (await tx.update(loans).set({ status: 'CANCELLED' }).where(eq(loans.id, req.entityId))),
    });
  }

  // ───────── loans ─────────
  async createLoan(user: AuthUser, dto: { employeeId?: string; kind: string; principal: number; totalPayable?: number; amortization: number; startDate: string; externalRef?: string; purpose?: string }, actor: Actor) {
    const employeeId = dto.employeeId ?? user.employeeId;
    if (!employeeId) throw new BadRequestException('Your account is not linked to an employee record');
    if (!KINDS.includes(dto.kind)) throw new BadRequestException('Unknown loan type');
    const forSelf = employeeId === user.employeeId && !hasPermission(user, 'loan.manage');
    if (!forSelf) await this.access.assertEmployee(user, 'loan.manage', employeeId);
    if (forSelf && GOVERNMENT.includes(dto.kind)) throw new ForbiddenException('Government loans are recorded by payroll from the agency notice');
    const total = dto.totalPayable ?? dto.principal;
    if (dto.principal <= 0 || total < dto.principal) throw new BadRequestException('Check the principal and total payable');
    if (dto.amortization <= 0 || dto.amortization > total) throw new BadRequestException('Check the amortization per payroll');
    if (GOVERNMENT.includes(dto.kind) && !dto.externalRef) throw new BadRequestException('Enter the SSS or Pag-IBIG loan number');
    const [open] = await this.db.select({ ref: loans.referenceNo }).from(loans).where(and(eq(loans.employeeId, employeeId), eq(loans.kind, dto.kind), inArray(loans.status, ['FOR_APPROVAL', 'ACTIVE']), dto.externalRef ? eq(loans.externalRef, dto.externalRef) : undefined));
    if (open && (dto.kind === 'CASH_ADVANCE' || dto.externalRef)) throw new ConflictException(`Loan ${open.ref} is still open`);
    return this.db.transaction(async (tx) => {
      const y = today().slice(0, 4);
      const [{ seq }] = (await tx.execute<{ seq: number }>(sql`select count(*)::int + 1 as seq from loans where reference_no like ${`LN-${y}-%`}`)).rows;
      const needsApproval = !GOVERNMENT.includes(dto.kind);
      const [loan] = await tx
        .insert(loans)
        .values({ referenceNo: `LN-${y}-${String(seq).padStart(5, '0')}`, employeeId, kind: dto.kind, principal: String(dto.principal), totalPayable: String(total), amortization: String(dto.amortization), startDate: dto.startDate, status: needsApproval ? 'FOR_APPROVAL' : 'ACTIVE', externalRef: dto.externalRef ?? null, purpose: dto.purpose ?? null, requestedById: user.id })
        .returning();
      if (needsApproval) {
        const [e] = await tx.select({ companyId: employees.companyId, departmentId: employees.departmentId, first: employeePersonal.firstName, last: employeePersonal.lastName }).from(employees).innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id)).where(eq(employees.id, employeeId));
        await this.workflow.submit(tx, { transactionType: 'LOAN', entityId: loan.id, title: `${dto.kind === 'CASH_ADVANCE' ? 'Cash advance' : 'Company loan'}: ${e.last}, ${e.first}, ₱${dto.principal.toLocaleString('en-PH')}`, summary: { referenceNo: loan.referenceNo, principal: dto.principal, totalPayable: total, amortization: dto.amortization, startDate: dto.startDate, purpose: dto.purpose }, companyId: e.companyId, departmentId: e.departmentId, employeeId, amount: dto.principal, link: '/payroll?tab=loans' }, actor);
      }
      await this.audit.log(actor, { action: 'loan.create', entity: 'loan', entityId: loan.id, approvalRef: loan.referenceNo, after: loan }, tx);
      return loan;
    });
  }

  async listLoans(user: AuthUser, q: { employeeId?: string; status?: string; mine?: string }) {
    const mine = q.mine === 'true' || !hasPermission(user, 'loan.manage') && !hasPermission(user, 'payroll.read');
    const scope = mine ? eq(loans.employeeId, user.employeeId ?? '00000000-0000-0000-0000-000000000000') : this.access.employeeCondition(user, hasPermission(user, 'loan.manage') ? 'loan.manage' : 'payroll.read');
    const rows = await this.db
      .select({ l: loans, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName, paid: sql<string>`coalesce((select sum(amount) from loan_payments p where p.loan_id = ${loans.id}), 0)` })
      .from(loans)
      .innerJoin(employees, eq(employees.id, loans.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .where(and(scope, q.employeeId ? eq(loans.employeeId, q.employeeId) : undefined, q.status ? inArray(loans.status, q.status.split(',') as never) : undefined))
      .orderBy(desc(loans.createdAt))
      .limit(500);
    return rows.map((r) => ({ ...r.l, employeeNo: r.employeeNo, name: `${r.last}, ${r.first}`, paid: n(r.paid), balance: r2(n(r.l.totalPayable) - n(r.paid)) }));
  }

  async loanDetail(user: AuthUser, id: string) {
    const [l] = await this.db.select().from(loans).where(eq(loans.id, id));
    if (!l) throw new NotFoundException('Loan not found');
    if (l.employeeId !== user.employeeId) await this.access.assertEmployee(user, hasPermission(user, 'loan.manage') ? 'loan.manage' : 'payroll.read', l.employeeId);
    const payments = await this.db.select().from(loanPayments).where(eq(loanPayments.loanId, id)).orderBy(asc(loanPayments.createdAt));
    const paid = r2(payments.reduce((s, p) => s + n(p.amount), 0));
    return { ...l, payments, paid, balance: r2(n(l.totalPayable) - paid), approval: await this.workflow.forEntity('LOAN', id) };
  }

  /** Hold or resume deductions, record a manual payment, or waive the balance. */
  async loanAction(user: AuthUser, id: string, dto: { action: 'HOLD' | 'RESUME' | 'PAYMENT' | 'WAIVE'; amount?: number; remarks: string }, actor: Actor) {
    const d = await this.loanDetail(user, id);
    await this.access.assertEmployee(user, 'loan.manage', d.employeeId);
    if (!dto.remarks?.trim()) throw new BadRequestException('Enter the reason');
    await this.db.transaction(async (tx) => {
      if (dto.action === 'HOLD') {
        if (d.status !== 'ACTIVE') throw new ConflictException('Only active loans can be put on hold');
        await tx.update(loans).set({ status: 'ON_HOLD' }).where(eq(loans.id, id));
      } else if (dto.action === 'RESUME') {
        if (d.status !== 'ON_HOLD') throw new ConflictException('The loan is not on hold');
        await tx.update(loans).set({ status: 'ACTIVE' }).where(eq(loans.id, id));
      } else {
        if (!['ACTIVE', 'ON_HOLD'].includes(d.status)) throw new ConflictException('The loan is closed');
        const amount = dto.action === 'WAIVE' ? d.balance : n(dto.amount);
        if (amount <= 0 || amount > d.balance) throw new BadRequestException(`Enter an amount up to the balance of ₱${d.balance.toFixed(2)}`);
        await tx.insert(loanPayments).values({ loanId: id, amount: String(amount), kind: dto.action === 'WAIVE' ? 'WAIVER' : 'MANUAL', remarks: dto.remarks });
        if (r2(d.balance - amount) <= 0) await tx.update(loans).set({ status: 'PAID' }).where(eq(loans.id, id));
      }
      await this.audit.log(actor, { action: `loan.${dto.action.toLowerCase()}`, entity: 'loan', entityId: id, approvalRef: d.referenceNo, after: { amount: dto.amount ?? null }, remarks: dto.remarks }, tx);
    });
    return this.loanDetail(user, id);
  }

  // ───────── benefits ─────────
  listPlans() {
    return this.db.select().from(benefitPlans).orderBy(asc(benefitPlans.name));
  }

  async savePlan(id: string | null, dto: Partial<typeof benefitPlans.$inferInsert>, actor: Actor) {
    const [row] = id ? await this.db.update(benefitPlans).set(dto).where(eq(benefitPlans.id, id)).returning() : await this.db.insert(benefitPlans).values(dto as typeof benefitPlans.$inferInsert).returning();
    if (!row) throw new NotFoundException('Plan not found');
    await this.audit.log(actor, { action: id ? 'benefit_plan.update' : 'benefit_plan.create', entity: 'benefit_plan', entityId: row.id, after: row });
    return row;
  }

  async enrollments(user: AuthUser, q: { employeeId?: string; planId?: string }) {
    const own = q.employeeId && q.employeeId === user.employeeId;
    const rows = await this.db
      .select({ e: benefitEnrollments, plan: benefitPlans.name, kind: benefitPlans.kind, provider: benefitPlans.provider, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName })
      .from(benefitEnrollments)
      .innerJoin(benefitPlans, eq(benefitPlans.id, benefitEnrollments.planId))
      .innerJoin(employees, eq(employees.id, benefitEnrollments.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .where(and(own ? eq(benefitEnrollments.employeeId, user.employeeId!) : this.access.employeeCondition(user, 'benefit.manage'), q.employeeId ? eq(benefitEnrollments.employeeId, q.employeeId) : undefined, q.planId ? eq(benefitEnrollments.planId, q.planId) : undefined))
      .orderBy(desc(benefitEnrollments.startDate));
    return rows.map((r) => ({ ...r.e, plan: r.plan, kind: r.kind, provider: r.provider, employeeNo: r.employeeNo, name: `${r.last}, ${r.first}` }));
  }

  async enroll(dto: { planId: string; employeeId: string; startDate: string; dependents?: { name: string; relationship: string; birthDate?: string }[]; memberNo?: string }, actor: Actor) {
    await this.access.assertEmployee(actor.user, 'benefit.manage', dto.employeeId);
    const [p] = await this.db.select().from(benefitPlans).where(and(eq(benefitPlans.id, dto.planId), eq(benefitPlans.isActive, true)));
    if (!p) throw new BadRequestException('Unknown plan');
    if ((dto.dependents?.length ?? 0) > p.maxDependents) throw new BadRequestException(`${p.name} covers at most ${p.maxDependents} dependents`);
    const [dup] = await this.db.select({ id: benefitEnrollments.id }).from(benefitEnrollments).where(and(eq(benefitEnrollments.planId, dto.planId), eq(benefitEnrollments.employeeId, dto.employeeId), or(isNull(benefitEnrollments.endDate), gte(benefitEnrollments.endDate, dto.startDate))));
    if (dup) throw new ConflictException('The employee is already enrolled in this plan');
    const [row] = await this.db.insert(benefitEnrollments).values({ ...dto, dependents: dto.dependents ?? [], createdById: actor.user.id }).returning();
    await this.audit.log(actor, { action: 'benefit.enroll', entity: 'benefit_enrollment', entityId: row.id, after: { plan: p.code, startDate: dto.startDate, dependents: dto.dependents?.length ?? 0 } });
    return row;
  }

  async endEnrollment(id: string, endDate: string, actor: Actor) {
    const [e] = await this.db.select().from(benefitEnrollments).where(eq(benefitEnrollments.id, id));
    if (!e) throw new NotFoundException('Enrollment not found');
    await this.access.assertEmployee(actor.user, 'benefit.manage', e.employeeId);
    if (endDate < e.startDate) throw new BadRequestException('The end date is before the start date');
    const [row] = await this.db.update(benefitEnrollments).set({ endDate }).where(eq(benefitEnrollments.id, id)).returning();
    await this.audit.log(actor, { action: 'benefit.end', entity: 'benefit_enrollment', entityId: id, before: { endDate: e.endDate }, after: { endDate } });
    return row;
  }
}
