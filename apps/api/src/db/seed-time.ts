/**
 * Phase 4 sample data: schedule assignments, holidays, about five weeks of biometric logs,
 * leave applications and credits. Fictitious; used by the main seed only.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from './client';
import * as s from './tables';
import { at, dayKey, eachDate, leaveDays } from '../modules/time/attendance-calc';
import { AttendanceService } from '../modules/time/attendance.service';
import { LeaveService } from '../modules/time/leave.service';

interface Rng {
  rand: () => number;
  int: (a: number, b: number) => number;
  pick: <T>(a: readonly T[]) => T;
  officerId: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const hhmm = (mins: number) => `${String(Math.floor((((mins % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String((((mins % 60) + 60) % 60)).padStart(2, '0')}`;

/** Fixed-date national holidays plus Holy Week. Review against each year's proclamation. */
function holidaysFor(year: number): { date: string; name: string; kind: string }[] {
  const holyWeek: Record<number, [string, string]> = { 2025: ['04-17', '04-18'], 2026: ['04-02', '04-03'], 2027: ['03-25', '03-26'] };
  const lastMondayAug = (() => {
    const d = new Date(Date.UTC(year, 8, 0));
    while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() - 1);
    return iso(d).slice(5);
  })();
  const R = 'REGULAR';
  const S = 'SPECIAL_NON_WORKING';
  const list: [string, string, string][] = [
    ['01-01', "New Year's Day", R],
    ['04-09', 'Araw ng Kagitingan', R],
    ['05-01', 'Labor Day', R],
    ['06-12', 'Independence Day', R],
    [lastMondayAug, 'National Heroes Day', R],
    ['11-30', 'Bonifacio Day', R],
    ['12-25', 'Christmas Day', R],
    ['12-30', 'Rizal Day', R],
    ['08-21', 'Ninoy Aquino Day', S],
    ['11-01', "All Saints' Day", S],
    ['12-08', 'Feast of the Immaculate Conception', S],
    ['12-24', 'Christmas Eve', S],
    ['12-31', 'Last day of the year', S],
  ];
  if (holyWeek[year]) list.push([holyWeek[year][0], 'Maundy Thursday', R], [holyWeek[year][1], 'Good Friday', R], [holyWeek[year][1].replace(/\d\d$/, (d) => String(Number(d) + 1).padStart(2, '0')), 'Black Saturday', S]);
  return list.map(([md, name, kind]) => ({ date: `${year}-${md}`, name, kind }));
}

