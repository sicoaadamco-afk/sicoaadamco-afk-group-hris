/** Payroll, statutory contributions, loans and benefits. */
import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { computePayslip, pagIbig, philHealth, sss, sssMsc, withholding, type PayslipInput, type Tables } from '../src/modules/payroll/payroll-calc';
import { api, createApp, login } from './helpers';

let app: INestApplication;
let pg: Client;
const t: Record<string, string> = {};
const U = {
  payroll: 'payroll@sample.adamco.test',
  finance: 'finance@sample.adamco.test',
  hrManager: 'hr.manager@sample.adamco.test',
  groupHr: 'group.hr@sample.adamco.test',
  employee: 'employee@sample.adamco.test',
  salesSup: 'sales.supervisor@sample.adamco.test',
};

const T: Tables = {
  sss: { eeRate: 0.05, erRate: 0.1, minMsc: 5000, maxMsc: 35000, step: 500, ec: { belowMsc: 15000, low: 10, high: 30 } },
  philHealth: { rate: 0.05, floor: 10000, ceiling: 100000 },
  pagIbig: { lowThreshold: 1500, eeLowRate: 0.01, eeRate: 0.02, erRate: 0.02, maxFundSalary: 10000 },
  tax: { brackets: [{ over: 0, base: 0, rate: 0 }, { over: 10417, base: 0, rate: 0.15 }, { over: 16667, base: 937.5, rate: 0.2 }, { over: 33333, base: 4270.7, rate: 0.25 }, { over: 83333, base: 16770.7, rate: 0.3 }, { over: 333333, base: 91770.7, rate: 0.35 }] },
  premiums: { overtime: 1.25, restDay: 1.3, specialHoliday: 1.3, specialHolidayRestDay: 1.5, regularHoliday: 2, regularHolidayRestDay: 2.6, overtimeOnPremiumDay: 1.3, nightDiff: 0.1 },
  otherBenefitsCeiling: 90000,
};

