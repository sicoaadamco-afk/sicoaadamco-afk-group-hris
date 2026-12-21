/** Timekeeping and leave. */
import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { at, computeDay, type ScheduleRule } from '../src/modules/time/attendance-calc';
import { api, createApp, login } from './helpers';

let app: INestApplication;
let pg: Client;
const t: Record<string, string> = {};
const U = {
  groupHr: 'group.hr@sample.adamco.test',
  hrManager: 'hr.manager@sample.adamco.test',
  hrOfficer: 'hr.officer@sample.adamco.test',
  timekeeping: 'timekeeping@sample.adamco.test',
  salesSup: 'sales.supervisor@sample.adamco.test',
  treasuryHead: 'treasury.head@sample.adamco.test',
  employee: 'employee@sample.adamco.test',
};
let emp: { id: string; employee_no: string; company_id: string };

beforeAll(async () => {
  app = await createApp();
  pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  for (const [k, e] of Object.entries(U)) t[k] = await login(app, e);
  emp = (await pg.query(`select e.id, e.employee_no, e.company_id from employees e join users u on u.employee_id = e.id where u.email = $1`, [U.employee])).rows[0];
});
afterAll(async () => {
  await pg.end();
  await app.close();
});

/** Approves every step of the pending request for an entity, trying each approver in turn. */
async function approveAll(entityId: string) {
  for (let step = 0; step < 6; step++) {
    const r = (await pg.query(`select id, status from approval_requests where entity_id = $1 order by created_at desc limit 1`, [entityId])).rows[0];
    if (!r || r.status !== 'PENDING') return r?.status;
    let done = false;
    for (const k of ['salesSup', 'treasuryHead', 'timekeeping', 'hrOfficer', 'hrManager', 'groupHr']) {
      const res = await api(app, t[k]).post(`/approvals/${r.id}/approve`).send({ remarks: 'ok (test)' });
      if (res.status === 200) {
        done = true;
        break;
      }
    }
    if (!done) throw new Error('No test user could approve the current step');
  }
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
/** A future weekday with no holiday, at least `ahead` days out. */
async function futureWorkday(ahead: number, weekday = 2) {
  const hol = new Set((await pg.query(`select date::text from holidays`)).rows.map((r) => r.date));
  let d = new Date(Date.now() + ahead * 86_400_000);
  while (d.getUTCDay() !== weekday || hol.has(iso(d))) d = new Date(d.getTime() + 86_400_000);
  return iso(d);
}
async function pastWorkday(back: number) {
  const hol = new Set((await pg.query(`select date::text from holidays`)).rows.map((r) => r.date));
  let d = new Date(Date.now() - back * 86_400_000);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || hol.has(iso(d))) d = new Date(d.getTime() - 86_400_000);
  return iso(d);
}

describe('attendance rules', () => {
  const office: ScheduleRule = {
    id: 's1',
    kind: 'FIXED',
    graceMinutes: 10,
    requiredHours: null,
    coreStart: null,
    days: { mon: { in: '08:00', out: '17:00', breakMinutes: 60 }, tue: { in: '08:00', out: '17:00', breakMinutes: 60 }, wed: { in: '08:00', out: '17:00', breakMinutes: 60 }, thu: { in: '08:00', out: '17:00', breakMinutes: 60 }, fri: { in: '08:00', out: '17:00', breakMinutes: 60 }, sat: null, sun: null },
  };
  const base = { schedule: office, holidayKind: null, leave: null, officialBusiness: false, approvedOvertimeMinutes: 0 };
  const day = '2026-12-01'; // a Tuesday

  it('computes lateness past grace, undertime and only approved overtime', () => {
    const r = computeDay({ ...base, date: day, logs: [{ at: at(day, '08:25'), kind: 'IN' }, { at: at(day, '16:30'), kind: 'OUT' }] });
    expect(r).toMatchObject({ status: 'PRESENT', lateMinutes: 25, undertimeMinutes: 30, workedMinutes: 425 });
    const g = computeDay({ ...base, date: day, logs: [{ at: at(day, '08:09'), kind: 'IN' }, { at: at(day, '19:00'), kind: 'OUT' }] });
    expect(g.lateMinutes).toBe(0);
    expect(g.overtimeMinutes).toBe(0); // not approved
    const o = computeDay({ ...base, date: day, approvedOvertimeMinutes: 90, logs: [{ at: at(day, '07:50'), kind: 'IN' }, { at: at(day, '19:00'), kind: 'OUT' }] });
    expect(o.overtimeMinutes).toBe(90);
  });

  it('handles missing punches, holidays, rest days and half-day leave', () => {
    expect(computeDay({ ...base, date: day, logs: [{ at: at(day, '08:00'), kind: 'IN' }] }).status).toBe('INCOMPLETE');
    expect(computeDay({ ...base, date: day, logs: [] }).status).toBe('ABSENT');
    expect(computeDay({ ...base, date: day, holidayKind: 'REGULAR', logs: [] }).status).toBe('HOLIDAY');
    expect(computeDay({ ...base, date: '2026-12-05', logs: [] }).status).toBe('REST_DAY');
    const am = computeDay({ ...base, date: day, leave: { applicationId: 'x', days: 0.5, halfDay: 'AM' }, logs: [{ at: at(day, '13:15'), kind: 'IN' }, { at: at(day, '17:00'), kind: 'OUT' }] });
    expect(am).toMatchObject({ status: 'PRESENT', lateMinutes: 15, undertimeMinutes: 0, leaveDays: 0.5 });
  });

  it('counts night differential on overnight shifts, net of the break', () => {
    const night: ScheduleRule = { ...office, kind: 'SHIFT', graceMinutes: 5, days: { ...office.days, tue: { in: '22:00', out: '06:00', breakMinutes: 60 } } };
    const r = computeDay({ ...base, schedule: night, date: day, logs: [{ at: at(day, '21:55'), kind: 'IN' }, { at: at(day, '06:05', 1), kind: 'OUT' }] });
    expect(r).toMatchObject({ status: 'PRESENT', lateMinutes: 0, undertimeMinutes: 0, workedMinutes: 420, nightDiffMinutes: 420 });
  });
});

