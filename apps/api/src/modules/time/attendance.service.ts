import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import {
  attendanceDays,
  attendanceImports,
  attendanceLogs,
  attendanceRequests,
  companies,
  departments,
  employeePersonal,
  employees,
  holidays,
  leaveApplications,
  scheduleAssignments,
  workSchedules,
  type DayKey,
  type ScheduleDay,
} from '../../db/tables';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { RulesService } from '../../common/rules.service';
import type { PermissionCode } from '../../common/permissions';
import { hasPermission, type AuthUser } from '../../common/types';
import { daysFromToday, today } from '../../common/util';
import { NotificationsService } from '../workflow/notifications.service';
import { SchedulerService } from '../workflow/scheduler.service';
import { WorkflowService, type Actor } from '../workflow/workflow.service';
import { at, computeDay, eachDate, localDate, type ScheduleRule } from './attendance-calc';

const REQUEST_WORKFLOW: Record<string, string> = { CORRECTION: 'ATTENDANCE_CORRECTION', OVERTIME: 'OVERTIME', OFFICIAL_BUSINESS: 'OFFICIAL_BUSINESS', FIELD: 'OFFICIAL_BUSINESS' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

@Injectable()
export class AttendanceService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly workflow: WorkflowService,
    private readonly notifications: NotificationsService,
    private readonly scheduler: SchedulerService,
    private readonly rules: RulesService,
  ) {}

  onModuleInit() {
    for (const type of ['ATTENDANCE_CORRECTION', 'OVERTIME', 'OFFICIAL_BUSINESS']) {
      this.workflow.register(type, {
        onApproved: async (tx, req, actor) => {
          const [r] = await tx.update(attendanceRequests).set({ status: 'APPROVED', decidedAt: new Date() }).where(eq(attendanceRequests.id, req.entityId)).returning();
          if (r.kind === 'CORRECTION') {
            const add = [r.timeIn ? { kind: 'IN', t: r.timeIn } : null, r.timeOut ? { kind: 'OUT', t: r.timeOut } : null].filter(Boolean) as { kind: string; t: string }[];
            for (const l of add) {
              const outNextDay = l.kind === 'OUT' && r.timeIn && l.t <= r.timeIn;
              await tx.insert(attendanceLogs).values({ employeeId: r.employeeId, at: at(r.date, l.t, outNextDay ? 1 : 0), kind: l.kind, source: 'CORRECTION' }).onConflictDoNothing();
            }
          }
          await this.recomputeInTx(tx, [r.employeeId], r.date, r.date, actor, true);
        },
        onRejected: async (tx, req) => void (await tx.update(attendanceRequests).set({ status: 'REJECTED', decidedAt: new Date() }).where(eq(attendanceRequests.id, req.entityId))),
        onCancelled: async (tx, req) => void (await tx.update(attendanceRequests).set({ status: 'CANCELLED', decidedAt: new Date() }).where(eq(attendanceRequests.id, req.entityId))),
      });
    }
    this.scheduler.add('attendance-daily', 180, () => this.dailyJob());
  }

  // ───────── schedules and holidays ─────────
  listSchedules() {
    return this.db.select().from(workSchedules).orderBy(asc(workSchedules.name));
  }

  private checkDays(days: Record<DayKey, ScheduleDay | null>) {
    for (const k of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as DayKey[]) {
      const d = days[k];
      if (d === undefined) throw new BadRequestException(`Missing ${k}`);
      if (d && (!HHMM.test(d.in) || !HHMM.test(d.out) || d.in === d.out || d.breakMinutes < 0 || d.breakMinutes > 240)) throw new BadRequestException(`Invalid hours on ${k}`);
    }
  }

  async saveSchedule(id: string | null, dto: typeof workSchedules.$inferInsert, actor: Actor) {
    this.checkDays(dto.days);
    if (dto.kind === 'FLEXIBLE' && (!dto.requiredHours || !dto.coreStart)) throw new BadRequestException('Flexible schedules need required hours and a core start time');
    const [row] = id ? await this.db.update(workSchedules).set(dto).where(eq(workSchedules.id, id)).returning() : await this.db.insert(workSchedules).values(dto).returning();
    if (!row) throw new NotFoundException('Schedule not found');
    await this.audit.log(actor, { action: id ? 'schedule.update' : 'schedule.create', entity: 'work_schedule', entityId: row.id, after: row });
    return row;
  }

  async assignSchedule(dto: { employeeIds: string[]; scheduleId: string; effectiveFrom: string }, actor: Actor) {
    if (!dto.employeeIds.length) throw new BadRequestException('Choose employees');
    return this.db.transaction(async (tx) => {
      const allowed = await tx.select({ id: employees.id }).from(employees).where(and(inArray(employees.id, dto.employeeIds), this.access.employeeCondition(actor.user, 'attendance.manage')));
      if (allowed.length !== new Set(dto.employeeIds).size) throw new ForbiddenException('Some employees are outside your access scope');
      for (const e of dto.employeeIds) {
        // Close the current assignment the day before.
        await tx
          .update(scheduleAssignments)
          .set({ effectiveTo: new Date(Date.parse(`${dto.effectiveFrom}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) })
          .where(and(eq(scheduleAssignments.employeeId, e), isNull(scheduleAssignments.effectiveTo), lte(scheduleAssignments.effectiveFrom, dto.effectiveFrom)));
        await tx.insert(scheduleAssignments).values({ employeeId: e, scheduleId: dto.scheduleId, effectiveFrom: dto.effectiveFrom, assignedById: actor.user.id });
      }
      await this.audit.log(actor, { action: 'schedule.assign', entity: 'work_schedule', entityId: dto.scheduleId, after: { employees: dto.employeeIds.length, effectiveFrom: dto.effectiveFrom } }, tx);
      return { assigned: dto.employeeIds.length };
    });
  }

  listHolidays(year: number) {
    return this.db.select().from(holidays).where(and(gte(holidays.date, `${year}-01-01`), lte(holidays.date, `${year}-12-31`))).orderBy(asc(holidays.date));
  }

  async saveHoliday(id: string | null, dto: { date: string; name: string; kind: string; companyId?: string | null; locationId?: string | null }, actor: Actor) {
    if (!['REGULAR', 'SPECIAL_NON_WORKING', 'SPECIAL_WORKING', 'LOCAL'].includes(dto.kind)) throw new BadRequestException('Unknown holiday type');
    const [row] = id ? await this.db.update(holidays).set(dto).where(eq(holidays.id, id)).returning() : await this.db.insert(holidays).values(dto).returning();
    await this.audit.log(actor, { action: id ? 'holiday.update' : 'holiday.create', entity: 'holiday', entityId: row.id, after: row });
    return row;
  }

  async deleteHoliday(id: string, actor: Actor) {
    const [row] = await this.db.delete(holidays).where(eq(holidays.id, id)).returning();
    if (!row) throw new NotFoundException('Holiday not found');
    await this.audit.log(actor, { action: 'holiday.delete', entity: 'holiday', entityId: id, before: row });
    return { ok: true };
  }

  // ───────── computation ─────────
  private async rulesFor(tx: Tx, employeeIds: string[], from: string, to: string) {
    const assigns = await tx
      .select({ a: scheduleAssignments, s: workSchedules })
      .from(scheduleAssignments)
      .innerJoin(workSchedules, eq(workSchedules.id, scheduleAssignments.scheduleId))
      .where(and(inArray(scheduleAssignments.employeeId, employeeIds), lte(scheduleAssignments.effectiveFrom, to), or(isNull(scheduleAssignments.effectiveTo), gte(scheduleAssignments.effectiveTo, from))));
    const hols = await tx.select().from(holidays).where(and(gte(holidays.date, from), lte(holidays.date, to)));
    const emps = await tx.select({ id: employees.id, companyId: employees.companyId, locationId: employees.locationId, dateHired: employees.dateHired, separationDate: employees.separationDate }).from(employees).where(inArray(employees.id, employeeIds));
    return {
      schedule: (employeeId: string, date: string): ScheduleRule | null => {
        const a = assigns.filter((x) => x.a.employeeId === employeeId && x.a.effectiveFrom <= date && (!x.a.effectiveTo || x.a.effectiveTo >= date)).sort((p, q) => (p.a.effectiveFrom < q.a.effectiveFrom ? 1 : -1))[0];
        return a ? { id: a.s.id, kind: a.s.kind, days: a.s.days, graceMinutes: a.s.graceMinutes, requiredHours: a.s.requiredHours ? Number(a.s.requiredHours) : null, coreStart: a.s.coreStart } : null;
      },
      holiday: (employeeId: string, date: string) => {
        const e = emps.find((x) => x.id === employeeId);
        const h = hols.filter((x) => x.date === date && (!x.companyId || x.companyId === e?.companyId) && (!x.locationId || x.locationId === e?.locationId));
        return h.find((x) => x.kind === 'REGULAR')?.kind ?? h[0]?.kind ?? null;
      },
      employed: (employeeId: string, date: string) => {
        const e = emps.find((x) => x.id === employeeId);
        return !!e && e.dateHired <= date && (!e.separationDate || e.separationDate >= date);
      },
      holidayMap: (employeeId: string) => {
        const e = emps.find((x) => x.id === employeeId);
        return new Map(hols.filter((x) => (!x.companyId || x.companyId === e?.companyId) && (!x.locationId || x.locationId === e?.locationId)).map((h) => [h.date, h.kind]));
      },
    };
  }

  /** Recomputes daily records. Validated days are left alone unless `force` (approved corrections never touch validated periods). */
  async recomputeInTx(tx: Tx, employeeIds: string[], from: string, to: string, actor: Actor | null, fromApproval = false) {
    if (!employeeIds.length) return 0;
    const dates = eachDate(from, to);
    if (dates.length > 93) throw new BadRequestException('Recompute at most 3 months at a time');
    const rules = await this.rulesFor(tx, employeeIds, from, to);
    const logs = await tx.select().from(attendanceLogs).where(and(inArray(attendanceLogs.employeeId, employeeIds), gte(attendanceLogs.at, at(from, '00:00', -1)), lte(attendanceLogs.at, at(to, '23:59', 1))));
    const reqs = await tx.select().from(attendanceRequests).where(and(inArray(attendanceRequests.employeeId, employeeIds), eq(attendanceRequests.status, 'APPROVED'), gte(attendanceRequests.date, from), lte(attendanceRequests.date, to)));
    const leaves = await tx.select().from(leaveApplications).where(and(inArray(leaveApplications.employeeId, employeeIds), eq(leaveApplications.status, 'APPROVED'), lte(leaveApplications.startDate, to), gte(leaveApplications.endDate, from)));
    const locked = await tx.select({ employeeId: attendanceDays.employeeId, date: attendanceDays.date }).from(attendanceDays).where(and(inArray(attendanceDays.employeeId, employeeIds), gte(attendanceDays.date, from), lte(attendanceDays.date, to), isNotNull(attendanceDays.validatedAt)));
    const lockedSet = new Set(locked.map((l) => `${l.employeeId}|${l.date}`));
    if (fromApproval && locked.length) throw new ConflictException('This date is in a validated payroll period. Ask timekeeping to reopen it first.');
    let n = 0;
    for (const e of employeeIds) {
      for (const d of dates) {
        if (lockedSet.has(`${e}|${d}`) || !rules.employed(e, d)) continue;
        const lv = leaves.find((l) => l.employeeId === e && l.startDate <= d && l.endDate >= d);
        const schedule = rules.schedule(e, d);
        const r = computeDay({
          date: d,
          schedule,
          holidayKind: rules.holiday(e, d),
          logs: logs.filter((l) => l.employeeId === e),
          leave: lv ? { applicationId: lv.id, days: lv.halfDay ? 0.5 : 1, halfDay: lv.halfDay } : null,
          officialBusiness: reqs.some((q) => q.employeeId === e && q.date === d && (q.kind === 'OFFICIAL_BUSINESS' || q.kind === 'FIELD')),
          approvedOvertimeMinutes: Math.round(reqs.filter((q) => q.employeeId === e && q.date === d && q.kind === 'OVERTIME').reduce((s, q) => s + Number(q.hours ?? 0), 0) * 60),
        });
        if (r.status === 'ABSENT' && d > today()) continue; // future days are not absences
        const values = { ...r, leaveDays: String(r.leaveDays), computedAt: new Date() };
        await tx.insert(attendanceDays).values({ employeeId: e, date: d, ...values }).onConflictDoUpdate({ target: [attendanceDays.employeeId, attendanceDays.date], set: values });
        n++;
      }
    }
    if (actor && !fromApproval) await this.audit.log(actor, { action: 'attendance.recompute', entity: 'attendance', remarks: `${employeeIds.length} employees, ${from} to ${to}` }, tx);
    return n;
  }

  async recompute(dto: { from: string; to: string; companyId?: string; employeeIds?: string[] }, actor: Actor) {
    const ids = dto.employeeIds?.length
      ? (await this.db.select({ id: employees.id }).from(employees).where(and(inArray(employees.id, dto.employeeIds), this.access.employeeCondition(actor.user, 'attendance.manage')))).map((r) => r.id)
      : (await this.db.select({ id: employees.id }).from(employees).where(and(this.access.employeeCondition(actor.user, 'attendance.manage'), dto.companyId ? eq(employees.companyId, dto.companyId) : undefined, inArray(employees.status, await this.rules.activeStatuses())))).map((r) => r.id);
    return this.db.transaction(async (tx) => ({ days: await this.recomputeInTx(tx, ids, dto.from, dto.to, actor) }));
  }

  // ───────── logs and import ─────────
  /** Bulk punches from devices or the integration service. Rows: employeeNo, ISO time or "YYYY-MM-DD HH:mm" local, IN/OUT. */
  async ingest(rows: { employeeNo: string; at: string; kind: string; deviceId?: string }[], source: 'IMPORT' | 'API' | 'BIOMETRIC', fileName: string, actor: Actor) {
    const errors: { line: number; message: string }[] = [];
    const nos = [...new Set(rows.map((r) => r.employeeNo.trim()))];
    const emps = nos.length ? await this.db.select({ id: employees.id, no: employees.employeeNo }).from(employees).where(and(inArray(employees.employeeNo, nos), this.access.employeeCondition(actor.user, 'attendance.manage'))) : [];
    const byNo = new Map(emps.map((e) => [e.no, e.id]));
    const valid: { employeeId: string; at: Date; kind: string; source: string; deviceId: string | null }[] = [];
    rows.forEach((r, i) => {
      const id = byNo.get(r.employeeNo.trim());
      const kind = r.kind.trim().toUpperCase().replace(/^(C\/IN|CHECK-?IN|0)$/, 'IN').replace(/^(C\/OUT|CHECK-?OUT|1)$/, 'OUT');
      const raw = r.at.trim();
      const when = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(raw) ? at(raw.slice(0, 10), raw.slice(11, 16)) : new Date(raw);
      if (!id) errors.push({ line: i + 1, message: `Unknown or out-of-scope employee ${r.employeeNo}` });
      else if (Number.isNaN(when.getTime())) errors.push({ line: i + 1, message: `Bad time ${r.at}` });
      else if (!['IN', 'OUT'].includes(kind)) errors.push({ line: i + 1, message: `Type must be IN or OUT` });
      else if (when.getTime() > Date.now() + 5 * 60_000) errors.push({ line: i + 1, message: 'Time is in the future' });
      else valid.push({ employeeId: id, at: when, kind, source, deviceId: r.deviceId ?? null });
    });
    return this.db.transaction(async (tx) => {
      const [batch] = await tx.insert(attendanceImports).values({ fileName, rows: rows.length, imported: 0, duplicates: 0, errors, importedById: actor.user.id }).returning();
      let imported = 0;
      for (let k = 0; k < valid.length; k += 500) {
        const res = await tx.insert(attendanceLogs).values(valid.slice(k, k + 500).map((v) => ({ ...v, batchId: batch.id }))).onConflictDoNothing().returning({ id: attendanceLogs.id });
        imported += res.length;
      }
      await tx.update(attendanceImports).set({ imported, duplicates: valid.length - imported }).where(eq(attendanceImports.id, batch.id));
      // Recompute the affected employee-days.
      const byEmp = new Map<string, string[]>();
      valid.forEach((v) => byEmp.set(v.employeeId, [...(byEmp.get(v.employeeId) ?? []), localDate(v.at)]));
      for (const [e, ds] of byEmp) {
        ds.sort();
        const from = new Date(Date.parse(`${ds[0]}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
        await this.recomputeInTx(tx, [e], from, ds[ds.length - 1] > today() ? today() : ds[ds.length - 1], null);
      }
      await this.audit.log(actor, { action: 'attendance.import', entity: 'attendance_import', entityId: batch.id, after: { fileName, rows: rows.length, imported, errors: errors.length } }, tx);
      return { batchId: batch.id, rows: rows.length, imported, duplicates: valid.length - imported, errors };
    });
  }

  parseCsv(text: string) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) throw new BadRequestException('The file is empty');
    const first = lines[0].toLowerCase();
    const body = /employee|emp_no|id/.test(first) ? lines.slice(1) : lines;
    if (body.length > 50_000) throw new BadRequestException('Import at most 50,000 rows at a time');
    return body.map((l) => {
      const [employeeNo = '', when = '', kind = '', deviceId] = l.split(/[,\t;]/).map((x) => x.trim().replace(/^"|"$/g, ''));
      return { employeeNo, at: when, kind, deviceId };
    });
  }

  // ───────── queries ─────────
  async days(user: AuthUser, q: Record<string, string | undefined>) {
    const from = q.from ?? q.date ?? today();
    const to = q.to ?? q.date ?? from;
    const scope = q.employeeId && q.employeeId === user.employeeId ? eq(employees.id, user.employeeId) : this.access.employeeCondition(user, 'attendance.read');
    return this.db
      .select({ d: attendanceDays, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName, department: departments.name, company: companies.code, schedule: workSchedules.name })
      .from(attendanceDays)
      .innerJoin(employees, eq(employees.id, attendanceDays.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .leftJoin(workSchedules, eq(workSchedules.id, attendanceDays.scheduleId))
      .where(
        and(
          scope,
          gte(attendanceDays.date, from),
          lte(attendanceDays.date, to),
          q.employeeId ? eq(attendanceDays.employeeId, q.employeeId) : undefined,
          q.companyId ? eq(employees.companyId, q.companyId) : undefined,
          q.departmentId ? eq(employees.departmentId, q.departmentId) : undefined,
          q.status ? inArray(attendanceDays.status, q.status.split(',')) : undefined,
          q.exceptions === 'true' ? sql`(${attendanceDays.status} in ('ABSENT','INCOMPLETE') or ${attendanceDays.lateMinutes} > 0 or ${attendanceDays.undertimeMinutes} > 0)` : undefined,
        ),
      )
      .orderBy(desc(attendanceDays.date), asc(employeePersonal.lastName))
      .limit(2000)
      .then((rows) => rows.map((r) => ({ ...r.d, employeeNo: r.employeeNo, name: `${r.last}, ${r.first}`, department: r.department, company: r.company, schedule: r.schedule })));
  }

  /** Per-employee totals for a period (attendance summary, absenteeism, payroll input). */
  async summary(user: AuthUser, q: { from: string; to: string; companyId?: string; departmentId?: string }, perm: PermissionCode = 'attendance.read') {
    if (!q.from || !q.to) throw new BadRequestException('from and to are required');
    return this.db
      .select({
        employeeId: employees.id,
        employeeNo: employees.employeeNo,
        name: sql<string>`${employeePersonal.lastName} || ', ' || ${employeePersonal.firstName}`,
        department: departments.name,
        company: companies.code,
        scheduledDays: sql<number>`count(*) filter (where not ${attendanceDays.restDay} and ${attendanceDays.status} <> 'HOLIDAY')::int`,
        present: sql<number>`count(*) filter (where ${attendanceDays.status} in ('PRESENT','OFFICIAL_BUSINESS'))::int`,
        absent: sql<number>`count(*) filter (where ${attendanceDays.status} = 'ABSENT')::int`,
        incomplete: sql<number>`count(*) filter (where ${attendanceDays.status} = 'INCOMPLETE')::int`,
        leaveDays: sql<number>`coalesce(sum(${attendanceDays.leaveDays}), 0)::float`,
        lateMinutes: sql<number>`coalesce(sum(${attendanceDays.lateMinutes}), 0)::int`,
        lateCount: sql<number>`count(*) filter (where ${attendanceDays.lateMinutes} > 0)::int`,
        undertimeMinutes: sql<number>`coalesce(sum(${attendanceDays.undertimeMinutes}), 0)::int`,
        overtimeMinutes: sql<number>`coalesce(sum(${attendanceDays.overtimeMinutes}), 0)::int`,
        nightDiffMinutes: sql<number>`coalesce(sum(${attendanceDays.nightDiffMinutes}), 0)::int`,
        workedMinutes: sql<number>`coalesce(sum(${attendanceDays.workedMinutes}), 0)::int`,
        validated: sql<boolean>`bool_and(${attendanceDays.validatedAt} is not null)`,
      })
      .from(attendanceDays)
      .innerJoin(employees, eq(employees.id, attendanceDays.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(companies, eq(companies.id, employees.companyId))
      .where(and(this.access.employeeCondition(user, perm), gte(attendanceDays.date, q.from), lte(attendanceDays.date, q.to), q.companyId ? eq(employees.companyId, q.companyId) : undefined, q.departmentId ? eq(employees.departmentId, q.departmentId) : undefined))
      .groupBy(employees.id, employeePersonal.lastName, employeePersonal.firstName, departments.name, companies.code)
      .orderBy(asc(employeePersonal.lastName));
  }

  /** Locks a period so payroll uses stable numbers; corrections then need the period reopened. */
  async validate(dto: { companyId: string; from: string; to: string; reopen?: boolean }, actor: Actor) {
    this.access.assertOrg(actor.user, 'attendance.manage', dto.companyId);
    const res = await this.db
      .update(attendanceDays)
      .set({ validatedAt: dto.reopen ? null : new Date() })
      .where(and(gte(attendanceDays.date, dto.from), lte(attendanceDays.date, dto.to), sql`${attendanceDays.employeeId} in (select id from employees where company_id = ${dto.companyId})`))
      .returning({ id: attendanceDays.id });
    await this.audit.log(actor, { action: dto.reopen ? 'attendance.reopen' : 'attendance.validate', entity: 'attendance', companyId: dto.companyId, remarks: `${dto.from} to ${dto.to}: ${res.length} days` });
    return { days: res.length };
  }

  // ───────── requests ─────────
  async createRequest(user: AuthUser, dto: { employeeId?: string; kind: string; date: string; timeIn?: string; timeOut?: string; hours?: number; reason: string }, actor: Actor) {
    const employeeId = dto.employeeId ?? user.employeeId;
    if (!employeeId) throw new BadRequestException('Your account is not linked to an employee record');
    if (employeeId !== user.employeeId) {
      if (!hasPermission(user, 'attendance.manage') || !(await this.access.canAccessEmployee(user, 'attendance.manage', employeeId))) throw new ForbiddenException('You can file requests only for yourself');
    }
    if (!REQUEST_WORKFLOW[dto.kind]) throw new BadRequestException('Unknown request type');
    if (dto.date > daysFromToday(dto.kind === 'OVERTIME' || dto.kind === 'OFFICIAL_BUSINESS' || dto.kind === 'FIELD' ? 60 : 0)) throw new BadRequestException('Corrections are for past dates');
    if (dto.date < daysFromToday(-60)) throw new BadRequestException('Requests older than 60 days need HR');
    for (const t of [dto.timeIn, dto.timeOut]) if (t && !HHMM.test(t)) throw new BadRequestException('Times must be HH:mm');
    if (dto.kind === 'CORRECTION' && !dto.timeIn && !dto.timeOut) throw new BadRequestException('Enter the missing time in or time out');
    if (dto.kind === 'OVERTIME' && !(dto.hours && dto.hours > 0 && dto.hours <= 16)) throw new BadRequestException('Overtime hours must be between 0 and 16');
    const [locked] = await this.db.select({ id: attendanceDays.id }).from(attendanceDays).where(and(eq(attendanceDays.employeeId, employeeId), eq(attendanceDays.date, dto.date), isNotNull(attendanceDays.validatedAt)));
    if (locked) throw new ConflictException('This date is in a validated payroll period');
    const [e] = await this.db.select({ companyId: employees.companyId, departmentId: employees.departmentId, first: employeePersonal.firstName, last: employeePersonal.lastName }).from(employees).innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id)).where(eq(employees.id, employeeId));
    return this.db.transaction(async (tx) => {
      const [r] = await tx.insert(attendanceRequests).values({ employeeId, kind: dto.kind, date: dto.date, timeIn: dto.timeIn ?? null, timeOut: dto.timeOut ?? null, hours: dto.hours != null ? String(dto.hours) : null, reason: dto.reason, requestedById: user.id }).returning();
      const label = { CORRECTION: 'Attendance correction', OVERTIME: `Overtime ${dto.hours} h`, OFFICIAL_BUSINESS: 'Official business', FIELD: 'Field work' }[dto.kind];
      await this.workflow.submit(tx, { transactionType: REQUEST_WORKFLOW[dto.kind], entityId: r.id, title: `${label}: ${e.last}, ${e.first} on ${dto.date}`, summary: { reason: dto.reason, timeIn: dto.timeIn, timeOut: dto.timeOut, hours: dto.hours }, companyId: e.companyId, departmentId: e.departmentId, employeeId, amount: dto.hours ?? null, link: '/attendance' }, actor);
      return r;
    });
  }

  async listRequests(user: AuthUser, q: { mine?: string; status?: string }) {
    const mine = q.mine === 'true' || !hasPermission(user, 'attendance.read');
    return this.db
      .select({ r: attendanceRequests, employeeNo: employees.employeeNo, first: employeePersonal.firstName, last: employeePersonal.lastName })
      .from(attendanceRequests)
      .innerJoin(employees, eq(employees.id, attendanceRequests.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .where(and(mine ? eq(attendanceRequests.employeeId, user.employeeId ?? '00000000-0000-0000-0000-000000000000') : this.access.employeeCondition(user, 'attendance.read'), q.status ? inArray(attendanceRequests.status, q.status.split(',') as never) : undefined))
      .orderBy(desc(attendanceRequests.createdAt))
      .limit(300)
      .then((rows) => rows.map((x) => ({ ...x.r, employeeNo: x.employeeNo, name: `${x.last}, ${x.first}` })));
  }

  // ───────── jobs ─────────
  /** Computes yesterday for everyone and tells employees about missing punches. */
  async dailyJob() {
    const y = daysFromToday(-1);
    const active = await this.rules.activeStatuses();
    const ids = (await this.db.select({ id: employees.id }).from(employees).where(and(inArray(employees.status, active), isNull(employees.archivedAt)))).map((r) => r.id);
    for (let k = 0; k < ids.length; k += 200) await this.db.transaction((tx) => this.recomputeInTx(tx, ids.slice(k, k + 200), y, y, null));
    const issues = await this.db
      .select({ employeeId: attendanceDays.employeeId, status: attendanceDays.status, userId: sql<string>`(select id from users u where u.employee_id = ${attendanceDays.employeeId} and u.is_active)` })
      .from(attendanceDays)
      .where(and(eq(attendanceDays.date, y), inArray(attendanceDays.status, ['INCOMPLETE', 'ABSENT'])));
    for (const i of issues) if (i.userId) await this.notifications.notify([i.userId], { type: 'attendance.discrepancy', title: `${i.status === 'ABSENT' ? 'No attendance' : 'Missing time in or out'} on ${y}`, body: 'If this is wrong, file an attendance correction or leave.', link: '/me?tab=attendance', dedupeKey: `att:${y}` });
    return issues.length;
  }
}

