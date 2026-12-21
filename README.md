# Group HRIS

A hire-to-retire HR information system for the ADAMCO group: **ADAMCO** (parent), **Ada Finco**, **ALSI** and **ADATECH**.

This branch delivers **Phase 1 (foundation)** and **Phase 2 (employee management)** from the project specification, plus the **HR Overview dashboard**. The later phases (recruitment, attendance, leave, payroll, performance, training, employee relations, separation, reporting) appear in the menu as "coming in Phase N" and are not built yet.

| | |
|---|---|
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS, Recharts |
| Backend | NestJS 10, TypeScript, REST |
| Database | PostgreSQL 16, Drizzle ORM with SQL migrations |
| Auth | Short-lived JWT in httpOnly cookies, rotating refresh sessions |
| Tests | 31 end-to-end API tests against a real PostgreSQL database |

> **ORM note:** the specification asks for "Prisma ORM or equivalent". This project uses **Drizzle ORM**. It is pure TypeScript and needs no native engine download. Migrations are plain SQL files in `apps/api/drizzle/` that your DBA can read and review.

---

## What's included

### Phase 1: Foundation
- **Sign-in and sessions:**
  - 15-minute access tokens with refresh-token rotation.
  - Sessions end after 30 minutes idle or 12 hours in total.
  - Accounts lock after 5 failed sign-ins.
  - The CSRF header is required on cookie-authenticated writes.
- **Passwords:**
  - At least 12 characters, with upper and lower case letters, a number and a symbol.
  - Cannot contain the email name or reuse any of the last 5 passwords.
  - New users must change their temporary password at first sign-in.
  - Changing a password signs out every other session.
- **Role-based access control:** the 14 roles from the specification, with 23 permissions. Each role assignment carries a **scope**:

  | Scope | Reach |
  |---|---|
  | `GROUP` | Every company |
  | `COMPANY` | One legal entity |
  | `DEPARTMENT` | One department |
  | `TEAM` | The user's reporting line (direct and indirect reports) |
  | `SELF` | The user's own record |

  Records outside a user's scope return *404 Not Found*, so their existence isn't disclosed.
- **Organization setup:**
  - Companies and subsidiaries.
  - Divisions and departments.
  - Branches, warehouses, plants, farms, laboratories and field sites.
  - Salary grades.
  - Configurable lists: classifications, statuses, movement types and more. Business rules such as probation length or which statuses count as headcount live in these lists, not in code.
- **Audit trail:**
  - Records who, when, what, the before and after values, the approval reference, remarks and IP address.
  - **Append-only, enforced by database triggers.** UPDATE, DELETE and TRUNCATE are rejected even for the application's own database account.

### Phase 2: Employee management
- **Employee master file:**
  - Employee numbers are assigned automatically per company and hire year (`ADM-2026-00012`).
  - Personal, employment and statutory information.
  - Search, filters and an Excel export of the masterlist.
- **Government numbers (SSS, PhilHealth, Pag-IBIG, TIN):**
  - Encrypted with AES-256-GCM and shown masked (`•••• 1234`).
  - Seeing the full numbers needs a permission, and every view is audited.
- **Maker-checker approvals:** changes to employment status, classification, company or department transfers, position, supervisor, salary grade, key dates and government numbers go through a change request. Segregation of duties is enforced:
  - The requester cannot approve their own request.
  - Nobody can request, edit or approve changes to their own record.
  - A company-scoped approver cannot move someone into another company.
  - Optimistic locking stops two people from overwriting each other.
- **Employment history:** every hire, regularization, transfer, promotion and separation is recorded under the legal entity at that time. History stays intact across intercompany transfers.
- **201 file:**
  - Document upload, with the type checked from file content (PDF, JPG, PNG, DOCX).
  - New versions replace old ones, which are kept.
  - Sensitive document types (medical, disciplinary) are hidden from users without that permission.
  - Expiry dates are tracked, and downloads are audited.
- **Monitoring:** 201-file completeness, probation review due dates, contract expirations and documents nearing expiry.
- **Positions and manpower complement:** approved headcount vs. actual, vacancies, over-complement and utilization.
- **Organization chart:** reporting lines, with open positions listed beside them.
- **No hard deletes:** employees are archived, and a database trigger blocks deletes on employee records.
- **Employee self-service:** a separate, simple interface where employees see their own profile, masked government numbers and non-sensitive documents.

### HR Overview dashboard
The dashboard can be filtered by company and department. It shows:
- **Headline numbers:** employees, new hires (30 days), open positions and pending approvals.
- **Workforce mix:** distribution by company, top departments by headcount, and the split by classification.
- **Pending HR activities:** probation reviews due, contracts expiring, incomplete 201 files and documents expiring.