describe('timekeeping', () => {
  it('sample data has computed daily records', async () => {
    const { rows } = await pg.query(`select count(*)::int n from attendance_days`);
    expect(rows[0].n).toBeGreaterThan(1000);
  });

  it('employees see only their own attendance; summaries need attendance.read', async () => {
    const mine = (await api(app, t.employee).get('/attendance/days?from=2000-01-01&to=2100-01-01').expect(200)).body;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((d: { employeeId: string }) => d.employeeId === emp.id)).toBe(true);
    await api(app, t.employee).get('/attendance/summary?from=2026-01-01&to=2026-12-31').expect(403);
    await api(app, t.employee).post('/attendance/recompute').send({ from: '2026-12-01', to: '2026-12-02' }).expect(403);
    const sum = (await api(app, t.timekeeping).get(`/attendance/summary?from=${iso(new Date(Date.now() - 30 * 86_400_000))}&to=${iso(new Date())}`).expect(200)).body;
    expect(sum.length).toBeGreaterThan(100);
    expect(sum[0]).toHaveProperty('lateMinutes');
  });

  it('a supervisor sees only their own team or department', async () => {
    const all = (await api(app, t.timekeeping).get(`/attendance/days?date=${await pastWorkday(3)}`).expect(200)).body;
    const sup = (await api(app, t.salesSup).get(`/attendance/days?date=${await pastWorkday(3)}`).expect(200)).body;
    expect(sup.length).toBeLessThan(all.length);
  });

  it('imports a biometric CSV, reports bad rows, and skips duplicates on re-import', async () => {
    const d = await pastWorkday(2);
    await pg.query(`delete from attendance_logs where employee_id = $1 and (at at time zone 'Asia/Manila')::date = $2`, [emp.id, d]);
    const csv = `employee_no,datetime,type\n${emp.employee_no},${d} 08:31,IN\n${emp.employee_no},${d} 17:02,OUT\nNOPE-1,${d} 08:00,IN\n${emp.employee_no},not-a-date,IN\n`;
    const r = await api(app, t.timekeeping).post('/attendance/import').attach('file', Buffer.from(csv), 'device.csv').expect(201);
    expect(r.body).toMatchObject({ rows: 4, imported: 2, duplicates: 0 });
    expect(r.body.errors.map((e: { line: number }) => e.line)).toEqual([3, 4]);
    const again = await api(app, t.timekeeping).post('/attendance/import').attach('file', Buffer.from(csv), 'device.csv').expect(201);
    expect(again.body).toMatchObject({ imported: 0, duplicates: 2 });
    const [day] = (await api(app, t.timekeeping).get(`/attendance/days?employeeId=${emp.id}&date=${d}`).expect(200)).body;
    expect(day.status).toBe('PRESENT');
  });

  it('a correction goes through the workflow and fills the missing punch', async () => {
    const d = await pastWorkday(5);
    await pg.query(`delete from attendance_logs where employee_id = $1 and (at at time zone 'Asia/Manila')::date = $2`, [emp.id, d]);
    await pg.query(`insert into attendance_logs (employee_id, at, kind, source) values ($1, ($2::date + time '08:02') at time zone 'Asia/Manila', 'IN', 'BIOMETRIC')`, [emp.id, d]);
    await api(app, t.timekeeping).post('/attendance/recompute').send({ from: d, to: d, employeeIds: [emp.id] }).expect(200);
    let [day] = (await api(app, t.employee).get(`/attendance/days?date=${d}`).expect(200)).body;
    expect(day.status).toBe('INCOMPLETE');
    // Corrections are for past dates only and need a time.
    await api(app, t.employee).post('/attendance/requests').send({ kind: 'CORRECTION', date: d, reason: 'Forgot to clock out' }).expect(400);
    const req = await api(app, t.employee).post('/attendance/requests').send({ kind: 'CORRECTION', date: d, timeOut: '17:05', reason: 'Forgot to clock out' }).expect(201);
    // The employee cannot approve it.
    const ar = (await pg.query(`select id from approval_requests where entity_id = $1`, [req.body.id])).rows[0];
    await api(app, t.employee).post(`/approvals/${ar.id}/approve`).send({}).expect(403);
    expect(await approveAll(req.body.id)).toBe('APPROVED');
    [day] = (await api(app, t.employee).get(`/attendance/days?date=${d}`).expect(200)).body;
    expect(day.status).toBe('PRESENT');
    expect(day.lateMinutes).toBe(0);
  });

  it('a validated period is locked against corrections until reopened', async () => {
    const d = await pastWorkday(8);
    await api(app, t.timekeeping).post('/attendance/validate').send({ companyId: emp.company_id, from: d, to: d }).expect(200);
    await api(app, t.employee).post('/attendance/requests').send({ kind: 'CORRECTION', date: d, timeIn: '08:00', reason: 'Device was down' }).expect(409);
    await api(app, t.timekeeping).post('/attendance/validate').send({ companyId: emp.company_id, from: d, to: d, reopen: true }).expect(200);
    await api(app, t.employee).post('/attendance/requests').send({ kind: 'CORRECTION', date: d, timeIn: '08:00', reason: 'Device was down' }).expect(201);
  });

  it('holiday calendar is readable by everyone and editable by timekeeping only', async () => {
    const list = (await api(app, t.employee).get('/attendance/holidays').expect(200)).body;
    expect(list.some((h: { name: string }) => h.name === 'Christmas Day')).toBe(true);
    await api(app, t.employee).post('/attendance/holidays').send({ date: '2026-06-24', name: 'Local holiday', kind: 'LOCAL' }).expect(403);
    await api(app, t.timekeeping).post('/attendance/holidays').send({ date: '2026-06-24', name: 'Local holiday (test)', kind: 'LOCAL' }).expect(201);
  });
});