describe('statutory rules', () => {
  it('SSS monthly salary credit brackets', () => {
    expect(sssMsc(T.sss, 4000)).toBe(5000);
    expect(sssMsc(T.sss, 5249.99)).toBe(5000);
    expect(sssMsc(T.sss, 5250)).toBe(5500);
    expect(sssMsc(T.sss, 20100)).toBe(20000);
    expect(sssMsc(T.sss, 80000)).toBe(35000);
    expect(sss(T.sss, 30000)).toEqual({ msc: 30000, ee: 1500, er: 3000, ec: 30 });
    expect(sss(T.sss, 12000).ec).toBe(10);
  });
  it('PhilHealth floor and ceiling, Pag-IBIG cap', () => {
    expect(philHealth(T.philHealth, 8000)).toMatchObject({ ee: 250, er: 250 });
    expect(philHealth(T.philHealth, 30000)).toMatchObject({ ee: 750, er: 750 });
    expect(philHealth(T.philHealth, 250000)).toMatchObject({ ee: 2500, er: 2500 });
    expect(pagIbig(T.pagIbig, 1200)).toEqual({ ee: 12, er: 24 });
    expect(pagIbig(T.pagIbig, 45000)).toEqual({ ee: 200, er: 200 });
  });
  it('semi-monthly withholding tax', () => {
    expect(withholding(T.tax, 10417)).toBe(0);
    expect(withholding(T.tax, 15000)).toBe(687.45);
    expect(withholding(T.tax, 20000)).toBe(1604.1);
    expect(withholding(T.tax, 50000)).toBe(8437.45);
  });
  it('computes a semi-monthly payslip with absences, overtime and deductions', () => {
    const day = (o: Partial<PayslipInput['days'][number]> = {}) => ({ status: 'PRESENT', holidayKind: null, restDay: false, workedMinutes: 480, lateMinutes: 0, undertimeMinutes: 0, overtimeMinutes: 0, nightDiffMinutes: 0, leaveDays: 0, leavePaid: true, ...o });
    const r = computePayslip({
      comp: { id: 'c', payBasis: 'MONTHLY', rate: 26100, workDaysPerYear: 261, minimumWageEarner: false, taxExempt: false },
      kind: 'REGULAR',
      statutory: 'SPLIT',
      cutoff: 'FIRST',
      periodFraction: 0.5,
      days: [day(), day({ status: 'ABSENT', workedMinutes: 0 }), day({ lateMinutes: 30 }), day({ overtimeMinutes: 120 })],
      items: [{ code: 'RICE', name: 'Rice subsidy', kind: 'EARNING', amount: 1000, taxable: false, deMinimis: true, otherBenefit: false, partOfBasic: false }],
      loans: [{ id: 'L1', name: 'SSS loan', amortization: 500, balance: 300 }],
      ytd: { basic: 0, otherBenefits: 0, thirteenthPaid: 0 },
      tables: T,
    });
    // Daily rate 26,100 × 12 / 261 = 1,200; hourly 150.
    const line = (c: string) => r.lines.find((l) => l.code === c)?.amount;
    expect(line('BASIC')).toBe(13050);
    expect(line('ABSENT')).toBe(-1200);
    expect(line('TARDY')).toBe(-75);
    expect(line('OT')).toBe(375); // 2 h × 150 × 1.25
    expect(line('SSS')).toBe(650); // MSC 26,000 × 5% ÷ 2
    expect(line('PHIC')).toBe(326.25); // 26,100 × 5% ÷ 2 ÷ 2
    expect(line('HDMF')).toBe(100);
    expect(line('LOAN')).toBe(300); // capped at the remaining balance
    expect(r.grossPay).toBe(13150);
    expect(r.taxableIncome).toBe(13150 - 1000 - 650 - 326.25 - 100);
    expect(r.netPay).toBe(Math.round((r.grossPay - r.totalDeductions) * 100) / 100);
    expect(r.loanPayments).toEqual([{ loanId: 'L1', amount: 300 }]);
  });
  it('13th month is one-twelfth of basic and tax-free within the ceiling', () => {
    const r = computePayslip({ comp: { id: 'c', payBasis: 'MONTHLY', rate: 30000, workDaysPerYear: 261, minimumWageEarner: false, taxExempt: false }, kind: 'THIRTEENTH_MONTH', statutory: 'SPLIT', cutoff: null, periodFraction: 0, days: [], items: [], loans: [], ytd: { basic: 360000, otherBenefits: 0, thirteenthPaid: 0 }, tables: T });
    expect(r.grossPay).toBe(30000);
    expect(r.withholdingTax).toBe(0);
    const over = computePayslip({ comp: { id: 'c', payBasis: 'MONTHLY', rate: 30000, workDaysPerYear: 261, minimumWageEarner: false, taxExempt: false }, kind: 'THIRTEENTH_MONTH', statutory: 'SPLIT', cutoff: null, periodFraction: 0, days: [], items: [], loans: [], ytd: { basic: 360000, otherBenefits: 80000, thirteenthPaid: 0 }, tables: T });
    expect(over.taxableIncome).toBe(20000);
  });
});

let adm: string;
let emp: { id: string };
beforeAll(async () => {
  app = await createApp();
  pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  for (const [k, e] of Object.entries(U)) t[k] = await login(app, e);
  adm = (await pg.query(`select id from companies where code = 'ADM'`)).rows[0].id;
  emp = (await pg.query(`select e.id from employees e join users u on u.employee_id = e.id where u.email = $1`, [U.employee])).rows[0];
});
afterAll(async () => {
  await pg.end();
  await app.close();
});

