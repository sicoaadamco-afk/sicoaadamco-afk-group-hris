import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { companies, departments, divisions, documentTypes, employees, locations, lookupValues, salaryGrades } from '../../db/schema';
import { AccessService } from '../../common/access.service';
import { AuditService, diff, type AuditActor } from '../../common/audit.service';
import type { AuthUser } from '../../common/types';
import { RulesService } from '../../common/rules.service';

type Actor = AuditActor & { user: AuthUser };

function uniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && ((e as { code?: string }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505');
}

@Injectable()
export class OrgService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly rules: RulesService,
  ) {}

  // ── Reads (scoped to the companies the user can see) ──

  private async scopeCond(user: AuthUser, col: Parameters<typeof eq>[0]): Promise<SQL | undefined> {
    const ids = await this.access.companyIds(user, 'org.read');
    if (ids === null) return undefined;
    return ids.length ? inArray(col, ids) : eq(col, '00000000-0000-0000-0000-000000000000');
  }

  async listCompanies(user: AuthUser) {
    return this.db.select().from(companies).where(await this.scopeCond(user, companies.id)).orderBy(asc(companies.type), asc(companies.name));
  }

  async listDivisions(user: AuthUser, companyId?: string) {
    const conds = [await this.scopeCond(user, divisions.companyId), companyId ? eq(divisions.companyId, companyId) : undefined];
    return this.db.select().from(divisions).where(and(...conds)).orderBy(asc(divisions.name));
  }

  async listDepartments(user: AuthUser, companyId?: string) {
    const conds = [await this.scopeCond(user, departments.companyId), companyId ? eq(departments.companyId, companyId) : undefined];
    return this.db.select().from(departments).where(and(...conds)).orderBy(asc(departments.name));
  }

  async listLocations(user: AuthUser, companyId?: string) {
    const conds = [await this.scopeCond(user, locations.companyId), companyId ? eq(locations.companyId, companyId) : undefined];
    return this.db.select().from(locations).where(and(...conds)).orderBy(asc(locations.name));
  }

  listSalaryGrades() {
    return this.db.select().from(salaryGrades).orderBy(asc(salaryGrades.level));
  }

  listLookups(category?: string) {
    return this.db
      .select()
      .from(lookupValues)
      .where(category ? eq(lookupValues.category, category as never) : undefined)
      .orderBy(asc(lookupValues.category), asc(lookupValues.sortOrder));
  }

  listDocumentTypes() {
    return this.db.select().from(documentTypes).orderBy(asc(documentTypes.sortOrder));
  }

  // ── Writes (audited; company-scoped where the entity belongs to a company) ──

  private async create<T extends PgTable>(table: T, entity: string, values: Record<string, unknown>, actor: Actor, companyId?: string) {
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = (await tx.insert(table).values(values as never).returning()) as Record<string, unknown>[];
        await this.audit.log(actor, { action: `${entity}.create`, entity, entityId: String(row.id), companyId: companyId ?? null, after: row }, tx);
        return row;
      });
    } catch (e) {
      if (uniqueViolation(e)) throw new ConflictException('A record with this code already exists');
      throw e;
    }
  }

  private async update<T extends PgTable & { id: unknown }>(table: T, entity: string, id: string, values: Record<string, unknown>, actor: Actor, companyId?: string) {
    try {
      return await this.db.transaction(async (tx) => {
        const idCol = (table as unknown as { id: Parameters<typeof eq>[0] }).id;
        const [before] = (await tx.select().from(table as PgTable).where(eq(idCol, id)).for('update')) as Record<string, unknown>[];
        if (!before) throw new NotFoundException(`${entity} not found`);
        const [after] = (await tx.update(table).set(values as never).where(eq(idCol, id)).returning()) as Record<string, unknown>[];
        const d = diff(before, after);
        if (d.changed.length) {
          await this.audit.log(actor, { action: `${entity}.update`, entity, entityId: id, companyId: companyId ?? null, before: d.before, after: d.after }, tx);
        }
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e)) throw new ConflictException('A record with this code already exists');
      throw e;
    }
  }

  async createCompany(dto: Record<string, unknown>, actor: Actor) {
    if (dto.type === 'SUBSIDIARY' && !dto.parentId) throw new BadRequestException('A subsidiary needs a parent company');
    return this.create(companies, 'company', dto, actor);
  }

  async updateCompany(id: string, dto: Record<string, unknown>, actor: Actor) {
    if (dto.parentId === id) throw new BadRequestException('A company cannot be its own parent');
    if (dto.isActive === false) await this.assertNoActiveEmployees(eq(employees.companyId, id));
    return this.update(companies, 'company', id, dto, actor, id);
  }

  async createDivision(dto: { companyId: string } & Record<string, unknown>, actor: Actor) {
    await this.access.assertCompany(actor.user, 'org.manage', dto.companyId);
    return this.create(divisions, 'division', dto, actor, dto.companyId);
  }

  async updateDivision(id: string, dto: { companyId: string } & Record<string, unknown>, actor: Actor) {
    await this.assertOwned(divisions, id, actor.user);
    await this.access.assertCompany(actor.user, 'org.manage', dto.companyId);
    return this.update(divisions, 'division', id, dto, actor, dto.companyId);
  }

  async createDepartment(dto: { companyId: string } & Record<string, unknown>, actor: Actor) {
    await this.access.assertCompany(actor.user, 'org.manage', dto.companyId);
    return this.create(departments, 'department', dto, actor, dto.companyId);
  }

  async updateDepartment(id: string, dto: { companyId: string } & Record<string, unknown>, actor: Actor) {
    await this.assertOwned(departments, id, actor.user);
    await this.access.assertCompany(actor.user, 'org.manage', dto.companyId);
    if (dto.parentId === id) throw new BadRequestException('A department cannot be its own parent');
    if (dto.isActive === false) await this.assertNoActiveEmployees(eq(employees.departmentId, id));
    return this.update(departments, 'department', id, dto, actor, dto.companyId);
  }

  async createLocation(dto: { companyId: string } & Record<string, unknown>, actor: Actor) {
    await this.access.assertCompany(actor.user, 'org.manage', dto.companyId);
    return this.create(locations, 'location', dto, actor, dto.companyId);
  }

  async updateLocation(id: string, dto: { companyId: string } & Record<string, unknown>, actor: Actor) {
    await this.assertOwned(locations, id, actor.user);
    await this.access.assertCompany(actor.user, 'org.manage', dto.companyId);
    return this.update(locations, 'location', id, dto, actor, dto.companyId);
  }

  createSalaryGrade = (dto: Record<string, unknown>, actor: Actor) => this.create(salaryGrades, 'salary_grade', dto, actor);
  updateSalaryGrade = (id: string, dto: Record<string, unknown>, actor: Actor) => this.update(salaryGrades, 'salary_grade', id, dto, actor);
  createLookup = async (dto: Record<string, unknown>, actor: Actor) => {
    const r = await this.create(lookupValues, 'lookup', dto, actor);
    this.rules.invalidate();
    return r;
  };
  updateLookup = async (id: string, dto: Record<string, unknown>, actor: Actor) => {
    const r = await this.update(lookupValues, 'lookup', id, dto, actor);
    this.rules.invalidate();
    return r;
  };
  createDocumentType = (dto: Record<string, unknown>, actor: Actor) => this.create(documentTypes, 'document_type', dto, actor);
  updateDocumentType = (id: string, dto: Record<string, unknown>, actor: Actor) => this.update(documentTypes, 'document_type', id, dto, actor);

  /** The record being edited must already belong to a company the user manages. */
  private async assertOwned(table: typeof divisions | typeof departments | typeof locations, id: string, user: AuthUser) {
    const [row] = await this.db.select({ companyId: table.companyId }).from(table).where(eq(table.id, id));
    if (!row) throw new NotFoundException('Record not found');
    await this.access.assertCompany(user, 'org.manage', row.companyId);
  }

  private async assertNoActiveEmployees(cond: SQL) {
    const [row] = await this.db.select({ id: employees.id }).from(employees).where(and(cond, inArray(employees.status, await this.rules.activeStatuses()))).limit(1);
    if (row) throw new ConflictException('Reassign the active employees before deactivating this unit');
  }
}
