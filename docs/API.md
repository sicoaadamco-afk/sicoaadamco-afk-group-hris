# API reference

Base path: `/api`. All endpoints return JSON unless noted. Authentication is by the `hris_at` httpOnly cookie that sign-in sets. API clients can instead send `Authorization: Bearer <accessToken>`.

When signed in by cookie, every `POST`, `PATCH` and `PUT` request must carry the header `x-hris-csrf: 1`.

Errors look like `{ "statusCode": 400, "message": "…" }`. A record outside your access scope returns `404`. A missing permission returns `403`.

List endpoints accept `page` and `pageSize` (max 200), and return `{ items, total, page, pageSize }`.

## Authentication
| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/auth/login` | public | `{ email, password }` → sets cookies; returns `{ accessToken, expiresAt, mustChangePassword }`. Rate-limited. |
| POST | `/auth/refresh` | refresh cookie | Rotates the refresh token. Ends idle sessions. |
| POST | `/auth/logout` | signed in | Revokes the session. |
| POST | `/auth/change-password` | signed in | `{ currentPassword, newPassword }`. Signs out other sessions. |
| POST | `/auth/password-policy/check` | public | `{ password, email? }` → `{ problems: [] }` |
| GET | `/auth/me` | signed in | Profile, effective permissions, role assignments |
| GET | `/auth/sessions` | signed in | Your active sessions |

## Organization
| Method | Path | Permission |
|---|---|---|
| GET | `/companies` | `org.read` (scoped) |
| POST, PATCH | `/companies`, `/companies/:id` | `org.manage` |
| GET | `/divisions?companyId=` | `org.read` |
| POST, PATCH | `/divisions`, `/divisions/:id` | `org.manage` (company-scoped) |
| GET | `/departments?companyId=` | `org.read` |
| POST, PATCH | `/departments`, `/departments/:id` | `org.manage` (company-scoped) |
| GET | `/locations?companyId=` | `org.read` |
| POST, PATCH | `/locations`, `/locations/:id` | `org.manage` (company-scoped) |
| GET | `/salary-grades` | `org.read` |
| POST, PATCH | `/salary-grades`, `/salary-grades/:id` | `settings.manage` |
| GET | `/lookups?category=` | signed in |
| POST, PATCH | `/lookups`, `/lookups/:id` | `settings.manage` |
| GET | `/document-types` | signed in |
| POST, PATCH | `/document-types`, `/document-types/:id` | `settings.manage` |

Lookup categories: `EMPLOYMENT_CLASSIFICATION`, `EMPLOYMENT_STATUS`, `CIVIL_STATUS`, `GENDER`, `MOVEMENT_TYPE`, `SEPARATION_TYPE`. The `meta` flags that drive business rules:

| Flag | Meaning |
|---|---|
| `countsAsActive` | The status counts in headcount |
| `separated` | The status is a separation |
| `probationMonths` | The classification has a probation period of this length |
| `requiresContractEnd` | The classification needs a contract end date |

## Positions
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/positions?companyId=&departmentId=` | `position.read` | Each position with `approvedHeadcount`, `actual`, `vacancies`, `overComplement` and `utilization`, plus `totals` |
| POST, PATCH | `/positions`, `/positions/:id` | `position.manage` | |

## Employees
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/employees` | `employee.read` | Filters: `q`, `companyId`, `departmentId`, `locationId`, `status` (comma list), `classification`, `incomplete201=true`, `includeArchived=true`, `sort` (name, employeeNo, dateHired, company, department), `dir` |
| GET | `/employees/export.xlsx` | `employee.read` + `report.export` | Masterlist with the same filters. Audited. |
| GET | `/employees/org-chart?companyId=` | `employee.read` | `{ nodes, vacancies }` |
| POST | `/employees` | `employee.create` | `{ personal, employment, govIds? }` → `{ id, employeeNo }` |
| GET | `/employees/:id` | `employee.read` | Personal fields only with `employee.personal.read`. Government IDs are always masked. `can` lists the actions open to you. |
| GET | `/employees/:id/history` | `employee.read` | Employment records |
| PATCH | `/employees/:id/personal` | `employee.update` | Personal fields plus `version` (optimistic lock, returns `409` if stale). Not allowed on your own record. |
| POST | `/employees/:id/gov-ids/reveal` | `employee.govid.read` | Full numbers. Audited. |
| POST | `/employees/:id/archive` | `employee.archive` | Separated employees only |
| POST | `/employees/:id/change-requests` | `changerequest.create` | `{ changeType: EMPLOYMENT, movementType, effectiveDate, employment: {…changed fields}, reason }` or `{ changeType: GOV_IDS, govIds, reason }` |
| GET | `/employees/:id/documents?history=true` | `document.read` (or self) | Sensitive types are hidden without `document.sensitive.read` |
| GET | `/employees/:id/documents/completeness` | `document.read` | |
| POST | `/employees/:id/documents` | `document.upload` | Multipart: `file`, `documentTypeId`, `issuedAt?`, `expiresAt?`, `remarks?` |
| GET | `/documents/:id/download` | document access | Streams the file. Audited. |

## Change requests (maker-checker)
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/change-requests?status=&employeeId=&mine=true` | `changerequest.create` or `approve` | Includes `canDecide`, `canCancel` and `labels` (names for ids) |
| POST | `/change-requests/:id/approve` | `changerequest.approve` | `{ remarks? }`. Not allowed on your own request or your own record. Fails with `409` if the record changed after the request was filed. |
| POST | `/change-requests/:id/reject` | `changerequest.approve` | `{ remarks }` (required) |
| POST | `/change-requests/:id/cancel` | requester | |

## Dashboard and self-service
| Method | Path | Permission |
|---|---|---|
| GET | `/dashboard?companyId=&departmentId=&locationId=` | `dashboard.view` + `employee.read` |
| GET | `/me/profile` | `self.view` |
| GET | `/me/documents` | `self.view` |

## Security administration
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/users?q=` | `user.read` | |
| POST | `/users` | `user.manage` | `{ email, displayName, employeeId?, roles: [{ roleCode, scope, companyId?, departmentId? }] }` → one-time `temporaryPassword` |
| PATCH | `/users/:id` | `user.manage` | `{ displayName?, isActive?, employeeId? }`. Deactivating revokes sessions. |
| PUT | `/users/:id/roles` | `user.manage` | Replaces assignments. You cannot change your own roles. |
| POST | `/users/:id/reset-password` | `user.manage` | One-time temporary password |
| POST | `/users/:id/unlock` | `user.manage` | |
| GET | `/roles`, `/permissions` | `user.read` | |
| POST | `/roles` | `role.manage` | |
| PUT | `/roles/:id` | `role.manage` | Not for `SUPER_ADMIN` or a role you hold |
| GET | `/audit-logs?action=&entity=&entityId=&user=&from=&to=` | `audit.read` | Company-scoped |
| GET | `/health` | public | Database check |