### Your recommended features
| Recommendation | Status |
|---|---|
| Employee 201 file tracker | ✅ Completeness %, missing and expired items, dashboard count and filter |
| Manpower complement monitoring | ✅ Manpower page and dashboard "Open positions" |
| Contract and regularization monitoring | ✅ Due dates on the employee page and dashboard lists |
| HR compliance monitoring | ◐ Required documents and expiries tracked; training and statutory remittance checks come with Phases 5–6 |
| Employee accountability (assets) | ⏳ Not built yet. Proposed for Phase 3 (onboarding) together with Phase 8 clearance |
| Segregation of duties | ✅ Maker-checker on master-file changes; HR roles cannot manage system access; nobody edits their own record or roles |
| Master-file change authorization | ✅ Change requests with approval reference in the audit trail |
| Access termination on separation | ◐ Deactivating a user revokes all sessions immediately; automatic triggering from separation comes with Phase 8 |
| Historical records across subsidiaries | ✅ Employment history keeps the legal entity per period |
| Payroll reconciliations | ⏳ Phase 5 |

---

## Quick start (local development)

You need Node.js 22 and PostgreSQL 16.

```bash
# 1. Database
createuser -P hris            # password: hris (development only)
createdb -O hris hris

# 2. Configure the API
cp apps/api/.env.example apps/api/.env
#    fill JWT_SECRET (openssl rand -base64 48) and DATA_ENCRYPTION_KEY (openssl rand -base64 32)

# 3. Install, migrate, load sample data
npm install
npm run db:migrate
npm run db:seed

# 4. Run (two terminals)
npm run dev:api               # http://localhost:4000/api
npm run dev:web               # http://localhost:3000
```

### Sample accounts
The sample data has about 230 fictitious employees across the four companies. These users share the password in `SEED_PASSWORD` (default `ChangeMe#2026hris`) and must change it at first sign-in:

| Email | Role and scope |
|---|---|
| `admin@sample.adamco.test` | Super Administrator (IT), all companies |
| `group.hr@sample.adamco.test` | Group HR Administrator, all companies |
| `hr.manager@sample.adamco.test` | HR Manager (approver), ADAMCO |
| `hr.officer@sample.adamco.test` | HR Officer (maker), ADAMCO |
| `finco.hr@sample.adamco.test` | HR Manager, Ada Finco only |
| `treasury.head@sample.adamco.test` | Department Head, Treasury |
| `sales.supervisor@sample.adamco.test` | Supervisor, own team |
| `employee@sample.adamco.test` | Employee (self-service) |
| `management@sample.adamco.test` | Management Viewer, all companies |

To try maker-checker: sign in as **hr.officer**, open an employee and choose **Request employment change**. Then sign in as **hr.manager** and approve the request under **Approvals**.

### Tests
```bash
npm test     # creates a throwaway database "hris_test", migrates, seeds, runs 31 e2e tests
```
`TEST_PG_ADMIN_URL` sets the PostgreSQL connection the tests use. The default is `postgresql://hris:hris@localhost:5432/postgres`, and that account needs `CREATEDB`. The tests cover:
- authentication, lockout, CSRF and the forced password change
- company, department, team and self scoping
- encryption at rest and audited reveals
- maker-checker and segregation of duties
- intercompany transfer history
- document upload rules
- audit-trail immutability and the no-delete triggers

---

## Repository layout
```
apps/api                 NestJS service
  src/db/schema.ts       Database schema (Drizzle)
  drizzle/               SQL migrations (0001 adds audit/no-delete triggers and constraints)
  src/common/            Access scoping, audit, encryption, configurable rules, guards
  src/modules/           auth, org, positions, employees (+ documents, change requests), dashboard, security
  test/                  End-to-end tests
apps/web                 Next.js app
  src/app/(hr)/          HR workspace: dashboard, employees, org chart, manpower, approvals, admin
  src/app/(ess)/me       Employee self-service
docs/                    API reference, administrator guide, deployment guide
```

## Documentation
- [API reference](docs/API.md)
- [Administrator guide](docs/ADMIN-GUIDE.md): roles and scopes, approvals, settings, user access
- [Deployment guide](docs/DEPLOYMENT.md): Docker, production checklist, backups and encryption-key handling

## Roadmap
Each phase below will be delivered and verified the same way as Phases 1–2.

| Phase | Scope |
|---|---|
| 3 | Recruitment and onboarding: requisitions, applicant tracking, hiring approvals, onboarding checklists, asset accountability |
| 4 | Timekeeping and leave |
| 5 | Payroll, benefits and loans |
| 6 | Performance and development |
| 7 | Employee relations and movement |
| 8 | Separation and retirement |
| 9 | Reporting and analytics |
| 10 | Testing and deployment |
