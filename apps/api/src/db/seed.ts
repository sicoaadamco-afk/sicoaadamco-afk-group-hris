/**
 * Sample data for development, training and UAT.
 * All people, numbers and documents are fictitious. Do not run against production.
 *
 *   npm run seed                     # aborts if data already exists
 *   SEED_PASSWORD=...  sets the sample users' password (default below)
 *   SEED_MUST_CHANGE=false           lets sample users skip the first-login password change
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ALL_PERMISSIONS, PERMISSIONS, type PermissionCode } from '../common/permissions';
import { createDb } from './client';
import * as s from './tables';
import { seedTimeAndLeave } from './seed-time';
import { seedPayroll } from './seed-payroll';

// ───────────── deterministic random ─────────────
let seedState = 20261221;
const rand = () => {
  seedState = (seedState * 1664525 + 1013904223) % 4294967296;
  return seedState / 4294967296;
};
const pick = <T>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
const digits = (n: number) => Array.from({ length: n }, () => int(0, 9)).join('');
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const addMonths = (d: Date, n: number) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x;
};
const TODAY = new Date(`${iso(new Date())}T00:00:00Z`);

// ───────────── roles ─────────────
const P4_HR: PermissionCode[] = ['attendance.read', 'attendance.manage', 'leave.read', 'leave.manage'];
const P5_VIEW: PermissionCode[] = ['payroll.read', 'compensation.read'];
const P3_HR: PermissionCode[] = ['recruitment.read', 'recruitment.manage', 'requisition.create', 'onboarding.manage', 'onboarding.task', 'asset.read', 'asset.manage'];
const HR_CORE: PermissionCode[] = ['dashboard.view', 'org.read', 'position.read', 'employee.read', 'employee.personal.read'];
const ROLES: { code: string; name: string; description: string; permissions: PermissionCode[] }[] = [
  { code: 'SUPER_ADMIN', name: 'Super Administrator', description: 'System administration (IT). Every permission.', permissions: ALL_PERMISSIONS },
  {
    code: 'GROUP_HR_ADMIN',
    name: 'Group HR Administrator',
    description: 'Group-wide HR oversight and configuration. Does not manage system access.',
    permissions: [
      ...HR_CORE, 'org.manage', 'position.manage', 'employee.create', 'employee.update', 'employee.archive', 'employee.govid.read',
      'document.read', 'document.upload', 'document.sensitive.read', 'changerequest.create', 'changerequest.approve',
      'user.read', 'audit.read', 'settings.manage', 'report.export', 'workflow.manage',
      ...P3_HR, ...P4_HR, ...P5_VIEW, 'payroll.settings', 'benefit.manage',
    ],
  },
  {
    code: 'HR_MANAGER',
    name: 'HR Manager',
    description: 'Approves master-file changes for a company.',
    permissions: [
      ...HR_CORE, 'position.manage', 'employee.create', 'employee.update', 'employee.archive', 'employee.govid.read',
      'document.read', 'document.upload', 'document.sensitive.read', 'changerequest.create', 'changerequest.approve', 'audit.read', 'report.export',
      ...P3_HR, ...P4_HR, ...P5_VIEW, 'compensation.manage', 'benefit.manage',
    ],
  },
  {
    code: 'HR_OFFICER',
    name: 'HR Officer',
    description: 'Maintains employee records and files change requests (maker).',
    permissions: [...HR_CORE, 'employee.create', 'employee.update', 'employee.govid.read', 'document.read', 'document.upload', 'changerequest.create', 'report.export', 'recruitment.read', 'recruitment.manage', 'onboarding.manage', 'onboarding.task', 'asset.read', 'attendance.read', 'leave.read', 'leave.manage'],
  },
  { code: 'RECRUITMENT_OFFICER', name: 'Recruitment Officer', description: 'Recruitment, offers, hiring and onboarding.', permissions: ['dashboard.view', 'org.read', 'position.read', 'employee.read', 'employee.create', 'recruitment.read', 'recruitment.manage', 'onboarding.manage', 'onboarding.task'] },
  { code: 'PAYROLL_OFFICER', name: 'Payroll Officer', description: 'Payroll processing.', permissions: ['dashboard.view', 'org.read', 'position.read', 'employee.read', 'employee.govid.read', 'report.export', 'onboarding.task', 'attendance.read', 'leave.read', ...P5_VIEW, 'payroll.manage', 'compensation.manage', 'loan.manage', 'benefit.manage'] },
  { code: 'TIMEKEEPING_OFFICER', name: 'Timekeeping Officer', description: 'Schedules, attendance imports, corrections and period validation.', permissions: ['dashboard.view', 'org.read', 'employee.read', 'report.export', 'attendance.read', 'attendance.manage', 'leave.read'] },
  { code: 'TRAINING_OFFICER', name: 'Training and Development Officer', description: 'Training records (Phase 6 modules).', permissions: ['dashboard.view', 'org.read', 'employee.read', 'document.read', 'document.upload'] },
  {
    code: 'EMPLOYEE_RELATIONS_OFFICER',
    name: 'Employee Relations Officer',
    description: 'Disciplinary and grievance records.',
    permissions: ['dashboard.view', 'org.read', 'employee.read', 'employee.personal.read', 'document.read', 'document.upload', 'document.sensitive.read'],
  },
  { code: 'DEPARTMENT_HEAD', name: 'Department Head', description: 'Views their department, requests manpower, approves team transactions.', permissions: ['dashboard.view', 'org.read', 'position.read', 'employee.read', 'requisition.create', 'recruitment.read', 'onboarding.task', 'attendance.read', 'leave.read'] },
  { code: 'DEPARTMENT_SUPERVISOR', name: 'Department Supervisor', description: 'Views their team and approves team transactions.', permissions: ['org.read', 'employee.read', 'onboarding.task', 'attendance.read', 'leave.read'] },
  { code: 'IT_SUPPORT', name: 'IT Support', description: 'Creates accounts and issues equipment during onboarding; clears IT items at separation.', permissions: ['org.read', 'employee.read', 'onboarding.task', 'asset.read', 'asset.manage'] },
  { code: 'ADMIN_SERVICES', name: 'Administration / General Services', description: 'Issues IDs, uniforms and company property; clears property at separation.', permissions: ['org.read', 'employee.read', 'onboarding.task', 'asset.read', 'asset.manage'] },
  { code: 'FINANCE_PERSONNEL', name: 'Finance Personnel', description: 'Finance-side access to employee lists, payroll and exports; approves payroll and loans.', permissions: ['dashboard.view', 'org.read', 'employee.read', 'report.export', ...P5_VIEW] },
  { code: 'EMPLOYEE', name: 'Employee', description: 'Self-service access to own records.', permissions: ['self.view'] },
  { code: 'MANAGEMENT_APPROVER', name: 'Authorized Management', description: 'Final approver for manpower requests, job offers, salary adjustments and transfers.', permissions: ['dashboard.view', 'org.read', 'position.read', 'employee.read'] },
  { code: 'MANAGEMENT_VIEWER', name: 'Management Viewer', description: 'Read-only workforce information.', permissions: ['dashboard.view', 'org.read', 'position.read', 'employee.read', 'attendance.read', 'leave.read'] },
];

const LOOKUPS: { category: (typeof s.lookupCategory.enumValues)[number]; code: string; label: string; meta?: Record<string, unknown> }[] = [
  { category: 'EMPLOYMENT_CLASSIFICATION', code: 'REGULAR', label: 'Regular' },
  { category: 'EMPLOYMENT_CLASSIFICATION', code: 'PROBATIONARY', label: 'Probationary', meta: { probationMonths: 6 } },
  { category: 'EMPLOYMENT_CLASSIFICATION', code: 'CONTRACTUAL', label: 'Contractual', meta: { requiresContractEnd: true } },
  { category: 'EMPLOYMENT_CLASSIFICATION', code: 'PROJECT_BASED', label: 'Project-based', meta: { requiresContractEnd: true } },
  { category: 'EMPLOYMENT_CLASSIFICATION', code: 'SEASONAL', label: 'Seasonal', meta: { requiresContractEnd: true } },
  { category: 'EMPLOYMENT_CLASSIFICATION', code: 'CONSULTANT', label: 'Consultant', meta: { requiresContractEnd: true } },
  { category: 'EMPLOYMENT_STATUS', code: 'ACTIVE', label: 'Active', meta: { countsAsActive: true } },
  { category: 'EMPLOYMENT_STATUS', code: 'ON_LEAVE', label: 'On leave', meta: { countsAsActive: true } },
  { category: 'EMPLOYMENT_STATUS', code: 'SUSPENDED', label: 'Suspended', meta: { countsAsActive: true } },
  { category: 'EMPLOYMENT_STATUS', code: 'RESIGNED', label: 'Resigned', meta: { separated: true } },
  { category: 'EMPLOYMENT_STATUS', code: 'TERMINATED', label: 'Terminated', meta: { separated: true } },
  { category: 'EMPLOYMENT_STATUS', code: 'END_OF_CONTRACT', label: 'End of contract', meta: { separated: true } },
  { category: 'EMPLOYMENT_STATUS', code: 'RETIRED', label: 'Retired', meta: { separated: true } },
  { category: 'CIVIL_STATUS', code: 'SINGLE', label: 'Single' },
  { category: 'CIVIL_STATUS', code: 'MARRIED', label: 'Married' },
  { category: 'CIVIL_STATUS', code: 'WIDOWED', label: 'Widowed' },
  { category: 'CIVIL_STATUS', code: 'SEPARATED', label: 'Legally separated' },
  { category: 'GENDER', code: 'MALE', label: 'Male' },
  { category: 'GENDER', code: 'FEMALE', label: 'Female' },
  { category: 'MOVEMENT_TYPE', code: 'HIRE', label: 'New hire' },
  { category: 'MOVEMENT_TYPE', code: 'REGULARIZATION', label: 'Regularization' },
  { category: 'MOVEMENT_TYPE', code: 'PROMOTION', label: 'Promotion' },
  { category: 'MOVEMENT_TYPE', code: 'DEMOTION', label: 'Demotion' },
  { category: 'MOVEMENT_TYPE', code: 'TRANSFER', label: 'Transfer (department or branch)' },
  { category: 'MOVEMENT_TYPE', code: 'INTERCOMPANY_TRANSFER', label: 'Transfer to another company' },
  { category: 'MOVEMENT_TYPE', code: 'REASSIGNMENT', label: 'Position reassignment' },
  { category: 'MOVEMENT_TYPE', code: 'SUPERVISOR_CHANGE', label: 'Change of supervisor' },
  { category: 'MOVEMENT_TYPE', code: 'STATUS_CHANGE', label: 'Employment status change' },
  { category: 'MOVEMENT_TYPE', code: 'CONTRACT_RENEWAL', label: 'Contract renewal' },
  { category: 'MOVEMENT_TYPE', code: 'SEPARATION', label: 'Separation' },
  { category: 'SEPARATION_TYPE', code: 'RESIGNATION', label: 'Voluntary resignation' },
  { category: 'SEPARATION_TYPE', code: 'TERMINATION', label: 'Involuntary separation' },
  { category: 'SEPARATION_TYPE', code: 'RETIREMENT', label: 'Retirement' },
  { category: 'SEPARATION_TYPE', code: 'END_OF_CONTRACT', label: 'End of contract' },
  { category: 'SEPARATION_TYPE', code: 'ABANDONMENT', label: 'Job abandonment' },
];

const DOC_TYPES = [
  { code: 'CONTRACT', name: 'Employment contract', category: 'Employment', requiredFor201: true },
  { code: 'PIS', name: 'Personal information sheet', category: 'Personal', requiredFor201: true },
  { code: 'GOV_ID', name: 'Government-issued ID', category: 'Personal', requiredFor201: true, hasExpiry: true },
  { code: 'BIRTH_CERT', name: 'PSA birth certificate', category: 'Personal', requiredFor201: true },
  { code: 'NBI', name: 'NBI clearance', category: 'Pre-employment', requiredFor201: true, hasExpiry: true },
  { code: 'MEDICAL', name: 'Pre-employment medical certificate', category: 'Pre-employment', requiredFor201: true, isSensitive: true },
  { code: 'DIPLOMA', name: 'Diploma or transcript of records', category: 'Education', requiredFor201: true },
  { code: 'HANDBOOK_ACK', name: 'Employee handbook acknowledgment', category: 'Employment', requiredFor201: true },
  { code: 'GOV_NUMBERS', name: 'SSS, PhilHealth, Pag-IBIG and TIN proof', category: 'Statutory', requiredFor201: false },
  { code: 'TRAINING_CERT', name: 'Training certificate', category: 'Training' },
  { code: 'EVALUATION', name: 'Performance evaluation', category: 'Performance' },
  { code: 'DISCIPLINARY', name: 'Disciplinary record', category: 'Employee relations', isSensitive: true },
  { code: 'OTHER', name: 'Other employment document', category: 'Other' },
];

// ───────────── organization ─────────────
type Dept = { code: string; name: string; division?: string; staff: [string, number][] };
type Co = {
  code: string;
  name: string;
  type: 'PARENT' | 'SUBSIDIARY';
  industry: string;
  target: number;
  divisions: [string, string][];
  departments: Dept[];
  locations: [string, string, (typeof s.locationType.enumValues)[number]][];
};

const COMPANIES: Co[] = [
  {
    code: 'ADM',
    name: 'ADAMCO',
    type: 'PARENT',
    industry: 'Agricultural machinery distribution, agrochemical retail, trailer bed manufacturing and custom fabrication',
    target: 132,
    divisions: [['COM', 'Commercial'], ['FIN', 'Finance and Administration'], ['OPS', 'Operations']],
    departments: [
      { code: 'HR', name: 'HR Department', division: 'FIN', staff: [['HR Officer', 3], ['HR Assistant', 1]] },
      { code: 'TREASURY', name: 'Treasury', division: 'FIN', staff: [['Treasury Analyst', 3], ['Cashier', 2]] },
      { code: 'ACCOUNTING', name: 'Accounting', division: 'FIN', staff: [['Accountant', 3], ['Accounting Clerk', 4]] },
      { code: 'AUDIT', name: 'Accounting and Audit', division: 'FIN', staff: [['Internal Auditor', 3]] },
      { code: 'MIS', name: 'Information Technology', division: 'FIN', staff: [['Software Developer', 6], ['IT Support Specialist', 2]] },
      { code: 'GSD', name: 'General Services', division: 'FIN', staff: [['GSD Staff', 3], ['Driver', 3]] },
      { code: 'SALES', name: 'Sales', division: 'COM', staff: [['Sales Representative', 12], ['Sales Coordinator', 3]] },
      { code: 'GOVSALES', name: 'Gov Sales', division: 'COM', staff: [['Government Sales Specialist', 4]] },
      { code: 'SAPS', name: 'SAPS', division: 'COM', staff: [['Sales Analyst', 4]] },
      { code: 'MARKETING', name: 'Marketing', division: 'COM', staff: [['Marketing Officer', 4]] },
      { code: 'SICOA', name: 'SICOA', division: 'COM', staff: [['SICOA Specialist', 3]] },
      { code: 'SERVICE', name: 'Service and Parts', division: 'OPS', staff: [['Service Technician', 10], ['Parts Clerk', 3]] },
      { code: 'WAREHOUSE', name: 'Warehouse and Logistics', division: 'OPS', staff: [['Warehouse Staff', 9], ['Inventory Controller', 3]] },
      { code: 'TRAILER', name: 'Trailer Bed Manufacturing', division: 'OPS', staff: [['Welder', 9], ['Production Worker', 9]] },
      { code: 'FABRICATION', name: 'Custom Fabrication', division: 'OPS', staff: [['Fabricator', 6]] },
    ],
    locations: [
      ['HO', 'Head Office', 'HEAD_OFFICE'],
      ['WH-MAIN', 'Main Warehouse', 'WAREHOUSE'],
      ['PLANT-TB', 'Trailer Bed Plant', 'MANUFACTURING'],
      ['FAB-SHOP', 'Fabrication Shop', 'MANUFACTURING'],
      ['SVC-01', 'Service Center', 'SERVICE_CENTER'],
      ['BR-01', 'Branch 01', 'BRANCH'],
      ['BR-02', 'Branch 02', 'BRANCH'],
      ['BR-03', 'Branch 03', 'BRANCH'],
      ['BR-04', 'Branch 04', 'BRANCH'],
    ],
  },
  {
    code: 'FIN',
    name: 'Ada Finco',
    type: 'SUBSIDIARY',
    industry: 'Financing: loan processing, credit and collection',
    target: 48,
    divisions: [],
    departments: [
      { code: 'CREDIT', name: 'Loans and Credit', staff: [['Credit Investigator', 6], ['Loan Processor', 6]] },
      { code: 'COLLECTION', name: 'Collection', staff: [['Collector', 12], ['Collection Analyst', 3]] },
      { code: 'FINANCE', name: 'Finance and Accounting', staff: [['Accountant', 3], ['Cashier', 3]] },
      { code: 'ADMIN', name: 'Administration', staff: [['Admin Officer', 3], ['Document Controller', 2]] },
    ],
    locations: [
      ['HO', 'Head Office', 'HEAD_OFFICE'],
      ['BR-01', 'Branch 01', 'BRANCH'],
      ['BR-02', 'Branch 02', 'BRANCH'],
    ],
  },
  {
    code: 'ALSI',
    name: 'ALSI',
    type: 'SUBSIDIARY',
    industry: 'Livestock products and solutions, distribution and farm operations',
    target: 36,
    divisions: [],
    departments: [
      { code: 'SALES', name: 'Sales and Distribution', staff: [['Sales Representative', 8], ['Delivery Staff', 4]] },
      { code: 'FARM', name: 'Farm Operations', staff: [['Farm Technician', 9], ['Farm Hand', 6]] },
      { code: 'ADMIN', name: 'Administration', staff: [['Admin Officer', 3]] },
    ],
    locations: [
      ['HO', 'Office', 'HEAD_OFFICE'],
      ['FARM-01', 'Farm 01', 'FARM'],
      ['DEPOT', 'Distribution Depot', 'WAREHOUSE'],
    ],
  },
  {
    code: 'ATECH',
    name: 'ADATECH',
    type: 'SUBSIDIARY',
    industry: 'Agricultural biotechnology: agrochemical development, manufacturing, testing and distribution',
    target: 24,
    divisions: [],
    departments: [
      { code: 'RND', name: 'Research and Development', staff: [['Research Associate', 4]] },
      { code: 'MFG', name: 'Manufacturing', staff: [['Production Operator', 6]] },
      { code: 'QA', name: 'Quality Assurance', staff: [['QA Analyst', 3]] },
      { code: 'DIST', name: 'Distribution', staff: [['Distribution Staff', 3]] },
      { code: 'ADMIN', name: 'Administration', staff: [['Admin Officer', 2]] },
    ],
    locations: [
      ['HO', 'Office', 'HEAD_OFFICE'],
      ['LAB', 'Laboratory', 'LABORATORY'],
      ['PLANT', 'Formulation Plant', 'MANUFACTURING'],
    ],
  },
];

const DEPT_LOCATION: Record<string, string> = {
  WAREHOUSE: 'WH-MAIN', TRAILER: 'PLANT-TB', FABRICATION: 'FAB-SHOP', SERVICE: 'SVC-01', FARM: 'FARM-01', RND: 'LAB', QA: 'LAB', MFG: 'PLANT', DIST: 'DEPOT',
};

const FIRST_M = ['Juan', 'Jose', 'Mark', 'John Paul', 'Christian', 'Rodel', 'Arnel', 'Jerome', 'Rommel', 'Ramon', 'Paolo', 'Kevin', 'Joshua', 'Ronald', 'Edgar', 'Noel', 'Dennis', 'Carlo', 'Miguel', 'Rafael', 'Jayson', 'Ariel', 'Ferdinand', 'Renato', 'Gilbert'];
const FIRST_F = ['Maria', 'Ana', 'Kristine', 'Jennifer', 'Michelle', 'Rowena', 'Grace', 'Liza', 'Joy', 'Camille', 'Patricia', 'Rhea', 'Shiela', 'Angelica', 'Mae', 'Lovely', 'Aileen', 'Marites', 'Cristina', 'Rosalie', 'Janine', 'Princess', 'Divina', 'Erlinda', 'Charmaine'];
const LAST = ['Santos', 'Reyes', 'Cruz', 'Bautista', 'Ocampo', 'Garcia', 'Mendoza', 'Torres', 'Tomas', 'Andrada', 'Castillo', 'Flores', 'Villanueva', 'Ramos', 'Castro', 'Rivera', 'Aquino', 'Navarro', 'Salazar', 'Mercado', 'Aguilar', 'Domingo', 'Gonzales', 'Dela Cruz', 'De Leon', 'Pascual', 'Manalo', 'Soriano', 'Lopez', 'Valdez', 'Panganiban', 'Dizon', 'Medina', 'Fernandez', 'Lim', 'Tan', 'Del Rosario', 'Magbanua', 'Esguerra', 'Saldana'];
const MIDDLE = ['Santos', 'Reyes', 'Lopez', 'Garcia', 'Cruz', 'Ramos', 'Torres', 'Diaz', 'Perez', 'Morales'];
const TOWNS = ['Calapan City, Oriental Mindoro', 'Batangas City, Batangas', 'Lipa City, Batangas', 'Lucena City, Quezon', 'San Pablo City, Laguna', 'Calamba City, Laguna', 'Quezon City, Metro Manila', 'Pasig City, Metro Manila', 'Tarlac City, Tarlac', 'Cabanatuan City, Nueva Ecija'];

function tinyPdf(title: string) {
  const body = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length ${44 + title.length}>>stream\nBT /F1 18 Tf 72 720 Td (SAMPLE - ${title}) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

async function main() {
  const url = process.env.DATABASE_URL;
  const keyB64 = process.env.DATA_ENCRYPTION_KEY;
  if (!url || !keyB64) throw new Error('DATABASE_URL and DATA_ENCRYPTION_KEY must be set');
  if (process.env.NODE_ENV === 'production' && process.env.SEED_ALLOW_PRODUCTION !== 'true') throw new Error('Refusing to seed sample data in production');
  const key = Buffer.from(keyB64, 'base64');
  const encrypt = (plain: string) => {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join('.');
  };

  const { db, pool } = createDb(url);
  const existing = await db.select({ id: s.companies.id }).from(s.companies).limit(1);
  if (existing.length) {
    console.log('Data already exists; seed skipped. Use a fresh database to reseed.');
    await pool.end();
    return;
  }

  const password = process.env.SEED_PASSWORD ?? 'ChangeMe#2026hris';
  const mustChange = process.env.SEED_MUST_CHANGE !== 'false';
  const storageDir = path.resolve(process.env.STORAGE_DIR ?? './storage');

  await db.transaction(async (tx) => {
    // Permissions, roles, lookups, document types, salary grades
    await tx.insert(s.permissions).values(Object.entries(PERMISSIONS).map(([code, [module, description]]) => ({ code, module, description }))).onConflictDoNothing();
    const roleIds: Record<string, string> = {};
    for (const r of ROLES) {
      // Migrations may already have created some roles; upsert by code.
      const [row] = await tx
        .insert(s.roles)
        .values({ code: r.code, name: r.name, description: r.description, isSystem: true })
        .onConflictDoUpdate({ target: s.roles.code, set: { name: r.name, description: r.description } })
        .returning();
      roleIds[r.code] = row.id;
      await tx.insert(s.rolePermissions).values(r.permissions.map((p) => ({ roleId: row.id, permissionCode: p }))).onConflictDoNothing();
    }
    await tx.insert(s.lookupValues).values(LOOKUPS.map((l, i) => ({ ...l, sortOrder: i, meta: l.meta ?? null })));
    const docTypes = await tx
      .insert(s.documentTypes)
      .values(DOC_TYPES.map((d, i) => ({ requiredFor201: false, hasExpiry: false, isSensitive: false, ...d, sortOrder: i })))
      .returning();
    const grades = await tx
      .insert(s.salaryGrades)
      .values(Array.from({ length: 10 }, (_, i) => ({ code: `SG${i + 1}`, name: `Salary Grade ${i + 1}`, level: i + 1, minMonthly: String(15000 + i * 9000), maxMonthly: String(21000 + i * 12000) })))
      .returning();
    const sg = (level: number) => grades[Math.min(9, Math.max(0, level - 1))].id;

    // Companies and structure
    const parent = { id: '' };
    const emps: { id: string; companyCode: string; deptCode: string; companyId: string; departmentId: string; level: 'M' | 'S' | 'R'; first: string; last: string }[] = [];
    let seqNo = 0;

    for (const co of COMPANIES) {
      const [c] = await tx
        .insert(s.companies)
        .values({ code: co.code, name: co.name, type: co.type, parentId: co.type === 'SUBSIDIARY' ? parent.id : null, industry: co.industry })
        .returning();
      if (co.type === 'PARENT') parent.id = c.id;
      const divs: Record<string, string> = {};
      for (const [code, name] of co.divisions) {
        const [d] = await tx.insert(s.divisions).values({ companyId: c.id, code, name }).returning();
        divs[code] = d.id;
      }
      const locs: Record<string, string> = {};
      for (const [code, name, type] of co.locations) {
        const [l] = await tx.insert(s.locations).values({ companyId: c.id, code, name, type }).returning();
        locs[code] = l.id;
      }

      // Fill departments in proportion to the company's target headcount.
      const totalApproved = co.departments.reduce((n, d) => n + 2 + d.staff.reduce((m, [, k]) => m + k, 0), 0);
      const fillRatio = Math.min(1, co.target / totalApproved);

      for (const d of co.departments) {
        const [dept] = await tx.insert(s.departments).values({ companyId: c.id, divisionId: d.division ? divs[d.division] : null, code: d.code, name: d.name }).returning();
        const [mgrPos] = await tx
          .insert(s.positions)
          .values({ companyId: c.id, departmentId: dept.id, code: `${d.code}-MGR`, title: `${d.name} Manager`, jobClassification: 'Managerial', salaryGradeId: sg(8), approvedHeadcount: 1 })
          .returning();
        const [supPos] = await tx
          .insert(s.positions)
          .values({ companyId: c.id, departmentId: dept.id, code: `${d.code}-SUP`, title: `${d.name} Supervisor`, jobClassification: 'Supervisory', salaryGradeId: sg(6), approvedHeadcount: 1, reportsToId: mgrPos.id })
          .returning();
        const staffPos: { id: string; approved: number }[] = [];
        for (const [i, [title, approved]] of d.staff.entries()) {
          const [p] = await tx
            .insert(s.positions)
            .values({ companyId: c.id, departmentId: dept.id, code: `${d.code}-${String(i + 1).padStart(2, '0')}`, title, jobClassification: 'Rank and File', salaryGradeId: sg(int(2, 4)), approvedHeadcount: approved, reportsToId: supPos.id })
            .returning();
          staffPos.push({ id: p.id, approved });
        }

        const locCode = DEPT_LOCATION[d.code] && locs[DEPT_LOCATION[d.code]] ? DEPT_LOCATION[d.code] : d.code === 'SALES' && locs['BR-01'] ? null : 'HO';
        const branchCodes = co.locations.filter(([, , t]) => t === 'BRANCH').map(([code]) => code);

        const makeEmployee = async (positionId: string, level: 'M' | 'S' | 'R', supervisorId: string | null) => {
          seqNo++;
          const female = rand() < 0.45;
          const first = pick(female ? FIRST_F : FIRST_M);
          const last = pick(LAST);
          // Hire date: managers long-tenured; others spread over 12 years, with a cluster of recent hires.
          const recent = level === 'R' && rand() < 0.14;
          const hired = recent ? addDays(TODAY, -int(3, 175)) : addDays(TODAY, -int(level === 'M' ? 2500 : 200, 4300));
          let classification = 'REGULAR';
          let regularizationDate: string | null = iso(addMonths(hired, 6));
          let contractEndDate: string | null = null;
          if (recent) {
            classification = 'PROBATIONARY';
            regularizationDate = null;
          } else if (level === 'R' && rand() < 0.1) {
            classification = co.code === 'ALSI' && d.code === 'FARM' ? 'SEASONAL' : d.code === 'TRAILER' || d.code === 'FABRICATION' ? 'PROJECT_BASED' : 'CONTRACTUAL';
            regularizationDate = null;
            contractEndDate = iso(addDays(TODAY, int(-5, 150)));
            if (contractEndDate < iso(hired)) contractEndDate = iso(addDays(hired, 180));
          }
          const roll = rand();
          let status = roll < 0.03 ? 'ON_LEAVE' : 'ACTIVE';
          let separationDate: string | null = null;
          if (level === 'R' && !recent && roll > 0.96) {
            status = pick(['RESIGNED', 'END_OF_CONTRACT', 'RESIGNED']);
            separationDate = iso(addDays(TODAY, -int(1, 60)));
          }
          const year = hired.getUTCFullYear();
          const [{ v }] = await tx
            .insert(s.employeeNumberSequences)
            .values({ companyId: c.id, year, lastValue: 1 })
            .onConflictDoUpdate({ target: [s.employeeNumberSequences.companyId, s.employeeNumberSequences.year], set: { lastValue: sqlInc } })
            .returning({ v: s.employeeNumberSequences.lastValue });
          const locationId = locCode ? locs[locCode] : branchCodes.length ? locs[pick(branchCodes)] : locs.HO;
          const [e] = await tx
            .insert(s.employees)
            .values({
              employeeNo: `${co.code}-${year}-${String(v).padStart(5, '0')}`,
              companyId: c.id,
              departmentId: dept.id,
              locationId,
              positionId,
              supervisorId,
              salaryGradeId: level === 'M' ? sg(8) : level === 'S' ? sg(6) : sg(int(2, 4)),
              classification,
              status,
              dateHired: iso(hired),
              regularizationDate,
              contractEndDate,
              separationDate,
            })
            .returning();
          const birth = addDays(hired, -int(22 * 365, 45 * 365));
          await tx.insert(s.employeePersonal).values({
            employeeId: e.id,
            firstName: first,
            middleName: pick(MIDDLE),
            lastName: last,
            birthDate: iso(birth),
            gender: female ? 'FEMALE' : 'MALE',
            civilStatus: pick(['SINGLE', 'MARRIED', 'MARRIED', 'SINGLE', 'WIDOWED']),
            email: `${first.toLowerCase().replace(/\s/g, '')}.${last.toLowerCase().replace(/\s/g, '')}${seqNo}@sample.adamco.test`,
            mobile: `09${int(15, 99)}${digits(7)}`,
            address: `${int(1, 999)} Sample St., ${pick(TOWNS)}`,
            emergencyName: `${pick(female ? FIRST_M : FIRST_F)} ${last}`,
            emergencyRelation: pick(['Spouse', 'Parent', 'Sibling']),
            emergencyPhone: `09${int(15, 99)}${digits(7)}`,
          });
          if (rand() < 0.9) {
            const sss = `${digits(2)}-${digits(7)}-${digits(1)}`;
            const ph = `${digits(2)}-${digits(9)}-${digits(1)}`;
            const hdmf = `${digits(4)}-${digits(4)}-${digits(4)}`;
            const tin = `${digits(3)}-${digits(3)}-${digits(3)}-000`;
            const l4 = (x: string) => x.replace(/\D/g, '').slice(-4);
            await tx.insert(s.employeeGovIds).values({
              employeeId: e.id,
              sssEnc: encrypt(sss), sssLast4: l4(sss),
              philhealthEnc: encrypt(ph), philhealthLast4: l4(ph),
              pagibigEnc: encrypt(hdmf), pagibigLast4: l4(hdmf),
              tinEnc: encrypt(tin), tinLast4: l4(tin),
            });
          }
          await tx.insert(s.employmentRecords).values({
            employeeId: e.id, effectiveDate: iso(hired), movementType: 'HIRE', companyId: c.id, departmentId: dept.id, positionId, locationId,
            classification: recent ? 'PROBATIONARY' : classification === 'REGULAR' ? 'PROBATIONARY' : classification, status: 'ACTIVE', remarks: 'New hire',
          });
          if (regularizationDate) {
            await tx.insert(s.employmentRecords).values({
              employeeId: e.id, effectiveDate: regularizationDate, movementType: 'REGULARIZATION', companyId: c.id, departmentId: dept.id, positionId, locationId,
              classification: 'REGULAR', status: 'ACTIVE', remarks: 'Passed probationary evaluation',
            });
          }
          if (separationDate) {
            await tx.insert(s.employmentRecords).values({
              employeeId: e.id, effectiveDate: separationDate, movementType: 'SEPARATION', companyId: c.id, departmentId: dept.id, positionId, locationId,
              classification, status, remarks: status === 'RESIGNED' ? 'Voluntary resignation' : 'Contract ended',
            });
          }
          emps.push({ id: e.id, companyCode: co.code, deptCode: d.code, companyId: c.id, departmentId: dept.id, level, first, last });
          return e.id;
        };

        const mgr = await makeEmployee(mgrPos.id, 'M', null);
        await tx.update(s.departments).set({ headEmployeeId: mgr }).where(eq(s.departments.id, dept.id));
        const sup = await makeEmployee(supPos.id, 'S', mgr);
        for (const p of staffPos) {
          // Leave some positions short to show vacancies in the manpower complement.
          const fill = Math.max(p.approved > 1 ? 1 : 0, Math.round(p.approved * fillRatio) - (rand() < 0.25 ? 1 : 0));
          for (let k = 0; k < fill; k++) await makeEmployee(p.id, 'R', sup);
        }
      }
    }

    // A group head of HR and an IT administrator, both in ADAMCO.
    const adm = COMPANIES[0];
    const hrMgr = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'HR' && e.level === 'M')!;
    const hrSup = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'HR' && e.level === 'S')!;
    const hrOfficer = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'HR' && e.level === 'R')!;
    const misMgr = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'MIS' && e.level === 'M')!;
    const treasuryMgr = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'TREASURY' && e.level === 'M')!;
    const salesSup = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'SALES' && e.level === 'S')!;
    const finAdminMgr = emps.find((e) => e.companyCode === 'FIN' && e.deptCode === 'ADMIN' && e.level === 'M')!;
    const rankFile = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'WAREHOUSE' && e.level === 'R')!;
    void adm;

    // ADAMCO HR serves as group HR; documents filed for most employees.
    const hash = await bcrypt.hash(password, 12);
    const mkUser = async (email: string, displayName: string, employeeId: string | null, grants: { role: string; scope: (typeof s.accessScope.enumValues)[number]; companyId?: string; departmentId?: string }[]) => {
      const [u] = await tx.insert(s.users).values({ email, displayName, passwordHash: hash, employeeId, mustChangePassword: mustChange }).returning();
      await tx.insert(s.userRoles).values(grants.map((g) => ({ userId: u.id, roleId: roleIds[g.role], scope: g.scope, companyId: g.companyId ?? null, departmentId: g.departmentId ?? null })));
      return u;
    };
    const admId = emps.find((e) => e.companyCode === 'ADM')!.companyId;
    const finId = emps.find((e) => e.companyCode === 'FIN')!.companyId;

    const itAdmin = await mkUser('admin@sample.adamco.test', 'System Administrator', null, [{ role: 'SUPER_ADMIN', scope: 'GROUP' }]);
    await mkUser('group.hr@sample.adamco.test', `${hrMgr.first} ${hrMgr.last}`, hrMgr.id, [
      { role: 'GROUP_HR_ADMIN', scope: 'GROUP' },
      { role: 'EMPLOYEE', scope: 'SELF' },
    ]);
    const hrManager = await mkUser('hr.manager@sample.adamco.test', `${hrSup.first} ${hrSup.last}`, hrSup.id, [
      { role: 'HR_MANAGER', scope: 'COMPANY', companyId: admId },
      { role: 'EMPLOYEE', scope: 'SELF' },
    ]);
    const officer = await mkUser('hr.officer@sample.adamco.test', `${hrOfficer.first} ${hrOfficer.last}`, hrOfficer.id, [
      { role: 'HR_OFFICER', scope: 'COMPANY', companyId: admId },
      { role: 'EMPLOYEE', scope: 'SELF' },
    ]);
    await mkUser('finco.hr@sample.adamco.test', `${finAdminMgr.first} ${finAdminMgr.last}`, finAdminMgr.id, [
      { role: 'HR_MANAGER', scope: 'COMPANY', companyId: finId },
      { role: 'EMPLOYEE', scope: 'SELF' },
    ]);
    await mkUser('treasury.head@sample.adamco.test', `${treasuryMgr.first} ${treasuryMgr.last}`, treasuryMgr.id, [
      { role: 'DEPARTMENT_HEAD', scope: 'DEPARTMENT', departmentId: treasuryMgr.departmentId, companyId: admId },
      { role: 'EMPLOYEE', scope: 'SELF' },
    ]);
    await mkUser('sales.supervisor@sample.adamco.test', `${salesSup.first} ${salesSup.last}`, salesSup.id, [
      { role: 'DEPARTMENT_SUPERVISOR', scope: 'TEAM' },
      { role: 'EMPLOYEE', scope: 'SELF' },
    ]);
    await mkUser('employee@sample.adamco.test', `${rankFile.first} ${rankFile.last}`, rankFile.id, [{ role: 'EMPLOYEE', scope: 'SELF' }]);
    await mkUser('management@sample.adamco.test', 'Management Viewer', null, [{ role: 'MANAGEMENT_VIEWER', scope: 'GROUP' }]);
    void misMgr;

    // 201 files: most employees complete, some missing items, a few IDs expiring soon.
    const required = docTypes.filter((d) => d.requiredFor201);
    const pdfCache = new Map<string, { buf: Buffer; sha: string }>();
    await mkdir(path.join(storageDir, 'sample'), { recursive: true });
    for (const dt of required) {
      const buf = tinyPdf(dt.name);
      pdfCache.set(dt.id, { buf, sha: createHash('sha256').update(buf).digest('hex') });
    }
    let docN = 0;
    for (const e of emps) {
      const completeness = rand();
      for (const dt of required) {
        if (completeness < 0.25 && rand() < 0.35) continue; // incomplete 201 file
        const f = pdfCache.get(dt.id)!;
        docN++;
        const key = `sample/${String(docN).padStart(5, '0')}.pdf`;
        await writeFile(path.join(storageDir, key), f.buf);
        const expiresAt = dt.hasExpiry ? iso(addDays(TODAY, rand() < 0.06 ? int(1, 28) : int(60, 900))) : null;
        await tx.insert(s.employeeDocuments).values({
          employeeId: e.id,
          documentTypeId: dt.id,
          fileName: `${dt.code.toLowerCase()}-${e.last.toLowerCase().replace(/\s/g, '')}.pdf`,
          storageKey: key,
          mimeType: 'application/pdf',
          sizeBytes: f.buf.length,
          sha256: f.sha,
          expiresAt,
          uploadedById: officer.id,
        });
      }
    }

    // Pending maker-checker requests for the approvals queue.
    const salesStaff = emps.filter((e) => e.companyCode === 'ADM' && e.deptCode === 'SALES' && e.level === 'R').slice(0, 3);
    const [svcDept] = await tx.select().from(s.departments).where(eq(s.departments.id, emps.find((e) => e.deptCode === 'SERVICE')!.departmentId));
    for (const [i, e] of salesStaff.entries()) {
      const [cur] = await tx.select().from(s.employees).where(eq(s.employees.id, e.id));
      const transfer = i === 0;
      await tx.insert(s.changeRequests).values({
        referenceNo: `CR-SAMPLE-${i + 1}`,
        employeeId: e.id,
        companyId: cur.companyId,
        departmentId: cur.departmentId,
        changeType: 'EMPLOYMENT',
        movementType: transfer ? 'TRANSFER' : 'STATUS_CHANGE',
        effectiveDate: iso(addDays(TODAY, 15)),
        before: transfer ? { departmentId: cur.departmentId, positionId: cur.positionId } : { status: cur.status },
        after: transfer ? { departmentId: svcDept.id, positionId: null } : { status: 'ON_LEAVE' },
        reason: transfer ? 'Transfer to Service and Parts per department head request' : 'Approved extended leave',
        requestedById: officer.id,
      });
    }


    // ── Additional sample users for later-phase roles ──
    const accMgr = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'ACCOUNTING' && e.level === 'M')!;
    const accStaff = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'ACCOUNTING' && e.level === 'R')!;
    const hrStaff2 = emps.filter((e) => e.companyCode === 'ADM' && e.deptCode === 'HR' && e.level === 'R')[1] ?? hrOfficer;
    const gsdMgr = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'GSD' && e.level === 'M')!;
    const itStaff = emps.find((e) => e.companyCode === 'ADM' && e.deptCode === 'MIS' && e.level === 'R')!;
    await mkUser('recruitment@sample.adamco.test', `${hrStaff2.first} ${hrStaff2.last}`, hrStaff2.id, [{ role: 'RECRUITMENT_OFFICER', scope: 'GROUP' }, { role: 'EMPLOYEE', scope: 'SELF' }]);
    await mkUser('payroll@sample.adamco.test', `${accStaff.first} ${accStaff.last}`, accStaff.id, [{ role: 'PAYROLL_OFFICER', scope: 'GROUP' }, { role: 'EMPLOYEE', scope: 'SELF' }]);
    await mkUser('finance@sample.adamco.test', `${accMgr.first} ${accMgr.last}`, accMgr.id, [{ role: 'FINANCE_PERSONNEL', scope: 'GROUP' }, { role: 'EMPLOYEE', scope: 'SELF' }]);
    await mkUser('it.support@sample.adamco.test', `${itStaff.first} ${itStaff.last}`, itStaff.id, [{ role: 'IT_SUPPORT', scope: 'GROUP' }, { role: 'EMPLOYEE', scope: 'SELF' }]);
    await mkUser('admin.services@sample.adamco.test', `${gsdMgr.first} ${gsdMgr.last}`, gsdMgr.id, [{ role: 'ADMIN_SERVICES', scope: 'GROUP' }, { role: 'EMPLOYEE', scope: 'SELF' }]);
    await mkUser('approver@sample.adamco.test', 'Authorized Management', null, [{ role: 'MANAGEMENT_APPROVER', scope: 'GROUP' }]);

    // ── Phase 3: recruitment, onboarding and company property ──
    const dept = (co: string, code: string) => emps.find((e) => e.companyCode === co && e.deptCode === code)!;
    const recruiterUser = officer;
    const reqs = [
      { co: 'ADM', d: 'SERVICE', title: 'Service Technician', type: 'REPLACEMENT', n: 2, status: 'FOR_APPROVAL' as const },
      { co: 'ADM', d: 'MIS', title: 'Software Developer', type: 'NEW_POSITION', n: 1, status: 'APPROVED' as const },
      { co: 'FIN', d: 'CREDIT', title: 'Credit Investigator', type: 'REPLACEMENT', n: 1, status: 'APPROVED' as const },
      { co: 'ADM', d: 'TRAILER', title: 'Welder', type: 'ADDITIONAL', n: 3, status: 'APPROVED' as const },
      { co: 'ALSI', d: 'FARM', title: 'Farm Technician', type: 'SEASONAL', n: 3, status: 'FOR_APPROVAL' as const },
    ];
    const SOURCES = ['Referral', 'JobStreet', 'Walk-in', 'Facebook', 'Indeed', 'Job fair'];
    const STAGES = ['APPLIED', 'INITIAL_SCREENING', 'FOR_INTERVIEW', 'FOR_ASSESSMENT', 'FOR_FINAL_INTERVIEW', 'REJECTED'] as const;
    let rn = 0;
    for (const r of reqs) {
      rn++;
      const d0 = dept(r.co, r.d);
      const [req] = await tx
        .insert(s.jobRequisitions)
        .values({ referenceNo: `MR-SAMPLE-${rn}`, companyId: d0.companyId, departmentId: d0.departmentId, title: r.title, requestType: r.type, headcount: r.n, classification: r.type === 'SEASONAL' ? 'SEASONAL' : 'PROBATIONARY', justification: `${r.type === 'REPLACEMENT' ? 'Replacement for resigned staff' : 'Additional manpower for expected volume'} (sample)`, status: r.status, requestedById: recruiterUser.id, approvedAt: r.status === 'APPROVED' ? addDays(TODAY, -int(10, 40)) : null })
        .returning();
      if (r.status === 'FOR_APPROVAL') {
        await tx.insert(s.approvalRequests).values({
          referenceNo: `MR-SAMPLE-A${rn}`, transactionType: 'MANPOWER_REQUEST', entityId: req.id, title: `${r.n} × ${r.title}`, companyId: d0.companyId, departmentId: d0.departmentId, requestedById: recruiterUser.id, currentStep: 1,
          steps: [
            { name: 'Department head', approver: { type: 'DEPARTMENT_HEAD' }, decision: 'APPROVED', decidedAt: new Date().toISOString() },
            { name: 'HR', approver: { type: 'ROLE', roleCode: 'HR_MANAGER,GROUP_HR_ADMIN' } },
            { name: 'Authorized management', approver: { type: 'ROLE', roleCode: 'MANAGEMENT_APPROVER' } },
          ],
          summary: { link: '/recruitment?tab=requisitions' },
        });
        continue;
      }
      const posted = addDays(TODAY, -int(5, 60));
      const [vac] = await tx.insert(s.vacancies).values({ requisitionId: req.id, companyId: d0.companyId, departmentId: d0.departmentId, title: r.title, openings: r.n, classification: 'PROBATIONARY', postedAt: iso(posted), description: `${r.title} (sample vacancy)` }).returning();
      for (let k = 0; k < int(4, 9); k++) {
        const female = rand() < 0.5;
        const [ap] = await tx.insert(s.applicants).values({ firstName: pick(female ? FIRST_F : FIRST_M), lastName: pick(LAST), email: `applicant${rn}${k}@sample.adamco.test`, mobile: `09${int(15, 99)}${digits(7)}`, source: pick(SOURCES), createdById: recruiterUser.id }).returning();
        const st = pick(STAGES);
        const applied = addDays(posted, int(0, 10));
        const [app] = await tx.insert(s.applications).values({ applicantId: ap.id, vacancyId: vac.id, companyId: d0.companyId, status: st, appliedAt: iso(applied), rejectionReason: st === 'REJECTED' ? 'Did not meet minimum qualifications' : null, backgroundCheck: st === 'FOR_FINAL_INTERVIEW' ? { references: 'VERIFIED', nbi: 'PENDING' } : {} }).returning();
        await tx.insert(s.applicationEvents).values({ applicationId: app.id, toStatus: 'APPLIED', actorId: recruiterUser.id });
        if (st !== 'APPLIED' && st !== 'REJECTED') await tx.insert(s.applicationEvents).values({ applicationId: app.id, fromStatus: 'APPLIED', toStatus: st, actorId: recruiterUser.id });
        if (['FOR_INTERVIEW', 'FOR_ASSESSMENT', 'FOR_FINAL_INTERVIEW'].includes(st)) {
          await tx.insert(s.interviews).values({ applicationId: app.id, kind: st === 'FOR_FINAL_INTERVIEW' ? 'FINAL' : st === 'FOR_ASSESSMENT' ? 'ASSESSMENT' : 'INITIAL', scheduledAt: new Date(Date.now() + int(1, 6) * 86_400_000 + 9 * 3_600_000), location: 'Head Office, HR room', interviewerIds: [hrManager.id] });
        }
      }
    }
    // Company property
    const ADM_ID = admId;
    const assetRows = [
      ...Array.from({ length: 12 }, (_, i) => ({ companyId: ADM_ID, assetTag: `LT-${String(200 + i).padStart(4, '0')}`, category: 'LAPTOP', description: 'Laptop, 14-inch business notebook', serialNo: `SN${digits(8)}` })),
      ...Array.from({ length: 8 }, (_, i) => ({ companyId: ADM_ID, assetTag: `MP-${String(80 + i).padStart(4, '0')}`, category: 'PHONE', description: 'Company mobile phone', serialNo: `IMEI${digits(10)}` })),
      ...Array.from({ length: 6 }, (_, i) => ({ companyId: ADM_ID, assetTag: `TL-${String(450 + i).padStart(4, '0')}`, category: 'PPE', description: 'Welding helmet and gloves set', serialNo: null })),
    ];
    const createdAssets = await tx.insert(s.assets).values(assetRows).returning();
    const holders = emps.filter((e) => e.companyCode === 'ADM' && e.level !== 'R').concat(emps.filter((e) => e.deptCode === 'TRAILER' && e.level === 'R'));
    for (const [i, a] of createdAssets.entries()) {
      if (i % 3 === 2) continue;
      const h = a.category === 'PPE' ? emps.filter((e) => e.deptCode === 'TRAILER')[i % 6] : holders[i % holders.length];
      if (!h) continue;
      await tx.insert(s.assetAssignments).values({ assetId: a.id, employeeId: h.id, issuedAt: iso(addDays(TODAY, -int(20, 700))), issuedById: officer.id, acknowledged: rand() < 0.7 });
      await tx.update(s.assets).set({ status: 'ISSUED' }).where(eq(s.assets.id, a.id));
    }
    // Onboarding checklists for recent hires
    const TASKS = [
      ['Collect pre-employment requirements', 'HR', -3], ['Sign employment contract', 'HR', 0], ['Handbook and policy acknowledgment', 'HR', 1],
      ['Create system and email accounts', 'IT', 0], ['Issue laptop or equipment', 'IT', 1], ['Issue company ID and uniform', 'ADMIN', 3],
      ['Department orientation', 'HIRING_DEPT', 1], ['Job-specific training plan', 'HIRING_DEPT', 14], ['Enroll in payroll and statutory contributions', 'PAYROLL', 7],
    ] as const;
    const recentHires = await tx.select({ id: s.employees.id, hired: s.employees.dateHired }).from(s.employees).where(sql`${s.employees.dateHired} > current_date - 60`);
    for (const h of recentHires) {
      const [c] = await tx.insert(s.onboardingChecklists).values({ employeeId: h.id, startDate: h.hired, coordinatorUserId: officer.id }).returning();
      const age = Math.round((Date.now() - Date.parse(h.hired)) / 86_400_000);
      await tx.insert(s.onboardingTasks).values(
        TASKS.map(([title, ownerGroup, due], i) => {
          const dueDate = iso(addDays(new Date(`${h.hired}T00:00:00Z`), due));
          const done = age > due + 2 && rand() < 0.8;
          return { checklistId: c.id, title, ownerGroup, dueDate, sortOrder: i, status: done ? ('DONE' as const) : ('PENDING' as const), completedById: done ? officer.id : null, completedAt: done ? new Date() : null };
        }),
      );
    }
    // ── Phase 4: schedules, holidays, attendance and leave ──
    const tkStaff = emps.filter((e) => e.companyCode === 'ADM' && e.deptCode === 'HR' && e.level === 'R')[2] ?? hrOfficer;
    await mkUser('timekeeping@sample.adamco.test', `${tkStaff.first} ${tkStaff.last}`, tkStaff.id, [{ role: 'TIMEKEEPING_OFFICER', scope: 'GROUP' }, { role: 'EMPLOYEE', scope: 'SELF' }]);
    await seedTimeAndLeave(tx, { rand, int, pick, officerId: officer.id });
    await seedPayroll(tx, { rand, int, digits, encrypt, officerId: officer.id });

    await tx.insert(s.auditLogs).values({ userId: itAdmin.id, userEmail: 'seed', action: 'system.seed', entity: 'system', remarks: `Sample data: ${emps.length} employees, ${docN} documents` });
    console.log(`Seeded ${emps.length} sample employees, ${docN} documents, ${ROLES.length} roles.`);
    void hrManager;
  });

  await pool.end();
  console.log(`Sample users share the password from SEED_PASSWORD (default "ChangeMe#2026hris")${mustChange ? ' and must change it at first sign-in' : ''}.`);
}

const sqlInc = sql`${s.employeeNumberSequences.lastValue} + 1`;

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
