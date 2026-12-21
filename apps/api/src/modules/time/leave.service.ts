import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import path from 'node:path';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import { companies, departments, employeePersonal, employees, holidays, leaveApplications, leaveLedger, leaveTypes, scheduleAssignments, workSchedules } from '../../db/tables';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { RulesService } from '../../common/rules.service';
import { hasPermission, type AuthUser } from '../../common/types';
import { addMonths, today } from '../../common/util';
import { StorageService } from '../employees/storage.service';
import { NotificationsService } from '../workflow/notifications.service';
import { SchedulerService } from '../workflow/scheduler.service';
import { WorkflowService, type Actor } from '../workflow/workflow.service';
import { eachDate, leaveDays } from './attendance-calc';
import { AttendanceService } from './attendance.service';

type LeaveType = typeof leaveTypes.$inferSelect;
const NONE = '00000000-0000-0000-0000-000000000000';
const n = (v: unknown) => Number(v ?? 0);
const round2 = (v: number) => Math.round(v * 100) / 100;

export interface LeaveApplyDto {
  employeeId?: string;
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  halfDay?: 'AM' | 'PM' | null;
  reason: string;
}

@Injectable()
export class LeaveService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly workflow: WorkflowService,
    private readonly notifications: NotificationsService,
    private readonly scheduler: SchedulerService,
    private readonly rules: RulesService,
    private readonly storage: StorageService,
    private readonly attendance: AttendanceService,
  ) {}

  onModuleInit() {
    this.workflow.register('LEAVE', {
      onApproved: async (tx, req, actor) => {
        const [a] = await tx.update(leaveApplications).set({ status: 'APPROVED', decidedAt: new Date() }).where(eq(leaveApplications.id, req.entityId)).returning();
        const [t] = await tx.select().from(leaveTypes).where(eq(leaveTypes.id, a.leaveTypeId));
        if (t.accrual !== 'PER_EVENT') await tx.insert(leaveLedger).values({ employeeId: a.employeeId, leaveTypeId: a.leaveTypeId, year: Number(a.startDate.slice(0, 4)), kind: 'USE', days: String(-n(a.days)), refKey: `use:${a.id}`, remarks: a.referenceNo, createdById: actor.user.id });
        await this.attendance.recomputeInTx(tx, [a.employeeId], a.startDate, a.endDate < today() ? a.endDate : today(), actor, true);
      },
      onRejected: async (tx, req) => void (await tx.update(leaveApplications).set({ status: 'REJECTED', decidedAt: new Date() }).where(eq(leaveApplications.id, req.entityId))),
      onCancelled: async (tx, req) => void (await tx.update(leaveApplications).set({ status: 'CANCELLED', decidedAt: new Date() }).where(eq(leaveApplications.id, req.entityId))),
    });
    this.scheduler.add('leave-credits', 360, () => this.creditJob());
  }

  // ───────── leave types ─────────
  listTypes(all = false) {
    return this.db.select().from(leaveTypes).where(all ? undefined : eq(leaveTypes.isActive, true)).orderBy(asc(leaveTypes.sortOrder), asc(leaveTypes.name));
  }

  async saveType(id: string | null, dto: Partial<typeof leaveTypes.$inferInsert>, actor: Actor) {
    if (dto.accrual && !['MONTHLY', 'ANNUAL', 'PER_EVENT'].includes(dto.accrual)) throw new BadRequestException('Accrual must be MONTHLY, ANNUAL or PER_EVENT');
    if (dto.carryoverExpiryMonth != null && (dto.carryoverExpiryMonth < 1 || dto.carryoverExpiryMonth > 12)) throw new BadRequestException('Expiry month must be 1 to 12');
    const before = id ? (await this.db.select().from(leaveTypes).where(eq(leaveTypes.id, id)))[0] : null;
    if (id && !before) throw new NotFoundException('Leave type not found');
    const [row] = id ? await this.db.update(leaveTypes).set(dto).where(eq(leaveTypes.id, id)).returning() : await this.db.insert(leaveTypes).values(dto as typeof leaveTypes.$inferInsert).returning();
    await this.audit.log(actor, { action: id ? 'leave_type.update' : 'leave_type.create', entity: 'leave_type', entityId: row.id, before, after: row });
    return row;
  }

  // ───────── credits ─────────
  /** Months of service completed by a date. */
  private serviceMonths(hired: string, on: string) {
    const [hy, hm, hd] = hired.split('-').map(Number);
    const [y, m, d] = on.split('-').map(Number);
    return (y - hy) * 12 + (m - hm) - (d < hd ? 1 : 0);
  }

  private eligible(t: LeaveType, e: { dateHired: string; gender: string | null }, on: string) {
    if (t.gender && e.gender !== t.gender) return false;
    return this.serviceMonths(e.dateHired, on) >= t.eligibilityMonths;
  }

  /**
   * Posts the accruals an employee has earned up to `asOf` for the year, idempotently
   * (each posting has a refKey). MONTHLY earns annualCredits/12 at the end of each month
   * of eligibility; ANNUAL posts the full credit once eligible (prorated in the hire year).
   */
  async ensureCredits(tx: Tx, employeeIds: string[], year: number, asOf = today()) {
    if (!employeeIds.length) return;
    const types = (await tx.select().from(leaveTypes).where(eq(leaveTypes.isActive, true))).filter((t) => t.accrual !== 'PER_EVENT' && n(t.annualCredits) > 0);
    const emps = await tx.select({ id: employees.id, dateHired: employees.dateHired, separationDate: employees.separationDate, gender: employeePersonal.gender }).from(employees).innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id)).where(inArray(employees.id, employeeIds));
    const end = asOf < `${year}-12-31` ? asOf : `${year}-12-31`;
    const rows: (typeof leaveLedger.$inferInsert)[] = [];
    for (const e of emps) {
      for (const t of types) {
        if (t.gender && e.gender !== t.gender) continue;
        const eligibleFrom = addMonths(e.dateHired, t.eligibilityMonths);
        if (eligibleFrom > end) continue;
        const stop = e.separationDate && e.separationDate < end ? e.separationDate : end;
        if (t.accrual === 'ANNUAL') {
          const firstYear = eligibleFrom.slice(0, 4) === String(year);
          const months = firstYear ? 12 - Number(eligibleFrom.slice(5, 7)) + 1 : 12;
          rows.push({ employeeId: e.id, leaveTypeId: t.id, year, kind: 'CREDIT', days: String(round2((n(t.annualCredits) * months) / 12)), refKey: `annual:${year}`, remarks: firstYear ? `Prorated, ${months} months` : 'Annual credit' });
        } else {
          for (let m = 1; m <= 12; m++) {
            const monthEnd = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
            if (monthEnd > stop) break; // credits are earned at the end of each completed month
            if (monthEnd < eligibleFrom) continue;
            rows.push({ employeeId: e.id, leaveTypeId: t.id, year, kind: 'ACCRUAL', days: String(round2(n(t.annualCredits) / 12)), refKey: `accrual:${year}-${String(m).padStart(2, '0')}`, remarks: `Accrual for ${year}-${String(m).padStart(2, '0')}` });
          }
        }
      }
    }
    for (let k = 0; k < rows.length; k += 1000) await tx.insert(leaveLedger).values(rows.slice(k, k + 1000)).onConflictDoNothing();
  }

  /**
   * Year-end: carries over unused credits up to each type's cap into the next year, and
   * expires carried-over days not used by the type's expiry month. Idempotent.
   */
  async rollover(tx: Tx, year: number, employeeIds?: string[]) {
    const types = (await tx.select().from(leaveTypes).where(eq(leaveTypes.isActive, true))).filter((t) => t.accrual !== 'PER_EVENT');
    for (const t of types) {
      const bal = await tx
        .select({ employeeId: leaveLedger.employeeId, days: sql<string>`sum(${leaveLedger.days})` })
        .from(leaveLedger)
        .where(and(eq(leaveLedger.leaveTypeId, t.id), eq(leaveLedger.year, year), employeeIds ? inArray(leaveLedger.employeeId, employeeIds) : undefined))
        .groupBy(leaveLedger.employeeId);
      for (const b of bal) {
        const left = n(b.days);
        if (left <= 0) continue;
        const carry = Math.min(left, n(t.carryoverMax));
        if (carry > 0) {
          await tx.insert(leaveLedger).values({ employeeId: b.employeeId, leaveTypeId: t.id, year: year + 1, kind: 'CARRYOVER', days: String(round2(carry)), refKey: `carry:${year}`, remarks: `Carried over from ${year}` }).onConflictDoNothing();
        }
        const forfeited = round2(left - carry);
        if (forfeited > 0 && !t.convertibleToCash) await tx.insert(leaveLedger).values({ employeeId: b.employeeId, leaveTypeId: t.id, year, kind: 'EXPIRY', days: String(-forfeited), refKey: `yearend:${year}`, remarks: 'Unused credits over the carryover limit' }).onConflictDoNothing();
      }
    }
  }

  /** Expires carried-over days not used by the end of the type's expiry month. */
  async expireCarryover(tx: Tx, year: number, asOf = today()) {
    const types = (await tx.select().from(leaveTypes).where(eq(leaveTypes.isActive, true))).filter((t) => t.carryoverExpiryMonth);
    for (const t of types) {
      const monthEnd = new Date(Date.UTC(year, t.carryoverExpiryMonth!, 0)).toISOString().slice(0, 10);
      if (asOf <= monthEnd) continue;
      // Carried days are used first: whatever of the carryover exceeds this year's use by the deadline expires.
      const rows = await tx.execute<{ employee_id: string; carried: string; used: string }>(sql`
        select l.employee_id,
          sum(l.days) filter (where l.kind = 'CARRYOVER') as carried,
          coalesce(-sum(l.days) filter (where l.kind = 'USE' and a.start_date <= ${monthEnd}), 0) - coalesce(sum(l.days) filter (where l.kind = 'REVERSAL' and a.start_date <= ${monthEnd}), 0) as used
        from leave_ledger l left join leave_applications a on l.ref_key in ('use:' || a.id, 'rev:' || a.id)
        where l.leave_type_id = ${t.id} and l.year = ${year}
        group by l.employee_id having sum(l.days) filter (where l.kind = 'CARRYOVER') > 0`);
      for (const r of rows.rows) {
        const lapse = round2(n(r.carried) - Math.max(0, n(r.used)));
        if (lapse > 0) await tx.insert(leaveLedger).values({ employeeId: r.employee_id, leaveTypeId: t.id, year, kind: 'EXPIRY', days: String(-lapse), refKey: `carryexp:${year}`, remarks: `Carried-over days not used by ${monthEnd}` }).onConflictDoNothing();
      }
    }
  }

  async creditJob() {
    const now = today();
    const year = Number(now.slice(0, 4));
    const active = await this.rules.activeStatuses();
    const ids = (await this.db.select({ id: employees.id }).from(employees).where(and(inArray(employees.status, active), isNull(employees.archivedAt)))).map((r) => r.id);
    for (let k = 0; k < ids.length; k += 300) await this.db.transaction((tx) => this.ensureCredits(tx, ids.slice(k, k + 300), year));
    await this.db.transaction(async (tx) => {
      await this.rollover(tx, year - 1);
      await this.expireCarryover(tx, year);
    });
  }

  /** Balances per type for one year: earned, used, pending (reserved) and available. */
  async balances(user: AuthUser, employeeId: string, year = Number(today().slice(0, 4))) {
    await this.assertCanSee(user, employeeId);
    await this.db.transaction((tx) => this.ensureCredits(tx, [employeeId], year));
    const [e] = await this.db.select({ dateHired: employees.dateHired, gender: employeePersonal.gender }).from(employees).innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id)).where(eq(employees.id, employeeId));
    const types = await this.listTypes();
    const ledger = await this.db.select().from(leaveLedger).where(and(eq(leaveLedger.employeeId, employeeId), eq(leaveLedger.year, year)));
    const pending = await this.db
      .select({ leaveTypeId: leaveApplications.leaveTypeId, days: sql<string>`sum(${leaveApplications.days})` })
      .from(leaveApplications)
      .where(and(eq(leaveApplications.employeeId, employeeId), eq(leaveApplications.status, 'PENDING'), sql`extract(year from ${leaveApplications.startDate}) = ${year}`))
      .groupBy(leaveApplications.leaveTypeId);
    const usedPerEvent = await this.db
      .select({ leaveTypeId: leaveApplications.leaveTypeId, days: sql<string>`sum(${leaveApplications.days})` })
      .from(leaveApplications)
      .where(and(eq(leaveApplications.employeeId, employeeId), eq(leaveApplications.status, 'APPROVED'), sql`extract(year from ${leaveApplications.startDate}) = ${year}`))
      .groupBy(leaveApplications.leaveTypeId);
    return types
      .filter((t) => !t.gender || t.gender === e.gender)
      .map((t) => {
        const rows = ledger.filter((l) => l.leaveTypeId === t.id);
        const sum = (kinds: string[]) => round2(rows.filter((r) => kinds.includes(r.kind)).reduce((s, r) => s + n(r.days), 0));
        const earned = sum(['CREDIT', 'ACCRUAL', 'CARRYOVER', 'ADJUSTMENT']);
        const used = t.accrual === 'PER_EVENT' ? n(usedPerEvent.find((u) => u.leaveTypeId === t.id)?.days) : -sum(['USE', 'REVERSAL']);
        const expired = -sum(['EXPIRY', 'CONVERSION']);
        const reserved = n(pending.find((p) => p.leaveTypeId === t.id)?.days);
        const balance = round2(rows.reduce((s, r) => s + n(r.days), 0));
        return {
          leaveTypeId: t.id,
          code: t.code,
          name: t.name,
          paid: t.paid,
          perEvent: t.accrual === 'PER_EVENT',
          maxDaysPerEvent: t.maxDaysPerEvent ? n(t.maxDaysPerEvent) : null,
          eligible: this.eligible(t, e, today()),
          eligibleFrom: addMonths(e.dateHired, t.eligibilityMonths),
          earned,
          carriedOver: sum(['CARRYOVER']),
          used: round2(used),
          expired,
          pending: round2(reserved),
          balance: t.accrual === 'PER_EVENT' ? null : balance,
          available: t.accrual === 'PER_EVENT' ? null : round2(balance - reserved),
        };
      });
  }

  ledger(user: AuthUser, employeeId: string, leaveTypeId: string, year: number) {
    return this.assertCanSee(user, employeeId).then(() =>
      this.db.select().from(leaveLedger).where(and(eq(leaveLedger.employeeId, employeeId), eq(leaveLedger.leaveTypeId, leaveTypeId), eq(leaveLedger.year, year))).orderBy(asc(leaveLedger.createdAt)),
    );
  }

  async adjust(dto: { employeeId: string; leaveTypeId: string; year: number; days: number; remarks: string }, actor: Actor) {
    await this.access.assertEmployee(actor.user, 'leave.manage', dto.employeeId);
    if (!dto.days || Math.abs(dto.days) > 365) throw new BadRequestException('Enter the days to add (positive) or deduct (negative)');
    if (!dto.remarks?.trim()) throw new BadRequestException('A reason is required for credit adjustments');
    const [row] = await this.db.insert(leaveLedger).values({ employeeId: dto.employeeId, leaveTypeId: dto.leaveTypeId, year: dto.year, kind: 'ADJUSTMENT', days: String(dto.days), remarks: dto.remarks, createdById: actor.user.id }).returning();
    await this.audit.log(actor, { action: 'leave.adjust', entity: 'leave_ledger', entityId: row.id, after: row, remarks: dto.remarks });
    return row;
  }

  // ───────── applications ─────────
  private async assertCanSee(user: AuthUser, employeeId: string) {
    if (employeeId === user.employeeId) return;
    await this.access.assertEmployee(user, 'leave.read', employeeId);
  }

  private async scheduleFor(tx: Tx, employeeId: string, date: string) {
    const [a] = await tx
      .select({ s: workSchedules })
      .from(scheduleAssignments)
      .innerJoin(workSchedules, eq(workSchedules.id, scheduleAssignments.scheduleId))
      .where(and(eq(scheduleAssignments.employeeId, employeeId), lte(scheduleAssignments.effectiveFrom, date), sql`(${scheduleAssignments.effectiveTo} is null or ${scheduleAssignments.effectiveTo} >= ${date})`))
      .orderBy(desc(scheduleAssignments.effectiveFrom))
      .limit(1);
    return a ? { id: a.s.id, kind: a.s.kind, days: a.s.days, graceMinutes: a.s.graceMinutes, requiredHours: a.s.requiredHours ? Number(a.s.requiredHours) : null, coreStart: a.s.coreStart } : null;
  }

  /** Days the request consumes, using the employee's schedule and holiday calendar. */
  async preview(user: AuthUser, dto: LeaveApplyDto) {
    const employeeId = dto.employeeId ?? user.employeeId ?? NONE;
    await this.assertCanSee(user, employeeId);
    return this.compute(this.db, employeeId, dto);
  }

  private async compute(tx: Tx, employeeId: string, dto: LeaveApplyDto) {
    if (dto.endDate < dto.startDate) throw new BadRequestException('The end date is before the start date');
    if (eachDate(dto.startDate, dto.endDate).length > 180) throw new BadRequestException('A single leave can cover at most 180 days');
    if (dto.halfDay && dto.startDate !== dto.endDate) throw new BadRequestException('Half-day leave must be a single day');
    const [t] = await tx.select().from(leaveTypes).where(and(eq(leaveTypes.id, dto.leaveTypeId), eq(leaveTypes.isActive, true)));
    if (!t) throw new BadRequestException('Unknown leave type');
    if (dto.halfDay && !t.allowHalfDay) throw new BadRequestException(`${t.name} cannot be taken as half days`);
    const [e] = await tx.select({ companyId: employees.companyId, locationId: employees.locationId }).from(employees).where(eq(employees.id, employeeId));
    if (!e) throw new NotFoundException('Employee not found');
    const hols = await tx.select().from(holidays).where(and(gte(holidays.date, dto.startDate), lte(holidays.date, dto.endDate)));
    const map = new Map(hols.filter((h) => (!h.companyId || h.companyId === e.companyId) && (!h.locationId || h.locationId === e.locationId)).map((h) => [h.date, h.kind]));
    const schedule = await this.scheduleFor(tx, employeeId, dto.startDate);
    const days = leaveDays(eachDate(dto.startDate, dto.endDate), schedule, map, t.countsCalendarDays, dto.halfDay ?? null);
    return { type: t, days, needsDocument: t.documentAfterDays != null && days > n(t.documentAfterDays) };
  }

  async apply(user: AuthUser, dto: LeaveApplyDto, file: Express.Multer.File | undefined, actor: Actor) {
    const employeeId = dto.employeeId ?? user.employeeId;
    if (!employeeId) throw new BadRequestException('Your account is not linked to an employee record');
    if (employeeId !== user.employeeId) {
      if (!hasPermission(user, 'leave.manage')) throw new ForbiddenException('You can file leave only for yourself');
      await this.access.assertEmployee(user, 'leave.manage', employeeId);
    }
    if (!dto.reason?.trim()) throw new BadRequestException('Enter a reason');
    const backdated = dto.startDate < today();
    if (backdated && dto.startDate < addMonths(today(), -1) && !hasPermission(user, 'leave.manage')) throw new BadRequestException('Leave more than a month in the past must be filed by HR');
    let attachmentKey: string | null = null;
    if (file) {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!['.pdf', '.jpg', '.jpeg', '.png'].includes(ext)) throw new BadRequestException('Attach a PDF, JPG or PNG');
      attachmentKey = await this.storage.put(file.buffer, ext);
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'leave:' + employeeId}))`);
      const { type: t, days, needsDocument } = await this.compute(tx, employeeId, dto);
      if (days <= 0) throw new BadRequestException('The selected dates are all rest days or holidays');
      if (needsDocument && !attachmentKey) throw new BadRequestException(`${t.name} of more than ${n(t.documentAfterDays)} days needs a supporting document`);
      const [e] = await tx
        .select({ companyId: employees.companyId, departmentId: employees.departmentId, dateHired: employees.dateHired, status: employees.status, gender: employeePersonal.gender, first: employeePersonal.firstName, last: employeePersonal.lastName })
        .from(employees)
        .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
        .where(eq(employees.id, employeeId));
      if ((await this.rules.separatedStatuses()).includes(e.status)) throw new BadRequestException('The employee is separated');
      if (t.gender && e.gender !== t.gender) throw new BadRequestException(`${t.name} is not available for this employee`);
      if (!this.eligible(t, e, dto.startDate)) throw new BadRequestException(`${t.name} is available after ${t.eligibilityMonths} months of service (from ${addMonths(e.dateHired, t.eligibilityMonths)})`);
      if (t.maxDaysPerEvent && days > n(t.maxDaysPerEvent)) throw new BadRequestException(`${t.name} is limited to ${n(t.maxDaysPerEvent)} days`);
      const overlap = await tx
        .select({ ref: leaveApplications.referenceNo, halfDay: leaveApplications.halfDay })
        .from(leaveApplications)
        .where(and(eq(leaveApplications.employeeId, employeeId), inArray(leaveApplications.status, ['PENDING', 'APPROVED']), lte(leaveApplications.startDate, dto.endDate), gte(leaveApplications.endDate, dto.startDate)));
      const clash = overlap.find((o) => !(dto.halfDay && o.halfDay && o.halfDay !== dto.halfDay));
      if (clash) throw new ConflictException(`These dates overlap leave ${clash.ref}`);
      const year = Number(dto.startDate.slice(0, 4));
      if (t.accrual !== 'PER_EVENT' && t.paid) {
        await this.ensureCredits(tx, [employeeId], year);
        const [b] = await tx.select({ s: sql<string>`coalesce(sum(${leaveLedger.days}), 0)` }).from(leaveLedger).where(and(eq(leaveLedger.employeeId, employeeId), eq(leaveLedger.leaveTypeId, t.id), eq(leaveLedger.year, year)));
        const [p] = await tx.select({ s: sql<string>`coalesce(sum(${leaveApplications.days}), 0)` }).from(leaveApplications).where(and(eq(leaveApplications.employeeId, employeeId), eq(leaveApplications.leaveTypeId, t.id), eq(leaveApplications.status, 'PENDING'), sql`extract(year from ${leaveApplications.startDate}) = ${year}`));
        const available = round2(n(b.s) - n(p.s));
        if (days > available) throw new BadRequestException(`Not enough ${t.name} credits: ${available} available, ${days} requested`);
      }
      const [{ seq }] = (await tx.execute<{ seq: number }>(sql`select count(*)::int + 1 as seq from leave_applications where reference_no like ${`LV-${year}-%`}`)).rows;
      const referenceNo = `LV-${year}-${String(seq).padStart(5, '0')}`;
      const [a] = await tx
        .insert(leaveApplications)
        .values({ referenceNo, employeeId, leaveTypeId: t.id, startDate: dto.startDate, endDate: dto.endDate, halfDay: dto.halfDay ?? null, days: String(days), reason: dto.reason.trim(), attachmentKey, attachmentName: file?.originalname ?? null, filedById: user.id })
        .returning();
      const when = dto.startDate === dto.endDate ? dto.startDate + (dto.halfDay ? ` (${dto.halfDay})` : '') : `${dto.startDate} to ${dto.endDate}`;
      await this.workflow.submit(tx, { transactionType: 'LEAVE', entityId: a.id, title: `${t.name}: ${e.last}, ${e.first}, ${days} day${days === 1 ? '' : 's'} (${when})`, summary: { referenceNo, leaveType: t.name, days, startDate: dto.startDate, endDate: dto.endDate, reason: dto.reason, attachment: !!attachmentKey }, companyId: e.companyId, departmentId: e.departmentId, employeeId, amount: days, link: '/leave' }, actor);
      return a;
    });
  }

  /**
   * Pending leave: the filer withdraws it. Approved leave: the employee can cancel it before it
   * starts; once it has started only leave.manage can cancel, and the credits are restored.
   */
  async cancel(user: AuthUser, id: string, remarks: string | undefined, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [a] = await tx.select().from(leaveApplications).where(eq(leaveApplications.id, id)).for('update');
      if (!a) throw new NotFoundException('Leave not found');
      const own = a.employeeId === user.employeeId || a.filedById === user.id;
      const hr = hasPermission(user, 'leave.manage') && (await this.access.canAccessEmployee(user, 'leave.manage', a.employeeId));
      if (!own && !hr) throw new NotFoundException('Leave not found');
      if (a.status === 'PENDING') {
        if (a.filedById === user.id) await this.workflow.cancelForEntity(tx, 'LEAVE', a.id, actor);
        else if (hr) await tx.execute(sql`update approval_requests set status = 'CANCELLED', completed_at = now() where transaction_type = 'LEAVE' and entity_id = ${a.id} and status = 'PENDING'`);
        else throw new ForbiddenException('Only the person who filed this leave, or HR, can withdraw it');
        await tx.update(leaveApplications).set({ status: 'CANCELLED', decidedAt: new Date() }).where(eq(leaveApplications.id, a.id));
      } else if (a.status === 'APPROVED') {
        if (a.startDate <= today() && !hr) throw new ForbiddenException('Leave that has started can only be cancelled by HR');
        await tx.update(leaveApplications).set({ status: 'CANCELLED', decidedAt: new Date() }).where(eq(leaveApplications.id, a.id));
        const [t] = await tx.select().from(leaveTypes).where(eq(leaveTypes.id, a.leaveTypeId));
        if (t.accrual !== 'PER_EVENT') await tx.insert(leaveLedger).values({ employeeId: a.employeeId, leaveTypeId: a.leaveTypeId, year: Number(a.startDate.slice(0, 4)), kind: 'REVERSAL', days: a.days, refKey: `rev:${a.id}`, remarks: `Cancelled ${a.referenceNo}`, createdById: user.id });
        if (a.startDate <= today()) await this.attendance.recomputeInTx(tx, [a.employeeId], a.startDate, a.endDate < today() ? a.endDate : today(), actor, true);
        const [owner] = (await tx.execute<{ id: string }>(sql`select id from users where employee_id = ${a.employeeId} and is_active`)).rows;
        if (owner && owner.id !== user.id) await this.notifications.notify([owner.id], { type: 'approval.decided', title: `Leave ${a.referenceNo} was cancelled`, body: remarks, link: '/me?tab=leave' }, tx);
      } else throw new ConflictException('This leave is already closed');
      await this.audit.log(actor, { action: 'leave.cancel', entity: 'leave_application', entityId: a.id, approvalRef: a.referenceNo, before: { status: a.status }, remarks: remarks ?? null }, tx);
      return { ok: true };
    });
  }

  async list(user: AuthUser, q: Record<string, string | undefined>) {
    const mine = q.mine === 'true' || !hasPermission(user, 'leave.read');
    const rows = await this.db
      .select({ a: leaveApplications, type: leaveTypes.name, typeCode: leaveTypes.code, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName, department: departments.name, company: companies.code })
      .from(leaveApplications)
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveApplications.leaveTypeId))
      .innerJoin(employees, eq(employees.id, leaveApplications.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .where(
        and(
          mine ? eq(leaveApplications.employeeId, user.employeeId ?? NONE) : this.access.employeeCondition(user, 'leave.read'),
          q.employeeId ? eq(leaveApplications.employeeId, q.employeeId) : undefined,
          q.status ? inArray(leaveApplications.status, q.status.split(',') as never) : undefined,
          q.leaveTypeId ? eq(leaveApplications.leaveTypeId, q.leaveTypeId) : undefined,
          q.companyId ? eq(employees.companyId, q.companyId) : undefined,
          q.departmentId ? eq(employees.departmentId, q.departmentId) : undefined,
          q.from ? gte(leaveApplications.endDate, q.from) : undefined,
          q.to ? lte(leaveApplications.startDate, q.to) : undefined,
        ),
      )
      .orderBy(desc(leaveApplications.startDate))
      .limit(500);
    return rows.map((r) => ({ ...r.a, attachmentKey: undefined, hasAttachment: !!r.a.attachmentKey, type: r.type, typeCode: r.typeCode, employeeNo: r.employeeNo, name: `${r.last}, ${r.first}`, department: r.department, company: r.company }));
  }

  async attachment(user: AuthUser, id: string, actor: Actor) {
    const [a] = await this.db.select().from(leaveApplications).where(eq(leaveApplications.id, id));
    if (!a || !a.attachmentKey) throw new NotFoundException('No attachment');
    const req = await this.workflow.forEntity('LEAVE', a.id);
    const approver = !!req && (await this.workflow.canAct(user, req));
    if (a.employeeId !== user.employeeId && !approver) await this.access.assertEmployee(user, 'leave.read', a.employeeId);
    await this.audit.log(actor, { action: 'leave.attachment.download', entity: 'leave_application', entityId: a.id, approvalRef: a.referenceNo });
    return { stream: this.storage.stream(a.attachmentKey), fileName: a.attachmentName ?? 'attachment', mimeType: a.attachmentName?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg' };
  }

  /** Who is on leave (approved or pending) in a date range, for team calendars. */
  async calendar(user: AuthUser, q: { from: string; to: string; departmentId?: string }) {
    if (!q.from || !q.to) throw new BadRequestException('from and to are required');
    return this.list(user, { from: q.from, to: q.to, departmentId: q.departmentId, status: 'PENDING,APPROVED' });
  }

  /** Leave utilization by type and department for a year. */
  async utilization(user: AuthUser, q: { year?: string; companyId?: string }) {
    const year = Number(q.year ?? today().slice(0, 4));
    const rows = await this.db
      .select({
        company: companies.code,
        department: departments.name,
        leaveType: leaveTypes.name,
        applications: sql<number>`count(*)::int`,
        employees: sql<number>`count(distinct ${leaveApplications.employeeId})::int`,
        days: sql<number>`sum(${leaveApplications.days})::float`,
      })
      .from(leaveApplications)
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveApplications.leaveTypeId))
      .innerJoin(employees, eq(employees.id, leaveApplications.employeeId))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .where(and(this.access.employeeCondition(user, 'leave.read'), eq(leaveApplications.status, 'APPROVED'), sql`extract(year from ${leaveApplications.startDate}) = ${year}`, q.companyId ? eq(employees.companyId, q.companyId) : undefined))
      .groupBy(companies.code, departments.name, leaveTypes.name)
      .orderBy(asc(companies.code), asc(departments.name), asc(leaveTypes.name));
    const byType = new Map<string, number>();
    rows.forEach((r) => byType.set(r.leaveType, round2((byType.get(r.leaveType) ?? 0) + r.days)));
    return { year, rows, byType: [...byType].map(([leaveType, days]) => ({ leaveType, days })) };
  }

  /** Unused convertible credits per employee, for monetization at year end or final pay. */
  async convertible(employeeId: string, year: number, tx: Tx = this.db) {
    return tx
      .select({ leaveTypeId: leaveTypes.id, code: leaveTypes.code, days: sql<number>`coalesce(sum(${leaveLedger.days}), 0)::float` })
      .from(leaveLedger)
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveLedger.leaveTypeId))
      .where(and(eq(leaveLedger.employeeId, employeeId), eq(leaveLedger.year, year), eq(leaveTypes.convertibleToCash, true), ne(leaveLedger.kind, 'CONVERSION')))
      .groupBy(leaveTypes.id, leaveTypes.code);
  }
}
