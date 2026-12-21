/**
 * Group HRIS — database schema (Phases 1–2: foundation and employee master file).
 *
 * Conventions
 * - UUID primary keys, snake_case tables and columns.
 * - Master data is deactivated (is_active) or archived, never hard-deleted.
 * - Government numbers are stored encrypted (AES-256-GCM) with a masked tail.
 * - audit_logs is append-only; a trigger in the first migration rejects UPDATE/DELETE.
 */
import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ───────────────────────────── Enums ─────────────────────────────

export const companyType = pgEnum('company_type', ['PARENT', 'SUBSIDIARY']);
export const locationType = pgEnum('location_type', [
  'HEAD_OFFICE',
  'BRANCH',
  'WAREHOUSE',
  'MANUFACTURING',
  'SERVICE_CENTER',
  'FARM',
  'LABORATORY',
  'FIELD',
  'OTHER',
]);
export const lookupCategory = pgEnum('lookup_category', [
  'EMPLOYMENT_CLASSIFICATION',
  'EMPLOYMENT_STATUS',
  'CIVIL_STATUS',
  'GENDER',
  'MOVEMENT_TYPE',
  'SEPARATION_TYPE',
]);
export const changeRequestStatus = pgEnum('change_request_status', [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
]);
/** How far a role assignment reaches. GROUP = every company. */
export const accessScope = pgEnum('access_scope', ['GROUP', 'COMPANY', 'DEPARTMENT', 'TEAM', 'SELF']);

// ───────────────────────────── Organization ─────────────────────────────

