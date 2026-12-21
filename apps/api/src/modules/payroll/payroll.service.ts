import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import {
  attendanceDays,
  benefitEnrollments,
  benefitPlans,
  companies,
  compensation,
  departments,
  employeePersonal,
  employees,
  leaveApplications,
  leaveTypes,
  loanPayments,
  loans,
  payComponents,
  payrollAdjustments,
  payrollRuns,
  payslips,
  recurringItems,
  statutoryTables,
  type PayLine,
} from '../../db/tables';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { CryptoService } from '../../common/crypto.service';
import { RulesService } from '../../common/rules.service';
import { hasPermission, type AuthUser } from '../../common/types';
import { today } from '../../common/util';
import { NotificationsService } from '../workflow/notifications.service';
import { WorkflowService, type Actor } from '../workflow/workflow.service';
import { computePayslip, r2, rates, type DayRow, type ItemInput, type PayslipInput, type Tables } from './payroll-calc';

const n = (v: unknown) => Number(v ?? 0);
const NONE = '00000000-0000-0000-0000-000000000000';
export const STATUTORY_CODES = ['SSS', 'PHILHEALTH', 'PAGIBIG', 'WTAX_SEMI_MONTHLY', 'WTAX_MONTHLY', 'PREMIUMS', 'OTHER_BENEFITS_CEILING', 'PAYROLL_SETTINGS'] as const;

export interface RunDto {
  companyId: string;
  kind: 'REGULAR' | 'THIRTEENTH_MONTH' | 'OFF_CYCLE' | 'FINAL_PAY';
  periodStart: string;
  periodEnd: string;
  payDate: string;
  attendanceFrom?: string | null;
  attendanceTo?: string | null;
  employeeIds?: string[] | null;
}

