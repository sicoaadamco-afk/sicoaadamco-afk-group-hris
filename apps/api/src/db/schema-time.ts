/** Phase 4: timekeeping (schedules, holidays, logs, daily records, requests) and leave. */
import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { companies, employees, locations, users } from './schema';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const ts = (n: string) => timestamp(n, { withTimezone: true });
const created = () => ts('created_at').notNull().defaultNow();

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
/** One working day of a schedule; null on a rest day. Times are local (Asia/Manila) HH:mm. */
export interface ScheduleDay {
  in: string;
  out: string; // earlier than `in` means the shift ends the next day
  breakMinutes: number;
}

export const workSchedules = pgTable('work_schedules', {
  id: id(),
  companyId: uuid('company_id').references(() => companies.id), // null = all companies
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('FIXED'), // FIXED, SHIFT, FLEXIBLE
  days: jsonb('days').$type<Record<DayKey, ScheduleDay | null>>().notNull(),
  graceMinutes: integer('grace_minutes').notNull().default(0),
  /** FLEXIBLE: hours required per day; lateness is measured against coreStart. */
  requiredHours: numeric('required_hours', { precision: 4, scale: 2 }),
  coreStart: text('core_start'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: created(),
});

export const scheduleAssignments = pgTable(
  'schedule_assignments',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    scheduleId: uuid('schedule_id').notNull().references(() => workSchedules.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    assignedById: uuid('assigned_by_id').references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('schedule_assign_emp_idx').on(t.employeeId, t.effectiveFrom)],
);

export const holidays = pgTable(
  'holidays',
  {
    id: id(),
    date: date('date').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(), // REGULAR, SPECIAL_NON_WORKING, SPECIAL_WORKING, LOCAL
    companyId: uuid('company_id').references(() => companies.id),
    locationId: uuid('location_id').references(() => locations.id),
    createdAt: created(),
  },
  (t) => [index('holidays_date_idx').on(t.date)],
);

export const attendanceLogs = pgTable(
  'attendance_logs',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    at: ts('at').notNull(),
    kind: text('kind').notNull(), // IN, OUT
    source: text('source').notNull(), // BIOMETRIC, IMPORT, API, CORRECTION
    deviceId: text('device_id'),
    batchId: uuid('batch_id'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('attendance_logs_uq').on(t.employeeId, t.at, t.kind), index('attendance_logs_emp_at_idx').on(t.employeeId, t.at)],
);

export const attendanceImports = pgTable('attendance_imports', {
  id: id(),
  fileName: text('file_name').notNull(),
  rows: integer('rows').notNull(),
  imported: integer('imported').notNull(),
  duplicates: integer('duplicates').notNull(),
  errors: jsonb('errors').$type<{ line: number; message: string }[]>().notNull(),
  importedById: uuid('imported_by_id').notNull().references(() => users.id),
  createdAt: created(),
});

/** Computed daily record; the source for payroll once the period is validated. */
export const attendanceDays = pgTable(
  'attendance_days',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    date: date('date').notNull(),
    scheduleId: uuid('schedule_id').references(() => workSchedules.id),
    scheduledIn: ts('scheduled_in'),
    scheduledOut: ts('scheduled_out'),
    timeIn: ts('time_in'),
    timeOut: ts('time_out'),
    status: text('status').notNull(), // PRESENT, ABSENT, INCOMPLETE, LEAVE, REST_DAY, HOLIDAY, OFFICIAL_BUSINESS
    holidayKind: text('holiday_kind'),
    restDay: boolean('rest_day').notNull().default(false),
    workedMinutes: integer('worked_minutes').notNull().default(0),
    lateMinutes: integer('late_minutes').notNull().default(0),
    undertimeMinutes: integer('undertime_minutes').notNull().default(0),
    overtimeMinutes: integer('overtime_minutes').notNull().default(0), // approved only
    nightDiffMinutes: integer('night_diff_minutes').notNull().default(0),
    leaveApplicationId: uuid('leave_application_id'),
    leaveDays: numeric('leave_days', { precision: 4, scale: 2 }).notNull().default('0'),
    remarks: text('remarks'),
    validatedAt: ts('validated_at'),
    computedAt: ts('computed_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('attendance_days_uq').on(t.employeeId, t.date), index('attendance_days_date_idx').on(t.date)],
);

export const requestStatus = pgEnum('request_status', ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']);

/** Corrections, overtime, official business and field work, each approved through a workflow. */
export const attendanceRequests = pgTable(
  'attendance_requests',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    kind: text('kind').notNull(), // CORRECTION, OVERTIME, OFFICIAL_BUSINESS, FIELD
    date: date('date').notNull(),
    timeIn: text('time_in'), // HH:mm local
    timeOut: text('time_out'),
    hours: numeric('hours', { precision: 5, scale: 2 }),
    reason: text('reason').notNull(),
    status: requestStatus('status').notNull().default('PENDING'),
    requestedById: uuid('requested_by_id').notNull().references(() => users.id),
    decidedAt: ts('decided_at'),
    createdAt: created(),
  },
  (t) => [index('attendance_requests_emp_idx').on(t.employeeId, t.date)],
);

// ── Leave ──
export const leaveTypes = pgTable('leave_types', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  paid: boolean('paid').notNull().default(true),
  annualCredits: numeric('annual_credits', { precision: 5, scale: 2 }).notNull().default('0'),
  accrual: text('accrual').notNull(), // MONTHLY, ANNUAL, PER_EVENT
  eligibilityMonths: integer('eligibility_months').notNull().default(0),
  gender: text('gender'), // FEMALE, MALE or null for all
  maxDaysPerEvent: numeric('max_days_per_event', { precision: 5, scale: 2 }),
  documentAfterDays: numeric('document_after_days', { precision: 4, scale: 1 }), // e.g. sick leave over 2 days needs a certificate
  allowHalfDay: boolean('allow_half_day').notNull().default(true),
  countsCalendarDays: boolean('counts_calendar_days').notNull().default(false), // maternity counts calendar days
  carryoverMax: numeric('carryover_max', { precision: 5, scale: 2 }).notNull().default('0'),
  carryoverExpiryMonth: integer('carryover_expiry_month'), // carried days expire at the end of this month
  convertibleToCash: boolean('convertible_to_cash').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: created(),
});

export const leaveApplications = pgTable(
  'leave_applications',
  {
    id: id(),
    referenceNo: text('reference_no').notNull().unique(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    leaveTypeId: uuid('leave_type_id').notNull().references(() => leaveTypes.id),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    halfDay: text('half_day'), // AM, PM (single-day only)
    days: numeric('days', { precision: 5, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    attachmentKey: text('attachment_key'),
    attachmentName: text('attachment_name'),
    status: requestStatus('status').notNull().default('PENDING'),
    filedById: uuid('filed_by_id').notNull().references(() => users.id),
    decidedAt: ts('decided_at'),
    createdAt: created(),
  },
  (t) => [index('leave_apps_emp_idx').on(t.employeeId, t.startDate), index('leave_apps_status_idx').on(t.status)],
);

/** Every movement of leave credits. Balances are the sum of the ledger. */
export const leaveLedger = pgTable(
  'leave_ledger',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    leaveTypeId: uuid('leave_type_id').notNull().references(() => leaveTypes.id),
    year: integer('year').notNull(),
    kind: text('kind').notNull(), // CREDIT, ACCRUAL, USE, REVERSAL, CARRYOVER, EXPIRY, ADJUSTMENT, CONVERSION
    days: numeric('days', { precision: 6, scale: 2 }).notNull(), // positive adds, negative deducts
    refKey: text('ref_key'), // idempotency, e.g. accrual:2026-12
    remarks: text('remarks'),
    createdById: uuid('created_by_id').references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('leave_ledger_emp_idx').on(t.employeeId, t.leaveTypeId, t.year), uniqueIndex('leave_ledger_ref_uq').on(t.employeeId, t.leaveTypeId, t.refKey)],
);
