/** Approval workflow engine and notifications (shared by Phases 3–8). */
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { companies, departments, employees, users } from './schema';

export const approvalStatus = pgEnum('approval_status', ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']);

/** Who may act on a step. */
export interface WorkflowStep {
  name: string;
  /** ROLE: one or more role codes, comma-separated (e.g. "HR_OFFICER,HR_MANAGER"). */
  approver: { type: 'SUPERVISOR' | 'DEPARTMENT_HEAD' | 'ROLE'; roleCode?: string };
}

/** Approval route per transaction type; the most specific active definition wins. */
export const workflowDefinitions = pgTable(
  'workflow_definitions',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    transactionType: text('transaction_type').notNull(), // LEAVE, OVERTIME, MANPOWER_REQUEST, …
    name: text('name').notNull(),
    companyId: uuid('company_id').references(() => companies.id), // null = all companies
    minAmount: numeric('min_amount', { precision: 14, scale: 2 }), // applies at or above this amount
    steps: jsonb('steps').$type<WorkflowStep[]>().notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [index('workflow_def_type_idx').on(t.transactionType)],
);

export interface RequestStep extends WorkflowStep {
  /** Set when the step was reassigned to a specific user. */
  assigneeUserId?: string | null;
  decidedById?: string | null;
  decidedAt?: string | null;
  decision?: 'APPROVED' | 'REJECTED' | null;
}

export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    referenceNo: text('reference_no').notNull().unique(),
    transactionType: text('transaction_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    title: text('title').notNull(),
    summary: jsonb('summary').$type<Record<string, unknown>>(),
    companyId: uuid('company_id').notNull().references(() => companies.id),
    departmentId: uuid('department_id').references(() => departments.id),
    employeeId: uuid('employee_id').references(() => employees.id), // subject employee, if any
    amount: numeric('amount', { precision: 14, scale: 2 }),
    requestedById: uuid('requested_by_id').notNull().references(() => users.id),
    workflowId: uuid('workflow_id').references(() => workflowDefinitions.id),
    steps: jsonb('steps').$type<RequestStep[]>().notNull(),
    currentStep: integer('current_step').notNull().default(0),
    status: approvalStatus('status').notNull().default('PENDING'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('approval_req_status_idx').on(t.status, t.companyId),
    index('approval_req_entity_idx').on(t.transactionType, t.entityId),
  ],
);

export const approvalActions = pgTable(
  'approval_actions',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    requestId: uuid('request_id').notNull().references(() => approvalRequests.id),
    stepIndex: integer('step_index').notNull(),
    action: text('action').notNull(), // SUBMIT, APPROVE, REJECT, REASSIGN, CANCEL
    actorId: uuid('actor_id').notNull().references(() => users.id),
    reassignedToId: uuid('reassigned_to_id').references(() => users.id),
    remarks: text('remarks'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('approval_actions_req_idx').on(t.requestId)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id').notNull().references(() => users.id),
    type: text('type').notNull(), // approval.pending, approval.decided, reminder.contract, …
    title: text('title').notNull(),
    body: text('body'),
    link: text('link'),
    dedupeKey: text('dedupe_key'), // prevents duplicate reminders
    readAt: timestamp('read_at', { withTimezone: true }),
    emailPending: boolean('email_pending').notNull().default(false), // outbox for the mailer
    emailedAt: timestamp('emailed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.readAt), uniqueIndex('notifications_dedupe_uq').on(t.userId, t.dedupeKey)],
);

export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: uuid('user_id').notNull().references(() => users.id),
    type: text('type').notNull(),
    inApp: boolean('in_app').notNull().default(true),
    email: boolean('email').notNull().default(true),
  },
  (t) => [uniqueIndex('notification_pref_uq').on(t.userId, t.type)],
);