describe('leave', () => {
  let typeId: string;
  let appId: string;
  let date: string;

  it('shows balances with earned, used, pending and available', async () => {
    const b = (await api(app, t.employee).get('/leave/balances').expect(200)).body;
    expect(b.length).toBeGreaterThan(3);
    const ml = b.find((x: { code: string }) => x.code === 'ML' || x.code === 'PL');
    expect(ml.perEvent).toBe(true);
    const pick = b.find((x: { perEvent: boolean; eligible: boolean; paid: boolean }) => !x.perEvent && x.eligible && x.paid);
    expect(pick).toBeTruthy();
    typeId = pick.leaveTypeId;
    // Another employee's balances are hidden.
    const other = (await pg.query(`select id from employees where id <> $1 limit 1`, [emp.id])).rows[0];
    await api(app, t.employee).get(`/leave/balances?employeeId=${other.id}`).expect(404);
  });

  it('HR can adjust credits with a reason; employees cannot', async () => {
    const year = new Date().getUTCFullYear();
    date = await futureWorkday(20);
    const y = Number(date.slice(0, 4));
    await api(app, t.employee).post('/leave/adjustments').send({ employeeId: emp.id, leaveTypeId: typeId, year: y, days: 5, remarks: 'Test credit' }).expect(403);
    await api(app, t.hrManager).post('/leave/adjustments').send({ employeeId: emp.id, leaveTypeId: typeId, year: y, days: 5, remarks: 'Test credit' }).expect(201);
    expect(year).toBeGreaterThan(2000);
  });

  it('rejects invalid applications', async () => {
    await api(app, t.employee).post('/leave/applications').field('leaveTypeId', typeId).field('startDate', date).field('endDate', date).field('reason', 'x').expect(400);
    const next = iso(new Date(Date.parse(date) + 86_400_000));
    await api(app, t.employee).post('/leave/applications').field('leaveTypeId', typeId).field('startDate', date).field('endDate', next).field('halfDay', 'AM').field('reason', 'Family trip').expect(400);
    await api(app, t.employee).post('/leave/applications').field('leaveTypeId', typeId).field('startDate', date).field('endDate', iso(new Date(Date.parse(date) + 120 * 86_400_000))).field('reason', 'Very long trip').expect(400);
  });

  it('files leave, reserves the days, blocks overlaps and deducts on approval', async () => {
    const before = (await api(app, t.employee).get(`/leave/balances?year=${date.slice(0, 4)}`).expect(200)).body.find((x: { leaveTypeId: string }) => x.leaveTypeId === typeId);
    const prev = (await api(app, t.employee).post('/leave/preview').send({ leaveTypeId: typeId, startDate: date, endDate: date, reason: 'Family trip' }).expect(200)).body;
    expect(prev.days).toBe(1);
    const r = await api(app, t.employee).post('/leave/applications').field('leaveTypeId', typeId).field('startDate', date).field('endDate', date).field('reason', 'Family trip').expect(201);
    appId = r.body.id;
    expect(r.body.referenceNo).toMatch(/^LV-\d{4}-\d{5}$/);
    const pending = (await api(app, t.employee).get(`/leave/balances?year=${date.slice(0, 4)}`).expect(200)).body.find((x: { leaveTypeId: string }) => x.leaveTypeId === typeId);
    expect(pending.pending).toBe(before.pending + 1);
    expect(pending.available).toBe(before.available - 1);
    await api(app, t.employee).post('/leave/applications').field('leaveTypeId', typeId).field('startDate', date).field('endDate', date).field('reason', 'Again').expect(409);
    expect(await approveAll(appId)).toBe('APPROVED');
    const after = (await api(app, t.employee).get(`/leave/balances?year=${date.slice(0, 4)}`).expect(200)).body.find((x: { leaveTypeId: string }) => x.leaveTypeId === typeId);
    expect(after.balance).toBe(before.balance - 1);
    expect(after.pending).toBe(before.pending);
  });

  it('cancelling approved future leave restores the credit', async () => {
    const before = (await api(app, t.employee).get(`/leave/balances?year=${date.slice(0, 4)}`).expect(200)).body.find((x: { leaveTypeId: string }) => x.leaveTypeId === typeId);
    await api(app, t.employee).post(`/leave/applications/${appId}/cancel`).send({ remarks: 'Trip moved' }).expect(200);
    const after = (await api(app, t.employee).get(`/leave/balances?year=${date.slice(0, 4)}`).expect(200)).body.find((x: { leaveTypeId: string }) => x.leaveTypeId === typeId);
    expect(after.balance).toBe(before.balance + 1);
    await api(app, t.employee).post(`/leave/applications/${appId}/cancel`).send({}).expect(409);
  });

  it('the leave ledger is append-only', async () => {
    await expect(pg.query(`update leave_ledger set days = 99 where employee_id = $1`, [emp.id])).rejects.toThrow(/append-only/);
  });

  it('leave type rules: gender and per-event limits', async () => {
    const types = (await api(app, t.employee).get('/leave/types').expect(200)).body;
    const g = (await pg.query(`select gender from employee_personal where employee_id = $1`, [emp.id])).rows[0].gender;
    const wrong = types.find((x: { code: string }) => x.code === (g === 'FEMALE' ? 'PL' : 'ML'));
    const d = await futureWorkday(30, 3);
    await api(app, t.employee).post('/leave/applications').field('leaveTypeId', wrong.id).field('startDate', d).field('endDate', d).field('reason', 'Birth of a child').expect(400);
    const bl = types.find((x: { code: string }) => x.code === 'BL');
    const d2 = await futureWorkday(45, 1);
    const end = iso(new Date(Date.parse(d2) + 4 * 86_400_000)); // Mon to Fri = 5 working days, over the 3-day limit
    const res = await api(app, t.employee).post('/leave/applications').field('leaveTypeId', bl.id).field('startDate', d2).field('endDate', end).field('reason', 'Death in the family').expect(400);
    expect(res.body.message).toMatch(/limited to 3/);
  });

  it('utilization report and team calendar are scoped', async () => {
    const u = (await api(app, t.hrManager).get('/leave/utilization').expect(200)).body;
    expect(u.rows.length).toBeGreaterThan(0);
    await api(app, t.employee).get('/leave/utilization').expect(403);
    const cal = (await api(app, t.salesSup).get(`/leave/calendar?from=${iso(new Date(Date.now() - 40 * 86_400_000))}&to=${iso(new Date(Date.now() + 60 * 86_400_000))}`).expect(200)).body;
    const all = (await api(app, t.hrManager).get(`/leave/calendar?from=${iso(new Date(Date.now() - 40 * 86_400_000))}&to=${iso(new Date(Date.now() + 60 * 86_400_000))}`).expect(200)).body;
    expect(cal.length).toBeLessThanOrEqual(all.length);
  });
});