export const companies = pgTable('companies', {
  id: id(),
  code: text('code').notNull().unique(), // used in employee numbers, e.g. ADM
  name: text('name').notNull(),
  legalName: text('legal_name'),
  type: companyType('type').notNull(),
  parentId: uuid('parent_id').references((): AnyPgColumn => companies.id),
  industry: text('industry'),
  tin: text('tin'),
  address: text('address'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const divisions = pgTable(
  'divisions',
  {
    id: id(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('divisions_company_code_uq').on(t.companyId, t.code)],
);

export const departments = pgTable(
  'departments',
  {
    id: id(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    divisionId: uuid('division_id').references(() => divisions.id),
    parentId: uuid('parent_id').references((): AnyPgColumn => departments.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    headEmployeeId: uuid('head_employee_id').references((): AnyPgColumn => employees.id),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('departments_company_code_uq').on(t.companyId, t.code), index('departments_company_idx').on(t.companyId)],
);

export const locations = pgTable(
  'locations',
  {
    id: id(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: locationType('type').notNull(),
    address: text('address'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('locations_company_code_uq').on(t.companyId, t.code)],
);

export const salaryGrades = pgTable('salary_grades', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  level: integer('level').notNull(),
  minMonthly: numeric('min_monthly', { precision: 12, scale: 2 }),
  maxMonthly: numeric('max_monthly', { precision: 12, scale: 2 }),
  isActive: boolean('is_active').notNull().default(true),
});

export const positions = pgTable(
  'positions',
  {
    id: id(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    departmentId: uuid('department_id').notNull().references(() => departments.id),
    code: text('code').notNull(),
    title: text('title').notNull(),
    jobClassification: text('job_classification'), // Rank and File, Supervisory, Managerial, Executive
    salaryGradeId: uuid('salary_grade_id').references(() => salaryGrades.id),
    reportsToId: uuid('reports_to_id').references((): AnyPgColumn => positions.id),
    approvedHeadcount: integer('approved_headcount').notNull().default(1), // approved manpower complement
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('positions_company_code_uq').on(t.companyId, t.code), index('positions_department_idx').on(t.departmentId)],
);

/** Configurable lists, so business rules are not hard-coded. */
export const lookupValues = pgTable(
  'lookup_values',
  {
    id: id(),
    category: lookupCategory('category').notNull(),
    code: text('code').notNull(),
    label: text('label').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    /** Rule flags, e.g. { countsAsActive: true, requiresContractEnd: true } */
    meta: jsonb('meta').$type<Record<string, unknown>>(),
  },
  (t) => [uniqueIndex('lookup_category_code_uq').on(t.category, t.code)],
);

// ───────────────────────────── Employees ─────────────────────────────

export const employeeNumberSequences = pgTable(
  'employee_number_sequences',
  {
    companyId: uuid('company_id').notNull().references(() => companies.id),
    year: integer('year').notNull(),
    lastValue: integer('last_value').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.year] })],
);

export const employees = pgTable(
  'employees',
  {
    id: id(),
    employeeNo: text('employee_no').notNull().unique(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    departmentId: uuid('department_id').notNull().references(() => departments.id),
    locationId: uuid('location_id').references(() => locations.id),
    positionId: uuid('position_id').references(() => positions.id),
    supervisorId: uuid('supervisor_id').references((): AnyPgColumn => employees.id),
    salaryGradeId: uuid('salary_grade_id').references(() => salaryGrades.id),
    classification: text('classification').notNull(), // lookup EMPLOYMENT_CLASSIFICATION
    status: text('status').notNull(), // lookup EMPLOYMENT_STATUS
    dateHired: date('date_hired').notNull(),
    regularizationDate: date('regularization_date'),
    contractEndDate: date('contract_end_date'),
    separationDate: date('separation_date'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    version: integer('version').notNull().default(1), // optimistic locking
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('employees_company_status_idx').on(t.companyId, t.status),
    index('employees_department_idx').on(t.departmentId),
    index('employees_supervisor_idx').on(t.supervisorId),
  ],
);

export const employeePersonal = pgTable(
  'employee_personal',
  {
    employeeId: uuid('employee_id').primaryKey().references(() => employees.id),
    firstName: text('first_name').notNull(),
    middleName: text('middle_name'),
    lastName: text('last_name').notNull(),
    suffix: text('suffix'),
    birthDate: date('birth_date'),
    gender: text('gender'),
    civilStatus: text('civil_status'),
    email: text('email'),
    mobile: text('mobile'),
    address: text('address'),
    emergencyName: text('emergency_name'),
    emergencyRelation: text('emergency_relation'),
    emergencyPhone: text('emergency_phone'),
    photoKey: text('photo_key'),
  },
  (t) => [index('employee_personal_name_idx').on(t.lastName, t.firstName)],
);

export const employeeGovIds = pgTable('employee_gov_ids', {
  employeeId: uuid('employee_id').primaryKey().references(() => employees.id),
  sssEnc: text('sss_enc'),
  sssLast4: text('sss_last4'),
  philhealthEnc: text('philhealth_enc'),
  philhealthLast4: text('philhealth_last4'),
  pagibigEnc: text('pagibig_enc'),
  pagibigLast4: text('pagibig_last4'),
  tinEnc: text('tin_enc'),
  tinLast4: text('tin_last4'),
  updatedAt: updatedAt(),
});

/** Employment history: one row per change; keeps the legal entity at the time. */
export const employmentRecords = pgTable(
  'employment_records',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    effectiveDate: date('effective_date').notNull(),
    movementType: text('movement_type').notNull(), // lookup MOVEMENT_TYPE
    companyId: uuid('company_id').notNull().references(() => companies.id),
    departmentId: uuid('department_id').notNull().references(() => departments.id),
    positionId: uuid('position_id').references(() => positions.id),
    locationId: uuid('location_id').references(() => locations.id),
    classification: text('classification').notNull(),
    status: text('status').notNull(),
    remarks: text('remarks'),
    changeRequestId: uuid('change_request_id'),
    recordedById: uuid('recorded_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('employment_records_employee_idx').on(t.employeeId, t.effectiveDate)],
);

export const documentTypes = pgTable('document_types', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  category: text('category').notNull(), // 201 file section
  requiredFor201: boolean('required_for_201').notNull().default(false),
  hasExpiry: boolean('has_expiry').notNull().default(false),
  isSensitive: boolean('is_sensitive').notNull().default(false), // disciplinary, medical
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const employeeDocuments = pgTable(
  'employee_documents',
  {
    id: id(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    documentTypeId: uuid('document_type_id').notNull().references(() => documentTypes.id),
    fileName: text('file_name').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    issuedAt: date('issued_at'),
    expiresAt: date('expires_at'),
    remarks: text('remarks'),
    version: integer('version').notNull().default(1),
    supersededAt: timestamp('superseded_at', { withTimezone: true }), // replaced, never deleted
    uploadedById: uuid('uploaded_by_id').notNull().references((): AnyPgColumn => users.id),
    createdAt: createdAt(),
  },
  (t) => [index('employee_documents_emp_type_idx').on(t.employeeId, t.documentTypeId), index('employee_documents_expiry_idx').on(t.expiresAt)],
);

/** Maker–checker control for master-file fields that need authorization. */
export const changeRequests = pgTable(
  'change_requests',
  {
    id: id(),
    referenceNo: text('reference_no').notNull().unique(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    companyId: uuid('company_id').notNull().references(() => companies.id), // for scoping
    departmentId: uuid('department_id').notNull().references(() => departments.id),
    changeType: text('change_type').notNull(), // EMPLOYMENT | GOV_IDS
    movementType: text('movement_type'),
    effectiveDate: date('effective_date'),
    before: jsonb('before').$type<Record<string, unknown>>().notNull(),
    after: jsonb('after').$type<Record<string, unknown>>().notNull(), // gov IDs stored encrypted
    reason: text('reason').notNull(),
    status: changeRequestStatus('status').notNull().default('PENDING'),
    requestedById: uuid('requested_by_id').notNull().references((): AnyPgColumn => users.id),
    decidedById: uuid('decided_by_id').references((): AnyPgColumn => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionRemarks: text('decision_remarks'),
    createdAt: createdAt(),
  },
  (t) => [index('change_requests_status_company_idx').on(t.status, t.companyId), index('change_requests_employee_idx').on(t.employeeId)],
);

// ───────────────────────────── Security ─────────────────────────────

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  employeeId: uuid('employee_id').unique().references(() => employees.id),
  isActive: boolean('is_active').notNull().default(true),
  mustChangePassword: boolean('must_change_password').notNull().default(true),
  passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
  failedLoginCount: integer('failed_login_count').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const passwordHistory = pgTable(
  'password_history',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    passwordHash: text('password_hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('password_history_user_idx').on(t.userId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    refreshHash: text('refresh_hash').notNull().unique(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const roles = pgTable('roles', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description'),
  isSystem: boolean('is_system').notNull().default(false),
});

export const permissions = pgTable('permissions', {
  code: text('code').primaryKey(), // e.g. employee.read
  module: text('module').notNull(),
  description: text('description').notNull(),
});

export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
    permissionCode: text('permission_code').notNull().references(() => permissions.code),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionCode] })],
);

export const userRoles = pgTable(
  'user_roles',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    roleId: uuid('role_id').notNull().references(() => roles.id),
    scope: accessScope('scope').notNull(),
    companyId: uuid('company_id').references(() => companies.id),
    departmentId: uuid('department_id').references(() => departments.id),
    grantedById: uuid('granted_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('user_roles_user_idx').on(t.userId)],
);

/** Append-only audit trail. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    userId: uuid('user_id'),
    userEmail: text('user_email'),
    action: text('action').notNull(), // employee.update, auth.login.failed, …
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    companyId: uuid('company_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    approvalRef: text('approval_ref'),
    remarks: text('remarks'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('audit_entity_idx').on(t.entity, t.entityId),
    index('audit_user_idx').on(t.userId, t.occurredAt),
    index('audit_action_idx').on(t.action, t.occurredAt),
  ],
);
