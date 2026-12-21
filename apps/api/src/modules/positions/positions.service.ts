import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { companies, departments, employees, positions, salaryGrades } from '../../db/schema';
import { AccessService } from '../../common/access.service';
import { AuditService, diff, type AuditActor } from '../../common/audit.service';
import type { AuthUser } from '../../common/types';
import { RulesService } from '../../common/rules.service';
import type { PositionDto } from './positions.dto';

type Actor = AuditActor & { user: AuthUser };

@Injectable()
export class PositionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly rules: RulesService,
  ) {}

  private async companyCond(user: AuthUser, perm: 'position.read' | 'position.manage') {
    const ids = await this.access.companyIds(user, perm);
    if (ids === null) return undefined;
    return ids.length ? inArray(positions.companyId, ids) : sql`false`;
  }

  /** Positions with approved vs. actual headcount (manpower complement). */
  async complement(user: AuthUser, f: { companyId?: string; departmentId?: string }) {
    const filled = this.db
      .select({ positionId: employees.positionId, n: sql<number>`count(*)::int`.as('n') })
      .from(employees)
      .where(and(inArray(employees.status, await this.rules.activeStatuses()), isNull(employees.archivedAt)))
      .groupBy(employees.positionId)
      .as('filled');
    const rows = await this.db
      .select({
        id: positions.id,
        code: positions.code,
        title: positions.title,
        jobClassification: positions.jobClassification,
        approvedHeadcount: positions.approvedHeadcount,
        isActive: positions.isActive,
        reportsToId: positions.reportsToId,
        description: positions.description,
        companyId: positions.companyId,
        companyCode: companies.code,
        departmentId: positions.departmentId,
        departmentName: departments.name,
        salaryGradeId: positions.salaryGradeId,
        salaryGrade: salaryGrades.code,
        actual: sql<number>`coalesce(${filled.n}, 0)`.mapWith(Number),
      })
      .from(positions)
      .innerJoin(companies, eq(companies.id, positions.companyId))
      .innerJoin(departments, eq(departments.id, positions.departmentId))
      .leftJoin(salaryGrades, eq(salaryGrades.id, positions.salaryGradeId))
      .leftJoin(filled, eq(filled.positionId, positions.id))
      .where(
        and(
          await this.companyCond(user, 'position.read'),
          f.companyId ? eq(positions.companyId, f.companyId) : undefined,
          f.departmentId ? eq(positions.departmentId, f.departmentId) : undefined,
        ),
      )
      .orderBy(asc(companies.code), asc(departments.name), asc(positions.title));

    const items = rows.map((r) => ({
      ...r,
      vacancies: Math.max(0, r.approvedHeadcount - r.actual),
      overComplement: Math.max(0, r.actual - r.approvedHeadcount),
      utilization: r.approvedHeadcount ? Math.round((r.actual / r.approvedHeadcount) * 1000) / 10 : null,
    }));
    const totals = items
      .filter((i) => i.isActive)
      .reduce(
        (t, i) => ({ approved: t.approved + i.approvedHeadcount, actual: t.actual + i.actual, vacancies: t.vacancies + i.vacancies, overComplement: t.overComplement + i.overComplement }),
        { approved: 0, actual: 0, vacancies: 0, overComplement: 0 },
      );
    return { items, totals: { ...totals, utilization: totals.approved ? Math.round((totals.actual / totals.approved) * 1000) / 10 : null } };
  }

  async create(dto: PositionDto, actor: Actor) {
    await this.validate(dto, actor.user);
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx.insert(positions).values(dto).returning();
        await this.audit.log(actor, { action: 'position.create', entity: 'position', entityId: row.id, companyId: row.companyId, after: row }, tx);
        return row;
      });
    } catch (e) {
      if ((e as { cause?: { code?: string } }).cause?.code === '23505' || (e as { code?: string }).code === '23505') throw new ConflictException('Position code already exists in this company');
      throw e;
    }
  }

  async update(id: string, dto: PositionDto, actor: Actor) {
    const [existing] = await this.db.select().from(positions).where(eq(positions.id, id));
    if (!existing) throw new NotFoundException('Position not found');
    await this.access.assertCompany(actor.user, 'position.manage', existing.companyId);
    if (dto.reportsToId === id) throw new BadRequestException('A position cannot report to itself');
    await this.validate(dto, actor.user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.update(positions).set(dto).where(eq(positions.id, id)).returning();
      const d = diff(existing, row);
      if (d.changed.length) await this.audit.log(actor, { action: 'position.update', entity: 'position', entityId: id, companyId: row.companyId, before: d.before, after: d.after }, tx);
      return row;
    });
  }

  private async validate(dto: PositionDto, user: AuthUser) {
    await this.access.assertCompany(user, 'position.manage', dto.companyId);
    const [dept] = await this.db.select({ companyId: departments.companyId }).from(departments).where(eq(departments.id, dto.departmentId));
    if (!dept || dept.companyId !== dto.companyId) throw new BadRequestException('Department does not belong to the selected company');
  }
}
