import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { companies, departments, employeeDocuments, employeePersonal, employees, positions } from '../../db/schema';
import { AccessService } from '../../common/access.service';
import { RulesService } from '../../common/rules.service';
import type { AuthUser } from '../../common/types';
import { daysFromToday, today } from '../../common/util';
import { ChangeRequestsService } from '../employees/change-requests.service';
import { fullName } from '../employees/employees.service';

export interface DashboardFilters {
  companyId?: string;
  departmentId?: string;
  locationId?: string;
}

const MISSING_201 = sql`exists (
  select 1 from document_types dt
  where dt.required_for_201 and dt.is_active
    and not exists (
      select 1 from employee_documents d
      where d.employee_id = ${employees.id} and d.document_type_id = dt.id and d.superseded_at is null
        and (d.expires_at is null or d.expires_at >= current_date)))`;

@Injectable()
export class DashboardService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly rules: RulesService,
    private readonly changes: ChangeRequestsService,
  ) {}

  async overview(user: AuthUser, f: DashboardFilters) {
    const [active, separated, probationRules, contractCls] = await Promise.all([
      this.rules.activeStatuses(),
      this.rules.separatedStatuses(),
      this.rules.probationRules(),
      this.rules.contractClassifications(),
    ]);
    const t = today();
    const in30 = daysFromToday(30);
    const in60 = daysFromToday(60);
    const ago30 = daysFromToday(-30);

    const filters: SQL[] = [];
    if (f.companyId) filters.push(eq(employees.companyId, f.companyId));
    if (f.departmentId) filters.push(eq(employees.departmentId, f.departmentId));
    if (f.locationId) filters.push(eq(employees.locationId, f.locationId));
    const scope = and(this.access.employeeCondition(user, 'employee.read'), ...filters, isNull(employees.archivedAt));
    const activeCond = and(scope, inArray(employees.status, active));

    const probationEnd = (months: number) => sql`(${employees.dateHired} + make_interval(months => ${months}))::date`;
    const probationCond = probationRules.length
      ? or(...probationRules.map((r) => and(eq(employees.classification, r.code), lte(probationEnd(r.months), sql`${in30}::date`))))
      : sql`false`;
    const probationDueCond = and(activeCond, isNull(employees.regularizationDate), probationCond);
    const contractCond = and(activeCond, inArray(employees.classification, contractCls), isNotNull(employees.contractEndDate), lte(employees.contractEndDate, in60));

    const countWhere = async (where: SQL | undefined) => (await this.db.select({ n: count() }).from(employees).where(where))[0].n;

    const [
      total,
      newHires,
      separated30,
      byCompany,
      byDepartment,
      byClassification,
      probationDue,
      contractsDue,
      incomplete201,
      docsExpiring,
      probationList,
      contractList,
      vacancies,
      pendingApprovals,
    ] = await Promise.all([
      countWhere(activeCond),
      countWhere(and(activeCond, gte(employees.dateHired, ago30))),
      countWhere(and(scope, inArray(employees.status, separated), gte(employees.separationDate, ago30))),
      this.db
        .select({ companyId: companies.id, code: companies.code, name: companies.name, type: companies.type, n: count() })
        .from(employees)
        .innerJoin(companies, eq(companies.id, employees.companyId))
        .where(activeCond)
        .groupBy(companies.id)
        .orderBy(asc(companies.type), desc(count())),
      this.db
        .select({ departmentId: departments.id, name: departments.name, company: companies.code, n: count() })
        .from(employees)
        .innerJoin(departments, eq(departments.id, employees.departmentId))
        .innerJoin(companies, eq(companies.id, employees.companyId))
        .where(activeCond)
        .groupBy(departments.id, companies.code)
        .orderBy(desc(count()))
        .limit(10),
      this.db.select({ classification: employees.classification, n: count() }).from(employees).where(activeCond).groupBy(employees.classification).orderBy(desc(count())),
      countWhere(probationDueCond),
      countWhere(contractCond),
      countWhere(and(activeCond, MISSING_201)),
      this.db
        .select({ n: count() })
        .from(employeeDocuments)
        .innerJoin(employees, eq(employees.id, employeeDocuments.employeeId))
        .where(and(activeCond, isNull(employeeDocuments.supersededAt), gte(employeeDocuments.expiresAt, t), lte(employeeDocuments.expiresAt, in30)))
        .then((r) => r[0].n),
      this.db
        .select({
          id: employees.id,
          employeeNo: employees.employeeNo,
          firstName: employeePersonal.firstName,
          lastName: employeePersonal.lastName,
          middleName: employeePersonal.middleName,
          classification: employees.classification,
          dateHired: employees.dateHired,
          company: companies.code,
        })
        .from(employees)
        .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
        .innerJoin(companies, eq(companies.id, employees.companyId))
        .where(probationDueCond)
        .orderBy(asc(employees.dateHired))
        .limit(8),
      this.db
        .select({
          id: employees.id,
          employeeNo: employees.employeeNo,
          firstName: employeePersonal.firstName,
          lastName: employeePersonal.lastName,
          middleName: employeePersonal.middleName,
          contractEndDate: employees.contractEndDate,
          company: companies.code,
        })
        .from(employees)
        .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
        .innerJoin(companies, eq(companies.id, employees.companyId))
        .where(contractCond)
        .orderBy(asc(employees.contractEndDate))
        .limit(8),
      this.vacancies(user, f, active),
      this.changes.pendingForApprover(user, and(...filters)),
    ]);

    const days = (d: string) => Math.round((Date.parse(d) - Date.parse(t)) / 86_400_000);
    const pct = (n: number) => (total ? Math.round((n / total) * 1000) / 10 : 0);

    return {
      asOf: t,
      kpis: { totalEmployees: total, newHires30d: newHires, openPositions: vacancies, pendingApprovals, separations30d: separated30 },
      distributionByCompany: byCompany.map((c) => ({ ...c, percent: pct(c.n) })),
      headcountByDepartment: byDepartment,
      headcountByClassification: byClassification.map((c) => ({ ...c, percent: pct(c.n) })),
      activities: {
        pendingChangeRequests: pendingApprovals,
        probationReviewsDue: probationDue,
        contractsExpiring60d: contractsDue,
        incomplete201Files: incomplete201,
        documentsExpiring30d: docsExpiring,
      },
      probationDue: probationList.map((p) => {
        const months = probationRules.find((r) => r.code === p.classification)?.months ?? 6;
        const d = new Date(`${p.dateHired}T00:00:00Z`);
        d.setUTCMonth(d.getUTCMonth() + months);
        const end = d.toISOString().slice(0, 10);
        return { id: p.id, employeeNo: p.employeeNo, name: fullName(p), company: p.company, probationEndDate: end, daysLeft: days(end) };
      }),
      contractsExpiring: contractList.map((c) => ({
        id: c.id,
        employeeNo: c.employeeNo,
        name: fullName(c),
        company: c.company,
        contractEndDate: c.contractEndDate,
        daysLeft: days(c.contractEndDate!),
      })),
      comingInLaterPhases: [
        { label: 'Leave applications', phase: 4 },
        { label: 'Hiring approvals', phase: 3 },
        { label: 'Performance evaluations', phase: 6 },
      ],
    };
  }

  /** Approved headcount minus actual, over positions in the user's companies. */
  private async vacancies(user: AuthUser, f: DashboardFilters, active: string[]) {
    const ids = await this.access.companyIds(user, 'employee.read');
    const filled = sql`(select count(*) from employees e where e.position_id = ${positions.id} and e.archived_at is null and e.status in (${sql.join(
      active.map((a) => sql`${a}`),
      sql`, `,
    )}))`;
    const [r] = await this.db
      .select({ open: sql<number>`coalesce(sum(greatest(${positions.approvedHeadcount} - ${filled}, 0)), 0)::int` })
      .from(positions)
      .where(
        and(
          eq(positions.isActive, true),
          ids ? (ids.length ? inArray(positions.companyId, ids) : sql`false`) : undefined,
          f.companyId ? eq(positions.companyId, f.companyId) : undefined,
          f.departmentId ? eq(positions.departmentId, f.departmentId) : undefined,
        ),
      );
    return r.open;
  }
}
