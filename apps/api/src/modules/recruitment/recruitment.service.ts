import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, lte, ne, or, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import {
  applicantDocuments,
  applicants,
  applicationEvents,
  applications,
  companies,
  departments,
  interviews,
  jobOffers,
  jobRequisitions,
  positions,
  users,
  vacancies,
  type BackgroundCheck,
  type InterviewEvaluation,
} from '../../db/tables';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { RulesService } from '../../common/rules.service';
import type { AuthUser } from '../../common/types';
import { daysFromToday, likePattern, paging, today } from '../../common/util';
import { EmployeesService } from '../employees/employees.service';
import { sniffType, StorageService } from '../employees/storage.service';
import { NotificationsService } from '../workflow/notifications.service';
import { SchedulerService } from '../workflow/scheduler.service';
import { WorkflowService, type Actor } from '../workflow/workflow.service';

type AppStatus = (typeof applications.$inferSelect)['status'];
/** Statuses HR can set by hand. Offer and hire statuses come from the offer flow. */
const MANUAL: AppStatus[] = ['APPLIED', 'INITIAL_SCREENING', 'FOR_INTERVIEW', 'FOR_ASSESSMENT', 'FOR_FINAL_INTERVIEW', 'REJECTED', 'WITHDRAWN'];
const CLOSED: AppStatus[] = ['HIRED', 'REJECTED', 'WITHDRAWN'];