/** The most recent completed semi-monthly cutoff. */
function lastCutoff() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  if (now.getUTCDate() > 15) return { start: new Date(Date.UTC(y, m, 1)), end: new Date(Date.UTC(y, m, 15)) };
  return { start: new Date(Date.UTC(y, m - 1, 16)), end: new Date(Date.UTC(y, m, 0)) };
}
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('payroll run', () => {
  let runId: string;
  const c = lastCutoff();

  it('access: employees cannot see runs or other people’s pay rates', async () => {
    await api(app, t.employee).get('/payroll/runs').expect(403);
    await api(app, t.employee).get(`/payroll/compensation?employeeId=${emp.id}`).expect(200);
    const other = (await pg.query(`select id from employees where id <> $1 limit 1`, [emp.id])).rows[0];
    await api(app, t.employee).get(`/payroll/compensation?employeeId=${other.id}`).expect(404);
    const hist = (await api(app, t.payroll).get(`/payroll/compensation?employeeId=${other.id}`).expect(200)).body;
    expect(hist[0].bankAccount === null || /^•••• \d{4}$/.test(hist[0].bankAccount)).toBe(true);
    expect(hist[0]).not.toHaveProperty('bankAccountEnc');
  });

  it('a salary adjustment needs an approved request', async () => {
    await api(app, t.payroll).post('/payroll/compensation').send({ employeeId: emp.id, effectiveFrom: iso(new Date(Date.now() + 30 * 86_400_000)), payBasis: 'MONTHLY', rate: 50000, reason: 'SALARY_ADJUSTMENT' }).expect(400);
  });

  it('payroll creates and computes a regular run', async () => {
    const r = await api(app, t.payroll).post('/payroll/runs').send({ companyId: adm, kind: 'REGULAR', periodStart: iso(c.start), periodEnd: iso(c.end), payDate: iso(c.end) }).expect(201);
    runId = r.body.id;
    expect(r.body.cutoff).toBe(c.end.getUTCDate() === 15 ? 'FIRST' : 'SECOND');
    await api(app, t.payroll).post('/payroll/runs').send({ companyId: adm, kind: 'REGULAR', periodStart: iso(c.start), periodEnd: iso(c.end), payDate: iso(c.end) }).expect(409);
    const computed = (await api(app, t.payroll).post(`/payroll/runs/${runId}/compute`).expect(200)).body;
    expect(computed.status).toBe('COMPUTED');
    expect(computed.totals.headcount).toBeGreaterThan(50);
    expect(computed.totals.sssEe).toBeGreaterThan(0);
    const d = (await api(app, t.payroll).get(`/payroll/runs/${runId}`).expect(200)).body;
    for (const p of d.payslips.slice(0, 20)) {
      const ded = p.lines.filter((l: { kind: string }) => l.kind === 'DEDUCTION').reduce((s: number, l: { amount: number }) => s + l.amount, 0);
      expect(Math.abs(Number(p.netPay) - (Number(p.grossPay) - ded))).toBeLessThan(0.02);
      expect(Number(p.netPay)).toBeGreaterThanOrEqual(0);
    }
  });

  it('one-time adjustments send the run back to draft', async () => {
    const bonus = (await api(app, t.payroll).get('/payroll/components').expect(200)).body.find((x: { code: string }) => x.code === 'INCENTIVE');
    await api(app, t.payroll).post(`/payroll/runs/${runId}/adjustments`).send({ employeeId: emp.id, componentId: bonus.id, amount: 2500, remarks: 'Q4 productivity (test)' }).expect(201);
    expect((await api(app, t.payroll).get(`/payroll/runs/${runId}`)).body.status).toBe('DRAFT');
    await api(app, t.payroll).post(`/payroll/runs/${runId}/submit`).expect(409);
    await api(app, t.payroll).post(`/payroll/runs/${runId}/compute`).expect(200);
  });

  it('employees cannot see payslips before release', async () => {
    const slip = (await pg.query(`select id from payslips where run_id = $1 and employee_id = $2`, [runId, emp.id])).rows[0];
    expect(slip).toBeTruthy();
    await api(app, t.employee).get(`/payroll/payslips/${slip.id}`).expect(404);
    expect((await api(app, t.employee).get('/payroll/payslips/mine').expect(200)).body.some((x: { runId: string }) => x.runId === runId)).toBe(false);
  });

  it('HR review then Finance approval; the preparer cannot approve', async () => {
    await api(app, t.payroll).post(`/payroll/runs/${runId}/submit`).expect(200);
    const ar = (await pg.query(`select id from approval_requests where entity_id = $1 and status = 'PENDING'`, [runId])).rows[0];
    await api(app, t.payroll).post(`/approvals/${ar.id}/approve`).send({}).expect(403);
    await api(app, t.finance).post(`/approvals/${ar.id}/approve`).send({}).expect(403); // not their step yet
    await api(app, t.payroll).get(`/payroll/runs/${runId}/bank-file.csv`).expect(409);
    await api(app, t.hrManager).post(`/approvals/${ar.id}/approve`).send({ remarks: 'Reviewed' }).expect(200);
    await api(app, t.finance).post(`/approvals/${ar.id}/approve`).send({ remarks: 'Funds ready' }).expect(200);
    expect((await api(app, t.payroll).get(`/payroll/runs/${runId}`)).body.status).toBe('APPROVED');
  });

  it('bank file and register are produced and audited', async () => {
    const csv = await api(app, t.payroll).get(`/payroll/runs/${runId}/bank-file.csv`).expect(200);
    expect(csv.text.split('\n')[0]).toBe('employee_no,name,bank,account_no,amount');
    expect(csv.text).toMatch(/,\d{12},\d+\.\d{2}/);
    await api(app, t.finance).get(`/payroll/runs/${runId}/bank-file.csv`).expect(403);
    const x = await api(app, t.finance).get(`/payroll/runs/${runId}/register.xlsx`).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (d: Buffer) => b.push(d)); res.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const audit = (await pg.query(`select count(*)::int n from audit_logs where action = 'payroll.bankfile.export' and entity_id = $1`, [runId])).rows[0];
    expect(audit.n).toBe(1);
  });

  it('release publishes payslips, posts loan payments and locks attendance', async () => {
    const loanBefore = (await pg.query(`select count(*)::int n from loan_payments`)).rows[0].n;
    await api(app, t.payroll).post(`/payroll/runs/${runId}/release`).expect(200);
    const mine = (await api(app, t.employee).get('/payroll/payslips/mine').expect(200)).body;
    const slip = mine.find((x: { runId: string }) => x.runId === runId);
    expect(slip).toBeTruthy();
    const detail = (await api(app, t.employee).get(`/payroll/payslips/${slip.id}`).expect(200)).body;
    expect(detail.lines.some((l: { code: string; amount: number }) => l.code === 'INCENTIVE' && l.amount === 2500)).toBe(true);
    const loanAfter = (await pg.query(`select count(*)::int n from loan_payments`)).rows[0].n;
    const withLoans = (await pg.query(`select count(*)::int n from payslips p where p.run_id = $1 and p.lines::text like '%"LOAN"%'`, [runId])).rows[0].n;
    expect(loanAfter - loanBefore).toBe(withLoans);
    await expect(pg.query(`update payslips set net_pay = 1 where id = $1`, [slip.id])).rejects.toThrow(/released payroll/);
    const unlocked = (await pg.query(`select count(*)::int n from attendance_days where employee_id = $1 and date between $2 and $3 and validated_at is null`, [emp.id, iso(c.start), iso(c.end)])).rows[0].n;
    expect(unlocked).toBe(0);
    await api(app, t.payroll).post(`/payroll/runs/${runId}/compute`).expect(409);
  });

  it('remittance and reconciliation reports', async () => {
    const month = iso(c.end).slice(0, 7);
    const r = (await api(app, t.finance).get(`/payroll/remittance?companyId=${adm}&month=${month}`).expect(200)).body;
    expect(r.totals.sssEe).toBeGreaterThan(0);
    expect(r.totals.hdmfEr).toBeGreaterThan(0);
    const rec = (await api(app, t.finance).get(`/payroll/runs/${runId}/reconciliation`).expect(200)).body;
    expect(rec).toHaveProperty('added');
    expect(rec).toHaveProperty('paidAfterSeparation');
    expect(rec.paidAfterSeparation).toEqual([]);
  });

  it('13th month run uses basic pay released this year', async () => {
    const y = new Date().getUTCFullYear();
    const r = await api(app, t.payroll).post('/payroll/runs').send({ companyId: adm, kind: 'THIRTEENTH_MONTH', periodStart: `${y}-01-01`, periodEnd: `${y}-12-31`, payDate: `${y}-12-20` }).expect(201);
    await api(app, t.payroll).post(`/payroll/runs/${r.body.id}/compute`).expect(200);
    const slip = (await pg.query(`select p.lines, (select sum(basic_pay) from payslips x join payroll_runs pr on pr.id = x.run_id where x.employee_id = p.employee_id and pr.status = 'RELEASED' and extract(year from pr.period_end) = $2) as basic from payslips p where p.run_id = $1 and p.employee_id = $3`, [r.body.id, y, emp.id])).rows[0];
    const th = slip.lines.find((l: { code: string }) => l.code === '13TH');
    expect(th.amount).toBeCloseTo(Number(slip.basic) / 12, 1);
    await api(app, t.payroll).post(`/payroll/runs/${r.body.id}/cancel`).expect(200);
  });
});

