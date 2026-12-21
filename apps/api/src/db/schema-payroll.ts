/** Phase 5: compensation, payroll, statutory tables, loans and benefits. */
import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { companies, employees, users } from './schema';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const ts = (n: string) => timestamp(n, { withTimezone: true });
const created = () => ts('created_at').notNull().defaultNow();
const money = (n: string) => numeric(n, { precision: 14, scale: 2 });

/**
 * Government tables, versioned by effective date so a rate change is data, not code:
 * SSS (MSC brackets), PHILHEALTH (rate, floor, ceiling), PAGIBIG (rates, fund salary cap),
 * WTAX_SEMI_MONTHLY / WTAX_MONTHLY (bracket rows), TAX_EXEMPT_BENEFITS (ceiling), PREMIUMS (pay multipliers).
 */
export const statutoryTables = pgTable(
  'statutory_tables',
  {
    id: id(),
    code: text('code').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    reference: text('reference'), // circular or regulation
    createdById: uuid('created_by_id').references(() => users.id),
    createdAt: created(),
  },
  (t) => [uniqueIndex('statutory_tables_uq').on(t.code, t.effectiveFrom)],
);

/** Pay rate history. The current row is the latest effectiveFrom on or before the pay period. */
export const compensation = pgTable(
  'compensation',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    effectiveFrom: date('effective_from').notNull(),
    payBasis: text('pay_basis').notNull(), // MONTHLY, DAILY
    rate: money('rate').notNull(), // monthly salary or daily wage
    workDaysPerYear: integer('work_days_per_year').notNull().default(261), // factor for daily rate
    minimumWageEarner: boolean('minimum_wage_earner').notNull().default(false),
    taxExempt: boolean('tax_exempt').notNull().default(false),
    payMethod: text('pay_method').notNull().default('BANK'), // BANK, CASH, CHECK
    bankName: text('bank_name'),
    bankAccountEnc: text('bank_account_enc'),
    bankAccountLast4: text('bank_account_last4'),
    reason: text('reason').notNull(), // HIRE, SALARY_ADJUSTMENT, PROMOTION, CORRECTION
    approvalRef: text('approval_ref'),
    createdById: uuid('created_by_id').references(() => users.id),
    createdAt: created(),
  },
  (t) => [uniqueIndex('compensation_emp_eff_uq').on(t.employeeId, t.effectiveFrom)],
);

export const payComponents = pgTable('pay_components', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  kind: text('kind').notNull(), // EARNING, DEDUCTION
  taxable: boolean('taxable').notNull().default(true),
  /** Counted in the 13th month pay base (basic pay items only). */
  partOfBasic: boolean('part_of_basic').notNull().default(false),
  /** Non-taxable de minimis benefit (within the BIR limits). */
  deMinimis: boolean('de_minimis').notNull().default(false),
  /** Counted against the yearly ceiling for 13th month and other benefits. */
  otherBenefit: boolean('other_benefit').notNull().default(false),
  system: boolean('system').notNull().default(false), // computed by the engine; not entered by hand
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

/** Allowances and deductions applied every payroll until the end date. */
export const recurringItems = pgTable(
  'recurring_items',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    componentId: uuid('component_id').notNull().references(() => payComponents.id),
    amount: money('amount').notNull(), // per payroll period
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    remarks: text('remarks'),
    createdById: uuid('created_by_id').references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('recurring_items_emp_idx').on(t.employeeId)],
);

export const payrollRunStatus = pgEnum('payroll_run_status', ['DRAFT', 'COMPUTED', 'FOR_APPROVAL', 'APPROVED', 'RELEASED', 'CANCELLED']);

export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: id(),
    referenceNo: text('reference_no').notNull().unique(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    kind: text('kind').notNull(), // REGULAR, THIRTEENTH_MONTH, OFF_CYCLE, FINAL_PAY
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    payDate: date('pay_date').notNull(),
    /** Attendance cutoff, often earlier than the pay period. */
    attendanceFrom: date('attendance_from'),
    attendanceTo: date('attendance_to'),
    /** FIRST or SECOND half of the month; statutory deductions follow the company's schedule. */
    cutoff: text('cutoff'),
    status: payrollRunStatus('status').notNull().default('DRAFT'),
    employeeIds: jsonb('employee_ids').$type<string[] | null>(), // OFF_CYCLE and FINAL_PAY runs
    totals: jsonb('totals').$type<Record<string, number>>(),
    warnings: jsonb('warnings').$type<{ employeeId: string; message: string }[]>(),
    computedAt: ts('computed_at'),
    computedById: uuid('computed_by_id').references(() => users.id),
    releasedAt: ts('released_at'),
    releasedById: uuid('released_by_id').references(() => users.id),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('payroll_runs_company_idx').on(t.companyId, t.periodStart)],
);