const ref = (p: string) => `${p}-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;

@Injectable()
export class RecruitmentService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly workflow: WorkflowService,
    private readonly notifications: NotificationsService,
    private readonly employees: EmployeesService,
    private readonly storage: StorageService,
    private readonly rules: RulesService,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit() {
    this.workflow.register('MANPOWER_REQUEST', {
      onApproved: async (tx, req, actor) => {
        const [r] = await tx.update(jobRequisitions).set({ status: 'APPROVED', approvedAt: new Date() }).where(eq(jobRequisitions.id, req.entityId)).returning();
        await tx.insert(vacancies).values({
          requisitionId: r.id,
          companyId: r.companyId,
          departmentId: r.departmentId,
          positionId: r.positionId,
          locationId: r.locationId,
          title: r.title,
          qualifications: r.qualifications,
          openings: r.headcount,
          classification: r.classification,
          postedAt: today(),
        });
        await this.audit.log(actor, { action: 'vacancy.open', entity: 'job_requisition', entityId: r.id, companyId: r.companyId, approvalRef: req.referenceNo }, tx);
      },
      onRejected: async (tx, req) => void (await tx.update(jobRequisitions).set({ status: 'REJECTED' }).where(eq(jobRequisitions.id, req.entityId))),
      onCancelled: async (tx, req) => void (await tx.update(jobRequisitions).set({ status: 'CANCELLED' }).where(eq(jobRequisitions.id, req.entityId))),
    });
    this.workflow.register('JOB_OFFER', {
      onApproved: async (tx, req, actor) => {
        const [o] = await tx.update(jobOffers).set({ status: 'APPROVED' }).where(eq(jobOffers.id, req.entityId)).returning();
        await this.setStatus(tx, o.applicationId, 'JOB_OFFERED', `Offer approved (${req.referenceNo})`, actor);
      },
      onRejected: async (tx, req, actor) => {
        const [o] = await tx.update(jobOffers).set({ status: 'REJECTED' }).where(eq(jobOffers.id, req.entityId)).returning();
        await this.setStatus(tx, o.applicationId, 'FOR_FINAL_INTERVIEW', `Offer not approved (${req.referenceNo})`, actor);
      },
      onCancelled: async (tx, req, actor) => {
        const [o] = await tx.update(jobOffers).set({ status: 'CANCELLED' }).where(eq(jobOffers.id, req.entityId)).returning();
        await this.setStatus(tx, o.applicationId, 'FOR_FINAL_INTERVIEW', 'Offer withdrawn', actor);
      },
    });
    this.scheduler.add('interview-reminders', 60, () => this.interviewReminders());
  }

  // ───────── requisitions ─────────
  async listRequisitions(user: AuthUser, q: Record<string, string | undefined>) {
    const scope = or(this.access.orgCondition(user, 'recruitment.read', jobRequisitions.companyId, jobRequisitions.departmentId) ?? sql`true`, this.access.orgCondition(user, 'requisition.create', jobRequisitions.companyId, jobRequisitions.departmentId) ?? sql`true`, eq(jobRequisitions.requestedById, user.id));
    const rows = await this.db
      .select({ r: jobRequisitions, company: companies.code, department: departments.name, requestedBy: users.displayName })
      .from(jobRequisitions)
      .innerJoin(companies, eq(companies.id, jobRequisitions.companyId))
      .innerJoin(departments, eq(departments.id, jobRequisitions.departmentId))
      .innerJoin(users, eq(users.id, jobRequisitions.requestedById))
      .where(and(scope, q.status ? inArray(jobRequisitions.status, q.status.split(',') as never) : undefined))
      .orderBy(desc(jobRequisitions.createdAt))
      .limit(300);
    return Promise.all(rows.map(async (x) => ({ ...x.r, company: x.company, department: x.department, requestedBy: x.requestedBy, approval: await this.approvalSummary('MANPOWER_REQUEST', x.r.id) })));
  }

  private async approvalSummary(type: string, entityId: string) {
    const r = await this.workflow.forEntity(type, entityId);
    return r ? { id: r.id, referenceNo: r.referenceNo, status: r.status, currentStep: r.currentStep, steps: r.steps.map((s) => ({ name: s.name, decision: s.decision ?? null })) } : null;
  }

  async createRequisition(dto: RequisitionInput, actor: Actor) {
    this.access.assertOrg(actor.user, 'requisition.create', dto.companyId, dto.departmentId);
    if (dto.headcount < 1 || dto.headcount > 200) throw new BadRequestException('Headcount must be 1 to 200');
    if (!(await this.rules.isValid('EMPLOYMENT_CLASSIFICATION', dto.classification))) throw new BadRequestException('Unknown classification');
    if (dto.salaryMin && dto.salaryMax && Number(dto.salaryMin) > Number(dto.salaryMax)) throw new BadRequestException('Salary range is reversed');
    return this.db.transaction(async (tx) => {
      const [d] = await tx.select({ companyId: departments.companyId }).from(departments).where(eq(departments.id, dto.departmentId));
      if (!d || d.companyId !== dto.companyId) throw new BadRequestException('Department does not belong to the company');
      if (dto.positionId) {
        const [p] = await tx.select({ companyId: positions.companyId }).from(positions).where(eq(positions.id, dto.positionId));
        if (!p || p.companyId !== dto.companyId) throw new BadRequestException('Position does not belong to the company');
      }
      const [r] = await tx
        .insert(jobRequisitions)
        .values({ ...dto, salaryMin: dto.salaryMin ?? null, salaryMax: dto.salaryMax ?? null, referenceNo: ref('MR'), status: 'FOR_APPROVAL', requestedById: actor.user.id })
        .returning();
      await this.audit.log(actor, { action: 'requisition.create', entity: 'job_requisition', entityId: r.id, companyId: r.companyId, after: r }, tx);
      await this.workflow.submit(tx, { transactionType: 'MANPOWER_REQUEST', entityId: r.id, title: `${r.headcount} × ${r.title}`, summary: { requestType: r.requestType, justification: r.justification }, companyId: r.companyId, departmentId: r.departmentId, link: '/recruitment?tab=requisitions' }, actor);
      return r;
    });
  }

  // ───────── vacancies ─────────
  async listVacancies(user: AuthUser, q: Record<string, string | undefined>) {
    const scope = this.access.orgCondition(user, 'recruitment.read', vacancies.companyId, vacancies.departmentId);
    const rows = await this.db
      .select({ v: vacancies, company: companies.code, department: departments.name })
      .from(vacancies)
      .innerJoin(companies, eq(companies.id, vacancies.companyId))
      .innerJoin(departments, eq(departments.id, vacancies.departmentId))
      .where(and(scope, q.status ? inArray(vacancies.status, q.status.split(',') as never) : undefined))
      .orderBy(desc(vacancies.postedAt));
    const ids = rows.map((r) => r.v.id);
    const counts = ids.length
      ? await this.db.select({ vacancyId: applications.vacancyId, status: applications.status, n: count() }).from(applications).where(inArray(applications.vacancyId, ids)).groupBy(applications.vacancyId, applications.status)
      : [];
    return rows.map((r) => {
      const c = counts.filter((x) => x.vacancyId === r.v.id);
      return { ...r.v, company: r.company, department: r.department, applicants: c.reduce((n, x) => n + x.n, 0), hired: c.find((x) => x.status === 'HIRED')?.n ?? 0, daysOpen: r.v.status === 'OPEN' ? Math.round((Date.parse(today()) - Date.parse(r.v.postedAt)) / 864e5) : null };
    });
  }

  async createVacancy(dto: VacancyInput, actor: Actor) {
    this.access.assertOrg(actor.user, 'recruitment.manage', dto.companyId, dto.departmentId);
    return this.db.transaction(async (tx) => {
      const [d] = await tx.select({ companyId: departments.companyId }).from(departments).where(eq(departments.id, dto.departmentId));
      if (!d || d.companyId !== dto.companyId) throw new BadRequestException('Department does not belong to the company');
      const [v] = await tx.insert(vacancies).values({ ...dto, postedAt: dto.postedAt ?? today() }).returning();
      await this.audit.log(actor, { action: 'vacancy.create', entity: 'vacancy', entityId: v.id, companyId: v.companyId, after: v }, tx);
      return v;
    });
  }

  async updateVacancy(id: string, dto: Partial<VacancyInput> & { status?: 'OPEN' | 'ON_HOLD' | 'CLOSED' | 'FILLED' }, actor: Actor) {
    const v = await this.vacancy(id);
    this.access.assertOrg(actor.user, 'recruitment.manage', v.companyId, v.departmentId);
    const { companyId: _c, departmentId: _d, ...rest } = dto;
    return this.db.transaction(async (tx) => {
      const [after] = await tx.update(vacancies).set(rest).where(eq(vacancies.id, id)).returning();
      await this.audit.log(actor, { action: 'vacancy.update', entity: 'vacancy', entityId: id, companyId: v.companyId, before: v, after }, tx);
      return after;
    });
  }

  private async vacancy(id: string) {
    const [v] = await this.db.select().from(vacancies).where(eq(vacancies.id, id));
    if (!v) throw new NotFoundException('Vacancy not found');
    return v;
  }

  // ───────── applicants and applications ─────────
  async searchApplicants(user: AuthUser, q: Record<string, string | undefined>) {
    const { page, pageSize, offset } = paging(q);
    const companyIds = await this.access.companyIds(user, 'recruitment.read');
    const visible = companyIds === null ? undefined : sql`exists (select 1 from applications a where a.applicant_id = ${applicants.id} and a.company_id in (${sql.join(companyIds.length ? companyIds.map((c) => sql`${c}`) : [sql`null`], sql`, `)}))`;
    const where = and(
      visible,
      q.q ? or(ilike(applicants.lastName, likePattern(q.q)), ilike(applicants.firstName, likePattern(q.q)), ilike(applicants.email, likePattern(q.q))) : undefined,
    );
    const rows = await this.db.select().from(applicants).where(where).orderBy(desc(applicants.createdAt)).limit(pageSize).offset(offset);
    const [{ n }] = await this.db.select({ n: count() }).from(applicants).where(where);
    return { items: rows, total: n, page, pageSize };
  }

  /** Board: applications per vacancy grouped by status. */
  async pipeline(user: AuthUser, vacancyId?: string) {
    const scope = this.access.orgCondition(user, 'recruitment.read', applications.companyId, vacancies.departmentId);
    return this.db
      .select({
        id: applications.id,
        status: applications.status,
        appliedAt: applications.appliedAt,
        statusChangedAt: applications.statusChangedAt,
        vacancyId: vacancies.id,
        vacancy: vacancies.title,
        company: companies.code,
        applicantId: applicants.id,
        firstName: applicants.firstName,
        lastName: applicants.lastName,
        source: applicants.source,
      })
      .from(applications)
      .innerJoin(applicants, eq(applicants.id, applications.applicantId))
      .innerJoin(vacancies, eq(vacancies.id, applications.vacancyId))
      .innerJoin(companies, eq(companies.id, applications.companyId))
      .where(and(scope, vacancyId ? eq(applications.vacancyId, vacancyId) : undefined, vacancyId ? undefined : sql`${applications.statusChangedAt} > now() - interval '120 days' or ${applications.status} not in ('HIRED','REJECTED','WITHDRAWN')`))
      .orderBy(asc(applications.statusChangedAt))
      .limit(1000);
  }

  async apply(dto: ApplyInput, actor: Actor) {
    const v = await this.vacancy(dto.vacancyId);
    this.access.assertOrg(actor.user, 'recruitment.manage', v.companyId, v.departmentId);
    if (v.status !== 'OPEN') throw new BadRequestException('This vacancy is not open');
    return this.db.transaction(async (tx) => {
      let applicantId = dto.applicantId;
      if (!applicantId) {
        const a = dto.applicant!;
        if (!a) throw new BadRequestException('Applicant details are required');
        // Duplicate check: same email, or same name and birthdate.
        const dupes = await tx
          .select({ id: applicants.id })
          .from(applicants)
          .where(
            or(
              a.email ? ilike(applicants.email, a.email) : sql`false`,
              a.birthDate ? and(ilike(applicants.lastName, a.lastName), ilike(applicants.firstName, a.firstName), eq(applicants.birthDate, a.birthDate)) : sql`false`,
            ),
          )
          .limit(1);
        if (dupes.length && !dto.allowDuplicate) throw new ConflictException({ message: 'An applicant with the same email, or the same name and birthdate, already exists', code: 'DUPLICATE_APPLICANT', applicantId: dupes[0].id });
        const [created] = await tx.insert(applicants).values({ ...a, createdById: actor.user.id }).returning();
        applicantId = created.id;
      }
      const [exists] = await tx.select({ id: applications.id }).from(applications).where(and(eq(applications.applicantId, applicantId), eq(applications.vacancyId, v.id)));
      if (exists) throw new ConflictException('This applicant already applied to this vacancy');
      const [app] = await tx.insert(applications).values({ applicantId, vacancyId: v.id, companyId: v.companyId, appliedAt: dto.appliedAt ?? today() }).returning();
      await tx.insert(applicationEvents).values({ applicationId: app.id, toStatus: 'APPLIED', actorId: actor.user.id });
      await this.audit.log(actor, { action: 'application.create', entity: 'application', entityId: app.id, companyId: v.companyId, after: { applicantId, vacancy: v.title } }, tx);
      const officers = await this.notifications.roleHolders(['RECRUITMENT_OFFICER', 'HR_MANAGER'], v.companyId, v.departmentId, tx);
      await this.notifications.notify(officers.filter((u) => u !== actor.user.id), { type: 'recruitment.applicant', title: `New applicant for ${v.title}`, link: `/recruitment/applications/${app.id}` }, tx);
      return app;
    });
  }

  private async appScope(user: AuthUser, id: string, perm: 'recruitment.read' | 'recruitment.manage') {
    const [a] = await this.db.select({ app: applications, departmentId: vacancies.departmentId }).from(applications).innerJoin(vacancies, eq(vacancies.id, applications.vacancyId)).where(eq(applications.id, id));
    if (!a || !this.access.coversOrg(user, perm, a.app.companyId, a.departmentId)) {
      // Interviewers may read applications they interview.
      if (a && perm === 'recruitment.read') {
        const [iv] = await this.db.select({ id: interviews.id }).from(interviews).where(and(eq(interviews.applicationId, id), sql`${interviews.interviewerIds} ? ${user.id}`));
        if (iv) return a.app;
      }
      throw new NotFoundException('Application not found');
    }
    return a.app;
  }

  async application(user: AuthUser, id: string) {
    const app = await this.appScope(user, id, 'recruitment.read');
    const [[applicant], [vacancy], events, ivs, offers, docs] = await Promise.all([
      this.db.select().from(applicants).where(eq(applicants.id, app.applicantId)),
      this.db.select({ v: vacancies, company: companies.name, department: departments.name }).from(vacancies).innerJoin(companies, eq(companies.id, vacancies.companyId)).innerJoin(departments, eq(departments.id, vacancies.departmentId)).where(eq(vacancies.id, app.vacancyId)),
      this.db.select({ e: applicationEvents, actor: users.displayName }).from(applicationEvents).innerJoin(users, eq(users.id, applicationEvents.actorId)).where(eq(applicationEvents.applicationId, id)).orderBy(asc(applicationEvents.createdAt)),
      this.db.select().from(interviews).where(eq(interviews.applicationId, id)).orderBy(asc(interviews.scheduledAt)),
      this.db.select().from(jobOffers).where(eq(jobOffers.applicationId, id)).orderBy(desc(jobOffers.createdAt)),
      this.db.select({ id: applicantDocuments.id, label: applicantDocuments.label, fileName: applicantDocuments.fileName, sizeBytes: applicantDocuments.sizeBytes, createdAt: applicantDocuments.createdAt }).from(applicantDocuments).where(eq(applicantDocuments.applicantId, app.applicantId)),
    ]);
    const others = await this.db
      .select({ id: applications.id, status: applications.status, vacancy: vacancies.title, appliedAt: applications.appliedAt })
      .from(applications)
      .innerJoin(vacancies, eq(vacancies.id, applications.vacancyId))
      .where(and(eq(applications.applicantId, app.applicantId), ne(applications.id, id)));
    const ivUsers = [...new Set(ivs.flatMap((i) => i.interviewerIds))];
    const names = ivUsers.length ? await this.db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ivUsers)) : [];
    return {
      ...app,
      applicant,
      vacancy: { ...vacancy.v, company: vacancy.company, department: vacancy.department },
      events: events.map((e) => ({ ...e.e, actor: e.actor })),
      interviews: ivs.map((i) => ({ ...i, interviewers: i.interviewerIds.map((u) => names.find((n) => n.id === u)?.name ?? u), canEvaluate: i.status !== 'CANCELLED' && (i.interviewerIds.includes(user.id) || this.access.coversOrg(user, 'recruitment.manage', app.companyId)) })),
      offers: await Promise.all(offers.map(async (o) => ({ ...o, approval: await this.approvalSummary('JOB_OFFER', o.id) }))),
      documents: docs,
      otherApplications: others,
      canManage: this.access.coversOrg(user, 'recruitment.manage', app.companyId, vacancy.v.departmentId),
    };
  }

  private async setStatus(tx: Tx, applicationId: string, to: AppStatus, remarks: string | null, actor: Actor, rejectionReason?: string) {
    const [a] = await tx.select().from(applications).where(eq(applications.id, applicationId)).for('update');
    if (a.status === to) return a;
    const [updated] = await tx
      .update(applications)
      .set({ status: to, statusChangedAt: new Date(), rejectionReason: to === 'REJECTED' ? (rejectionReason ?? remarks) : a.rejectionReason })
      .where(eq(applications.id, applicationId))
      .returning();
    await tx.insert(applicationEvents).values({ applicationId, fromStatus: a.status, toStatus: to, remarks, actorId: actor.user.id });
    await this.audit.log(actor, { action: 'application.status', entity: 'application', entityId: applicationId, companyId: a.companyId, before: { status: a.status }, after: { status: to }, remarks }, tx);
    return updated;
  }

  async moveStatus(user: AuthUser, id: string, to: AppStatus, remarks: string | undefined, actor: Actor) {
    const app = await this.appScope(user, id, 'recruitment.manage');
    if (!MANUAL.includes(to)) throw new BadRequestException('Use the job offer and hiring actions for this status');
    if (CLOSED.includes(app.status)) throw new BadRequestException(`This application is already ${app.status.toLowerCase()}`);
    if (['FOR_APPROVAL', 'JOB_OFFERED'].includes(app.status) && !['REJECTED', 'WITHDRAWN'].includes(to)) throw new BadRequestException('An offer is in progress; withdraw it first');
    if (to === 'REJECTED' && (!remarks || remarks.trim().length < 3)) throw new BadRequestException('Give a reason for rejecting');
    return this.db.transaction(async (tx) => {
      if (['REJECTED', 'WITHDRAWN'].includes(to)) {
        const pending = await tx.select().from(jobOffers).where(and(eq(jobOffers.applicationId, id), inArray(jobOffers.status, ['FOR_APPROVAL', 'APPROVED'])));
        for (const o of pending) {
          await this.workflow.cancelForEntity(tx, 'JOB_OFFER', o.id, actor);
          await tx.update(jobOffers).set({ status: 'CANCELLED' }).where(eq(jobOffers.id, o.id));
        }
      }
      return this.setStatus(tx, id, to, remarks ?? null, actor, remarks);
    });
  }

  async updateBackground(user: AuthUser, id: string, check: BackgroundCheck, actor: Actor) {
    const app = await this.appScope(user, id, 'recruitment.manage');
    const merged = { ...app.backgroundCheck, ...check };
    await this.db.update(applications).set({ backgroundCheck: merged }).where(eq(applications.id, id));
    await this.audit.log(actor, { action: 'application.background', entity: 'application', entityId: id, companyId: app.companyId, before: app.backgroundCheck, after: merged });
    return merged;
  }

  async uploadDocument(user: AuthUser, applicationId: string, file: Express.Multer.File | undefined, label: string, actor: Actor) {
    const app = await this.appScope(user, applicationId, 'recruitment.manage');
    if (!file) throw new BadRequestException('Attach a file');
    const type = sniffType(file.buffer);
    if (!type) throw new BadRequestException('Only PDF, JPG, PNG and DOCX files are accepted');
    const key = await this.storage.put(file.buffer, type.ext);
    const [d] = await this.db
      .insert(applicantDocuments)
      .values({ applicantId: app.applicantId, label: (label || 'Résumé').slice(0, 60), fileName: file.originalname.replace(/[^\w.\- ()]/g, '_').slice(0, 150), storageKey: key, mimeType: type.mime, sizeBytes: file.size, uploadedById: actor.user.id })
      .returning();
    await this.audit.log(actor, { action: 'applicant.document.upload', entity: 'applicant', entityId: app.applicantId, companyId: app.companyId, after: { label: d.label, fileName: d.fileName } });
    return { id: d.id };
  }

  async downloadDocument(user: AuthUser, docId: string, actor: Actor) {
    const [d] = await this.db.select().from(applicantDocuments).where(eq(applicantDocuments.id, docId));
    if (!d) throw new NotFoundException('Document not found');
    const apps = await this.db.select({ id: applications.id }).from(applications).where(eq(applications.applicantId, d.applicantId));
    let ok = false;
    for (const a of apps) {
      try {
        await this.appScope(user, a.id, 'recruitment.read');
        ok = true;
        break;
      } catch {
        /* try next */
      }
    }
    if (!ok) throw new NotFoundException('Document not found');
    await this.audit.log(actor, { action: 'applicant.document.download', entity: 'applicant_document', entityId: docId });
    return { stream: this.storage.stream(d.storageKey), fileName: d.fileName, mimeType: d.mimeType };
  }

  // ───────── interviews ─────────
  async scheduleInterview(user: AuthUser, applicationId: string, dto: { kind: string; scheduledAt: string; location?: string; interviewerIds: string[] }, actor: Actor) {
    const app = await this.appScope(user, applicationId, 'recruitment.manage');
    if (CLOSED.includes(app.status)) throw new BadRequestException('This application is closed');
    if (!dto.interviewerIds.length) throw new BadRequestException('Add at least one interviewer');
    const found = await this.db.select({ id: users.id }).from(users).where(and(inArray(users.id, dto.interviewerIds), eq(users.isActive, true)));
    if (found.length !== new Set(dto.interviewerIds).size) throw new BadRequestException('Unknown or inactive interviewer');
    return this.db.transaction(async (tx) => {
      const [iv] = await tx.insert(interviews).values({ applicationId, kind: dto.kind, scheduledAt: new Date(dto.scheduledAt), location: dto.location ?? null, interviewerIds: [...new Set(dto.interviewerIds)] }).returning();
      const target: AppStatus = dto.kind === 'FINAL' ? 'FOR_FINAL_INTERVIEW' : dto.kind === 'ASSESSMENT' ? 'FOR_ASSESSMENT' : 'FOR_INTERVIEW';
      if (MANUAL.indexOf(target) > MANUAL.indexOf(app.status)) await this.setStatus(tx, applicationId, target, `${dto.kind.toLowerCase()} interview scheduled`, actor);
      await this.audit.log(actor, { action: 'interview.schedule', entity: 'interview', entityId: iv.id, companyId: app.companyId, after: iv }, tx);
      await this.notifications.notify(iv.interviewerIds, { type: 'reminder.interview', title: `Interview scheduled ${new Date(dto.scheduledAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}`, link: `/recruitment/applications/${applicationId}` }, tx);
      return iv;
    });
  }

  async evaluateInterview(user: AuthUser, interviewId: string, evaluation: InterviewEvaluation, actor: Actor) {
    const [iv] = await this.db.select().from(interviews).where(eq(interviews.id, interviewId));
    if (!iv) throw new NotFoundException('Interview not found');
    const app = await this.appScope(user, iv.applicationId, 'recruitment.read');
    if (!iv.interviewerIds.includes(user.id) && !this.access.coversOrg(user, 'recruitment.manage', app.companyId)) throw new ForbiddenException('Only the interviewers can evaluate this interview');
    if (iv.status === 'CANCELLED') throw new BadRequestException('This interview was cancelled');
    for (const v of Object.values(evaluation.scores ?? {})) if (!Number.isInteger(v) || v < 1 || v > 5) throw new BadRequestException('Scores must be 1 to 5');
    await this.db.update(interviews).set({ evaluation, evaluatedById: user.id, evaluatedAt: new Date(), status: 'COMPLETED' }).where(eq(interviews.id, interviewId));
    await this.audit.log(actor, { action: 'interview.evaluate', entity: 'interview', entityId: interviewId, companyId: app.companyId, after: evaluation });
    return { ok: true };
  }

  async cancelInterview(user: AuthUser, interviewId: string, actor: Actor) {
    const [iv] = await this.db.select().from(interviews).where(eq(interviews.id, interviewId));
    if (!iv) throw new NotFoundException('Interview not found');
    const app = await this.appScope(user, iv.applicationId, 'recruitment.manage');
    await this.db.update(interviews).set({ status: 'CANCELLED' }).where(eq(interviews.id, interviewId));
    await this.audit.log(actor, { action: 'interview.cancel', entity: 'interview', entityId: interviewId, companyId: app.companyId });
    return { ok: true };
  }

  async upcomingInterviews(user: AuthUser) {
    const scope = this.access.orgCondition(user, 'recruitment.read', applications.companyId, vacancies.departmentId);
    return this.db
      .select({ iv: interviews, applicationId: applications.id, firstName: applicants.firstName, lastName: applicants.lastName, vacancy: vacancies.title })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(applicants, eq(applicants.id, applications.applicantId))
      .innerJoin(vacancies, eq(vacancies.id, applications.vacancyId))
      .where(and(or(scope ?? sql`true`, sql`${interviews.interviewerIds} ? ${user.id}`), eq(interviews.status, 'SCHEDULED'), gte(interviews.scheduledAt, new Date(Date.now() - 86_400_000))))
      .orderBy(asc(interviews.scheduledAt))
      .limit(100);
  }

  private async interviewReminders() {
    const soon = await this.db
      .select({ id: interviews.id, at: interviews.scheduledAt, ids: interviews.interviewerIds, applicationId: interviews.applicationId })
      .from(interviews)
      .where(and(eq(interviews.status, 'SCHEDULED'), gte(interviews.scheduledAt, new Date()), lte(interviews.scheduledAt, new Date(Date.now() + 86_400_000))));
    for (const s of soon) await this.notifications.notify(s.ids, { type: 'reminder.interview', title: `Interview within 24 hours`, link: `/recruitment/applications/${s.applicationId}`, dedupeKey: `iv:${s.id}` });
  }

  // ───────── offers and hiring ─────────
  async createOffer(user: AuthUser, applicationId: string, dto: OfferInput, actor: Actor) {
    const app = await this.appScope(user, applicationId, 'recruitment.manage');
    if (CLOSED.includes(app.status) || ['FOR_APPROVAL', 'JOB_OFFERED'].includes(app.status)) throw new BadRequestException('An offer cannot be made at this stage');
    const cls = await this.rules.classification(dto.classification);
    if (!cls) throw new BadRequestException('Unknown classification');
    if (cls.meta.requiresContractEnd && !dto.contractEndDate) throw new BadRequestException(`${cls.label} offers need a contract end date`);
    const [v] = await this.db.select().from(vacancies).where(eq(vacancies.id, app.vacancyId));
    return this.db.transaction(async (tx) => {
      const [o] = await tx
        .insert(jobOffers)
        .values({ applicationId, positionId: dto.positionId ?? v.positionId, title: dto.title ?? v.title, monthlySalary: String(dto.monthlySalary), allowances: dto.allowances ?? [], classification: dto.classification, startDate: dto.startDate, contractEndDate: dto.contractEndDate ?? null, status: 'FOR_APPROVAL', createdById: actor.user.id })
        .returning();
      await this.setStatus(tx, applicationId, 'FOR_APPROVAL', 'Job offer sent for approval', actor);
      const [a] = await tx.select().from(applicants).where(eq(applicants.id, app.applicantId));
      await this.workflow.submit(
        tx,
        { transactionType: 'JOB_OFFER', entityId: o.id, title: `Offer: ${a.lastName}, ${a.firstName} as ${o.title}`, summary: { monthlySalary: o.monthlySalary, startDate: o.startDate }, companyId: app.companyId, departmentId: v.departmentId, amount: Number(o.monthlySalary), link: `/recruitment/applications/${applicationId}` },
        actor,
      );
      await this.audit.log(actor, { action: 'offer.create', entity: 'job_offer', entityId: o.id, companyId: app.companyId, after: o }, tx);
      return o;
    });
  }

  async respondToOffer(user: AuthUser, offerId: string, accepted: boolean, reason: string | undefined, actor: Actor) {
    const [o] = await this.db.select().from(jobOffers).where(eq(jobOffers.id, offerId));
    if (!o) throw new NotFoundException('Offer not found');
    const app = await this.appScope(user, o.applicationId, 'recruitment.manage');
    if (o.status !== 'APPROVED') throw new BadRequestException('Only an approved offer can be accepted or declined');
    return this.db.transaction(async (tx) => {
      await tx.update(jobOffers).set({ status: accepted ? 'ACCEPTED' : 'DECLINED', respondedAt: new Date(), declineReason: accepted ? null : (reason ?? null) }).where(eq(jobOffers.id, offerId));
      if (!accepted) await this.setStatus(tx, app.id, 'WITHDRAWN', `Offer declined${reason ? `: ${reason}` : ''}`, actor);
      await this.audit.log(actor, { action: accepted ? 'offer.accept' : 'offer.decline', entity: 'job_offer', entityId: offerId, companyId: app.companyId, remarks: reason }, tx);
      return { status: accepted ? 'ACCEPTED' : 'DECLINED' };
    });
  }

  /** Converts an accepted offer into an employee record (and starts onboarding through the employee-created hooks). */
  async hire(user: AuthUser, offerId: string, dto: { supervisorId?: string | null; locationId?: string | null }, actor: Actor) {
    const [o] = await this.db.select().from(jobOffers).where(eq(jobOffers.id, offerId));
    if (!o) throw new NotFoundException('Offer not found');
    const app = await this.appScope(user, o.applicationId, 'recruitment.manage');
    if (o.status !== 'ACCEPTED') throw new BadRequestException('The offer must be accepted before hiring');
    if (app.hiredEmployeeId) throw new ConflictException('This applicant was already hired');
    this.access.assertOrg(actor.user, 'employee.create', app.companyId);
    const [[a], [v]] = await Promise.all([this.db.select().from(applicants).where(eq(applicants.id, app.applicantId)), this.db.select().from(vacancies).where(eq(vacancies.id, app.vacancyId))]);
    return this.db.transaction(async (tx) => {
      const statuses = await this.rules.activeStatuses();
      const emp = await this.employees.createInTx(
        tx,
        {
          personal: { firstName: a.firstName, middleName: a.middleName, lastName: a.lastName, email: a.email, mobile: a.mobile, address: a.address, birthDate: a.birthDate },
          employment: {
            companyId: v.companyId,
            departmentId: v.departmentId,
            positionId: o.positionId,
            locationId: dto.locationId ?? v.locationId,
            supervisorId: dto.supervisorId ?? null,
            classification: o.classification,
            status: statuses.includes('ACTIVE') ? 'ACTIVE' : statuses[0],
            dateHired: o.startDate,
            contractEndDate: o.contractEndDate,
          },
        } as never,
        actor,
      );
      await tx.update(applications).set({ hiredEmployeeId: emp.id, hiredAt: o.startDate }).where(eq(applications.id, app.id));
      await this.setStatus(tx, app.id, 'HIRED', `Hired as ${emp.employeeNo}`, actor);
      if (v.requisitionId) {
        const [r] = await tx.update(jobRequisitions).set({ filledCount: sql`${jobRequisitions.filledCount} + 1` }).where(eq(jobRequisitions.id, v.requisitionId)).returning();
        if (r.filledCount >= r.headcount) await tx.update(jobRequisitions).set({ status: 'FILLED' }).where(eq(jobRequisitions.id, r.id));
      }
      const [{ hired }] = await tx.select({ hired: count() }).from(applications).where(and(eq(applications.vacancyId, v.id), eq(applications.status, 'HIRED')));
      if (hired >= v.openings) await tx.update(vacancies).set({ status: 'FILLED', filledAt: today() }).where(eq(vacancies.id, v.id));
      for (const fn of this.hiredHooks) await fn(tx, emp.id, o, actor);
      return emp;
    });
  }

  /** Lets payroll record the offered salary as the starting compensation. */
  private hiredHooks: ((tx: Tx, employeeId: string, offer: typeof jobOffers.$inferSelect, actor: Actor) => Promise<void>)[] = [];
  onHired(fn: (tx: Tx, employeeId: string, offer: typeof jobOffers.$inferSelect, actor: Actor) => Promise<void>) {
    this.hiredHooks.push(fn);
  }

  // ───────── analytics ─────────
  async analytics(user: AuthUser, q: { from?: string; to?: string }) {
    const from = q.from ?? daysFromToday(-365);
    const to = q.to ?? today();
    const scope = this.access.orgCondition(user, 'recruitment.read', applications.companyId, vacancies.departmentId);
    const base = and(scope, gte(applications.appliedAt, from), lte(applications.appliedAt, to));
    const [byStatus, bySource, byDept, [tth], [open]] = await Promise.all([
      this.db.select({ status: applications.status, n: count() }).from(applications).innerJoin(vacancies, eq(vacancies.id, applications.vacancyId)).where(base).groupBy(applications.status),
      this.db
        .select({ source: applicants.source, n: count(), hired: sql<number>`count(*) filter (where ${applications.status} = 'HIRED')::int` })
        .from(applications)
        .innerJoin(applicants, eq(applicants.id, applications.applicantId))
        .innerJoin(vacancies, eq(vacancies.id, applications.vacancyId))
        .where(base)
        .groupBy(applicants.source)
        .orderBy(desc(count())),
      this.db
        .select({ department: departments.name, company: companies.code, applicants: count(), hired: sql<number>`count(*) filter (where ${applications.status} = 'HIRED')::int`, avgDays: sql<number>`round(avg(${applications.hiredAt} - ${applications.appliedAt}) filter (where ${applications.status} = 'HIRED'))::int` })
        .from(applications)
        .innerJoin(vacancies, eq(vacancies.id, applications.vacancyId))
        .innerJoin(departments, eq(departments.id, vacancies.departmentId))
        .innerJoin(companies, eq(companies.id, vacancies.companyId))
        .where(base)
        .groupBy(departments.name, companies.code)
        .orderBy(desc(count())),
      this.db.select({ days: sql<number>`round(avg(${applications.hiredAt} - ${applications.appliedAt}))::int` }).from(applications).innerJoin(vacancies, eq(vacancies.id, applications.vacancyId)).where(and(base, isNotNull(applications.hiredAt))),
      this.db.select({ n: sql<number>`coalesce(sum(${vacancies.openings}), 0)::int` }).from(vacancies).where(and(this.access.orgCondition(user, 'recruitment.read', vacancies.companyId, vacancies.departmentId), eq(vacancies.status, 'OPEN'))),
    ]);
    const total = byStatus.reduce((n, s) => n + s.n, 0);
    const hired = byStatus.find((s) => s.status === 'HIRED')?.n ?? 0;
    return { from, to, totalApplicants: total, hired, openVacancies: open.n, timeToHireDays: tth.days, conversionRate: total ? Math.round((hired / total) * 1000) / 10 : 0, byStatus, bySource, byDepartment: byDept };
  }
}

export interface RequisitionInput {
  companyId: string;
  departmentId: string;
  positionId?: string | null;
  title: string;
  requestType: string;
  headcount: number;
  replacingEmployeeId?: string | null;
  classification: string;
  locationId?: string | null;
  targetStartDate?: string | null;
  salaryMin?: string | null;
  salaryMax?: string | null;
  justification: string;
  qualifications?: string | null;
}

export interface VacancyInput {
  companyId: string;
  departmentId: string;
  positionId?: string | null;
  locationId?: string | null;
  title: string;
  description?: string | null;
  qualifications?: string | null;
  openings: number;
  classification: string;
  postedAt?: string;
  closesAt?: string | null;
}

export interface ApplyInput {
  vacancyId: string;
  applicantId?: string;
  applicant?: { firstName: string; middleName?: string | null; lastName: string; email?: string | null; mobile?: string | null; address?: string | null; birthDate?: string | null; source: string; referredBy?: string | null; notes?: string | null };
  appliedAt?: string;
  allowDuplicate?: boolean;
}

export interface OfferInput {
  positionId?: string | null;
  title?: string;
  monthlySalary: number;
  allowances?: { name: string; amount: number }[];
  classification: string;
  startDate: string;
  contractEndDate?: string | null;
}