describe('loans and benefits', () => {
  it('a cash advance goes through approval; government loans are recorded by payroll', async () => {
    const start = iso(new Date(Date.now() + 20 * 86_400_000));
    await api(app, t.employee).post('/loans').send({ kind: 'SSS_SALARY', principal: 20000, amortization: 500, startDate: start, externalRef: 'X' }).expect(403);
    const l = await api(app, t.employee).post('/loans').send({ kind: 'CASH_ADVANCE', principal: 5000, amortization: 1250, startDate: start, purpose: 'Medical bills (test)' }).expect(201);
    expect(l.body.status).toBe('FOR_APPROVAL');
    await api(app, t.employee).post('/loans').send({ kind: 'CASH_ADVANCE', principal: 3000, amortization: 1000, startDate: start }).expect(409);
    const ar = (await pg.query(`select id from approval_requests where entity_id = $1`, [l.body.id])).rows[0];
    await api(app, t.hrManager).post(`/approvals/${ar.id}/approve`).send({}).expect(200);
    await api(app, t.finance).post(`/approvals/${ar.id}/approve`).send({}).expect(200);
    const d = (await api(app, t.employee).get(`/loans/${l.body.id}`).expect(200)).body;
    expect(d.status).toBe('ACTIVE');
    expect(d.balance).toBe(5000);
    await api(app, t.employee).post(`/loans/${l.body.id}/actions`).send({ action: 'WAIVE', remarks: 'nope' }).expect(403);
    const paid = (await api(app, t.payroll).post(`/loans/${l.body.id}/actions`).send({ action: 'PAYMENT', amount: 5000, remarks: 'Paid in cash at cashier (test)' }).expect(200)).body;
    expect(paid.status).toBe('PAID');
    const sss = await api(app, t.payroll).post('/loans').send({ employeeId: emp.id, kind: 'SSS_SALARY', principal: 20000, totalPayable: 22000, amortization: 458.33, startDate: start, externalRef: 'SSS-TEST-1' }).expect(201);
    expect(sss.body.status).toBe('ACTIVE');
    await expect(pg.query(`delete from loan_payments`)).rejects.toThrow(/append-only/);
  });

  it('benefit enrollment respects dependent limits; employees see only their own', async () => {
    const plans = (await api(app, t.employee).get('/benefits/plans').expect(200)).body;
    const hmo = plans.find((p: { code: string }) => p.code === 'HMO-STD');
    const other = (await pg.query(`select e.id from employees e where e.status = 'ACTIVE' and not exists (select 1 from benefit_enrollments b where b.employee_id = e.id) limit 1`)).rows[0];
    const deps = Array.from({ length: 4 }, (_, i) => ({ name: `Dependent ${i}`, relationship: 'Child' }));
    await api(app, t.payroll).post('/benefits/enrollments').send({ planId: hmo.id, employeeId: other.id, startDate: iso(new Date()), dependents: deps }).expect(400);
    await api(app, t.payroll).post('/benefits/enrollments').send({ planId: hmo.id, employeeId: other.id, startDate: iso(new Date()), dependents: deps.slice(0, 2) }).expect(201);
    await api(app, t.payroll).post('/benefits/enrollments').send({ planId: hmo.id, employeeId: other.id, startDate: iso(new Date()) }).expect(409);
    const mine = (await api(app, t.employee).get(`/benefits/enrollments?employeeId=${other.id}`).expect(200)).body;
    expect(mine.every((x: { employeeId: string }) => x.employeeId === emp.id)).toBe(true);
  });
});
