import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, ilike, or } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { assetAssignments, assets, companies, employeePersonal, employees, users } from '../../db/tables';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import type { AuthUser } from '../../common/types';
import { likePattern, today } from '../../common/util';
import type { Actor } from '../workflow/workflow.service';

export const ASSET_CATEGORIES = ['LAPTOP', 'DESKTOP', 'PHONE', 'ID', 'UNIFORM', 'TOOL', 'VEHICLE', 'PPE', 'OTHER'];

/** Company property issued to employees; open accountabilities block separation clearance (Phase 8). */
@Injectable()
export class AssetsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(user: AuthUser, q: Record<string, string | undefined>) {
    const rows = await this.db
      .select({ a: assets, company: companies.code, holderId: employees.id, holderNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName, issuedAt: assetAssignments.issuedAt, assignmentId: assetAssignments.id, acknowledged: assetAssignments.acknowledged })
      .from(assets)
      .innerJoin(companies, eq(companies.id, assets.companyId))
      .leftJoin(assetAssignments, and(eq(assetAssignments.assetId, assets.id), eq(assetAssignments.status, 'ISSUED')))
      .leftJoin(employees, eq(employees.id, assetAssignments.employeeId))
      .leftJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .where(
        and(
          this.access.orgCondition(user, 'asset.read', assets.companyId),
          q.status ? eq(assets.status, q.status as never) : undefined,
          q.category ? eq(assets.category, q.category) : undefined,
          q.q ? or(ilike(assets.assetTag, likePattern(q.q)), ilike(assets.description, likePattern(q.q)), ilike(assets.serialNo, likePattern(q.q))) : undefined,
        ),
      )
      .orderBy(asc(assets.assetTag))
      .limit(1000);
    return rows.map((r) => ({ ...r.a, company: r.company, holder: r.holderId ? { id: r.holderId, employeeNo: r.holderNo, name: `${r.last}, ${r.first}`, issuedAt: r.issuedAt, assignmentId: r.assignmentId, acknowledged: r.acknowledged } : null }));
  }

  async create(dto: { companyId: string; assetTag: string; category: string; description: string; serialNo?: string | null; acquisitionCost?: string | null; condition?: string }, actor: Actor) {
    this.access.assertOrg(actor.user, 'asset.manage', dto.companyId);
    if (!ASSET_CATEGORIES.includes(dto.category)) throw new BadRequestException('Unknown category');
    const [exists] = await this.db.select({ id: assets.id }).from(assets).where(eq(assets.assetTag, dto.assetTag));
    if (exists) throw new ConflictException('Asset tag already used');
    const [a] = await this.db.insert(assets).values({ ...dto, acquisitionCost: dto.acquisitionCost ?? null }).returning();
    await this.audit.log(actor, { action: 'asset.create', entity: 'asset', entityId: a.id, companyId: a.companyId, after: a });
    return a;
  }

  async update(id: string, dto: { description?: string; serialNo?: string | null; condition?: string; status?: 'AVAILABLE' | 'IN_REPAIR' | 'RETIRED' | 'LOST' }, actor: Actor) {
    const [a] = await this.db.select().from(assets).where(eq(assets.id, id));
    if (!a) throw new NotFoundException('Asset not found');
    this.access.assertOrg(actor.user, 'asset.manage', a.companyId);
    if (dto.status && a.status === 'ISSUED') throw new BadRequestException('Record the return first');
    const [after] = await this.db.update(assets).set(dto).where(eq(assets.id, id)).returning();
    await this.audit.log(actor, { action: 'asset.update', entity: 'asset', entityId: id, companyId: a.companyId, before: a, after });
    return after;
  }

  async issue(assetId: string, dto: { employeeId: string; issuedAt?: string; expectedReturn?: string | null; remarks?: string }, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [a] = await tx.select().from(assets).where(eq(assets.id, assetId)).for('update');
      if (!a) throw new NotFoundException('Asset not found');
      this.access.assertOrg(actor.user, 'asset.manage', a.companyId);
      if (a.status !== 'AVAILABLE') throw new ConflictException(`This asset is ${a.status.toLowerCase().replace('_', ' ')}`);
      const [e] = await tx.select({ id: employees.id, companyId: employees.companyId }).from(employees).where(eq(employees.id, dto.employeeId));
      if (!e) throw new BadRequestException('Employee not found');
      const [as] = await tx.insert(assetAssignments).values({ assetId, employeeId: e.id, issuedAt: dto.issuedAt ?? today(), expectedReturn: dto.expectedReturn ?? null, remarks: dto.remarks ?? null, issuedById: actor.user.id }).returning();
      await tx.update(assets).set({ status: 'ISSUED' }).where(eq(assets.id, assetId));
      await this.audit.log(actor, { action: 'asset.issue', entity: 'asset', entityId: assetId, companyId: a.companyId, after: { employeeId: e.id, assignmentId: as.id } }, tx);
      return as;
    });
  }

  async return(assignmentId: string, dto: { returnedAt?: string; condition: string; lost?: boolean; remarks?: string }, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [as] = await tx.select().from(assetAssignments).where(eq(assetAssignments.id, assignmentId)).for('update');
      if (!as || as.status !== 'ISSUED') throw new NotFoundException('Open assignment not found');
      const [a] = await tx.select().from(assets).where(eq(assets.id, as.assetId));
      this.access.assertOrg(actor.user, 'asset.manage', a.companyId);
      await tx.update(assetAssignments).set({ status: dto.lost ? 'LOST' : 'RETURNED', returnedAt: dto.returnedAt ?? today(), returnCondition: dto.condition, receivedById: actor.user.id, remarks: dto.remarks ?? as.remarks }).where(eq(assetAssignments.id, assignmentId));
      await tx.update(assets).set({ status: dto.lost ? 'LOST' : /damaged|repair/i.test(dto.condition) ? 'IN_REPAIR' : 'AVAILABLE', condition: dto.condition }).where(eq(assets.id, a.id));
      await this.audit.log(actor, { action: dto.lost ? 'asset.lost' : 'asset.return', entity: 'asset', entityId: a.id, companyId: a.companyId, after: { assignmentId, condition: dto.condition }, remarks: dto.remarks }, tx);
      return { ok: true };
    });
  }

  /** Accountabilities of one employee (HR, asset managers, or the employee). */
  async forEmployee(user: AuthUser, employeeId: string) {
    if (user.employeeId !== employeeId && !(await this.access.canAccessEmployee(user, 'employee.read', employeeId))) throw new NotFoundException('Employee not found');
    return this.db
      .select({ id: assetAssignments.id, status: assetAssignments.status, issuedAt: assetAssignments.issuedAt, returnedAt: assetAssignments.returnedAt, acknowledged: assetAssignments.acknowledged, assetTag: assets.assetTag, category: assets.category, description: assets.description, serialNo: assets.serialNo, issuedBy: users.displayName })
      .from(assetAssignments)
      .innerJoin(assets, eq(assets.id, assetAssignments.assetId))
      .innerJoin(users, eq(users.id, assetAssignments.issuedById))
      .where(eq(assetAssignments.employeeId, employeeId))
      .orderBy(desc(assetAssignments.issuedAt));
  }

  /** The employee confirms receipt in self-service. */
  async acknowledge(user: AuthUser, assignmentId: string, actor: Actor) {
    const [as] = await this.db.select().from(assetAssignments).where(eq(assetAssignments.id, assignmentId));
    if (!as || as.employeeId !== user.employeeId) throw new NotFoundException('Assignment not found');
    await this.db.update(assetAssignments).set({ acknowledged: true }).where(eq(assetAssignments.id, assignmentId));
    await this.audit.log(actor, { action: 'asset.acknowledge', entity: 'asset_assignment', entityId: assignmentId });
    return { ok: true };
  }

  async openCount(employeeId: string) {
    const rows = await this.db.select({ id: assetAssignments.id }).from(assetAssignments).where(and(eq(assetAssignments.employeeId, employeeId), eq(assetAssignments.status, 'ISSUED')));
    return rows.length;
  }
}
