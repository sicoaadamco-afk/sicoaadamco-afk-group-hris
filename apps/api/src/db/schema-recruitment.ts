/** Phase 3: recruitment (ATS), onboarding and company property accountability. */
import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { companies, departments, employees, locations, positions, users } from './schema';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const ts = (n: string) => timestamp(n, { withTimezone: true });
const created = () => ts('created_at').notNull().defaultNow();

export const requisitionStatus = pgEnum('requisition_status', ['DRAFT', 'FOR_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED', 'FILLED']);
export const vacancyStatus = pgEnum('vacancy_status', ['OPEN', 'ON_HOLD', 'CLOSED', 'FILLED']);
export const applicationStatus = pgEnum('application_status', [
  'APPLIED',
  'INITIAL_SCREENING',
  'FOR_INTERVIEW',
  'FOR_ASSESSMENT',
  'FOR_FINAL_INTERVIEW',
  'FOR_APPROVAL',
  'JOB_OFFERED',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
]);
export const offerStatus = pgEnum('offer_status', ['DRAFT', 'FOR_APPROVAL', 'APPROVED', 'REJECTED', 'ACCEPTED', 'DECLINED', 'CANCELLED']);
export const taskStatus = pgEnum('task_status', ['PENDING', 'DONE', 'NOT_APPLICABLE']);
export const assetStatus = pgEnum('asset_status', ['AVAILABLE', 'ISSUED', 'IN_REPAIR', 'RETIRED', 'LOST']);

