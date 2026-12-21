# Administrator guide

## Who administers what
The system keeps HR work and system access apart (segregation of duties):

| Role | Typical holder | Does |
|---|---|---|
| Super Administrator | IT | Creates user accounts, assigns roles, resets passwords. Has every permission, so keep it to one or two people. |
| Group HR Administrator | Group HR head | Group-wide HR records, organization setup, settings and audit trail. **Cannot** create users or grant roles. |
| HR Manager | Company HR head | Approves master-file changes for their company, and can also file them |
| HR Officer | HR staff | Maintains records and files change requests (maker). Cannot approve. |
| Department Head / Supervisor | Line managers | Read-only view of their department or team |
| Management Viewer | Executives | Read-only, group-wide |
| Employee | Everyone | Self-service: own profile and documents |

The other specification roles are already defined so accounts can be prepared. Their modules arrive in later phases:
- Recruitment Officer
- Payroll Officer
- Timekeeping Officer
- Training Officer
- Employee Relations Officer
- Finance Personnel

## Scopes
Every role assignment has a scope, and a person can hold several assignments.

| Scope | Sees |
|---|---|
| All companies (`GROUP`) | Everything |
| One company (`COMPANY`) | One legal entity, e.g. the Ada Finco HR manager |
| One department (`DEPARTMENT`) | One department |
| Own reporting line (`TEAM`) | Direct and indirect reports. The user must be linked to an employee record. |
| Own record only (`SELF`) | Self-service. The user must be linked to an employee record. |

Example: an HR officer who is also an employee gets **HR Officer: ADAMCO** plus **Employee: Self**.

## Creating a user
1. **Users and roles → New user**
2. Enter the email and name, link the employee record, and add role assignments.
3. Share the one-time temporary password privately. The user must change it at first sign-in.

When someone leaves, **deactivate** their account. That signs them out of every session immediately. Accounts are never deleted, so the audit trail stays meaningful.

## Master-file changes and approvals
Personal and contact details are edited directly by HR, and each edit is audited. Everything with legal or payroll impact goes through **Request employment change** or **Government IDs → Request update**, and appears under **Approvals**:
- employment status
- classification
- company or department
- position
- supervisor
- salary grade
- regularization, contract and separation dates
- SSS, PhilHealth, Pag-IBIG and TIN

These rules are enforced by the system:
- The requester cannot approve their own request.
- Nobody can request or approve changes to their own record.
- Approving a move into another company needs approval rights for that company too.
- If the record changed after the request was filed, approval is refused. File a new request.

Approved changes update the employee record, add an entry to **Employment history**, and write an audit entry carrying the request's reference number.

## Settings
**Settings → Lists and rules** controls what the system counts and requires:

| List | Rule flags |
|---|---|
| Employment statuses | `{"countsAsActive": true}` counts in headcount; `{"separated": true}` marks separation and requires a separation date |
| Employment classifications | `{"probationMonths": 6}` drives probation review dates; `{"requiresContractEnd": true}` requires a contract end date |
| Movement types | Used on change requests and in the history |

**201 document types** set which documents make a complete 201 file, which ones expire (and are monitored), and which are sensitive. Sensitive documents are visible only to roles with *View sensitive documents*.

Codes cannot be changed once records use them. Deactivate an old value and add a new one instead.

## Audit trail
**Audit trail** lists sign-ins (successful and failed), lockouts, every create and update with before and after values, reveals of government numbers, document downloads, exports, approvals and role changes.

Entries cannot be edited or deleted. Database triggers block this even for the application itself.

## Data privacy notes (Data Privacy Act of 2012)
- **Least privilege:** grant the narrowest scope that does the job. Use *Management Viewer* for read-only executives rather than HR roles.
- **Protected data:** government numbers are encrypted, and full numbers show only on request, with logging. Personal details are hidden from roles without *View personal details*.
- **Documents:** uploaded documents are served only through the application, after a permission check, and every download is logged.
- **Record retention:** set a retention policy with your DPO before going live. Archived employee records are kept and are read-only.
