/**
 * Pure attendance rules (no database), shared by the service and the sample-data seed.
 * All schedule times are Philippine local time (UTC+8, no daylight saving).
 */
import type { DayKey, ScheduleDay } from '../../db/schema-time';

const OFFSET_MS = 8 * 3_600_000;
const MIN = 60_000;
export const DAY_KEYS: DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Local calendar date (YYYY-MM-DD) of an instant. */
export function localDate(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** Local HH:mm of an instant. */
export function localTime(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(11, 16);
}

/** Instant for a local date and HH:mm, optionally on a following day. */
export function at(date: string, hhmm: string, plusDays = 0): Date {
  return new Date(Date.parse(`${date}T${hhmm}:00Z`) - OFFSET_MS + plusDays * 86_400_000);
}

export function dayKey(date: string): DayKey {
  return DAY_KEYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export interface ScheduleRule {
  id: string;
  kind: string;
  days: Record<DayKey, ScheduleDay | null>;
  graceMinutes: number;
  requiredHours: number | null;
  coreStart: string | null;
}

export interface DayInput {
  date: string;
  schedule: ScheduleRule | null;
  holidayKind: string | null; // REGULAR, SPECIAL_NON_WORKING, SPECIAL_WORKING, LOCAL
  logs: { at: Date; kind: string }[];
  leave: { applicationId: string; days: number; halfDay: string | null } | null;
  officialBusiness: boolean;
  approvedOvertimeMinutes: number;
}

export interface DayResult {
  scheduleId: string | null;
  scheduledIn: Date | null;
  scheduledOut: Date | null;
  timeIn: Date | null;
  timeOut: Date | null;
  status: 'PRESENT' | 'ABSENT' | 'INCOMPLETE' | 'LEAVE' | 'REST_DAY' | 'HOLIDAY' | 'OFFICIAL_BUSINESS';
  holidayKind: string | null;
  restDay: boolean;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  overtimeMinutes: number;
  nightDiffMinutes: number;
  leaveApplicationId: string | null;
  leaveDays: number;
}

const NON_WORKING = new Set(['REGULAR', 'SPECIAL_NON_WORKING', 'LOCAL']);
const mins = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / MIN));

/** Minutes of [a, b] that fall between 22:00 and 06:00 local. */
export function nightMinutes(a: Date, b: Date): number {
  if (b <= a) return 0;
  let total = 0;
  for (let d = localDate(new Date(a.getTime() - 86_400_000)); d <= localDate(b); d = localDate(new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000))) {
    const s = at(d, '22:00');
    const e = at(d, '06:00', 1);
    const lo = Math.max(a.getTime(), s.getTime());
    const hi = Math.min(b.getTime(), e.getTime());
    if (hi > lo) total += Math.round((hi - lo) / MIN);
  }
  return total;
}

