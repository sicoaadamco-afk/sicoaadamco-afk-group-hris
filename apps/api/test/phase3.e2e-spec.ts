/** Approval workflow engine, notifications, recruitment, hiring, onboarding and company property. */
import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { api, createApp, login } from './helpers';

let app: INestApplication;
let pg: Client;
const t: Record<string, string> = {};
const U = {
  groupHr: 'group.hr@sample.adamco.test',
  hrManager: 'hr.manager@sample.adamco.test',
  hrOfficer: 'hr.officer@sample.adamco.test',
  treasuryHead: 'treasury.head@sample.adamco.test',
  recruiter: 'recruitment@sample.adamco.test',
  approver: 'approver@sample.adamco.test',
  it: 'it.support@sample.adamco.test',
  adminSvc: 'admin.services@sample.adamco.test',
  employee: 'employee@sample.adamco.test',
  admin: 'admin@sample.adamco.test',
};

beforeAll(async () => {
  app = await createApp();
  pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  for (const [k, e] of Object.entries(U)) t[k] = await login(app, e);
});
afterAll(async () => {
  await pg.end();
  await app.close();
});

const companyId = async (code: string) => (await api(app, t.groupHr).get('/companies')).body.find((c: { code: string }) => c.code === code).id;

describe('approval workflow engine', () => {
  let reqId: string;
  let approvalId: string;

  it('a department head files a manpower request; their own approval step is implied', async () => {
    const adm = await companyId('ADM');
    const depts = (await api(app, t.treasuryHead).get(`/departments?companyId=${adm}`)).body;
    const treasury = depts.find((d: { code: string }) => d.code === 'TREASURY');
    // Outside their department is refused.
    const other = depts.find((d: { code: string }) => d.code === 'SALES');
    await api(app, t.treasuryHead).post('/recruitment/requisitions').send({ companyId: adm, departmentId: other.id, title: 'Cashier', requestType: 'ADDITIONAL', headcount: 1, classification: 'PROBATIONARY', justification: 'Year-end volume (test)' }).expect(403);
    const r = await api(app, t.treasuryHead).post('/recruitment/requisitions').send({ companyId: adm, departmentId: treasury.id, title: 'Cashier', requestType: 'ADDITIONAL', headcount: 1, classification: 'PROBATIONARY', justification: 'Year-end collection volume (test)' }).expect(201);
    reqId = r.body.id;
    const list = (await api(app, t.treasuryHead).get('/approvals?mine=true')).body.items;
    const mine = list.find((x: { entityId: string }) => x.entityId === reqId);
    approvalId = mine.id;
    expect(mine.steps.map((s: { name: string }) => s.name)).toEqual(['HR', 'Authorized management']);
    expect(mine.canAct).toBe(false);
  });

  it('approvers see it in their inbox and get a notification; others do not', async () => {
    const inbox = (await api(app, t.hrManager).get('/approvals/inbox').expect(200)).body;
    expect(inbox.some((x: { id: string }) => x.id === approvalId)).toBe(true);
    expect((await api(app, t.approver).get('/approvals/inbox')).body.some((x: { id: string }) => x.id === approvalId)).toBe(false);
    expect((await api(app, t.employee).get('/approvals/inbox')).body.length).toBe(0);
    const n = (await api(app, t.hrManager).get('/notifications').expect(200)).body;
    expect(n.items.some((x: { type: string }) => x.type === 'approval.pending')).toBe(true);
    await api(app, t.approver).post(`/approvals/${approvalId}/approve`).send({}).expect(403);
  });

  it('moves step by step; final approval opens a vacancy; history is kept', async () => {
    await api(app, t.hrManager).post(`/approvals/${approvalId}/reject`).send({}).expect(400); // reason required
    const s1 = await api(app, t.hrManager).post(`/approvals/${approvalId}/approve`).send({ remarks: 'Budgeted' }).expect(200);
    expect(s1.body).toEqual({ status: 'PENDING', currentStep: 1 });
    // The same person cannot approve a second step.
    await api(app, t.hrManager).post(`/approvals/${approvalId}/approve`).send({}).expect(403);
    await api(app, t.approver).post(`/approvals/${approvalId}/approve`).send({}).expect(200);
    const req = (await api(app, t.treasuryHead).get('/recruitment/requisitions')).body.find((r: { id: string }) => r.id === reqId);
    expect(req.status).toBe('APPROVED');
    const vac = (await api(app, t.recruiter).get('/recruitment/vacancies')).body.find((v: { requisitionId: string }) => v.requisitionId === reqId);
    expect(vac.status).toBe('OPEN');
    const detail = (await api(app, t.treasuryHead).get(`/approvals/${approvalId}`).expect(200)).body;
    expect(detail.actions.map((a: { action: string }) => a.action)).toEqual(['SUBMIT', 'APPROVE', 'APPROVE']);
    const decided = (await api(app, t.treasuryHead).get('/notifications')).body.items;
    expect(decided.some((x: { type: string }) => x.type === 'approval.decided')).toBe(true);
  });

  it('workflow definitions are configurable by workflow administrators only', async () => {
    const defs = (await api(app, t.groupHr).get('/workflows').expect(200)).body;
    expect(defs.length).toBeGreaterThanOrEqual(15);
    await api(app, t.hrOfficer).get('/workflows').expect(403);
    const leave = defs.find((d: { transactionType: string }) => d.transactionType === 'LEAVE');
    await api(app, t.groupHr).put(`/workflows/${leave.id}`).send({ ...leave, steps: [{ name: 'X', approver: { type: 'ROLE' } }] }).expect(400);
    await api(app, t.groupHr).put(`/workflows/${leave.id}`).send({ transactionType: 'LEAVE', name: leave.name, steps: leave.steps, isActive: true }).expect(200);
  });

  it('notification preferences can switch email off', async () => {
    const prefs = (await api(app, t.hrManager).put('/notifications/preferences').send({ items: [{ type: 'approval.pending', inApp: true, email: false }] }).expect(200)).body;
    expect(prefs.find((p: { type: string }) => p.type === 'approval.pending').email).toBe(false);
  });
});