export interface PayLine {
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION' | 'EMPLOYER';
  amount: number;
  qty?: number; // hours or days
  taxable?: boolean;
  ref?: string; // loan id, benefit id
}

export const payslips = pgTable(
  'payslips',
  {
    id: id(),
    runId: uuid('run_id').notNull().references(() => payrollRuns.id),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    compensationId: uuid('compensation_id').references(() => compensation.id),
    basicPay: money('basic_pay').notNull(),
    grossPay: money('gross_pay').notNull(),
    taxableIncome: money('taxable_income').notNull(),
    withholdingTax: money('withholding_tax').notNull(),
    totalDeductions: money('total_deductions').notNull(),
    netPay: money('net_pay').notNull(),
    employerCost: money('employer_cost').notNull(),
    lines: jsonb('lines').$type<PayLine[]>().notNull(),
    attendance: jsonb('attendance').$type<Record<string, number>>(),
    warnings: jsonb('warnings').$type<string[]>(),
    viewedAt: ts('viewed_at'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('payslips_run_emp_uq').on(t.runId, t.employeeId), index('payslips_emp_idx').on(t.employeeId)],
);

/** One-time earnings or deductions for a run (bonuses, refunds, charges). */
export const payrollAdjustments = pgTable('payroll_adjustments', {
  id: id(),
  runId: uuid('run_id').notNull().references(() => payrollRuns.id),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  componentId: uuid('component_id').notNull().references(() => payComponents.id),
  amount: money('amount').notNull(),
  remarks: text('remarks').notNull(),
  createdById: uuid('created_by_id').notNull().references(() => users.id),
  createdAt: created(),
});

export const loanStatus = pgEnum('loan_status', ['FOR_APPROVAL', 'ACTIVE', 'PAID', 'REJECTED', 'CANCELLED', 'ON_HOLD']);

export const loans = pgTable(
  'loans',
  {
    id: id(),
    referenceNo: text('reference_no').notNull().unique(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    kind: text('kind').notNull(), // SSS_SALARY, SSS_CALAMITY, PAGIBIG_MPL, PAGIBIG_CALAMITY, COMPANY, CASH_ADVANCE
    principal: money('principal').notNull(),
    totalPayable: money('total_payable').notNull(), // principal plus interest
    amortization: money('amortization').notNull(), // per payroll period
    startDate: date('start_date').notNull(), // first payroll on or after
    status: loanStatus('status').notNull(),
    externalRef: text('external_ref'), // SSS or Pag-IBIG loan number
    purpose: text('purpose'),
    requestedById: uuid('requested_by_id').notNull().references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('loans_emp_idx').on(t.employeeId)],
);

export const loanPayments = pgTable(
  'loan_payments',
  {
    id: id(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    payslipId: uuid('payslip_id').references(() => payslips.id),
    runId: uuid('run_id').references(() => payrollRuns.id),
    amount: money('amount').notNull(),
    kind: text('kind').notNull().default('PAYROLL'), // PAYROLL, MANUAL, FINAL_PAY, WAIVER
    remarks: text('remarks'),
    createdAt: created(),
  },
  (t) => [index('loan_payments_loan_idx').on(t.loanId)],
);

export const benefitPlans = pgTable('benefit_plans', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  kind: text('kind').notNull(), // HMO, LIFE_INSURANCE, RETIREMENT, ALLOWANCE, OTHER
  provider: text('provider'),
  companyId: uuid('company_id').references(() => companies.id),
  employerCost: money('employer_cost'), // per employee per month
  employeeShare: money('employee_share'), // per payroll period
  dependentCost: money('dependent_cost'), // employee-paid, per dependent per period
  maxDependents: integer('max_dependents').notNull().default(0),
  eligibility: text('eligibility'), // e.g. "Regular employees"
  isActive: boolean('is_active').notNull().default(true),
  createdAt: created(),
});

export const benefitEnrollments = pgTable(
  'benefit_enrollments',
  {
    id: id(),
    planId: uuid('plan_id').notNull().references(() => benefitPlans.id),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    dependents: jsonb('dependents').$type<{ name: string; relationship: string; birthDate?: string }[]>().notNull().default([]),
    memberNo: text('member_no'),
    createdById: uuid('created_by_id').references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('benefit_enrollments_emp_idx').on(t.employeeId)],
);
