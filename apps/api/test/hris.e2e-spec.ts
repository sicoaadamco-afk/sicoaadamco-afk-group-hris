/**
 * End-to-end checks for Phases 1–2 against a real PostgreSQL database:
 * authentication, access scoping per company/department/team/self,
 * maker–checker approvals, segregation of duties, audit trail integrity
 * and the employee master file.
 */
import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { api, createApp, login, PASSWORD } from './helpers';

const U = {
  admin: 'admin@sample.adamco.test',
  groupHr: 'group.hr@sample.adamco.test',
  hrManager: 'hr.manager@sample.adamco.test',
  hrOfficer: 'hr.officer@sample.adamco.test',
  fincoHr: 'finco.hr@sample.adamco.test',
  treasuryHead: 'treasury.head@sample.adamco.test',
  salesSup: 'sales.supervisor@sample.adamco.test',
  employee: 'employee@sample.adamco.test',
  mgmt: 'management@sample.adamco.test',
};

let app: INestApplication;
let pg: Client;
const tokens: Record<string, string> = {};
let companies: { id: string; code: string }[];

beforeAll(async () => {
  app = await createApp();
  pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  for (const [k, email] of Object.entries(U)) tokens[k] = await login(app, email);
  companies = (await api(app, tokens.groupHr).get('/companies')).body;
});

afterAll(async () => {
  await pg.end();
  await app.close();
});

const companyId = (code: string) => companies.find((c) => c.code === code)!.id;

