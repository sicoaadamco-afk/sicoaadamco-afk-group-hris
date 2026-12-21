import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import ExcelJS from 'exceljs';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import {
  changeRequests,
  companies,
  departments,
  documentTypes,
  employeeDocuments,
  employeeGovIds,
  employeeNumberSequences,
  employeePersonal,
  employees,
  employmentRecords,
  locations,
  positions,
  salaryGrades,
} from '../../db/schema';
import { AccessService } from '../../common/access.service';
import { AuditService, diff, type AuditActor } from '../../common/audit.service';
import { CryptoService } from '../../common/crypto.service';
import { RulesService } from '../../common/rules.service';
import type { PermissionCode } from '../../common/permissions';
import { hasPermission, type AuthUser } from '../../common/types';
import { addMonths, daysFromToday, likePattern, paging, today } from '../../common/util';
import type { CreateEmployeeDto, EmploymentChangeDto, GovIdsDto, UpdatePersonalDto } from './employees.dto';

export type Actor = AuditActor & { user: AuthUser };

export const GOV_FIELDS = ['sss', 'philhealth', 'pagibig', 'tin'] as const;
export type GovField = (typeof GOV_FIELDS)[number];

export interface EmploymentFields {
  companyId: string;
  departmentId: string;
  locationId?: string | null;
  positionId?: string | null;
  supervisorId?: string | null;
  salaryGradeId?: string | null;
  classification: string;
  status: string;
  dateHired: string;
  regularizationDate?: string | null;
  contractEndDate?: string | null;
  separationDate?: string | null;
}

/** Active employees missing a current (non-expired) required 201 document. */
export const MISSING_201 = sql`exists (
  select 1 from document_types dt
  where dt.required_for_201 and dt.is_active
    and not exists (
      select 1 from employee_documents d
      where d.employee_id = ${employees.id} and d.document_type_id = dt.id and d.superseded_at is null
        and (d.expires_at is null or d.expires_at >= current_date)))`;

const supervisorPersonal = alias(employeePersonal, 'supervisor_personal');

export function fullName(p: { firstName: string; middleName?: string | null; lastName: string; suffix?: string | null } | null | undefined) {
  if (!p) return '';
  const mi = p.middleName ? ` ${p.middleName.charAt(0)}.` : '';
  return `${p.lastName}, ${p.firstName}${mi}${p.suffix ? ` ${p.suffix}` : ''}`;
}

const SORTS: Record<string, SQL> = {
  name: sql`${employeePersonal.lastName}, ${employeePersonal.firstName}`,
  employeeNo: sql`${employees.employeeNo}`,
  dateHired: sql`${employees.dateHired}`,
  company: sql`${companies.code}`,
  department: sql`${departments.name}`,
};