export function computeDay(i: DayInput): DayResult {
  const day = i.schedule ? i.schedule.days[dayKey(i.date)] : null;
  const holiday = i.holidayKind;
  const r: DayResult = {
    scheduleId: i.schedule?.id ?? null,
    scheduledIn: null,
    scheduledOut: null,
    timeIn: null,
    timeOut: null,
    status: 'ABSENT',
    holidayKind: holiday,
    restDay: !day,
    workedMinutes: 0,
    lateMinutes: 0,
    undertimeMinutes: 0,
    overtimeMinutes: 0,
    nightDiffMinutes: 0,
    leaveApplicationId: i.leave?.applicationId ?? null,
    leaveDays: i.leave?.days ?? 0,
  };

  let windowStart: Date;
  let windowEnd: Date;
  if (day) {
    r.scheduledIn = at(i.date, day.in);
    r.scheduledOut = at(i.date, day.out, day.out <= day.in ? 1 : 0);
    windowStart = new Date(r.scheduledIn.getTime() - 4 * 3_600_000);
    windowEnd = new Date(r.scheduledOut.getTime() + 8 * 3_600_000);
  } else {
    windowStart = at(i.date, '00:00');
    windowEnd = at(i.date, '06:00', 1);
  }
  const inWin = i.logs.filter((l) => l.at >= windowStart && l.at <= windowEnd).sort((a, b) => a.at.getTime() - b.at.getTime());
  const firstIn = inWin.find((l) => l.kind === 'IN')?.at ?? null;
  const outs = inWin.filter((l) => l.kind === 'OUT' && (!firstIn || l.at > firstIn));
  const lastOut = outs.length ? outs[outs.length - 1].at : null;
  r.timeIn = firstIn;
  r.timeOut = lastOut;

  const scheduledMinutes = day && r.scheduledIn && r.scheduledOut ? mins(r.scheduledIn, r.scheduledOut) - day.breakMinutes : 0;

  // Full-day leave, official business and holidays take precedence when nothing was punched.
  if (i.leave && i.leave.days >= 1) {
    r.status = 'LEAVE';
    return r;
  }
  if (i.officialBusiness && day) {
    r.status = 'OFFICIAL_BUSINESS';
    r.workedMinutes = scheduledMinutes;
    return r;
  }
  if (!firstIn && !lastOut) {
    r.status = holiday && NON_WORKING.has(holiday) ? 'HOLIDAY' : !day ? 'REST_DAY' : 'ABSENT';
    return r;
  }
  if (!firstIn || !lastOut) {
    r.status = 'INCOMPLETE';
    return r;
  }

  r.status = 'PRESENT';
  const span = mins(firstIn, lastOut);
  if (!day) {
    // Rest day or unscheduled work: everything is premium time, paid only when approved as overtime.
    r.workedMinutes = span > 300 ? span - 60 : span;
    r.overtimeMinutes = Math.min(i.approvedOvertimeMinutes, r.workedMinutes);
    r.nightDiffMinutes = Math.min(nightMinutes(firstIn, lastOut), r.workedMinutes);
    return r;
  }
  const half = i.leave?.halfDay ? Math.round(scheduledMinutes / 2) : 0;
  if (i.schedule!.kind === 'FLEXIBLE') {
    r.workedMinutes = Math.max(0, span - (span > 300 ? day.breakMinutes : 0));
    const core = i.schedule!.coreStart ? at(i.date, i.schedule!.coreStart) : r.scheduledIn!;
    r.lateMinutes = firstIn > new Date(core.getTime() + i.schedule!.graceMinutes * MIN) ? mins(core, firstIn) : 0;
    const required = Math.round(Number(i.schedule!.requiredHours ?? 8) * 60) - half;
    r.undertimeMinutes = Math.max(0, required - r.workedMinutes);
  } else {
    const expectedIn = i.leave?.halfDay === 'AM' ? new Date(r.scheduledIn!.getTime() + (half + day.breakMinutes) * MIN) : r.scheduledIn!;
    const expectedOut = i.leave?.halfDay === 'PM' ? new Date(r.scheduledOut!.getTime() - (half + day.breakMinutes) * MIN) : r.scheduledOut!;
    const effIn = firstIn > expectedIn ? firstIn : expectedIn;
    const effOut = lastOut < expectedOut ? lastOut : expectedOut;
    const effSpan = mins(effIn, effOut);
    r.workedMinutes = Math.max(0, effSpan - (effSpan > 300 ? day.breakMinutes : 0));
    r.lateMinutes = firstIn.getTime() > expectedIn.getTime() + i.schedule!.graceMinutes * MIN ? mins(expectedIn, firstIn) : 0;
    r.undertimeMinutes = lastOut < expectedOut ? mins(lastOut, expectedOut) : 0;
  }
  const extra = lastOut > r.scheduledOut! ? mins(r.scheduledOut!, lastOut) : 0;
  r.overtimeMinutes = Math.min(i.approvedOvertimeMinutes, holiday && NON_WORKING.has(holiday) ? r.workedMinutes + extra : extra);
  const ndEnd = new Date(Math.min(lastOut.getTime(), r.scheduledOut!.getTime() + r.overtimeMinutes * MIN));
  const ndStart = firstIn > r.scheduledIn! ? firstIn : r.scheduledIn!;
  // Breaks are unpaid, so night differential never exceeds paid time.
  r.nightDiffMinutes = Math.min(nightMinutes(ndStart, ndEnd), r.workedMinutes + r.overtimeMinutes);
  return r;
}

/** Working days a leave consumes, per the employee's schedule and holidays. */
export function leaveDays(dates: string[], schedule: ScheduleRule | null, holidayDates: Map<string, string>, countsCalendarDays: boolean, halfDay: string | null): number {
  if (halfDay) return 0.5;
  if (countsCalendarDays) return dates.length;
  return dates.filter((d) => {
    const h = holidayDates.get(d);
    if (h && NON_WORKING.has(h)) return false;
    return schedule ? !!schedule.days[dayKey(d)] : !['sat', 'sun'].includes(dayKey(d));
  }).length;
}