@Injectable()
export class PayrollService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly rules: RulesService,
    private readonly workflow: WorkflowService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.workflow.register('PAYROLL_RUN', {
      onApproved: async (tx, req) => void (await tx.update(payrollRuns).set({ status: 'APPROVED' }).where(eq(payrollRuns.id, req.entityId))),
      onRejected: async (tx, req) => void (await tx.update(payrollRuns).set({ status: 'COMPUTED' }).where(eq(payrollRuns.id, req.entityId))),
      onCancelled: async (tx, req) => void (await tx.update(payrollRuns).set({ status: 'COMPUTED' }).where(eq(payrollRuns.id, req.entityId))),
    });
  }

  // ───────── statutory tables ─────────
  async table<T = Record<string, unknown>>(code: string, on: string, tx: Tx = this.db): Promise<T> {
    const [row] = await tx.select().from(statutoryTables).where(and(eq(statutoryTables.code, code), lte(statutoryTables.effectiveFrom, on))).orderBy(desc(statutoryTables.effectiveFrom)).limit(1);
    if (!row) throw new BadRequestException(`No ${code} table is in effect on ${on}. Add one under payroll settings.`);
    return row.data as T;
  }

  async tables(on: string, tx: Tx = this.db): Promise<Tables & { settings: { statutory: 'SPLIT' | 'FIRST' | 'SECOND' } }> {
    const [sss, philHealth, pagIbig, tax, premiums, ceiling, settings] = await Promise.all([
      this.table<Tables['sss']>('SSS', on, tx),
      this.table<Tables['philHealth']>('PHILHEALTH', on, tx),
      this.table<Tables['pagIbig']>('PAGIBIG', on, tx),
      this.table<Tables['tax']>('WTAX_SEMI_MONTHLY', on, tx),
      this.table<Tables['premiums']>('PREMIUMS', on, tx),
      this.table<{ amount: number }>('OTHER_BENEFITS_CEILING', on, tx),
      this.table<{ statutory: 'SPLIT' | 'FIRST' | 'SECOND' }>('PAYROLL_SETTINGS', on, tx),
    ]);
    return { sss, philHealth, pagIbig, tax, premiums, otherBenefitsCeiling: ceiling.amount, settings };
  }

  listTables() {
    return this.db.select().from(statutoryTables).orderBy(asc(statutoryTables.code), desc(statutoryTables.effectiveFrom));
  }

  async addTable(dto: { code: string; effectiveFrom: string; data: Record<string, unknown>; reference?: string }, actor: Actor) {
    if (!STATUTORY_CODES.includes(dto.code as never)) throw new BadRequestException('Unknown table');
    const [released] = await this.db.select({ id: payrollRuns.id }).from(payrollRuns).where(and(eq(payrollRuns.status, 'RELEASED'), gte(payrollRuns.periodEnd, dto.effectiveFrom))).limit(1);
    if (released) throw new ConflictException('Payroll has already been released on or after that date; use a later effective date');
    const [row] = await this.db.insert(statutoryTables).values({ ...dto, createdById: actor.user.id }).onConflictDoUpdate({ target: [statutoryTables.code, statutoryTables.effectiveFrom], set: { data: dto.data, reference: dto.reference } }).returning();
    await this.audit.log(actor, { action: 'statutory_table.save', entity: 'statutory_table', entityId: row.id, after: { code: row.code, effectiveFrom: row.effectiveFrom, reference: row.reference } });
    return row;
  }

  // ───────── components and recurring items ─────────
  listComponents() {
    return this.db.select().from(payComponents).orderBy(asc(payComponents.kind), asc(payComponents.sortOrder));
  }

  async saveComponent(id: string | null, dto: Partial<typeof payComponents.$inferInsert>, actor: Actor) {
    if (id) {
      const [c] = await this.db.select().from(payComponents).where(eq(payComponents.id, id));
      if (!c) throw new NotFoundException('Pay component not found');
      if (c.system) throw new ForbiddenException('System components are computed by the payroll engine');
    }
    const [row] = id ? await this.db.update(payComponents).set(dto).where(eq(payComponents.id, id)).returning() : await this.db.insert(payComponents).values({ ...(dto as typeof payComponents.$inferInsert), system: false }).returning();
    await this.audit.log(actor, { action: id ? 'pay_component.update' : 'pay_component.create', entity: 'pay_component', entityId: row.id, after: row });
    return row;
  }

  async listRecurring(user: AuthUser, employeeId: string) {
    await this.access.assertEmployee(user, 'payroll.read', employeeId);
    return this.db
      .select({ r: recurringItems, code: payComponents.code, name: payComponents.name, kind: payComponents.kind })
      .from(recurringItems)
      .innerJoin(payComponents, eq(payComponents.id, recurringItems.componentId))
      .where(eq(recurringItems.employeeId, employeeId))
      .orderBy(desc(recurringItems.startDate))
      .then((rows) => rows.map((x) => ({ ...x.r, code: x.code, name: x.name, kind: x.kind })));
  }

  async saveRecurring(id: string | null, dto: { employeeId: string; componentId: string; amount: number; startDate: string; endDate?: string | null; remarks?: string }, actor: Actor) {
    await this.access.assertEmployee(actor.user, 'payroll.manage', dto.employeeId);
    const [c] = await this.db.select().from(payComponents).where(eq(payComponents.id, dto.componentId));
    if (!c || c.system) throw new BadRequestException('Choose an allowance or deduction component');
    if (dto.endDate && dto.endDate < dto.startDate) throw new BadRequestException('The end date is before the start date');
    const values = { ...dto, amount: String(dto.amount), createdById: actor.user.id };
    const [row] = id ? await this.db.update(recurringItems).set(values).where(eq(recurringItems.id, id)).returning() : await this.db.insert(recurringItems).values(values).returning();
    await this.audit.log(actor, { action: id ? 'recurring_item.update' : 'recurring_item.create', entity: 'recurring_item', entityId: row.id, after: row });
    return row;
  }

  // ───────── compensation ─────────
  private maskComp(c: typeof compensation.$inferSelect) {
    const { bankAccountEnc, ...rest } = c;
    void bankAccountEnc;
    return { ...rest, bankAccount: c.bankAccountLast4 ? `•••• ${c.bankAccountLast4}` : null, ...rates({ id: c.id, payBasis: c.payBasis as 'MONTHLY', rate: n(c.rate), workDaysPerYear: c.workDaysPerYear, minimumWageEarner: c.minimumWageEarner, taxExempt: c.taxExempt }) };
  }

  async compensationHistory(user: AuthUser, employeeId: string) {
    if (employeeId !== user.employeeId) await this.access.assertEmployee(user, 'compensation.read', employeeId);
    const rows = await this.db.select().from(compensation).where(eq(compensation.employeeId, employeeId)).orderBy(desc(compensation.effectiveFrom));
    return rows.map((r) => this.maskComp(r));
  }

  async currentCompensation(employeeId: string, on: string, tx: Tx = this.db) {
    const [c] = await tx.select().from(compensation).where(and(eq(compensation.employeeId, employeeId), lte(compensation.effectiveFrom, on))).orderBy(desc(compensation.effectiveFrom)).limit(1);
    return c ?? null;
  }

  /** Direct entry for hiring and corrections. Raises go through the SALARY_ADJUSTMENT workflow (Phase 7). */
  async setCompensation(dto: { employeeId: string; effectiveFrom: string; payBasis: string; rate: number; workDaysPerYear?: number; minimumWageEarner?: boolean; taxExempt?: boolean; payMethod?: string; bankName?: string | null; bankAccount?: string | null; reason: string; approvalRef?: string | null }, actor: Actor, tx: Tx = this.db) {
    await this.access.assertEmployee(actor.user, 'compensation.manage', dto.employeeId);
    if (!['HIRE', 'CORRECTION', 'SALARY_ADJUSTMENT', 'PROMOTION', 'REGULARIZATION', 'TRANSFER'].includes(dto.reason)) throw new BadRequestException('Unknown reason');
    if (['SALARY_ADJUSTMENT', 'PROMOTION'].includes(dto.reason) && !dto.approvalRef) throw new BadRequestException('Salary adjustments and promotions need an approved request');
    if (dto.rate <= 0) throw new BadRequestException('Enter the pay rate');
    const [released] = await tx
      .select({ id: payslips.id })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .where(and(eq(payslips.employeeId, dto.employeeId), eq(payrollRuns.status, 'RELEASED'), gte(payrollRuns.periodEnd, dto.effectiveFrom)))
      .limit(1);
    if (released && dto.reason === 'CORRECTION') throw new ConflictException('Payroll was already released for that date. Use a later effective date and an adjustment for the difference.');
    const prev = await this.currentCompensation(dto.employeeId, dto.effectiveFrom, tx);
    const bank = dto.bankAccount === undefined ? { bankAccountEnc: prev?.bankAccountEnc ?? null, bankAccountLast4: prev?.bankAccountLast4 ?? null } : dto.bankAccount ? { bankAccountEnc: this.crypto.encrypt(dto.bankAccount.replace(/\s/g, '')), bankAccountLast4: CryptoService.last4(dto.bankAccount) } : { bankAccountEnc: null, bankAccountLast4: null };
    const values = {
      employeeId: dto.employeeId,
      effectiveFrom: dto.effectiveFrom,
      payBasis: dto.payBasis,
      rate: String(dto.rate),
      workDaysPerYear: dto.workDaysPerYear ?? prev?.workDaysPerYear ?? 261,
      minimumWageEarner: dto.minimumWageEarner ?? prev?.minimumWageEarner ?? false,
      taxExempt: dto.taxExempt ?? prev?.taxExempt ?? false,
      payMethod: dto.payMethod ?? prev?.payMethod ?? 'BANK',
      bankName: dto.bankName === undefined ? (prev?.bankName ?? null) : dto.bankName,
      ...bank,
      reason: dto.reason,
      approvalRef: dto.approvalRef ?? null,
      createdById: actor.user.id,
    };
    const [row] = await tx.insert(compensation).values(values).onConflictDoUpdate({ target: [compensation.employeeId, compensation.effectiveFrom], set: values }).returning();
    await this.audit.log(actor, { action: 'compensation.set', entity: 'compensation', entityId: row.id, approvalRef: dto.approvalRef ?? null, before: prev ? { rate: prev.rate, payBasis: prev.payBasis, effectiveFrom: prev.effectiveFrom } : null, after: { rate: row.rate, payBasis: row.payBasis, effectiveFrom: row.effectiveFrom, reason: row.reason, bankChanged: dto.bankAccount !== undefined } }, tx);
    return this.maskComp(row);
  }

  // ───────── runs ─────────
  private async assertRun(user: AuthUser, id: string, perm: 'payroll.read' | 'payroll.manage', tx: Tx = this.db) {
    const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, id));
    if (!run || !this.access.coversOrg(user, perm, run.companyId)) throw new NotFoundException('Payroll run not found');
    return run;
  }

  async listRuns(user: AuthUser, q: { companyId?: string; year?: string; status?: string }) {
    return this.db
      .select({ r: payrollRuns, company: companies.code, headcount: sql<number>`(select count(*)::int from payslips p where p.run_id = ${payrollRuns.id})` })
      .from(payrollRuns)
      .innerJoin(companies, eq(companies.id, payrollRuns.companyId))
      .where(and(this.access.orgCondition(user, 'payroll.read', payrollRuns.companyId), q.companyId ? eq(payrollRuns.companyId, q.companyId) : undefined, q.year ? sql`extract(year from ${payrollRuns.periodEnd}) = ${Number(q.year)}` : undefined, q.status ? inArray(payrollRuns.status, q.status.split(',') as never) : undefined))
      .orderBy(desc(payrollRuns.periodEnd), desc(payrollRuns.createdAt))
      .limit(200)
      .then((rows) => rows.map((x) => ({ ...x.r, company: x.company, headcount: x.headcount })));
  }

  async createRun(dto: RunDto, actor: Actor) {
    this.access.assertOrg(actor.user, 'payroll.manage', dto.companyId);
    if (dto.periodEnd < dto.periodStart) throw new BadRequestException('The period ends before it starts');
    if (dto.payDate < dto.periodStart) throw new BadRequestException('The pay date is before the period');
    if ((dto.kind === 'OFF_CYCLE' || dto.kind === 'FINAL_PAY') && !dto.employeeIds?.length) throw new BadRequestException('Choose the employees for this run');
    const cutoff = dto.kind === 'REGULAR' ? (Number(dto.periodEnd.slice(8, 10)) <= 15 ? 'FIRST' : 'SECOND') : null;
    if (dto.kind === 'REGULAR') {
      const [dup] = await this.db.select({ ref: payrollRuns.referenceNo }).from(payrollRuns).where(and(eq(payrollRuns.companyId, dto.companyId), eq(payrollRuns.kind, 'REGULAR'), ne(payrollRuns.status, 'CANCELLED'), lte(payrollRuns.periodStart, dto.periodEnd), gte(payrollRuns.periodEnd, dto.periodStart)));
      if (dup) throw new ConflictException(`Payroll ${dup.ref} already covers part of this period`);
    }
    return this.db.transaction(async (tx) => {
      const [co] = await tx.select({ code: companies.code }).from(companies).where(eq(companies.id, dto.companyId));
      const prefix = `PR-${co.code}-${dto.periodEnd.slice(0, 7).replace('-', '')}`;
      const [{ seq }] = (await tx.execute<{ seq: number }>(sql`select count(*)::int + 1 as seq from payroll_runs where reference_no like ${prefix + '-%'}`)).rows;
      const [run] = await tx
        .insert(payrollRuns)
        .values({ ...dto, referenceNo: `${prefix}-${seq}`, cutoff, attendanceFrom: dto.attendanceFrom ?? dto.periodStart, attendanceTo: dto.attendanceTo ?? dto.periodEnd, employeeIds: dto.employeeIds ?? null, createdById: actor.user.id })
        .returning();
      await this.audit.log(actor, { action: 'payroll.create', entity: 'payroll_run', entityId: run.id, companyId: run.companyId, approvalRef: run.referenceNo, after: run }, tx);
      return run;
    });
  }

  /** Employees paid in a run: active during the period, with a pay rate. */
  private async population(tx: Tx, run: typeof payrollRuns.$inferSelect) {
    const separated = await this.rules.separatedStatuses();
    return tx
      .select({ id: employees.id, status: employees.status, separationDate: employees.separationDate, dateHired: employees.dateHired })
      .from(employees)
      .where(
        and(
          eq(employees.companyId, run.companyId),
          run.employeeIds?.length ? inArray(employees.id, run.employeeIds) : undefined,
          lte(employees.dateHired, run.periodEnd),
          run.kind === 'FINAL_PAY' ? undefined : or(sql`${employees.separationDate} is null`, gte(employees.separationDate, run.periodStart)),
          run.kind === 'FINAL_PAY' || run.kind === 'THIRTEENTH_MONTH' ? undefined : or(sql`${employees.status} not in ${separated}`, gte(employees.separationDate, run.periodStart)),
          run.kind === 'FINAL_PAY' ? undefined : isNull(employees.archivedAt),
        ),
      );
  }

  async compute(user: AuthUser, id: string, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const run = await this.assertRun(user, id, 'payroll.manage', tx);
      if (!['DRAFT', 'COMPUTED'].includes(run.status)) throw new ConflictException('Only draft or computed payroll can be recomputed');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'payroll:' + run.id}))`);
      const tables = await this.tables(run.periodEnd, tx);
      const pop = await this.population(tx, run);
      const ids = pop.map((p) => p.id);
      const warnings: { employeeId: string; message: string }[] = [];
      await tx.delete(payslips).where(eq(payslips.runId, run.id));
      if (!ids.length) {
        const [r] = await tx.update(payrollRuns).set({ status: 'COMPUTED', totals: { headcount: 0 }, warnings, computedAt: new Date(), computedById: user.id }).where(eq(payrollRuns.id, run.id)).returning();
        return r;
      }
      const year = Number(run.periodEnd.slice(0, 4));
      const from = run.attendanceFrom ?? run.periodStart;
      const to = run.attendanceTo ?? run.periodEnd;
      // Attendance with paid/unpaid leave.
      const days = await tx
        .select({ d: attendanceDays, paid: leaveTypes.paid })
        .from(attendanceDays)
        .leftJoin(leaveApplications, eq(leaveApplications.id, attendanceDays.leaveApplicationId))
        .leftJoin(leaveTypes, eq(leaveTypes.id, leaveApplications.leaveTypeId))
        .where(and(inArray(attendanceDays.employeeId, ids), gte(attendanceDays.date, from), lte(attendanceDays.date, to)));
      const notValidated = new Set(days.filter((d) => !d.d.validatedAt).map((d) => d.d.employeeId));
      const comps = await tx.select().from(compensation).where(and(inArray(compensation.employeeId, ids), lte(compensation.effectiveFrom, run.periodEnd))).orderBy(desc(compensation.effectiveFrom));
      const recurring = await tx
        .select({ r: recurringItems, c: payComponents })
        .from(recurringItems)
        .innerJoin(payComponents, eq(payComponents.id, recurringItems.componentId))
        .where(and(inArray(recurringItems.employeeId, ids), lte(recurringItems.startDate, run.periodEnd), or(isNull(recurringItems.endDate), gte(recurringItems.endDate, run.periodStart))));
      const adjustments = await tx.select({ a: payrollAdjustments, c: payComponents }).from(payrollAdjustments).innerJoin(payComponents, eq(payComponents.id, payrollAdjustments.componentId)).where(eq(payrollAdjustments.runId, run.id));
      const benefits = await tx
        .select({ e: benefitEnrollments, p: benefitPlans })
        .from(benefitEnrollments)
        .innerJoin(benefitPlans, eq(benefitPlans.id, benefitEnrollments.planId))
        .where(and(inArray(benefitEnrollments.employeeId, ids), lte(benefitEnrollments.startDate, run.periodEnd), or(isNull(benefitEnrollments.endDate), gte(benefitEnrollments.endDate, run.periodStart))));
      const activeLoans = await tx
        .select({ l: loans, paid: sql<string>`coalesce((select sum(amount) from loan_payments p where p.loan_id = ${loans.id}), 0)` })
        .from(loans)
        .where(and(inArray(loans.employeeId, ids), eq(loans.status, 'ACTIVE'), lte(loans.startDate, run.payDate)));
      const ytdRows = await tx.execute<{ employee_id: string; basic: string; other: string; thirteenth: string }>(sql`
        select p.employee_id, sum(p.basic_pay) as basic,
          coalesce(sum((select sum((l->>'amount')::numeric) from jsonb_array_elements(p.lines) l where l->>'code' = '13TH' or (l->>'code') in (select code from pay_components where other_benefit))), 0) as other,
          coalesce(sum((select sum((l->>'amount')::numeric) from jsonb_array_elements(p.lines) l where l->>'code' = '13TH')), 0) as thirteenth
        from payslips p join payroll_runs r on r.id = p.run_id
        where r.status = 'RELEASED' and extract(year from r.period_end) = ${year} and p.employee_id in ${ids} and r.id <> ${run.id}
        group by p.employee_id`);
      const ytd = new Map(ytdRows.rows.map((r) => [r.employee_id, { basic: n(r.basic), otherBenefits: n(r.other), thirteenthPaid: n(r.thirteenth) }]));

      const totals = { headcount: 0, basic: 0, gross: 0, deductions: 0, tax: 0, net: 0, employerCost: 0, sssEe: 0, sssEr: 0, phicEe: 0, phicEr: 0, hdmfEe: 0, hdmfEr: 0 };
      for (const p of pop) {
        const c = comps.find((x) => x.employeeId === p.id);
        if (!c) {
          warnings.push({ employeeId: p.id, message: 'No pay rate on file; not included' });
          continue;
        }
        if (run.kind === 'REGULAR' && notValidated.has(p.id)) warnings.push({ employeeId: p.id, message: 'Attendance for the cutoff is not validated yet' });
        const empDays: DayRow[] = days
          .filter((d) => d.d.employeeId === p.id)
          .map((d) => ({ status: d.d.status, holidayKind: d.d.holidayKind, restDay: d.d.restDay, workedMinutes: d.d.workedMinutes, lateMinutes: d.d.lateMinutes, undertimeMinutes: d.d.undertimeMinutes, overtimeMinutes: d.d.overtimeMinutes, nightDiffMinutes: d.d.nightDiffMinutes, leaveDays: n(d.d.leaveDays), leavePaid: d.paid ?? true }));
        // Mid-period hires and separations: monthly salary is prorated by calendar days employed.
        const span = (x: string, y: string) => Math.round((Date.parse(y) - Date.parse(x)) / 86_400_000) + 1;
        const empFrom = p.dateHired > run.periodStart ? p.dateHired : run.periodStart;
        const empTo = p.separationDate && p.separationDate < run.periodEnd ? p.separationDate : run.periodEnd;
        const employedFraction = run.kind === 'REGULAR' && c.payBasis === 'MONTHLY' ? Math.max(0, span(empFrom, empTo)) / span(run.periodStart, run.periodEnd) : 1;
        if (employedFraction < 1) warnings.push({ employeeId: p.id, message: `Salary prorated for ${span(empFrom, empTo)} of ${span(run.periodStart, run.periodEnd)} days employed` });
        const items: ItemInput[] = [
          ...recurring.filter((x) => x.r.employeeId === p.id && run.kind === 'REGULAR').map((x) => ({ code: x.c.code, name: x.c.name, kind: x.c.kind as 'EARNING', amount: n(x.r.amount), taxable: x.c.taxable, deMinimis: x.c.deMinimis, otherBenefit: x.c.otherBenefit, partOfBasic: x.c.partOfBasic })),
          ...adjustments.filter((x) => x.a.employeeId === p.id).map((x) => ({ code: x.c.code, name: `${x.c.name}${x.a.remarks ? ` (${x.a.remarks})` : ''}`, kind: x.c.kind as 'EARNING', amount: n(x.a.amount), taxable: x.c.taxable, deMinimis: x.c.deMinimis, otherBenefit: x.c.otherBenefit, partOfBasic: x.c.partOfBasic })),
          ...benefits
            .filter((x) => x.e.employeeId === p.id && run.kind === 'REGULAR')
            .map((x) => ({ code: 'BENEFIT', name: x.p.name, kind: 'DEDUCTION' as const, amount: r2(n(x.p.employeeShare) + n(x.p.dependentCost) * (x.e.dependents?.length ?? 0)), taxable: false, deMinimis: false, otherBenefit: false, partOfBasic: false, ref: x.p.id }))
            .filter((x) => x.amount > 0),
        ];
        const input: PayslipInput = {
          comp: { id: c.id, payBasis: c.payBasis as 'MONTHLY', rate: n(c.rate), workDaysPerYear: c.workDaysPerYear, minimumWageEarner: c.minimumWageEarner, taxExempt: c.taxExempt },
          kind: run.kind as PayslipInput['kind'],
          statutory: tables.settings.statutory,
          cutoff: run.cutoff as 'FIRST' | null,
          days: run.kind === 'REGULAR' || run.kind === 'FINAL_PAY' ? empDays : [],
          periodFraction: run.kind === 'REGULAR' ? 0.5 * employedFraction : 0,
          items,
          loans: activeLoans.filter((l) => l.l.employeeId === p.id).map((l) => ({ id: l.l.id, name: `${l.l.kind.replace(/_/g, ' ')} loan ${l.l.referenceNo}`, amortization: n(l.l.amortization), balance: r2(n(l.l.totalPayable) - n(l.paid)) })),
          ytd: ytd.get(p.id) ?? { basic: 0, otherBenefits: 0, thirteenthPaid: 0 },
          tables,
        };
        const res = computePayslip(input);
        await tx.insert(payslips).values({
          runId: run.id,
          employeeId: p.id,
          compensationId: c.id,
          basicPay: String(res.basicPay),
          grossPay: String(res.grossPay),
          taxableIncome: String(res.taxableIncome),
          withholdingTax: String(res.withholdingTax),
          totalDeductions: String(res.totalDeductions),
          netPay: String(res.netPay),
          employerCost: String(res.employerCost),
          lines: res.lines,
          attendance: res.attendance,
          warnings: res.warnings,
        });
        res.warnings.forEach((w) => warnings.push({ employeeId: p.id, message: w }));
        const line = (code: string) => res.lines.filter((l) => l.code === code).reduce((s, l) => s + l.amount, 0);
        totals.headcount++;
        totals.basic += res.basicPay;
        totals.gross += res.grossPay;
        totals.deductions += res.totalDeductions;
        totals.tax += res.withholdingTax;
        totals.net += res.netPay;
        totals.employerCost += res.employerCost;
        totals.sssEe += line('SSS');
        totals.sssEr += line('SSS_ER');
        totals.phicEe += line('PHIC');
        totals.phicEr += line('PHIC_ER');
        totals.hdmfEe += line('HDMF');
        totals.hdmfEr += line('HDMF_ER');
      }
      const rounded = Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, r2(v)]));
      const [r] = await tx.update(payrollRuns).set({ status: 'COMPUTED', totals: rounded, warnings, computedAt: new Date(), computedById: user.id }).where(eq(payrollRuns.id, run.id)).returning();
      await this.audit.log(actor, { action: 'payroll.compute', entity: 'payroll_run', entityId: run.id, companyId: run.companyId, approvalRef: run.referenceNo, after: rounded }, tx);
      return r;
    });
  }

  async submit(user: AuthUser, id: string, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const run = await this.assertRun(user, id, 'payroll.manage', tx);
      if (run.status !== 'COMPUTED') throw new ConflictException('Compute the payroll before submitting it');
      await tx.update(payrollRuns).set({ status: 'FOR_APPROVAL' }).where(eq(payrollRuns.id, run.id));
      await this.workflow.submit(tx, { transactionType: 'PAYROLL_RUN', entityId: run.id, title: `Payroll ${run.referenceNo}: ${run.periodStart} to ${run.periodEnd}`, summary: { ...(run.totals ?? {}), warnings: run.warnings?.length ?? 0 }, companyId: run.companyId, amount: run.totals?.net ?? null, link: `/payroll/${run.id}` }, actor);
      return { ok: true };
    });
  }

  /** Release: posts loan payments, locks attendance, and publishes payslips. Payslips are immutable afterwards. */
  async release(user: AuthUser, id: string, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const run = await this.assertRun(user, id, 'payroll.manage', tx);
      if (run.status !== 'APPROVED') throw new ConflictException('Only approved payroll can be released');
      const slips = await tx.select().from(payslips).where(eq(payslips.runId, run.id));
      for (const s of slips) {
        for (const l of s.lines.filter((x) => x.code === 'LOAN' && x.ref)) await tx.insert(loanPayments).values({ loanId: l.ref!, payslipId: s.id, runId: run.id, amount: String(l.amount), kind: run.kind === 'FINAL_PAY' ? 'FINAL_PAY' : 'PAYROLL' });
      }
      await tx.execute(sql`update loans l set status = 'PAID' where l.status = 'ACTIVE' and l.total_payable <= (select coalesce(sum(amount), 0) from loan_payments p where p.loan_id = l.id)`);
      if (run.kind === 'REGULAR') {
        await tx.execute(sql`update attendance_days set validated_at = coalesce(validated_at, now()) where date between ${run.attendanceFrom ?? run.periodStart} and ${run.attendanceTo ?? run.periodEnd} and employee_id in (select employee_id from payslips where run_id = ${run.id})`);
      }
      const [r] = await tx.update(payrollRuns).set({ status: 'RELEASED', releasedAt: new Date(), releasedById: user.id }).where(eq(payrollRuns.id, run.id)).returning();
      const owners = (await tx.execute<{ id: string }>(sql`select u.id from users u join payslips p on p.employee_id = u.employee_id where p.run_id = ${run.id} and u.is_active`)).rows.map((x) => x.id);
      await this.notifications.notify(owners, { type: 'payslip.released', title: `Your payslip for ${run.periodStart} to ${run.periodEnd} is available`, link: '/me?tab=pay', dedupeKey: `payslip:${run.id}` }, tx);
      await this.audit.log(actor, { action: 'payroll.release', entity: 'payroll_run', entityId: run.id, companyId: run.companyId, approvalRef: run.referenceNo, after: run.totals }, tx);
      return r;
    });
  }

  async cancelRun(user: AuthUser, id: string, actor: Actor) {
    const run = await this.assertRun(user, id, 'payroll.manage');
    if (!['DRAFT', 'COMPUTED'].includes(run.status)) throw new ConflictException('Only draft or computed payroll can be cancelled');
    await this.db.update(payrollRuns).set({ status: 'CANCELLED' }).where(eq(payrollRuns.id, id));
    await this.audit.log(actor, { action: 'payroll.cancel', entity: 'payroll_run', entityId: id, companyId: run.companyId, approvalRef: run.referenceNo });
    return { ok: true };
  }

  async addAdjustment(user: AuthUser, runId: string, dto: { employeeId: string; componentId: string; amount: number; remarks: string }, actor: Actor) {
    const run = await this.assertRun(user, runId, 'payroll.manage');
    if (!['DRAFT', 'COMPUTED'].includes(run.status)) throw new ConflictException('This payroll is locked');
    const [e] = await this.db.select({ companyId: employees.companyId }).from(employees).where(eq(employees.id, dto.employeeId));
    if (!e || e.companyId !== run.companyId) throw new BadRequestException('The employee is not in this company');
    const [c] = await this.db.select().from(payComponents).where(eq(payComponents.id, dto.componentId));
    if (!c || c.system) throw new BadRequestException('Choose an earning or deduction component');
    if (dto.amount <= 0) throw new BadRequestException('Enter a positive amount');
    const [row] = await this.db.insert(payrollAdjustments).values({ runId, ...dto, amount: String(dto.amount), createdById: user.id }).returning();
    await this.db.update(payrollRuns).set({ status: 'DRAFT' }).where(eq(payrollRuns.id, runId));
    await this.audit.log(actor, { action: 'payroll.adjustment', entity: 'payroll_run', entityId: runId, companyId: run.companyId, approvalRef: run.referenceNo, after: row, remarks: dto.remarks });
    return row;
  }

  async removeAdjustment(user: AuthUser, runId: string, adjId: string, actor: Actor) {
    const run = await this.assertRun(user, runId, 'payroll.manage');
    if (!['DRAFT', 'COMPUTED'].includes(run.status)) throw new ConflictException('This payroll is locked');
    const [row] = await this.db.delete(payrollAdjustments).where(and(eq(payrollAdjustments.id, adjId), eq(payrollAdjustments.runId, runId))).returning();
    if (!row) throw new NotFoundException('Adjustment not found');
    await this.db.update(payrollRuns).set({ status: 'DRAFT' }).where(eq(payrollRuns.id, runId));
    await this.audit.log(actor, { action: 'payroll.adjustment.remove', entity: 'payroll_run', entityId: runId, before: row });
    return { ok: true };
  }

  async runDetail(user: AuthUser, id: string) {
    const run = await this.assertRun(user, id, 'payroll.read');
    const slips = await this.db
      .select({ p: payslips, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName, department: departments.name })
      .from(payslips)
      .innerJoin(employees, eq(employees.id, payslips.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(payslips.runId, id))
      .orderBy(asc(employeePersonal.lastName));
    const adjustments = await this.db.select({ a: payrollAdjustments, code: payComponents.code, name: payComponents.name, kind: payComponents.kind }).from(payrollAdjustments).innerJoin(payComponents, eq(payComponents.id, payrollAdjustments.componentId)).where(eq(payrollAdjustments.runId, id));
    const approval = await this.workflow.forEntity('PAYROLL_RUN', id);
    return {
      ...run,
      approval,
      adjustments: adjustments.map((x) => ({ ...x.a, code: x.code, name: x.name, kind: x.kind })),
      payslips: slips.map((s) => ({ ...s.p, employeeNo: s.employeeNo, name: `${s.last}, ${s.first}`, department: s.department })),
    };
  }

  // ───────── payslips ─────────
  async myPayslips(user: AuthUser) {
    return this.db
      .select({ id: payslips.id, runId: payrollRuns.id, referenceNo: payrollRuns.referenceNo, kind: payrollRuns.kind, periodStart: payrollRuns.periodStart, periodEnd: payrollRuns.periodEnd, payDate: payrollRuns.payDate, grossPay: payslips.grossPay, netPay: payslips.netPay, viewedAt: payslips.viewedAt })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .where(and(eq(payslips.employeeId, user.employeeId ?? NONE), eq(payrollRuns.status, 'RELEASED')))
      .orderBy(desc(payrollRuns.payDate));
  }

  async payslip(user: AuthUser, id: string, actor: Actor) {
    const [row] = await this.db
      .select({ p: payslips, r: payrollRuns, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName, department: departments.name, company: companies.name })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .innerJoin(employees, eq(employees.id, payslips.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .where(eq(payslips.id, id));
    if (!row) throw new NotFoundException('Payslip not found');
    const own = row.p.employeeId === user.employeeId;
    if (own && row.r.status !== 'RELEASED') throw new NotFoundException('Payslip not found');
    if (!own && !(hasPermission(user, 'payroll.read') && this.access.coversOrg(user, 'payroll.read', row.r.companyId))) throw new NotFoundException('Payslip not found');
    if (own && !row.p.viewedAt) await this.db.update(payslips).set({ viewedAt: new Date() }).where(eq(payslips.id, id));
    if (!own) await this.audit.log(actor, { action: 'payslip.view', entity: 'payslip', entityId: id, companyId: row.r.companyId, approvalRef: row.r.referenceNo });
    return { ...row.p, run: { id: row.r.id, referenceNo: row.r.referenceNo, kind: row.r.kind, periodStart: row.r.periodStart, periodEnd: row.r.periodEnd, payDate: row.r.payDate, status: row.r.status }, employeeNo: row.employeeNo, name: `${row.last}, ${row.first}`, department: row.department, company: row.company };
  }

  // ───────── reports ─────────
  async registerXlsx(user: AuthUser, id: string, actor: Actor) {
    const d = await this.runDetail(user, id);
    const codes = new Map<string, { name: string; kind: string }>();
    d.payslips.forEach((p) => p.lines.forEach((l: PayLine) => codes.set(`${l.kind}:${l.code}:${l.code === 'LOAN' || l.code === 'BENEFIT' ? '' : ''}`, { name: l.code === 'LOAN' ? 'Loans' : l.code === 'BENEFIT' ? 'Benefits' : l.name, kind: l.kind })));
    const cols = [...codes.entries()].sort((a, b) => (a[1].kind === b[1].kind ? 0 : a[1].kind === 'EARNING' ? -1 : a[1].kind === 'DEDUCTION' ? (b[1].kind === 'EARNING' ? 1 : -1) : 1));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Register');
    ws.addRow([`Payroll register ${d.referenceNo}`, `${d.periodStart} to ${d.periodEnd}`, `Pay date ${d.payDate}`, `Status ${d.status}`]).font = { bold: true };
    ws.addRow(['Employee no.', 'Name', 'Department', ...cols.map(([, c]) => c.name), 'Gross', 'Deductions', 'Net pay', 'Employer cost']).font = { bold: true };
    for (const p of d.payslips) {
      const sum = (key: string) => p.lines.filter((l: PayLine) => `${l.kind}:${l.code}:` === key).reduce((s: number, l: PayLine) => s + l.amount, 0);
      ws.addRow([p.employeeNo, p.name, p.department, ...cols.map(([k]) => r2(sum(k)) || null), n(p.grossPay), n(p.totalDeductions), n(p.netPay), n(p.employerCost)]);
    }
    const last = ws.rowCount;
    ws.addRow(['Total', '', '', ...cols.map((_, i) => ({ formula: `SUM(${ws.getColumn(4 + i).letter}3:${ws.getColumn(4 + i).letter}${last})` })), ...[0, 1, 2, 3].map((k) => ({ formula: `SUM(${ws.getColumn(4 + cols.length + k).letter}3:${ws.getColumn(4 + cols.length + k).letter}${last})` }))]).font = { bold: true };
    ws.columns.forEach((c, i) => {
      c.width = i < 3 ? [14, 28, 22][i] : 14;
      if (i >= 3) c.numFmt = '#,##0.00';
    });
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 2 }];
    await this.audit.log(actor, { action: 'payroll.register.export', entity: 'payroll_run', entityId: id, companyId: d.companyId, approvalRef: d.referenceNo });
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), fileName: `payroll-register-${d.referenceNo}.xlsx` };
  }

  /** Bank credit file: employee, account, amount. Needs payroll.manage; the full account numbers are decrypted here only. */
  async bankFile(user: AuthUser, id: string, actor: Actor) {
    const run = await this.assertRun(user, id, 'payroll.manage');
    if (!['APPROVED', 'RELEASED'].includes(run.status)) throw new ConflictException('The bank file is available once payroll is approved');
    const rows = await this.db
      .select({ employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName, net: payslips.netPay, method: compensation.payMethod, bank: compensation.bankName, acct: compensation.bankAccountEnc })
      .from(payslips)
      .innerJoin(employees, eq(employees.id, payslips.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .leftJoin(compensation, eq(compensation.id, payslips.compensationId))
      .where(eq(payslips.runId, id))
      .orderBy(asc(employeePersonal.lastName));
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const out = ['employee_no,name,bank,account_no,amount'];
    const skipped: string[] = [];
    for (const r of rows) {
      if (r.method !== 'BANK' || !r.acct) {
        skipped.push(r.employeeNo);
        continue;
      }
      out.push([r.employeeNo, `${r.last}, ${r.first}`, r.bank ?? '', this.crypto.decrypt(r.acct), n(r.net).toFixed(2)].map((x) => esc(String(x))).join(','));
    }
    await this.audit.log(actor, { action: 'payroll.bankfile.export', entity: 'payroll_run', entityId: id, companyId: run.companyId, approvalRef: run.referenceNo, remarks: `${out.length - 1} accounts; ${skipped.length} paid by cash or check` });
    return { csv: out.join('\n') + '\n', fileName: `bank-credit-${run.referenceNo}.csv`, skipped };
  }

  /** Monthly statutory remittance per employee from released payroll. */
  async remittance(user: AuthUser, q: { companyId: string; month: string }) {
    if (!/^\d{4}-\d{2}$/.test(q.month ?? '')) throw new BadRequestException('month must be YYYY-MM');
    this.access.assertOrg(user, 'payroll.read', q.companyId);
    const rows = await this.db.execute<Record<string, string>>(sql`
      select e.employee_no, ep.last_name || ', ' || ep.first_name as name,
        sum(case when l->>'code' = 'SSS' then (l->>'amount')::numeric else 0 end) as sss_ee,
        sum(case when l->>'code' = 'SSS_ER' then (l->>'amount')::numeric else 0 end) as sss_er,
        sum(case when l->>'code' = 'PHIC' then (l->>'amount')::numeric else 0 end) as phic_ee,
        sum(case when l->>'code' = 'PHIC_ER' then (l->>'amount')::numeric else 0 end) as phic_er,
        sum(case when l->>'code' = 'HDMF' then (l->>'amount')::numeric else 0 end) as hdmf_ee,
        sum(case when l->>'code' = 'HDMF_ER' then (l->>'amount')::numeric else 0 end) as hdmf_er,
        sum(case when l->>'code' = 'WTAX' then (l->>'amount')::numeric else 0 end) as tax
      from payslips p join payroll_runs r on r.id = p.run_id
      join employees e on e.id = p.employee_id join employee_personal ep on ep.employee_id = e.id
      cross join lateral jsonb_array_elements(p.lines) l
      where r.status = 'RELEASED' and r.company_id = ${q.companyId} and to_char(r.pay_date, 'YYYY-MM') = ${q.month}
      group by e.employee_no, ep.last_name, ep.first_name order by ep.last_name`);
    const list = rows.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'employee_no' || k === 'name' ? v : n(v)])));
    const total = (k: string) => r2(list.reduce((s, r) => s + n(r[k]), 0));
    return { month: q.month, rows: list, totals: { sssEe: total('sss_ee'), sssEr: total('sss_er'), phicEe: total('phic_ee'), phicEr: total('phic_er'), hdmfEe: total('hdmf_ee'), hdmfEr: total('hdmf_er'), tax: total('tax') } };
  }

  /**
   * Reconciliation against the previous released regular payroll: headcount movement, big net
   * changes, people paid after separation, and people missing a payslip (audit control).
   */
  async reconcile(user: AuthUser, id: string, threshold = 0.2) {
    const run = await this.assertRun(user, id, 'payroll.read');
    const [prev] = await this.db.select().from(payrollRuns).where(and(eq(payrollRuns.companyId, run.companyId), eq(payrollRuns.kind, 'REGULAR'), eq(payrollRuns.status, 'RELEASED'), sql`${payrollRuns.periodEnd} < ${run.periodStart}`)).orderBy(desc(payrollRuns.periodEnd)).limit(1);
    const cur = await this.db.select({ employeeId: payslips.employeeId, net: payslips.netPay, gross: payslips.grossPay }).from(payslips).where(eq(payslips.runId, id));
    const old = prev ? await this.db.select({ employeeId: payslips.employeeId, net: payslips.netPay, gross: payslips.grossPay }).from(payslips).where(eq(payslips.runId, prev.id)) : [];
    const names = new Map((await this.db.select({ id: employees.id, no: employees.employeeNo, status: employees.status, sep: employees.separationDate, first: employeePersonal.firstName, last: employeePersonal.lastName }).from(employees).innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id)).where(eq(employees.companyId, run.companyId))).map((e) => [e.id, e]));
    const label = (eid: string) => ({ employeeId: eid, employeeNo: names.get(eid)?.no, name: names.get(eid) ? `${names.get(eid)!.last}, ${names.get(eid)!.first}` : eid });
    const oldMap = new Map(old.map((o) => [o.employeeId, o]));
    const curMap = new Map(cur.map((c) => [c.employeeId, c]));
    const separated = new Set(await this.rules.separatedStatuses());
    const active = new Set(await this.rules.activeStatuses());
    return {
      previous: prev ? { id: prev.id, referenceNo: prev.referenceNo, totals: prev.totals } : null,
      current: { id: run.id, referenceNo: run.referenceNo, totals: run.totals },
      added: cur.filter((c) => !oldMap.has(c.employeeId)).map((c) => ({ ...label(c.employeeId), net: n(c.net) })),
      dropped: old.filter((o) => !curMap.has(o.employeeId)).map((o) => ({ ...label(o.employeeId), previousNet: n(o.net), status: names.get(o.employeeId)?.status })),
      bigChanges: cur
        .filter((c) => oldMap.has(c.employeeId) && n(oldMap.get(c.employeeId)!.net) > 0 && Math.abs(n(c.net) - n(oldMap.get(c.employeeId)!.net)) / n(oldMap.get(c.employeeId)!.net) > threshold)
        .map((c) => ({ ...label(c.employeeId), previousNet: n(oldMap.get(c.employeeId)!.net), net: n(c.net), change: r2(n(c.net) - n(oldMap.get(c.employeeId)!.net)) })),
      paidAfterSeparation: cur.filter((c) => { const e = names.get(c.employeeId); return e && separated.has(e.status) && e.sep && e.sep < run.periodStart; }).map((c) => label(c.employeeId)),
      activeWithoutPayslip: run.kind === 'REGULAR' && !run.employeeIds ? [...names.values()].filter((e) => active.has(e.status) && !curMap.has(e.id)).map((e) => label(e.id)) : [],
    };
  }
}