describe('authentication', () => {
  it('health check is public, everything else needs a session', async () => {
    await api(app).get('/health').expect(200);
    await api(app).get('/employees').expect(401);
  });

  it('rejects wrong passwords with a generic message and locks after repeated failures', async () => {
    const email = U.mgmt;
    for (let i = 0; i < 4; i++) {
      const r = await api(app).post('/auth/login').send({ email, password: 'wrong-Password-1!' }).expect(401);
      expect(r.body.message).toBe('Invalid email or password');
    }
    await api(app).post('/auth/login').send({ email, password: 'wrong-Password-1!' }).expect(401);
    const locked = await api(app).post('/auth/login').send({ email, password: PASSWORD }).expect(401);
    expect(locked.body.message).toMatch(/locked/i);
    // An administrator can unlock the account.
    const users = (await api(app, tokens.admin).get('/users?q=management').expect(200)).body.items;
    const target = users.find((u: { email: string }) => u.email === email);
    await api(app, tokens.admin).post(`/users/${target.id}/unlock`).expect(200);
    await login(app, email);
  });

  it('requires the CSRF header on cookie-authenticated writes', async () => {
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/auth/login').send({ email: U.hrOfficer, password: PASSWORD }).expect(200);
    await agent.get('/api/employees?pageSize=1').expect(200);
    await agent.post('/api/auth/logout').expect(403);
    await agent.post('/api/auth/logout').set('x-hris-csrf', '1').expect(204);
    await agent.get('/api/employees?pageSize=1').expect(401);
  });

  it('forces a password change for new users and enforces the password policy', async () => {
    const created = await api(app, tokens.admin)
      .post('/users')
      .send({ email: 'new.user@sample.adamco.test', displayName: 'New User', roles: [{ roleCode: 'MANAGEMENT_VIEWER', scope: 'GROUP' }] })
      .expect(201);
    const temp = created.body.temporaryPassword;
    const t = await login(app, 'new.user@sample.adamco.test', temp);
    const blocked = await api(app, t).get('/employees').expect(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    await api(app, t).post('/auth/change-password').send({ currentPassword: temp, newPassword: 'short' }).expect(400);
    await api(app, t).post('/auth/change-password').send({ currentPassword: temp, newPassword: temp }).expect(400);
    await api(app, t).post('/auth/change-password').send({ currentPassword: temp, newPassword: 'Brand-New-Pass#2026' }).expect(200);
    // The old session was signed out by the password change.
    await api(app, t).get('/auth/me').expect(401);
    const t2 = await login(app, 'new.user@sample.adamco.test', 'Brand-New-Pass#2026');
    await api(app, t2).get('/employees?pageSize=1').expect(200);
  });

  it('a deactivated user loses access immediately', async () => {
    const t = await login(app, 'new.user@sample.adamco.test', 'Brand-New-Pass#2026');
    const users = (await api(app, tokens.admin).get('/users?q=new.user').expect(200)).body.items;
    await api(app, tokens.admin).patch(`/users/${users[0].id}`).send({ isActive: false }).expect(200);
    await api(app, t).get('/employees?pageSize=1').expect(401);
  });
});

describe('multi-company access scoping', () => {
  it('group HR sees every company; a company HR manager sees only theirs', async () => {
    const all = (await api(app, tokens.groupHr).get('/employees?pageSize=200').expect(200)).body;
    const fin = (await api(app, tokens.fincoHr).get('/employees?pageSize=200').expect(200)).body;
    expect(new Set(all.items.map((e: { companyCode: string }) => e.companyCode)).size).toBe(4);
    expect(fin.total).toBeGreaterThan(0);
    expect(fin.items.every((e: { companyCode: string }) => e.companyCode === 'FIN')).toBe(true);
    const fincoCompanies = (await api(app, tokens.fincoHr).get('/companies').expect(200)).body;
    expect(fincoCompanies.map((c: { code: string }) => c.code)).toEqual(['FIN']);
  });

  it('out-of-scope records look like they do not exist', async () => {
    const adm = (await api(app, tokens.groupHr).get(`/employees?companyId=${companyId('ADM')}&pageSize=1`)).body.items[0];
    await api(app, tokens.fincoHr).get(`/employees/${adm.id}`).expect(404);
    await api(app, tokens.fincoHr).post(`/employees/${adm.id}/gov-ids/reveal`).expect(404);
  });

  it('a department head sees only their department', async () => {
    const r = (await api(app, tokens.treasuryHead).get('/employees?pageSize=200').expect(200)).body;
    expect(r.total).toBeGreaterThan(0);
    expect(r.items.every((e: { departmentName: string }) => e.departmentName === 'Treasury')).toBe(true);
    const dash = (await api(app, tokens.treasuryHead).get('/dashboard').expect(200)).body;
    expect(dash.kpis.totalEmployees).toBeLessThanOrEqual(r.total);
  });

  it('a supervisor sees only their reporting line', async () => {
    const r = (await api(app, tokens.salesSup).get('/employees?pageSize=200').expect(200)).body;
    const me = (await api(app, tokens.salesSup).get('/auth/me')).body;
    expect(r.total).toBeGreaterThan(0);
    for (const e of r.items) expect(e.supervisorId).toBe(me.employeeId);
  });

  it('an employee uses self-service only', async () => {
    await api(app, tokens.employee).get('/employees').expect(403);
    await api(app, tokens.employee).get('/dashboard').expect(403);
    const me = (await api(app, tokens.employee).get('/me/profile').expect(200)).body.employee;
    expect(me.personal.restricted).toBeUndefined();
    expect(me.govIds.sss.masked).toMatch(/^•••• \d{4}$/);
    expect(me.can.requestChange).toBe(false);
  });
});

describe('sensitive data', () => {
  it('government numbers are encrypted at rest and shown masked', async () => {
    const { rows } = await pg.query('select sss_enc, sss_last4 from employee_gov_ids where sss_enc is not null limit 1');
    expect(rows[0].sss_enc).toMatch(/^v1\./);
    expect(rows[0].sss_enc).not.toContain(rows[0].sss_last4);
  });

  it('revealing full numbers needs permission and is audited', async () => {
    const e = (await api(app, tokens.hrOfficer).get('/employees?pageSize=1').expect(200)).body.items[0];
    const r = await api(app, tokens.hrOfficer).post(`/employees/${e.id}/gov-ids/reveal`).expect(200);
    expect(r.body.sss ?? r.body.tin).toBeTruthy();
    const { rows } = await pg.query(`select 1 from audit_logs where action = 'employee.govid.reveal' and entity_id = $1`, [e.id]);
    expect(rows.length).toBe(1);
    await api(app, tokens.mgmt).post(`/employees/${e.id}/gov-ids/reveal`).expect(403);
  });

  it('viewers without personal-data permission get restricted profiles', async () => {
    const e = (await api(app, tokens.mgmt).get('/employees?pageSize=1').expect(200)).body.items[0];
    const d = (await api(app, tokens.mgmt).get(`/employees/${e.id}`).expect(200)).body;
    expect(d.personal.restricted).toBe(true);
    expect(d.personal.birthDate).toBeUndefined();
    expect(d.personal.address).toBeUndefined();
  });
});

describe('employee master file', () => {
  let newId: string;
  let ref: Record<string, string>;

  beforeAll(async () => {
    const depts = (await api(app, tokens.hrOfficer).get(`/departments?companyId=${companyId('ADM')}`)).body;
    const locs = (await api(app, tokens.hrOfficer).get(`/locations?companyId=${companyId('ADM')}`)).body;
    const finDepts = (await api(app, tokens.groupHr).get(`/departments?companyId=${companyId('FIN')}`)).body;
    ref = { dept: depts.find((d: { code: string }) => d.code === 'MIS').id, loc: locs[0].id, finDept: finDepts[0].id };
  });

  const base = () => ({
    personal: { firstName: 'Test', lastName: 'Hire', birthDate: '1995-05-05', gender: 'FEMALE', mobile: '09171234567', email: 'test.hire@sample.adamco.test' },
    employment: { companyId: companyId('ADM'), departmentId: ref.dept, locationId: ref.loc, classification: 'PROBATIONARY', status: 'ACTIVE', dateHired: '2026-12-01' },
    govIds: { sss: '34-1234567-8', tin: '123-456-789-000' },
  });

  it('creates an employee with a company-coded number and a hire record', async () => {
    const r = await api(app, tokens.hrOfficer).post('/employees').send(base()).expect(201);
    expect(r.body.employeeNo).toMatch(/^ADM-2026-\d{5}$/);
    newId = r.body.id;
    const h = (await api(app, tokens.hrOfficer).get(`/employees/${newId}/history`).expect(200)).body;
    expect(h[0].movementType).toBe('HIRE');
    const d = (await api(app, tokens.hrOfficer).get(`/employees/${newId}`).expect(200)).body;
    expect(d.govIds.sss.masked).toBe('•••• 5678');
    expect(d.monitoring.probationEndDate).toBe('2027-06-01');
  });

  it('validates references and business rules', async () => {
    const wrongCompany = base();
    wrongCompany.employment.departmentId = ref.finDept;
    await api(app, tokens.hrOfficer).post('/employees').send(wrongCompany).expect(400);
    const contract = base();
    contract.employment.classification = 'CONTRACTUAL';
    const r = await api(app, tokens.hrOfficer).post('/employees').send(contract).expect(400);
    expect(r.body.message).toMatch(/contract end date/);
    const badSss = base();
    badSss.govIds.sss = '123';
    await api(app, tokens.hrOfficer).post('/employees').send(badSss).expect(400);
    const extra = { ...base(), salary: 999999 };
    await api(app, tokens.hrOfficer).post('/employees').send(extra).expect(400);
    // A company-scoped officer cannot create in another company.
    const other = base();
    other.employment.companyId = companyId('FIN');
    other.employment.departmentId = ref.finDept;
    other.employment.locationId = undefined as unknown as string;
    await api(app, tokens.hrOfficer).post('/employees').send(other).expect(403);
  });

  it('uses optimistic locking for personal-data edits', async () => {
    const d = (await api(app, tokens.hrOfficer).get(`/employees/${newId}`)).body;
    const r = await api(app, tokens.hrOfficer).patch(`/employees/${newId}/personal`).send({ ...d.personal, mobile: '09181234567', version: d.version }).expect(200);
    expect(r.body.version).toBe(d.version + 1);
    await api(app, tokens.hrOfficer).patch(`/employees/${newId}/personal`).send({ ...d.personal, mobile: '09191234567', version: d.version }).expect(409);
    const { rows } = await pg.query(`select before, after from audit_logs where action = 'employee.personal.update' and entity_id = $1`, [newId]);
    expect(rows[0].before).toEqual({ mobile: '09171234567' });
    expect(rows[0].after).toEqual({ mobile: '09181234567' });
  });

  it('nobody can edit their own record', async () => {
    const me = (await api(app, tokens.hrOfficer).get('/auth/me')).body;
    const d = (await api(app, tokens.hrOfficer).get(`/employees/${me.employeeId}`).expect(200)).body;
    expect(d.can.updatePersonal).toBe(false);
    await api(app, tokens.hrOfficer).patch(`/employees/${me.employeeId}/personal`).send({ ...d.personal, version: d.version }).expect(403);
    await api(app, tokens.hrOfficer).post(`/employees/${me.employeeId}/change-requests`).send({ changeType: 'EMPLOYMENT', movementType: 'PROMOTION', employment: { status: 'ON_LEAVE' }, reason: 'self promotion' }).expect(403);
  });

  it('records cannot be hard-deleted, even directly in the database', async () => {
    await expect(pg.query('delete from employees where id = $1', [newId])).rejects.toThrow(/cannot be deleted/);
  });

  it('exports the masterlist to Excel within scope', async () => {
    const r = await api(app, tokens.fincoHr).get('/employees/export.xlsx').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(r.status).toBe(200);
    expect((r.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('filters employees with incomplete 201 files', async () => {
    const r = (await api(app, tokens.groupHr).get('/employees?incomplete201=true&pageSize=5').expect(200)).body;
    expect(r.total).toBeGreaterThan(0);
    const c = (await api(app, tokens.groupHr).get(`/employees/${r.items[0].id}/documents/completeness`).expect(200)).body;
    expect(c.missing.length + c.expired.length).toBeGreaterThan(0);
  });

  it('returns the org chart and manpower complement', async () => {
    const chart = (await api(app, tokens.groupHr).get(`/employees/org-chart?companyId=${companyId('ATECH')}`).expect(200)).body;
    expect(chart.nodes.length).toBeGreaterThan(5);
    expect(chart.nodes.some((n: { parentId: string | null }) => n.parentId === null)).toBe(true);
    const pos = (await api(app, tokens.groupHr).get(`/positions?companyId=${companyId('ADM')}`).expect(200)).body;
    expect(pos.totals.approved).toBeGreaterThan(pos.totals.actual - pos.totals.overComplement - 1);
    expect(pos.items[0]).toHaveProperty('vacancies');
  });

  describe('maker–checker approvals', () => {
    it('officer requests, manager approves, history and audit are written', async () => {
      const cr = await api(app, tokens.hrOfficer)
        .post(`/employees/${newId}/change-requests`)
        .send({ changeType: 'EMPLOYMENT', movementType: 'REGULARIZATION', effectiveDate: '2027-06-01', employment: { classification: 'REGULAR', regularizationDate: '2027-06-01' }, reason: 'Passed probationary evaluation' })
        .expect(201);
      // The record is unchanged until approved.
      expect((await api(app, tokens.hrOfficer).get(`/employees/${newId}`)).body.employment.classification).toBe('PROBATIONARY');
      // Officers are makers, not checkers.
      await api(app, tokens.hrOfficer).post(`/change-requests/${cr.body.id}/approve`).send({}).expect(403);
      // A second pending request of the same type is refused.
      await api(app, tokens.hrOfficer)
        .post(`/employees/${newId}/change-requests`)
        .send({ changeType: 'EMPLOYMENT', movementType: 'STATUS_CHANGE', employment: { status: 'ON_LEAVE' }, reason: 'Second request' })
        .expect(409);
      const res = (await api(app, tokens.hrManager).get('/change-requests?status=PENDING').expect(200)).body;
      expect(res.items.find((x: { id: string }) => x.id === cr.body.id).canDecide).toBe(true);
      expect(Object.values(res.labels).length).toBeGreaterThan(0);
      await api(app, tokens.hrManager).post(`/change-requests/${cr.body.id}/approve`).send({ remarks: 'OK' }).expect(200);
      const d = (await api(app, tokens.hrOfficer).get(`/employees/${newId}`)).body;
      expect(d.employment.classification).toBe('REGULAR');
      const h = (await api(app, tokens.hrOfficer).get(`/employees/${newId}/history`)).body;
      expect(h[0].movementType).toBe('REGULARIZATION');
      const { rows } = await pg.query(`select approval_ref from audit_logs where action = 'employee.employment.update' and entity_id = $1`, [newId]);
      expect(rows[0].approval_ref).toBe(cr.body.referenceNo);
    });

    it('the requester can never approve their own request', async () => {
      const cr = await api(app, tokens.hrManager)
        .post(`/employees/${newId}/change-requests`)
        .send({ changeType: 'EMPLOYMENT', movementType: 'STATUS_CHANGE', employment: { status: 'ON_LEAVE' }, reason: 'Medical leave approved' })
        .expect(201);
      const r = await api(app, tokens.hrManager).post(`/change-requests/${cr.body.id}/approve`).send({}).expect(403);
      expect(r.body.message).toMatch(/Segregation of duties/);
      await api(app, tokens.groupHr).post(`/change-requests/${cr.body.id}/reject`).send({ remarks: 'Not supported by documents' }).expect(200);
    });

    it('government number changes go through approval and stay encrypted', async () => {
      const cr = await api(app, tokens.hrOfficer).post(`/employees/${newId}/change-requests`).send({ changeType: 'GOV_IDS', govIds: { pagibig: '1234-5678-9012' }, reason: 'Submitted Pag-IBIG MID' }).expect(201);
      const { rows } = await pg.query('select after from change_requests where id = $1', [cr.body.id]);
      expect(JSON.stringify(rows[0].after)).not.toContain('1234-5678-9012');
      await api(app, tokens.hrManager).post(`/change-requests/${cr.body.id}/approve`).send({}).expect(200);
      const shown = (await api(app, tokens.hrOfficer).post(`/employees/${newId}/gov-ids/reveal`).expect(200)).body;
      expect(shown.pagibig).toBe('1234-5678-9012');
    });

    it('intercompany transfer keeps history under the original legal entity', async () => {
      const finDepts = (await api(app, tokens.groupHr).get(`/departments?companyId=${companyId('FIN')}`)).body;
      const cr = await api(app, tokens.groupHr)
        .post(`/employees/${newId}/change-requests`)
        .send({ changeType: 'EMPLOYMENT', movementType: 'INTERCOMPANY_TRANSFER', employment: { companyId: companyId('FIN'), departmentId: finDepts[0].id, locationId: null, positionId: null }, reason: 'Assigned to Ada Finco' })
        .expect(201);
      // A company-scoped ADAMCO manager cannot move someone into Ada Finco.
      await api(app, tokens.hrManager).post(`/change-requests/${cr.body.id}/approve`).send({}).expect(403);
      const ghr2 = await login(app, U.admin);
      await api(app, ghr2).post(`/change-requests/${cr.body.id}/approve`).send({}).expect(200);
      const h = (await api(app, tokens.groupHr).get(`/employees/${newId}/history`)).body;
      expect(h.map((x: { companyCode: string }) => x.companyCode)).toEqual(expect.arrayContaining(['ADM', 'FIN']));
      await api(app, tokens.hrManager).get(`/employees/${newId}`).expect(404);
      await api(app, tokens.fincoHr).get(`/employees/${newId}`).expect(200);
    });
  });
});

describe('documents', () => {
  let empId: string;
  beforeAll(async () => {
    empId = (await api(app, tokens.hrOfficer).get('/employees?pageSize=1&q=Santos').expect(200)).body.items[0].id;
  });

  it('accepts PDFs, rejects other content and replaces instead of deleting', async () => {
    const types = (await api(app, tokens.hrOfficer).get('/document-types')).body;
    const train = types.find((t: { code: string }) => t.code === 'TRAINING_CERT').id;
    await api(app, tokens.hrOfficer).post(`/employees/${empId}/documents`).field('documentTypeId', train).attach('file', Buffer.from('MZ fake exe'), 'cert.pdf').expect(400);
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
    await api(app, tokens.hrOfficer).post(`/employees/${empId}/documents`).field('documentTypeId', train).attach('file', pdf, 'cert.pdf').expect(201);
    const v2 = await api(app, tokens.hrOfficer).post(`/employees/${empId}/documents`).field('documentTypeId', train).attach('file', pdf, 'cert-v2.pdf').expect(201);
    expect(v2.body.version).toBe(2);
    const all = (await api(app, tokens.hrOfficer).get(`/employees/${empId}/documents?history=true`)).body.filter((d: { documentTypeId: string }) => d.documentTypeId === train);
    expect(all.length).toBe(2);
    expect(all.filter((d: { supersededAt: string | null }) => d.supersededAt).length).toBe(1);
  });

  it('hides sensitive documents from users without that permission and audits downloads', async () => {
    const officerDocs = (await api(app, tokens.hrOfficer).get(`/employees/${empId}/documents`)).body;
    expect(officerDocs.some((d: { isSensitive: boolean }) => d.isSensitive)).toBe(false);
    const mgrDocs = (await api(app, tokens.hrManager).get(`/employees/${empId}/documents`)).body;
    const sensitive = mgrDocs.find((d: { isSensitive: boolean }) => d.isSensitive);
    if (sensitive) await api(app, tokens.hrOfficer).get(`/documents/${sensitive.id}/download`).expect(404);
    const plain = officerDocs[0];
    const r = await api(app, tokens.hrOfficer).get(`/documents/${plain.id}/download`).expect(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    const { rows } = await pg.query(`select 1 from audit_logs where action = 'document.download' and entity_id = $1`, [plain.id]);
    expect(rows.length).toBe(1);
  });
});

describe('security administration and audit trail', () => {
  it('HR administrators cannot manage system access; admins cannot change their own roles', async () => {
    await api(app, tokens.groupHr).post('/users').send({ email: 'x@sample.adamco.test', displayName: 'X', roles: [] }).expect(403);
    const me = (await api(app, tokens.admin).get('/auth/me')).body;
    await api(app, tokens.admin).put(`/users/${me.id}/roles`).send({ roles: [] }).expect(403);
  });

  it('scope rules are validated when granting roles', async () => {
    await api(app, tokens.admin)
      .post('/users')
      .send({ email: 'bad.scope@sample.adamco.test', displayName: 'Bad', roles: [{ roleCode: 'HR_OFFICER', scope: 'COMPANY' }] })
      .expect(400);
  });

  it('the audit trail is append-only at the database level', async () => {
    await expect(pg.query(`update audit_logs set action = 'tampered' where id = (select min(id) from audit_logs)`)).rejects.toThrow(/append-only/);
    await expect(pg.query('delete from audit_logs')).rejects.toThrow(/append-only/);
    const log = (await api(app, tokens.groupHr).get('/audit-logs?action=auth.login').expect(200)).body;
    expect(log.total).toBeGreaterThan(0);
  });

  it('audit entries never contain password hashes or encrypted IDs', async () => {
    const { rows } = await pg.query(`select count(*)::int n from audit_logs where before::text like '%$2a$%' or after::text like '%$2a$%' or after::text like '%"v1.%'`);
    expect(rows[0].n).toBe(0);
  });
});