/** Manpower request: department head → HR → management (workflow MANPOWER_REQUEST). */
export const jobRequisitions = pgTable(
  'job_requisitions',
  {
    id: id(),
    referenceNo: text('reference_no').notNull().unique(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    departmentId: uuid('department_id').notNull().references(() => departments.id),
    positionId: uuid('position_id').references(() => positions.id),
    title: text('title').notNull(),
    requestType: text('request_type').notNull(), // NEW_POSITION, REPLACEMENT, ADDITIONAL, SEASONAL
    headcount: integer('headcount').notNull(),
    replacingEmployeeId: uuid('replacing_employee_id').references(() => employees.id),
    classification: text('classification').notNull(),
    locationId: uuid('location_id').references(() => locations.id),
    targetStartDate: date('target_start_date'),
    salaryMin: numeric('salary_min', { precision: 12, scale: 2 }),
    salaryMax: numeric('salary_max', { precision: 12, scale: 2 }),
    justification: text('justification').notNull(),
    qualifications: text('qualifications'),
    status: requisitionStatus('status').notNull().default('DRAFT'),
    filledCount: integer('filled_count').notNull().default(0),
    requestedById: uuid('requested_by_id').notNull().references(() => users.id),
    approvedAt: ts('approved_at'),
    createdAt: created(),
  },
  (t) => [index('requisitions_company_status_idx').on(t.companyId, t.status)],
);

export const vacancies = pgTable(
  'vacancies',
  {
    id: id(),
    requisitionId: uuid('requisition_id').references(() => jobRequisitions.id),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    departmentId: uuid('department_id').notNull().references(() => departments.id),
    positionId: uuid('position_id').references(() => positions.id),
    locationId: uuid('location_id').references(() => locations.id),
    title: text('title').notNull(),
    description: text('description'),
    qualifications: text('qualifications'),
    openings: integer('openings').notNull().default(1),
    classification: text('classification').notNull(),
    status: vacancyStatus('status').notNull().default('OPEN'),
    postedAt: date('posted_at').notNull(),
    closesAt: date('closes_at'),
    filledAt: date('filled_at'),
    createdAt: created(),
  },
  (t) => [index('vacancies_company_status_idx').on(t.companyId, t.status)],
);

/** Applicant database: one row per person, reused across applications. */
export const applicants = pgTable(
  'applicants',
  {
    id: id(),
    firstName: text('first_name').notNull(),
    middleName: text('middle_name'),
    lastName: text('last_name').notNull(),
    email: text('email'),
    mobile: text('mobile'),
    address: text('address'),
    birthDate: date('birth_date'),
    source: text('source').notNull(), // Referral, JobStreet, Walk-in, …
    referredBy: text('referred_by'),
    notes: text('notes'),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('applicants_name_idx').on(t.lastName, t.firstName), index('applicants_email_idx').on(t.email)],
);

export interface BackgroundCheck {
  references?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  employment?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  education?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  nbi?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  notes?: string;
}

export const applications = pgTable(
  'applications',
  {
    id: id(),
    applicantId: uuid('applicant_id').notNull().references(() => applicants.id),
    vacancyId: uuid('vacancy_id').notNull().references(() => vacancies.id),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    status: applicationStatus('status').notNull().default('APPLIED'),
    appliedAt: date('applied_at').notNull(),
    statusChangedAt: ts('status_changed_at').notNull().defaultNow(),
    rejectionReason: text('rejection_reason'),
    backgroundCheck: jsonb('background_check').$type<BackgroundCheck>().notNull().default({}),
    hiredEmployeeId: uuid('hired_employee_id').references(() => employees.id),
    hiredAt: date('hired_at'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('applications_applicant_vacancy_uq').on(t.applicantId, t.vacancyId), index('applications_vacancy_status_idx').on(t.vacancyId, t.status)],
);

export const applicationEvents = pgTable(
  'application_events',
  {
    id: id(),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    remarks: text('remarks'),
    actorId: uuid('actor_id').notNull().references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('application_events_app_idx').on(t.applicationId)],
);

export const applicantDocuments = pgTable('applicant_documents', {
  id: id(),
  applicantId: uuid('applicant_id').notNull().references(() => applicants.id),
  label: text('label').notNull(), // Résumé, Portfolio, …
  fileName: text('file_name').notNull(),
  storageKey: text('storage_key').notNull().unique(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  uploadedById: uuid('uploaded_by_id').notNull().references(() => users.id),
  createdAt: created(),
});

export interface InterviewEvaluation {
  scores: Record<string, number>; // criterion → 1..5
  recommendation: 'PROCEED' | 'HOLD' | 'DO_NOT_PROCEED';
  comments?: string;
}

export const interviews = pgTable(
  'interviews',
  {
    id: id(),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    kind: text('kind').notNull(), // INITIAL, TECHNICAL, ASSESSMENT, FINAL
    scheduledAt: ts('scheduled_at').notNull(),
    location: text('location'),
    interviewerIds: jsonb('interviewer_ids').$type<string[]>().notNull().default([]), // user ids
    status: text('status').notNull().default('SCHEDULED'), // SCHEDULED, COMPLETED, CANCELLED, NO_SHOW
    evaluation: jsonb('evaluation').$type<InterviewEvaluation>(),
    evaluatedById: uuid('evaluated_by_id').references(() => users.id),
    evaluatedAt: ts('evaluated_at'),
    createdAt: created(),
  },
  (t) => [index('interviews_app_idx').on(t.applicationId), index('interviews_when_idx').on(t.scheduledAt)],
);

export const jobOffers = pgTable(
  'job_offers',
  {
    id: id(),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    positionId: uuid('position_id').references(() => positions.id),
    title: text('title').notNull(),
    monthlySalary: numeric('monthly_salary', { precision: 12, scale: 2 }).notNull(),
    allowances: jsonb('allowances').$type<{ name: string; amount: number }[]>().notNull().default([]),
    classification: text('classification').notNull(),
    startDate: date('start_date').notNull(),
    contractEndDate: date('contract_end_date'),
    status: offerStatus('status').notNull().default('DRAFT'),
    respondedAt: ts('responded_at'),
    declineReason: text('decline_reason'),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: created(),
  },
  (t) => [index('offers_app_idx').on(t.applicationId)],
);

// ── Onboarding ──
export interface OnboardingTaskTemplate {
  title: string;
  ownerGroup: 'HR' | 'IT' | 'ADMIN' | 'HIRING_DEPT' | 'PAYROLL';
  dueDays: number; // relative to start date (negative = before)
}

export const onboardingTemplates = pgTable('onboarding_templates', {
  id: id(),
  name: text('name').notNull(),
  companyId: uuid('company_id').references(() => companies.id), // null = all companies
  tasks: jsonb('tasks').$type<OnboardingTaskTemplate[]>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: created(),
});

export const onboardingChecklists = pgTable(
  'onboarding_checklists',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().unique().references(() => employees.id),
    templateId: uuid('template_id').references(() => onboardingTemplates.id),
    coordinatorUserId: uuid('coordinator_user_id').references(() => users.id),
    startDate: date('start_date').notNull(),
    status: text('status').notNull().default('IN_PROGRESS'), // IN_PROGRESS, COMPLETED
    completedAt: ts('completed_at'),
    createdAt: created(),
  },
);

export const onboardingTasks = pgTable(
  'onboarding_tasks',
  {
    id: id(),
    checklistId: uuid('checklist_id').notNull().references(() => onboardingChecklists.id),
    title: text('title').notNull(),
    ownerGroup: text('owner_group').notNull(),
    dueDate: date('due_date').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    status: taskStatus('status').notNull().default('PENDING'),
    remarks: text('remarks'),
    completedById: uuid('completed_by_id').references(() => users.id),
    completedAt: ts('completed_at'),
  },
  (t) => [index('onboarding_tasks_checklist_idx').on(t.checklistId)],
);

// ── Company property (accountability) ──
export const assets = pgTable(
  'assets',
  {
    id: id(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    assetTag: text('asset_tag').notNull().unique(),
    category: text('category').notNull(), // LAPTOP, PHONE, ID, UNIFORM, TOOL, VEHICLE, OTHER
    description: text('description').notNull(),
    serialNo: text('serial_no'),
    acquisitionCost: numeric('acquisition_cost', { precision: 12, scale: 2 }),
    status: assetStatus('status').notNull().default('AVAILABLE'),
    condition: text('condition').notNull().default('Good'),
    createdAt: created(),
  },
  (t) => [index('assets_company_status_idx').on(t.companyId, t.status)],
);

export const assetAssignments = pgTable(
  'asset_assignments',
  {
    id: id(),
    assetId: uuid('asset_id').notNull().references(() => assets.id),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    issuedAt: date('issued_at').notNull(),
    issuedById: uuid('issued_by_id').notNull().references(() => users.id),
    expectedReturn: date('expected_return'),
    acknowledged: boolean('acknowledged').notNull().default(false),
    returnedAt: date('returned_at'),
    returnCondition: text('return_condition'),
    receivedById: uuid('received_by_id').references(() => users.id),
    status: text('status').notNull().default('ISSUED'), // ISSUED, RETURNED, LOST
    remarks: text('remarks'),
    createdAt: created(),
  },
  (t) => [index('asset_assignments_employee_idx').on(t.employeeId, t.status), index('asset_assignments_asset_idx').on(t.assetId)],
);
