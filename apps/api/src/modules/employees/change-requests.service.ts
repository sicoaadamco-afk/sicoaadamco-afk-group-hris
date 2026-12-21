import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, count, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { changeRequests, companies, departments, employeeGovIds, employeePersonal, employees, employmentRecords, locations, positions, salaryGrades, users } from '../../db/schema';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { RulesService } from '../../common/rules.service';
import { hasPermission, type AuthUser } from '../../common/types';
import { isoDate, paging, today } from '../../common/util';
import type { CreateChangeRequestDto } from './employees.dto';
import { EmployeesService, fullName, GOV_FIELDS, type Actor, type EmploymentFields } from './employees.service';

const EMPLOYMENT_KEYS = [
  'companyId',
  'departmentId',
  'locationId',
  'positionId',
  'supervisorId',
  'salaryGradeId',
  'classification',
  'status',
  'regularizationDate',
  'contractEndDate',
  'separationDate',
] as const;
type EmploymentKey = (typeof EMPLOYMENT_KEYS)[number];

function refNo() {
  const d = today().replace(/-/g, '');
  return `CR-${d}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

/** Shows gov ID changes masked; the encrypted values never leave the server. */
function maskGovPayload(v: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of GOV_FIELDS) {
    if (`${f}Last4` in v) out[f] = v[`${f}Last4`] ? `•••• ${v[`${f}Last4`]}` : '(cleared)';
  }
  return out;
}

/**
 * Maker–checker control for master-file fields that need authorization
 * (employment status, classification, company/department transfers, position,
 * supervisor, salary grade, key dates and government numbers).
 * Rules: the requester cannot approve their own request, and nobody can
 * request or approve changes to their own record.
 */
@Injectable()
export class ChangeRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly rules: RulesService,
    private readonly employeesSvc: EmployeesService,
  ) {}

  async create(employeeId: string, dto: CreateChangeRequestDto, actor: Actor) {
    if (actor.user.employeeId === employeeId) throw new ForbiddenException('You cannot request changes to your own record');
    await this.access.assertEmployee(actor.user, 'changerequest.create', employeeId);

    return this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(employees).where(eq(employees.id, employeeId)).for('update');
      if (e.archivedAt) throw new BadRequestException('Archived records are read-only');
      const [open] = await tx
        .select({ n: count() })
        .from(changeRequests)
        .where(and(eq(changeRequests.employeeId, employeeId), eq(changeRequests.changeType, dto.changeType), eq(changeRequests.status, 'PENDING')));
      if (open.n > 0) throw new ConflictException('This employee already has a pending request of this type. Decide or cancel it first.');

      let before: Record<string, unknown> = {};
      let after: Record<string, unknown> = {};

      if (dto.changeType === 'EMPLOYMENT') {
        const changes = dto.employment ?? {};
        for (const k of EMPLOYMENT_KEYS) {
          // DTO instances carry every declared field; only fields actually sent are changes.
          if ((changes as Record<string, unknown>)[k] === undefined) continue;
          const next = (changes as Record<string, unknown>)[k] ?? null;
          const cur = (e as Record<string, unknown>)[k] ?? null;
          if ((isoDate(cur as string) ?? cur) !== (isoDate(next as string) ?? next)) {
            before[k] = cur;
            after[k] = next;
          }
        }
        if (!Object.keys(after).length) throw new BadRequestException('No changes compared with the current record');
        if (!dto.movementType || !(await this.rules.isValid('MOVEMENT_TYPE', dto.movementType))) throw new BadRequestException('Choose a valid movement type');
        if (after.companyId) await this.access.assertCompany(actor.user, 'changerequest.create', after.companyId as string);
        await this.employeesSvc.validateEmployment(tx, { ...(e as unknown as EmploymentFields), ...(after as Partial<EmploymentFields>) }, e.id);
      } else {
        if (!dto.govIds || !GOV_FIELDS.some((f) => dto.govIds![f] !== undefined)) throw new BadRequestException('Enter at least one government number');
        const [g] = await tx.select().from(employeeGovIds).where(eq(employeeGovIds.employeeId, employeeId));
        after = this.employeesSvc.encryptGovIds(dto.govIds);
        for (const f of GOV_FIELDS) if (`${f}Last4` in after) before[`${f}Last4`] = g?.[`${f}Last4` as const] ?? null;
      }

      const [cr] = await tx
        .insert(changeRequests)
        .values({
          referenceNo: refNo(),
          employeeId,
          companyId: e.companyId,
          departmentId: e.departmentId,
          changeType: dto.changeType,
          movementType: dto.movementType ?? null,
          effectiveDate: dto.effectiveDate ?? today(),
          before,
          after,
          reason: dto.reason,
          requestedById: actor.user.id,
        })
        .returning();
      await this.audit.log(
        actor,
        {
          action: 'changerequest.create',
          entity: 'change_request',
          entityId: cr.id,
          companyId: e.companyId,
          approvalRef: cr.referenceNo,
          before: dto.changeType === 'GOV_IDS' ? maskGovPayload(before) : before,
          after: dto.changeType === 'GOV_IDS' ? maskGovPayload(after) : after,
          remarks: dto.reason,
        },
        tx,
      );
      return { id: cr.id, referenceNo: cr.referenceNo };
    });
  }

  private scopeCondition(user: AuthUser): SQL | undefined {
    const parts = (['changerequest.approve', 'changerequest.create'] as const)
      .filter((p) => hasPermission(user, p))
      .map((p) => this.access.employeeCondition(user, p));
    if (!parts.length) return sql`false`;
    if (parts.some((p) => p === undefined)) return undefined;
    return or(...(parts as SQL[]));
  }

  async list(user: AuthUser, q: Record<string, string | undefined>) {
    const { page, pageSize, offset } = paging(q);
    const where = and(
      this.scopeCondition(user),
      q.status ? inArray(changeRequests.status, q.status.split(',') as never) : undefined,
      q.employeeId ? eq(changeRequests.employeeId, q.employeeId) : undefined,
      q.mine === 'true' ? eq(changeRequests.requestedById, user.id) : undefined,
    );
    const rows = await this.db
      .select({
        cr: changeRequests,
        employeeNo: employees.employeeNo,
        firstName: employeePersonal.firstName,
        lastName: employeePersonal.lastName,
        middleName: employeePersonal.middleName,
        companyCode: companies.code,
        requestedBy: users.displayName,
      })
      .from(changeRequests)
      .innerJoin(employees, eq(employees.id, changeRequests.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(companies, eq(companies.id, changeRequests.companyId))
      .innerJoin(users, eq(users.id, changeRequests.requestedById))
      .where(where)
      .orderBy(desc(changeRequests.createdAt))
      .limit(pageSize)
      .offset(offset);
    const [{ total }] = await this.db
      .select({ total: count() })
      .from(changeRequests)
      .innerJoin(employees, eq(employees.id, changeRequests.employeeId))
      .where(where);

    const approvable = this.access.employeeCondition(user, 'changerequest.approve');
    const canApproveIds = hasPermission(user, 'changerequest.approve')
      ? new Set(
          (
            await this.db
              .select({ id: employees.id })
              .from(employees)
              .where(and(inArray(employees.id, rows.length ? rows.map((r) => r.cr.employeeId) : ['00000000-0000-0000-0000-000000000000']), approvable))
          ).map((r) => r.id),
        )
      : new Set<string>();

    const items = rows.map((r) => ({
      id: r.cr.id,
      referenceNo: r.cr.referenceNo,
      employeeId: r.cr.employeeId,
      employeeNo: r.employeeNo,
      employeeName: fullName(r),
      companyCode: r.companyCode,
      changeType: r.cr.changeType,
      movementType: r.cr.movementType,
      effectiveDate: r.cr.effectiveDate,
      before: r.cr.changeType === 'GOV_IDS' ? maskGovPayload(r.cr.before) : r.cr.before,
      after: r.cr.changeType === 'GOV_IDS' ? maskGovPayload(r.cr.after) : r.cr.after,
      reason: r.cr.reason,
      status: r.cr.status,
      requestedBy: r.requestedBy,
      requestedById: r.cr.requestedById,
      createdAt: r.cr.createdAt,
      decidedAt: r.cr.decidedAt,
      decisionRemarks: r.cr.decisionRemarks,
      canDecide:
        r.cr.status === 'PENDING' && canApproveIds.has(r.cr.employeeId) && r.cr.requestedById !== user.id && r.cr.employeeId !== user.employeeId,
      canCancel: r.cr.status === 'PENDING' && r.cr.requestedById === user.id,
    }));
    return { items, total, page, pageSize, labels: await this.labels(items.flatMap((i) => [i.before, i.after])) };
  }

  /** Names for the ids inside before/after payloads, so reviewers see words, not UUIDs. */
  private async labels(payloads: Record<string, unknown>[]) {
    const ids: Record<string, Set<string>> = { companyId: new Set(), departmentId: new Set(), positionId: new Set(), locationId: new Set(), supervisorId: new Set(), salaryGradeId: new Set() };
    for (const p of payloads) for (const k of Object.keys(ids)) if (typeof p[k] === 'string') ids[k].add(p[k] as string);
    const out: Record<string, string> = {};
    const q = async <T extends { id: string; name: string }>(set: Set<string>, run: (list: string[]) => Promise<T[]>) => {
      if (set.size) (await run([...set])).forEach((r) => (out[r.id] = r.name));
    };
    await Promise.all([
      q(ids.companyId, (l) => this.db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, l))),
      q(ids.departmentId, (l) => this.db.select({ id: departments.id, name: departments.name }).from(departments).where(inArray(departments.id, l))),
      q(ids.positionId, (l) => this.db.select({ id: positions.id, name: positions.title }).from(positions).where(inArray(positions.id, l))),
      q(ids.locationId, (l) => this.db.select({ id: locations.id, name: locations.name }).from(locations).where(inArray(locations.id, l))),
      q(ids.salaryGradeId, (l) => this.db.select({ id: salaryGrades.id, name: salaryGrades.code }).from(salaryGrades).where(inArray(salaryGrades.id, l))),
      q(ids.supervisorId, (l) =>
        this.db
          .select({ id: employeePersonal.employeeId, name: sql<string>`${employeePersonal.lastName} || ', ' || ${employeePersonal.firstName}` })
          .from(employeePersonal)
          .where(inArray(employeePersonal.employeeId, l)),
      ),
    ]);
    return out;
  }

  /** Counts pending requests this user could approve (for the dashboard). */
  async pendingForApprover(user: AuthUser, extra?: SQL) {
    if (!hasPermission(user, 'changerequest.approve')) return 0;
    const [{ n }] = await this.db
      .select({ n: count() })
      .from(changeRequests)
      .innerJoin(employees, eq(employees.id, changeRequests.employeeId))
      .where(
        and(
          eq(changeRequests.status, 'PENDING'),
          this.access.employeeCondition(user, 'changerequest.approve'),
          sql`${changeRequests.requestedById} <> ${user.id}`,
          user.employeeId ? sql`${changeRequests.employeeId} <> ${user.employeeId}` : undefined,
          extra,
        ),
      );
    return n;
  }

  async approve(id: string, remarks: string | undefined, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [cr] = await tx.select().from(changeRequests).where(eq(changeRequests.id, id)).for('update');
      if (!cr) throw new NotFoundException('Change request not found');
      await this.assertDecider(cr, actor.user);
      const [e] = await tx.select().from(employees).where(eq(employees.id, cr.employeeId)).for('update');
      const now = new Date();

      if (cr.changeType === 'EMPLOYMENT') {
        // The record must not have moved on since the request was made.
        for (const [k, v] of Object.entries(cr.before)) {
          const cur = (e as Record<string, unknown>)[k] ?? null;
          if ((isoDate(cur as string) ?? cur) !== (isoDate(v as string) ?? v)) {
            throw new ConflictException(`The employee's ${k} changed after this request was filed. Reject it and file a new one.`);
          }
        }
        const after = cr.after as Partial<Record<EmploymentKey, string | null>>;
        if (after.companyId) await this.access.assertCompany(actor.user, 'changerequest.approve', after.companyId);
        const merged = { ...(e as unknown as EmploymentFields), ...(after as Partial<EmploymentFields>) };
        await this.employeesSvc.validateEmployment(tx, merged, e.id);
        const [updated] = await tx
          .update(employees)
          .set({ ...(after as Record<string, unknown>), version: e.version + 1 })
          .where(eq(employees.id, e.id))
          .returning();
        await tx.insert(employmentRecords).values({
          employeeId: e.id,
          effectiveDate: cr.effectiveDate ?? today(),
          movementType: cr.movementType ?? 'UPDATE',
          companyId: updated.companyId,
          departmentId: updated.departmentId,
          positionId: updated.positionId,
          locationId: updated.locationId,
          classification: updated.classification,
          status: updated.status,
          remarks: cr.reason,
          changeRequestId: cr.id,
          recordedById: actor.user.id,
        });
      } else {
        const values = cr.after as Record<string, string | null>;
        await tx
          .insert(employeeGovIds)
          .values({ employeeId: e.id, ...values })
          .onConflictDoUpdate({ target: employeeGovIds.employeeId, set: values });
        await tx.update(employees).set({ version: e.version + 1 }).where(eq(employees.id, e.id));
      }

      await tx.update(changeRequests).set({ status: 'APPROVED', decidedById: actor.user.id, decidedAt: now, decisionRemarks: remarks ?? null }).where(eq(changeRequests.id, id));
      const gov = cr.changeType === 'GOV_IDS';
      await this.audit.log(
        actor,
        {
          action: gov ? 'employee.govid.update' : 'employee.employment.update',
          entity: 'employee',
          entityId: e.id,
          companyId: e.companyId,
          before: gov ? maskGovPayload(cr.before) : cr.before,
          after: gov ? maskGovPayload(cr.after) : cr.after,
          approvalRef: cr.referenceNo,
          remarks: remarks ?? cr.reason,
        },
        tx,
      );
      await this.audit.log(actor, { action: 'changerequest.approve', entity: 'change_request', entityId: id, companyId: e.companyId, approvalRef: cr.referenceNo, remarks }, tx);
      return { status: 'APPROVED' };
    });
  }

  async reject(id: string, remarks: string, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [cr] = await tx.select().from(changeRequests).where(eq(changeRequests.id, id)).for('update');
      if (!cr) throw new NotFoundException('Change request not found');
      await this.assertDecider(cr, actor.user);
      await tx.update(changeRequests).set({ status: 'REJECTED', decidedById: actor.user.id, decidedAt: new Date(), decisionRemarks: remarks }).where(eq(changeRequests.id, id));
      await this.audit.log(actor, { action: 'changerequest.reject', entity: 'change_request', entityId: id, companyId: cr.companyId, approvalRef: cr.referenceNo, remarks }, tx);
      return { status: 'REJECTED' };
    });
  }

  async cancel(id: string, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [cr] = await tx.select().from(changeRequests).where(eq(changeRequests.id, id)).for('update');
      if (!cr || cr.requestedById !== actor.user.id) throw new NotFoundException('Change request not found');
      if (cr.status !== 'PENDING') throw new BadRequestException('Only pending requests can be cancelled');
      await tx.update(changeRequests).set({ status: 'CANCELLED', decidedAt: new Date() }).where(eq(changeRequests.id, id));
      await this.audit.log(actor, { action: 'changerequest.cancel', entity: 'change_request', entityId: id, companyId: cr.companyId, approvalRef: cr.referenceNo }, tx);
      return { status: 'CANCELLED' };
    });
  }

  private async assertDecider(cr: typeof changeRequests.$inferSelect, user: AuthUser) {
    if (cr.status !== 'PENDING') throw new BadRequestException(`This request is already ${cr.status.toLowerCase()}`);
    if (cr.requestedById === user.id) throw new ForbiddenException('Segregation of duties: you cannot decide on a request you filed');
    if (cr.employeeId === user.employeeId) throw new ForbiddenException('Segregation of duties: you cannot decide on changes to your own record');
    await this.access.assertEmployee(user, 'changerequest.approve', cr.employeeId);
  }
}
