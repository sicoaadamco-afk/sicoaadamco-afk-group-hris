/** Phase 5 sample data: pay rates, allowances, loans and benefit plans. Fictitious. */
import { eq, sql } from 'drizzle-orm';
import type { Tx } from './client';
import * as s from './tables';

interface Ctx {
  rand: () => number;
  int: (a: number, b: number) => number;
  digits: (n: number) => string;
  encrypt: (plain: string) => string;
  officerId: string;
}

export async function seedPayroll(tx: Tx, c: Ctx) {
  const { rand, int } = c;
  const rows = await tx
    .select({ id: s.employees.id, dateHired: s.employees.dateHired, classification: s.employees.classification, dept: s.departments.code, min: s.salaryGrades.minMonthly, max: s.salaryGrades.maxMonthly, sched: s.workSchedules.code })
    .from(s.employees)
    .innerJoin(s.departments, eq(s.departments.id, s.employees.departmentId))
    .leftJoin(s.salaryGrades, eq(s.salaryGrades.id, s.employees.salaryGradeId))
    .leftJoin(s.scheduleAssignments, eq(s.scheduleAssignments.employeeId, s.employees.id))
    .leftJoin(s.workSchedules, eq(s.workSchedules.id, s.scheduleAssignments.scheduleId));
  const banks = ['BDO', 'BPI', 'Metrobank', 'Landbank'];
  const comp: (typeof s.compensation.$inferInsert)[] = [];
  for (const e of rows) {
    const daily = ['TRAILER', 'FABRICATION', 'FARM'].includes(e.dept) && e.classification !== 'REGULAR';
    const lo = Number(e.min ?? 16000);
    const hi = Number(e.max ?? 22000);
    const monthly = Math.round((lo + rand() * (hi - lo)) / 50) * 50;
    const bank = rand() < 0.93;
    const acct = bank ? c.digits(12) : null;
    comp.push({
      employeeId: e.id,
      effectiveFrom: e.dateHired,
      payBasis: daily ? 'DAILY' : 'MONTHLY',
      rate: String(daily ? int(645, 720) : monthly), // daily rates near the NCR minimum wage (sample)
      workDaysPerYear: e.sched === 'BRANCH-MS' ? 313 : 261,
      minimumWageEarner: daily,
      payMethod: bank ? 'BANK' : 'CASH',
      bankName: bank ? banks[int(0, 3)] : null,
      bankAccountEnc: acct ? c.encrypt(acct) : null,
      bankAccountLast4: acct ? acct.slice(-4) : null,
      reason: 'HIRE',
      createdById: c.officerId,
    });
  }
  for (let k = 0; k < comp.length; k += 500) await tx.insert(s.compensation).values(comp.slice(k, k + 500));

  const comps = Object.fromEntries((await tx.select().from(s.payComponents)).map((x) => [x.code, x]));
  const today = new Date().toISOString().slice(0, 10);
  const jan = `${today.slice(0, 4)}-01-01`;
  const recurring: (typeof s.recurringItems.$inferInsert)[] = [];
  for (const e of rows) {
    if (e.classification === 'REGULAR') recurring.push({ employeeId: e.id, componentId: comps.RICE.id, amount: '1000', startDate: jan, remarks: 'Rice subsidy, ₱2,000 a month (sample)', createdById: c.officerId });
    if (e.dept === 'SALES' || e.dept === 'SERVICE') recurring.push({ employeeId: e.id, componentId: comps.TRANSPO.id, amount: String(int(5, 15) * 100), startDate: jan, remarks: 'Field transportation (sample)', createdById: c.officerId });
  }
  await tx.insert(s.recurringItems).values(recurring);

  // Loans
  const regulars = rows.filter((e) => e.classification === 'REGULAR');
  let ln = 0;
  for (const e of regulars.filter(() => rand() < 0.12)) {
    const kind = rand() < 0.5 ? 'SSS_SALARY' : rand() < 0.6 ? 'PAGIBIG_MPL' : 'COMPANY';
    const principal = kind === 'COMPANY' ? int(10, 50) * 1000 : int(10, 40) * 1000;
    const total = Math.round(principal * (kind === 'COMPANY' ? 1 : 1.1));
    const periods = kind === 'COMPANY' ? 24 : 48;
    await tx.insert(s.loans).values({
      referenceNo: `LN-SAMPLE-${String(++ln).padStart(4, '0')}`,
      employeeId: e.id,
      kind,
      principal: String(principal),
      totalPayable: String(total),
      amortization: String(Math.round((total / periods) * 100) / 100),
      startDate: new Date(Date.now() - int(30, 300) * 86_400_000).toISOString().slice(0, 10),
      status: 'ACTIVE',
      externalRef: kind === 'COMPANY' ? null : `${kind.startsWith('SSS') ? 'SSS' : 'HDMF'}-${c.digits(10)}`,
      purpose: kind === 'COMPANY' ? 'Educational assistance (sample)' : null,
      requestedById: c.officerId,
    });
  }

  // Benefit plans
  const [hmo] = await tx.insert(s.benefitPlans).values({ code: 'HMO-STD', name: 'HMO, standard plan', kind: 'HMO', provider: 'Sample Health Plan Inc.', employerCost: '1450', employeeShare: '0', dependentCost: '450', maxDependents: 3, eligibility: 'Regular employees' }).returning();
  const [life] = await tx.insert(s.benefitPlans).values({ code: 'GLI', name: 'Group life insurance', kind: 'LIFE_INSURANCE', provider: 'Sample Life Assurance', employerCost: '180', employeeShare: '0', maxDependents: 0, eligibility: 'All employees' }).returning();
  const enroll: (typeof s.benefitEnrollments.$inferInsert)[] = [];
  for (const e of regulars) {
    const deps = rand() < 0.35 ? [{ name: 'Dependent (sample)', relationship: rand() < 0.5 ? 'Spouse' : 'Child' }] : [];
    enroll.push({ planId: hmo.id, employeeId: e.id, startDate: e.dateHired, dependents: deps, memberNo: `HMO-${c.digits(8)}`, createdById: c.officerId });
    enroll.push({ planId: life.id, employeeId: e.id, startDate: e.dateHired, createdById: c.officerId });
  }
  for (let k = 0; k < enroll.length; k += 500) await tx.insert(s.benefitEnrollments).values(enroll.slice(k, k + 500));
  const [{ n }] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from compensation`)).rows;
  console.log(`Seeded ${n} pay rates, ${recurring.length} allowances, ${ln} loans and ${enroll.length} benefit enrollments.`);
}