describe('recruitment to hire to onboarding', () => {
  let vacancyId: string;
  let applicationId: string;
  let offerId: string;
  let employeeId: string;

  it('registers an applicant and blocks duplicates', async () => {
    const vac = (await api(app, t.recruiter).get('/recruitment/vacancies?status=OPEN')).body.find((v: { title: string; company: string }) => v.title === 'Software Developer');
    vacancyId = vac.id;
    const applicant = { firstName: 'Liza', lastName: 'Testcase', email: 'liza.testcase@sample.adamco.test', mobile: '09171112222', birthDate: '1996-04-01', source: 'Referral' };
    const r = await api(app, t.recruiter).post('/recruitment/applications').send({ vacancyId, applicant }).expect(201);
    applicationId = r.body.id;
    const dup = await api(app, t.recruiter).post('/recruitment/applications').send({ vacancyId, applicant: { ...applicant, email: 'LIZA.TESTCASE@sample.adamco.test' } }).expect(409);
    expect(dup.body.code).toBe('DUPLICATE_APPLICANT');
    await api(app, t.employee).post('/recruitment/applications').send({ vacancyId, applicant }).expect(403);
  });

  it('schedules and evaluates an interview; only interviewers or recruiters evaluate', async () => {
    const mgr = (await api(app, t.hrManager).get('/auth/me')).body;
    const iv = await api(app, t.recruiter).post(`/recruitment/applications/${applicationId}/interviews`).send({ kind: 'FINAL', scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), interviewerIds: [mgr.id] }).expect(201);
    await api(app, t.treasuryHead).post(`/recruitment/interviews/${iv.body.id}/evaluation`).send({ scores: { Skills: 4 }, recommendation: 'PROCEED' }).expect(404);
    await api(app, t.hrManager).post(`/recruitment/interviews/${iv.body.id}/evaluation`).send({ scores: { Skills: 9 }, recommendation: 'PROCEED' }).expect(400);
    await api(app, t.hrManager).post(`/recruitment/interviews/${iv.body.id}/evaluation`).send({ scores: { Skills: 4, Communication: 5 }, recommendation: 'PROCEED', comments: 'Strong' }).expect(200);
    const d = (await api(app, t.recruiter).get(`/recruitment/applications/${applicationId}`).expect(200)).body;
    expect(d.status).toBe('FOR_FINAL_INTERVIEW');
    expect(d.interviews[0].status).toBe('COMPLETED');
  });

  it('job offer goes through approval, is accepted, and hiring creates the employee', async () => {
    const o = await api(app, t.recruiter).post(`/recruitment/applications/${applicationId}/offers`).send({ monthlySalary: 42000, classification: 'PROBATIONARY', startDate: '2027-01-04' }).expect(201);
    offerId = o.body.id;
    await api(app, t.recruiter).post(`/recruitment/offers/${offerId}/hire`).send({}).expect(400); // not accepted yet
    const appr = (await api(app, t.hrManager).get('/approvals/inbox')).body.find((x: { entityId: string }) => x.entityId === offerId);
    await api(app, t.hrManager).post(`/approvals/${appr.id}/approve`).send({}).expect(200);
    await api(app, t.approver).post(`/approvals/${appr.id}/approve`).send({}).expect(200);
    expect((await api(app, t.recruiter).get(`/recruitment/applications/${applicationId}`)).body.status).toBe('JOB_OFFERED');
    await api(app, t.recruiter).post(`/recruitment/offers/${offerId}/response`).send({ accepted: true }).expect(200);
    const hired = await api(app, t.recruiter).post(`/recruitment/offers/${offerId}/hire`).send({}).expect(200);
    expect(hired.body.employeeNo).toMatch(/^ADM-2027-\d{5}$/);
    employeeId = hired.body.id;
    await api(app, t.recruiter).post(`/recruitment/offers/${offerId}/hire`).send({}).expect(409);
    const d = (await api(app, t.recruiter).get(`/recruitment/applications/${applicationId}`)).body;
    expect(d.status).toBe('HIRED');
    const emp = (await api(app, t.groupHr).get(`/employees/${employeeId}`).expect(200)).body;
    expect(emp.employment.classification).toBe('PROBATIONARY');
    expect(emp.personal.email).toBe('liza.testcase@sample.adamco.test');
  });

  it('onboarding checklist is created; each team completes only its own tasks', async () => {
    const list = (await api(app, t.it).get('/onboarding').expect(200)).body;
    const c = list.find((x: { employee: { id: string } }) => x.employee.id === employeeId);
    expect(c.total).toBe(9);
    const itTask = c.tasks.find((x: { ownerGroup: string }) => x.ownerGroup === 'IT');
    const hrTask = c.tasks.find((x: { ownerGroup: string }) => x.ownerGroup === 'HR');
    expect(itTask.canComplete).toBe(true);
    expect(hrTask.canComplete).toBe(false);
    await api(app, t.it).post(`/onboarding/tasks/${hrTask.id}`).send({ status: 'DONE' }).expect(403);
    await api(app, t.it).post(`/onboarding/tasks/${itTask.id}`).send({ status: 'DONE', remarks: 'Account created' }).expect(200);
    const report = (await api(app, t.groupHr).get('/onboarding/report').expect(200)).body;
    expect(report.byGroup.IT.done).toBeGreaterThan(0);
  });

  it('analytics reflect the hire', async () => {
    const a = (await api(app, t.recruiter).get('/recruitment/analytics').expect(200)).body;
    expect(a.hired).toBeGreaterThanOrEqual(1);
    expect(a.totalApplicants).toBeGreaterThan(a.hired);
  });

  describe('company property', () => {
    it('issues, blocks double issue, lets the employee acknowledge, and records the return', async () => {
      const adm = await companyId('ADM');
      const a = await api(app, t.adminSvc).post('/assets').send({ companyId: adm, assetTag: 'TEST-0001', category: 'LAPTOP', description: 'Test laptop' }).expect(201);
      await api(app, t.adminSvc).post('/assets').send({ companyId: adm, assetTag: 'TEST-0001', category: 'LAPTOP', description: 'Dup' }).expect(409);
      const me = (await api(app, t.employee).get('/auth/me')).body;
      const iss = await api(app, t.adminSvc).post(`/assets/${a.body.id}/issue`).send({ employeeId: me.employeeId }).expect(201);
      await api(app, t.adminSvc).post(`/assets/${a.body.id}/issue`).send({ employeeId: employeeId }).expect(409);
      const mine = (await api(app, t.employee).get(`/assets/employee/${me.employeeId}`).expect(200)).body;
      expect(mine.some((x: { assetTag: string }) => x.assetTag === 'TEST-0001')).toBe(true);
      await api(app, t.employee).post(`/assets/assignments/${iss.body.id}/acknowledge`).expect(200);
      await api(app, t.employee).get(`/assets/employee/${employeeId}`).expect(404);
      await api(app, t.hrOfficer).post(`/assets/assignments/${iss.body.id}/return`).send({ condition: 'Good' }).expect(403);
      await api(app, t.adminSvc).post(`/assets/assignments/${iss.body.id}/return`).send({ condition: 'Good' }).expect(200);
      const after = (await api(app, t.adminSvc).get('/assets?q=TEST-0001')).body[0];
      expect(after.status).toBe('AVAILABLE');
    });
  });
});