@Injectable()
export class EmployeesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly rules: RulesService,
  ) {}

  // ───────────────────────────── Queries ─────────────────────────────

  private listConditions(user: AuthUser, q: Record<string, string | undefined>) {
    const conds: (SQL | undefined)[] = [this.access.employeeCondition(user, 'employee.read')];
    if (q.q?.trim()) {
      const p = likePattern(q.q.trim());
      conds.push(
        or(
          ilike(employees.employeeNo, p),
          ilike(employeePersonal.lastName, p),
          ilike(employeePersonal.firstName, p),
          ilike(sql`${employeePersonal.firstName} || ' ' || ${employeePersonal.lastName}`, p),
          ilike(positions.title, p),
        ),
      );
    }
    if (q.companyId) conds.push(eq(employees.companyId, q.companyId));
    if (q.departmentId) conds.push(eq(employees.departmentId, q.departmentId));
    if (q.locationId) conds.push(eq(employees.locationId, q.locationId));
    if (q.status) conds.push(inArray(employees.status, q.status.split(',')));
    if (q.classification) conds.push(inArray(employees.classification, q.classification.split(',')));
    if (q.incomplete201 === 'true') conds.push(MISSING_201);
    if (q.includeArchived !== 'true') conds.push(isNull(employees.archivedAt));
    return and(...conds);
  }

  private baseListQuery() {
    return this.db
      .select({
        id: employees.id,
        employeeNo: employees.employeeNo,
        firstName: employeePersonal.firstName,
        middleName: employeePersonal.middleName,
        lastName: employeePersonal.lastName,
        suffix: employeePersonal.suffix,
        companyId: employees.companyId,
        companyCode: companies.code,
        companyName: companies.name,
        departmentId: employees.departmentId,
        departmentName: departments.name,
        positionTitle: positions.title,
        locationName: locations.name,
        classification: employees.classification,
        status: employees.status,
        dateHired: employees.dateHired,
        regularizationDate: employees.regularizationDate,
        contractEndDate: employees.contractEndDate,
        supervisorId: employees.supervisorId,
        archivedAt: employees.archivedAt,
      })
      .from(employees)
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(positions, eq(positions.id, employees.positionId))
      .leftJoin(locations, eq(locations.id, employees.locationId));
  }

  async list(user: AuthUser, q: Record<string, string | undefined>) {
    const { page, pageSize, offset } = paging(q);
    const where = this.listConditions(user, q);
    const sortKey = SORTS[q.sort ?? 'name'] ?? SORTS.name;
    const order = q.dir === 'desc' ? sql`${sortKey} desc` : sql`${sortKey} asc`;
    const [rows, [{ total }]] = await Promise.all([
      this.baseListQuery().where(where).orderBy(order, asc(employees.employeeNo)).limit(pageSize).offset(offset),
      this.db
        .select({ total: count() })
        .from(employees)
        .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
        .leftJoin(positions, eq(positions.id, employees.positionId))
        .where(where),
    ]);
    return { items: rows.map((r) => ({ ...r, fullName: fullName(r) })), total, page, pageSize };
  }

  async exportMasterlist(user: AuthUser, q: Record<string, string | undefined>, actor: Actor) {
    const rows = await this.baseListQuery().where(this.listConditions(user, q)).orderBy(asc(companies.code), asc(employeePersonal.lastName)).limit(20000);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Group HRIS';
    wb.created = new Date();
    const ws = wb.addWorksheet('Employee Masterlist', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'Employee No.', key: 'employeeNo', width: 18 },
      { header: 'Name', key: 'fullName', width: 32 },
      { header: 'Company', key: 'companyName', width: 26 },
      { header: 'Department', key: 'departmentName', width: 26 },
      { header: 'Position', key: 'positionTitle', width: 30 },
      { header: 'Location', key: 'locationName', width: 22 },
      { header: 'Classification', key: 'classification', width: 16 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Date Hired', key: 'dateHired', width: 12 },
      { header: 'Regularization', key: 'regularizationDate', width: 14 },
      { header: 'Contract End', key: 'contractEndDate', width: 13 },
    ];
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    rows.forEach((r) => ws.addRow({ ...r, fullName: fullName(r) }));
    ws.autoFilter = { from: 'A1', to: 'K1' };
    await this.audit.log(actor, { action: 'report.export', entity: 'employee_masterlist', remarks: `${rows.length} rows`, after: { filters: q } });
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  private async scopedHas(user: AuthUser, perm: PermissionCode, employeeId: string) {
    return hasPermission(user, perm) && this.access.canAccessEmployee(user, perm, employeeId);
  }

  async detail(user: AuthUser, id: string) {
    await this.access.assertEmployee(user, 'employee.read', id);
    const [row] = await this.db
      .select({
        e: employees,
        p: employeePersonal,
        g: employeeGovIds,
        companyName: companies.name,
        companyCode: companies.code,
        departmentName: departments.name,
        positionTitle: positions.title,
        locationName: locations.name,
        salaryGradeCode: salaryGrades.code,
        supervisorFirst: supervisorPersonal.firstName,
        supervisorLast: supervisorPersonal.lastName,
      })
      .from(employees)
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .leftJoin(employeeGovIds, eq(employeeGovIds.employeeId, employees.id))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(positions, eq(positions.id, employees.positionId))
      .leftJoin(locations, eq(locations.id, employees.locationId))
      .leftJoin(salaryGrades, eq(salaryGrades.id, employees.salaryGradeId))
      .leftJoin(supervisorPersonal, eq(supervisorPersonal.employeeId, employees.supervisorId))
      .where(eq(employees.id, id));
    if (!row) throw new NotFoundException('Employee not found');

    const self = user.employeeId === id;
    const [canPersonal, canGov, canUpdate, canRequest, canApprove, canDocs, canUpload, canArchive] = await Promise.all([
      self ? Promise.resolve(true) : this.scopedHas(user, 'employee.personal.read', id),
      this.scopedHas(user, 'employee.govid.read', id),
      this.scopedHas(user, 'employee.update', id),
      this.scopedHas(user, 'changerequest.create', id),
      this.scopedHas(user, 'changerequest.approve', id),
      this.scopedHas(user, 'document.read', id),
      this.scopedHas(user, 'document.upload', id),
      this.scopedHas(user, 'employee.archive', id),
    ]);

    const { employeeId: _e, photoKey: _k, ...p } = row.p;
    const personal = canPersonal
      ? p
      : { firstName: p.firstName, middleName: p.middleName, lastName: p.lastName, suffix: p.suffix, gender: p.gender, restricted: true as const };

    const govIds = Object.fromEntries(
      GOV_FIELDS.map((f) => {
        const last4 = row.g?.[`${f}Last4` as const] ?? null;
        return [f, last4 ? { masked: `•••• ${last4}`, isSet: true } : { masked: null, isSet: false }];
      }),
    );

    const [pending] = await this.db
      .select({ n: count() })
      .from(changeRequests)
      .where(and(eq(changeRequests.employeeId, id), eq(changeRequests.status, 'PENDING')));

    return {
      id: row.e.id,
      employeeNo: row.e.employeeNo,
      version: row.e.version,
      fullName: fullName(p),
      archivedAt: row.e.archivedAt,
      employment: {
        companyId: row.e.companyId,
        companyName: row.companyName,
        companyCode: row.companyCode,
        departmentId: row.e.departmentId,
        departmentName: row.departmentName,
        positionId: row.e.positionId,
        positionTitle: row.positionTitle,
        locationId: row.e.locationId,
        locationName: row.locationName,
        supervisorId: row.e.supervisorId,
        supervisorName: row.supervisorLast ? `${row.supervisorLast}, ${row.supervisorFirst}` : null,
        salaryGradeId: canPersonal ? row.e.salaryGradeId : null,
        salaryGradeCode: canPersonal ? row.salaryGradeCode : null,
        classification: row.e.classification,
        status: row.e.status,
        dateHired: row.e.dateHired,
        regularizationDate: row.e.regularizationDate,
        contractEndDate: row.e.contractEndDate,
        separationDate: row.e.separationDate,
      },
      personal,
      govIds,
      monitoring: await this.monitoring(row.e),
      documents201: canDocs ? await this.completeness(id) : null,
      pendingChangeRequests: pending.n,
      can: {
        viewPersonal: canPersonal,
        revealGovIds: canGov,
        updatePersonal: canUpdate && !self,
        requestChange: canRequest && !self,
        approve: canApprove,
        viewDocuments: canDocs || self,
        uploadDocuments: canUpload && !self,
        archive: canArchive && !self,
      },
    };
  }

  /** Probation and contract monitoring flags for one employee. */
  private async monitoring(e: typeof employees.$inferSelect) {
    const probation = (await this.rules.probationRules()).find((r) => r.code === e.classification);
    const probationEnd = probation && !e.regularizationDate ? addMonths(e.dateHired, probation.months) : null;
    const days = (d: string | null) => (d ? Math.round((Date.parse(d) - Date.parse(today())) / 86_400_000) : null);
    return {
      probationEndDate: probationEnd,
      probationDaysLeft: days(probationEnd),
      contractDaysLeft: days(e.contractEndDate),
    };
  }

  /** 201-file completeness: required document types vs. current (non-superseded) uploads. */
  async completeness(employeeId: string) {
    const required = await this.db
      .select({ id: documentTypes.id, code: documentTypes.code, name: documentTypes.name, hasExpiry: documentTypes.hasExpiry })
      .from(documentTypes)
      .where(and(eq(documentTypes.requiredFor201, true), eq(documentTypes.isActive, true)))
      .orderBy(asc(documentTypes.sortOrder));
    const current = await this.db
      .select({ documentTypeId: employeeDocuments.documentTypeId, expiresAt: employeeDocuments.expiresAt })
      .from(employeeDocuments)
      .where(and(eq(employeeDocuments.employeeId, employeeId), isNull(employeeDocuments.supersededAt)));
    const have = new Map(current.map((c) => [c.documentTypeId, c.expiresAt]));
    const t = today();
    const soon = daysFromToday(30);
    const missing = required.filter((r) => !have.has(r.id)).map((r) => r.name);
    const expired = required.filter((r) => have.get(r.id) && have.get(r.id)! < t).map((r) => r.name);
    const expiringSoon = current.filter((c) => c.expiresAt && c.expiresAt >= t && c.expiresAt <= soon).length;
    const complete = required.length - missing.length - expired.length;
    return { required: required.length, complete, missing, expired, expiringSoon, percent: required.length ? Math.round((complete / required.length) * 100) : 100 };
  }

  async history(user: AuthUser, id: string) {
    await this.access.assertEmployee(user, 'employee.read', id);
    return this.db
      .select({
        id: employmentRecords.id,
        effectiveDate: employmentRecords.effectiveDate,
        movementType: employmentRecords.movementType,
        companyCode: companies.code,
        companyName: companies.name,
        departmentName: departments.name,
        positionTitle: positions.title,
        locationName: locations.name,
        classification: employmentRecords.classification,
        status: employmentRecords.status,
        remarks: employmentRecords.remarks,
        changeRequestId: employmentRecords.changeRequestId,
        createdAt: employmentRecords.createdAt,
      })
      .from(employmentRecords)
      .innerJoin(companies, eq(companies.id, employmentRecords.companyId))
      .innerJoin(departments, eq(departments.id, employmentRecords.departmentId))
      .leftJoin(positions, eq(positions.id, employmentRecords.positionId))
      .leftJoin(locations, eq(locations.id, employmentRecords.locationId))
      .where(eq(employmentRecords.employeeId, id))
      .orderBy(desc(employmentRecords.effectiveDate), desc(employmentRecords.createdAt));
  }

  /** Full government numbers. Every reveal is written to the audit trail. */
  async revealGovIds(id: string, actor: Actor) {
    await this.access.assertEmployee(actor.user, 'employee.govid.read', id);
    const [g] = await this.db.select().from(employeeGovIds).where(eq(employeeGovIds.employeeId, id));
    const out: Record<GovField, string | null> = { sss: null, philhealth: null, pagibig: null, tin: null };
    if (g) for (const f of GOV_FIELDS) out[f] = g[`${f}Enc` as const] ? this.crypto.decrypt(g[`${f}Enc` as const]!) : null;
    const [e] = await this.db.select({ companyId: employees.companyId }).from(employees).where(eq(employees.id, id));
    await this.audit.log(actor, { action: 'employee.govid.reveal', entity: 'employee', entityId: id, companyId: e?.companyId });
    return out;
  }

  // ───────────────────────────── Commands ─────────────────────────────

  /** Checks that every reference is consistent: same company, no supervisor loops, valid lookups. */
  async validateEmployment(tx: Tx, f: EmploymentFields, employeeId?: string) {
    const [dept] = await tx.select({ companyId: departments.companyId, isActive: departments.isActive }).from(departments).where(eq(departments.id, f.departmentId));
    if (!dept || dept.companyId !== f.companyId) throw new BadRequestException('Department does not belong to the selected company');
    if (!dept.isActive) throw new BadRequestException('Department is inactive');
    if (f.locationId) {
      const [loc] = await tx.select({ companyId: locations.companyId }).from(locations).where(eq(locations.id, f.locationId));
      if (!loc || loc.companyId !== f.companyId) throw new BadRequestException('Location does not belong to the selected company');
    }
    if (f.positionId) {
      const [pos] = await tx.select({ companyId: positions.companyId, isActive: positions.isActive }).from(positions).where(eq(positions.id, f.positionId));
      if (!pos || pos.companyId !== f.companyId) throw new BadRequestException('Position does not belong to the selected company');
      if (!pos.isActive) throw new BadRequestException('Position is inactive');
    }
    if (f.salaryGradeId) {
      const [sg] = await tx.select({ id: salaryGrades.id }).from(salaryGrades).where(eq(salaryGrades.id, f.salaryGradeId));
      if (!sg) throw new BadRequestException('Unknown salary grade');
    }
    if (!(await this.rules.isValid('EMPLOYMENT_CLASSIFICATION', f.classification))) throw new BadRequestException(`Unknown employment classification ${f.classification}`);
    if (!(await this.rules.isValid('EMPLOYMENT_STATUS', f.status))) throw new BadRequestException(`Unknown employment status ${f.status}`);
    const cls = await this.rules.classification(f.classification);
    if (cls?.meta.requiresContractEnd && !f.contractEndDate) throw new BadRequestException(`${cls.label} employees need a contract end date`);
    if (f.contractEndDate && f.contractEndDate < f.dateHired) throw new BadRequestException('Contract end date is before the hire date');
    if (f.regularizationDate && f.regularizationDate < f.dateHired) throw new BadRequestException('Regularization date is before the hire date');
    if (f.separationDate && f.separationDate < f.dateHired) throw new BadRequestException('Separation date is before the hire date');
    if ((await this.rules.separatedStatuses()).includes(f.status) && !f.separationDate) throw new BadRequestException('A separation date is required for this status');

    if (f.supervisorId) {
      if (f.supervisorId === employeeId) throw new BadRequestException('An employee cannot supervise themselves');
      // Walk up the chain to prevent reporting loops.
      let cursor: string | null = f.supervisorId;
      for (let i = 0; cursor && i < 50; i++) {
        const [s]: { supervisorId: string | null }[] = await tx.select({ supervisorId: employees.supervisorId }).from(employees).where(eq(employees.id, cursor));
        if (!s) throw new BadRequestException('Supervisor not found');
        if (employeeId && s.supervisorId === employeeId) throw new BadRequestException('This supervisor change would create a reporting loop');
        cursor = s.supervisorId;
      }
    }
  }

  async nextEmployeeNo(tx: Tx, companyId: string, year: number) {
    const [c] = await tx.select({ code: companies.code }).from(companies).where(eq(companies.id, companyId));
    const [seq] = await tx
      .insert(employeeNumberSequences)
      .values({ companyId, year, lastValue: 1 })
      .onConflictDoUpdate({ target: [employeeNumberSequences.companyId, employeeNumberSequences.year], set: { lastValue: sql`${employeeNumberSequences.lastValue} + 1` } })
      .returning({ v: employeeNumberSequences.lastValue });
    return `${c.code}-${year}-${String(seq.v).padStart(5, '0')}`;
  }

  encryptGovIds(g: GovIdsDto | undefined) {
    const out: Record<string, string | null> = {};
    if (!g) return out;
    for (const f of GOV_FIELDS) {
      const v = g[f];
      if (v === undefined) continue;
      out[`${f}Enc`] = v ? this.crypto.encrypt(v.trim()) : null;
      out[`${f}Last4`] = v ? CryptoService.last4(v) : null;
    }
    return out;
  }

  /** Listeners run inside the hiring transaction (e.g. onboarding checklist, compensation). */
  private created: ((tx: Tx, employeeId: string, actor: Actor) => Promise<void>)[] = [];
  onCreated(fn: (tx: Tx, employeeId: string, actor: Actor) => Promise<void>) {
    this.created.push(fn);
  }

  async create(dto: CreateEmployeeDto, actor: Actor) {
    await this.access.assertCompany(actor.user, 'employee.create', dto.employment.companyId);
    return this.db.transaction((tx) => this.createInTx(tx, dto, actor));
  }

  /** Creates the employee inside the caller's transaction (used by hiring from recruitment). */
  async createInTx(tx: Tx, dto: CreateEmployeeDto, actor: Actor) {
    const f = dto.employment;
    {
      await this.validateEmployment(tx, f);
      const employeeNo = await this.nextEmployeeNo(tx, f.companyId, Number(f.dateHired.slice(0, 4)));
      const [e] = await tx
        .insert(employees)
        .values({
          employeeNo,
          companyId: f.companyId,
          departmentId: f.departmentId,
          locationId: f.locationId ?? null,
          positionId: f.positionId ?? null,
          supervisorId: f.supervisorId ?? null,
          salaryGradeId: f.salaryGradeId ?? null,
          classification: f.classification,
          status: f.status,
          dateHired: f.dateHired,
          regularizationDate: f.regularizationDate ?? null,
          contractEndDate: f.contractEndDate ?? null,
        })
        .returning();
      await tx.insert(employeePersonal).values({ employeeId: e.id, ...dto.personal });
      const gov = this.encryptGovIds(dto.govIds);
      if (Object.keys(gov).length) await tx.insert(employeeGovIds).values({ employeeId: e.id, ...gov });
      await tx.insert(employmentRecords).values({
        employeeId: e.id,
        effectiveDate: f.dateHired,
        movementType: 'HIRE',
        companyId: e.companyId,
        departmentId: e.departmentId,
        positionId: e.positionId,
        locationId: e.locationId,
        classification: e.classification,
        status: e.status,
        remarks: 'New hire',
        recordedById: actor.user.id,
      });
      await this.audit.log(
        actor,
        {
          action: 'employee.create',
          entity: 'employee',
          entityId: e.id,
          companyId: e.companyId,
          after: { ...e, personal: dto.personal, govIds: Object.fromEntries(GOV_FIELDS.map((k) => [k, dto.govIds?.[k] ? 'set' : null])) },
        },
        tx,
      );
      for (const fn of this.created) await fn(tx, e.id, actor);
      return { id: e.id, employeeNo };
    }
  }

  async updatePersonal(id: string, dto: UpdatePersonalDto, actor: Actor) {
    if (actor.user.employeeId === id) throw new ForbiddenException('You cannot edit your own employee record. Ask another HR officer.');
    await this.access.assertEmployee(actor.user, 'employee.update', id);
    const { version, ...personal } = dto;
    return this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(employees).where(eq(employees.id, id)).for('update');
      if (e.version !== version) throw new ConflictException('This record was changed by someone else. Reload and try again.');
      if (e.archivedAt) throw new BadRequestException('Archived records are read-only');
      const [before] = await tx.select().from(employeePersonal).where(eq(employeePersonal.employeeId, id));
      const [after] = await tx.update(employeePersonal).set(personal).where(eq(employeePersonal.employeeId, id)).returning();
      const d = diff(before, after);
      if (!d.changed.length) return { version: e.version };
      const [v] = await tx.update(employees).set({ version: e.version + 1 }).where(eq(employees.id, id)).returning({ version: employees.version });
      await this.audit.log(actor, { action: 'employee.personal.update', entity: 'employee', entityId: id, companyId: e.companyId, before: d.before, after: d.after }, tx);
      return { version: v.version };
    });
  }

  async archive(id: string, remarks: string | undefined, actor: Actor) {
    if (actor.user.employeeId === id) throw new ForbiddenException('You cannot archive your own record');
    await this.access.assertEmployee(actor.user, 'employee.archive', id);
    const separated = await this.rules.separatedStatuses();
    return this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(employees).where(eq(employees.id, id)).for('update');
      if (e.archivedAt) throw new BadRequestException('Already archived');
      if (!separated.includes(e.status)) throw new BadRequestException('Only separated employees can be archived. Process the separation first.');
      const now = new Date();
      await tx.update(employees).set({ archivedAt: now, version: e.version + 1 }).where(eq(employees.id, id));
      await this.audit.log(actor, { action: 'employee.archive', entity: 'employee', entityId: id, companyId: e.companyId, before: { archivedAt: null }, after: { archivedAt: now }, remarks }, tx);
      return { archivedAt: now };
    });
  }

  /** Reporting lines plus vacant positions, for the org chart. */
  async orgChart(user: AuthUser, companyId?: string) {
    const active = await this.rules.activeStatuses();
    const cond = and(this.access.employeeCondition(user, 'employee.read'), companyId ? eq(employees.companyId, companyId) : undefined, inArray(employees.status, active), isNull(employees.archivedAt));
    const people = await this.db
      .select({
        id: employees.id,
        employeeNo: employees.employeeNo,
        firstName: employeePersonal.firstName,
        lastName: employeePersonal.lastName,
        supervisorId: employees.supervisorId,
        positionId: employees.positionId,
        positionTitle: positions.title,
        departmentName: departments.name,
        companyCode: companies.code,
      })
      .from(employees)
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .leftJoin(positions, eq(positions.id, employees.positionId))
      .where(cond)
      .limit(5000);
    const ids = new Set(people.map((p) => p.id));
    const nodes = people.map((p) => ({
      id: p.id,
      employeeNo: p.employeeNo,
      name: `${p.firstName} ${p.lastName}`,
      title: p.positionTitle ?? '—',
      department: p.departmentName,
      company: p.companyCode,
      // Supervisors outside the viewer's scope are shown as roots.
      parentId: p.supervisorId && ids.has(p.supervisorId) ? p.supervisorId : null,
    }));

    const companyIds = await this.access.companyIds(user, 'employee.read');
    const filled = new Map<string, number>();
    people.forEach((p) => p.positionId && filled.set(p.positionId, (filled.get(p.positionId) ?? 0) + 1));
    const pos = await this.db
      .select({ id: positions.id, title: positions.title, approved: positions.approvedHeadcount, departmentName: departments.name, companyCode: companies.code, reportsToId: positions.reportsToId })
      .from(positions)
      .innerJoin(departments, eq(departments.id, positions.departmentId))
      .innerJoin(companies, eq(companies.id, positions.companyId))
      .where(and(eq(positions.isActive, true), companyId ? eq(positions.companyId, companyId) : undefined, companyIds ? (companyIds.length ? inArray(positions.companyId, companyIds) : sql`false`) : undefined));
    const vacancies = pos
      .map((p) => ({ positionId: p.id, title: p.title, department: p.departmentName, company: p.companyCode, open: p.approved - (filled.get(p.id) ?? 0) }))
      .filter((v) => v.open > 0);
    return { nodes, vacancies };
  }
}