export async function seedTimeAndLeave(tx: Tx, r: Rng) {
  const { rand, int, pick } = r;
  const today = iso(new Date());
  const year = Number(today.slice(0, 4));

  // Holidays: last year, this year and next year.
  for (const y of [year - 1, year, year + 1]) await tx.insert(s.holidays).values(holidaysFor(y));

  // Schedules from the reference migration.
  const sch = Object.fromEntries((await tx.select().from(s.workSchedules)).map((x) => [x.code, x]));
  const active = await tx
    .select({ id: s.employees.id, dateHired: s.employees.dateHired, dept: s.departments.code, locType: s.locations.type, gender: s.employeePersonal.gender, supervisorId: s.employees.supervisorId, companyId: s.employees.companyId, departmentId: s.employees.departmentId })
    .from(s.employees)
    .innerJoin(s.departments, eq(s.departments.id, s.employees.departmentId))
    .innerJoin(s.employeePersonal, eq(s.employeePersonal.employeeId, s.employees.id))
    .leftJoin(s.locations, eq(s.locations.id, s.employees.locationId))
    .where(and(inArray(s.employees.status, ['ACTIVE', 'ON_LEAVE', 'SUSPENDED']), isNull(s.employees.archivedAt)));
  const scheduleOf = new Map<string, (typeof sch)[string]>();
  for (const e of active) {
    const code = e.dept === 'MIS' ? 'FLEX-8' : (e.dept === 'TRAILER' || e.dept === 'FABRICATION') && rand() < 0.35 ? 'PLANT-NIGHT' : e.locType && e.locType !== 'HEAD_OFFICE' ? 'BRANCH-MS' : 'OFFICE-MF';
    scheduleOf.set(e.id, sch[code]);
  }
  await tx.insert(s.scheduleAssignments).values(active.map((e) => ({ employeeId: e.id, scheduleId: scheduleOf.get(e.id)!.id, effectiveFrom: e.dateHired, assignedById: r.officerId })));

  // Leave: credits for last year and this year, carryover, then a few applications.
  const ids = active.map((e) => e.id);
  const leave = Object.create(LeaveService.prototype) as LeaveService;
  await leave.ensureCredits(tx, ids, year - 1, `${year - 1}-12-31`);
  await leave.rollover(tx, year - 1, ids);
  await leave.ensureCredits(tx, ids, year, today);
  const types = Object.fromEntries((await tx.select().from(s.leaveTypes)).map((t) => [t.code, t]));
  const hol = new Map((await tx.select().from(s.holidays)).map((h) => [h.date, h.kind]));
  const users = new Map((await tx.select({ id: s.users.id, employeeId: s.users.employeeId }).from(s.users)).filter((u) => u.employeeId).map((u) => [u.employeeId!, u.id]));
  const from = iso(new Date(Date.now() - 35 * 86_400_000));
  const window = eachDate(from, today);
  const onLeave = new Map<string, Set<string>>();
  let refN = 0;
  for (const e of active) {
    if (rand() > 0.28) continue;
    const t = pick([types.VL, types.VL, types.SL, types.SL, types.EL]);
    const future = rand() < 0.4;
    const start = future ? iso(new Date(Date.now() + int(3, 40) * 86_400_000)) : pick(window.slice(0, -2));
    const length = t.code === 'EL' ? 1 : int(1, 3);
    const dates = eachDate(start, iso(new Date(Date.parse(start) + (length - 1) * 86_400_000)));
    const sched = scheduleOf.get(e.id)!;
    const half = length === 1 && rand() < 0.2 ? pick(['AM', 'PM'] as const) : null;
    const days = leaveDays(dates, { id: sched.id, kind: sched.kind, days: sched.days, graceMinutes: 0, requiredHours: null, coreStart: null }, hol, false, half);
    if (days <= 0) continue;
    const status = future ? (rand() < 0.6 ? 'PENDING' : 'APPROVED') : rand() < 0.9 ? 'APPROVED' : 'REJECTED';
    const filer = users.get(e.id) ?? r.officerId;
    const ref = `LV-${start.slice(0, 4)}-${String(++refN).padStart(5, '0')}`;
    const [a] = await tx
      .insert(s.leaveApplications)
      .values({ referenceNo: ref, employeeId: e.id, leaveTypeId: t.id, startDate: dates[0], endDate: dates[dates.length - 1], halfDay: half, days: String(days), reason: t.code === 'SL' ? 'Fever and flu (sample)' : t.code === 'EL' ? 'Family emergency (sample)' : 'Personal matters (sample)', status, filedById: filer, decidedAt: status === 'PENDING' ? null : new Date() })
      .returning();
    if (status === 'APPROVED') {
      await tx.insert(s.leaveLedger).values({ employeeId: e.id, leaveTypeId: t.id, year: Number(dates[0].slice(0, 4)), kind: 'USE', days: String(-days), refKey: `use:${a.id}`, remarks: ref });
      if (!half) onLeave.set(e.id, new Set(dates));
    }
    if (status === 'PENDING') {
      await tx.insert(s.approvalRequests).values({
        referenceNo: `${ref}-A`, transactionType: 'LEAVE', entityId: a.id, title: `${t.name}, ${days} day${days === 1 ? '' : 's'} from ${dates[0]}`, companyId: e.companyId, departmentId: e.departmentId, employeeId: e.id, amount: String(days), requestedById: filer, currentStep: 0,
        steps: [{ name: 'Immediate supervisor', approver: { type: 'SUPERVISOR' } }],
        summary: { referenceNo: ref, leaveType: t.name, days, link: '/leave' },
      });
    }
  }

  // Biometric logs for the last five weeks.
  const logs: (typeof s.attendanceLogs.$inferInsert)[] = [];
  for (const e of active) {
    const sc = scheduleOf.get(e.id)!;
    const style = rand(); // some people are habitually late
    for (const d of window) {
      if (d < e.dateHired) continue;
      const day = sc.days[dayKey(d)];
      const h = hol.get(d);
      if (!day || (h && h !== 'SPECIAL_WORKING') || onLeave.get(e.id)?.has(d)) continue;
      if (d === today && Number(new Date().toISOString().slice(11, 13)) + 8 < 18) continue; // today still in progress
      const roll = rand();
      if (roll < 0.03) continue; // absent
      const [ih, im] = day.in.split(':').map(Number);
      const [oh, om] = day.out.split(':').map(Number);
      const late = rand() < (style < 0.2 ? 0.35 : 0.08);
      const inMin = sc.kind === 'FLEXIBLE' ? int(7 * 60 + 30, 10 * 60 + (late ? 30 : 0)) : ih * 60 + im + (late ? int(11, 45) : -int(0, 20));
      const outBase = sc.kind === 'FLEXIBLE' ? inMin + 9 * 60 : oh * 60 + om;
      const outMin = outBase + (rand() < 0.05 ? -int(20, 90) : int(0, rand() < 0.15 ? 150 : 25));
      const nextDay = sc.kind !== 'FLEXIBLE' && day.out <= day.in;
      logs.push({ employeeId: e.id, at: at(d, hhmm(inMin)), kind: 'IN', source: 'BIOMETRIC', deviceId: 'BIO-SAMPLE' });
      if (roll < 0.06) continue; // forgot to clock out
      logs.push({ employeeId: e.id, at: at(d, hhmm(outMin), nextDay || outMin >= 1440 ? 1 : 0), kind: 'OUT', source: 'BIOMETRIC', deviceId: 'BIO-SAMPLE' });
    }
  }
  for (let k = 0; k < logs.length; k += 2000) await tx.insert(s.attendanceLogs).values(logs.slice(k, k + 2000)).onConflictDoNothing();

  // A few overtime requests, approved, so the summary shows overtime.
  const ot = active.filter(() => rand() < 0.08);
  for (const e of ot) {
    const d = pick(window.slice(0, -3));
    if (!scheduleOf.get(e.id)!.days[dayKey(d)]) continue;
    await tx.insert(s.attendanceRequests).values({ employeeId: e.id, kind: 'OVERTIME', date: d, hours: String(int(1, 3)), reason: 'Month-end inventory count (sample)', status: 'APPROVED', requestedById: users.get(e.id) ?? r.officerId, decidedAt: new Date() });
  }

  // Compute daily records with the same rules the API uses.
  const att = Object.create(AttendanceService.prototype) as AttendanceService;
  for (let k = 0; k < ids.length; k += 100) await att.recomputeInTx(tx, ids.slice(k, k + 100), from, today, null);
  const [{ n }] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from attendance_days`)).rows;
  console.log(`Seeded ${logs.length} attendance logs, ${n} attendance days and ${refN} leave applications.`);
}
