-- Reference data for the approval workflow engine. Safe to run on existing installs.
INSERT INTO permissions (code, module, description) VALUES
  ('workflow.manage', 'approvals', 'Configure approval workflows and reassign any pending approval')
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
INSERT INTO roles (code, name, description, is_system) VALUES
  ('MANAGEMENT_APPROVER', 'Authorized Management', 'Final approver for manpower requests, job offers, salary adjustments and transfers', true)
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN permissions p ON p.code IN ('dashboard.view', 'org.read', 'position.read', 'employee.read')
WHERE r.code = 'MANAGEMENT_APPROVER'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'workflow.manage' FROM roles r WHERE r.code IN ('SUPER_ADMIN', 'GROUP_HR_ADMIN')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Default approval routes from the specification. Administrators can change them in the app.
INSERT INTO workflow_definitions (transaction_type, name, steps) VALUES
  ('LEAVE', 'Leave: supervisor, then HR', '[{"name":"Immediate supervisor","approver":{"type":"SUPERVISOR"}},{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_OFFICER,HR_MANAGER,GROUP_HR_ADMIN"}}]'),
  ('OVERTIME', 'Overtime: supervisor, department head, HR', '[{"name":"Supervisor","approver":{"type":"SUPERVISOR"}},{"name":"Department head","approver":{"type":"DEPARTMENT_HEAD"}},{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_OFFICER,HR_MANAGER,TIMEKEEPING_OFFICER,GROUP_HR_ADMIN"}}]'),
  ('OFFICIAL_BUSINESS', 'Official business: supervisor', '[{"name":"Immediate supervisor","approver":{"type":"SUPERVISOR"}}]'),
  ('ATTENDANCE_CORRECTION', 'Attendance correction: supervisor, then timekeeping', '[{"name":"Immediate supervisor","approver":{"type":"SUPERVISOR"}},{"name":"Timekeeping","approver":{"type":"ROLE","roleCode":"TIMEKEEPING_OFFICER,HR_OFFICER,HR_MANAGER,GROUP_HR_ADMIN"}}]'),
  ('MANPOWER_REQUEST', 'Manpower request: department head, HR, management', '[{"name":"Department head","approver":{"type":"DEPARTMENT_HEAD"}},{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Authorized management","approver":{"type":"ROLE","roleCode":"MANAGEMENT_APPROVER"}}]'),
  ('JOB_OFFER', 'Job offer: HR manager, management', '[{"name":"HR manager","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Authorized management","approver":{"type":"ROLE","roleCode":"MANAGEMENT_APPROVER"}}]'),
  ('PAYROLL_RUN', 'Payroll run: HR review, Finance approval', '[{"name":"HR review","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Finance approval","approver":{"type":"ROLE","roleCode":"FINANCE_PERSONNEL"}}]'),
  ('LOAN', 'Employee loan: HR, Finance', '[{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Finance","approver":{"type":"ROLE","roleCode":"FINANCE_PERSONNEL"}}]'),
  ('SALARY_ADJUSTMENT', 'Salary adjustment: HR, Finance, management', '[{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Finance","approver":{"type":"ROLE","roleCode":"FINANCE_PERSONNEL"}},{"name":"Authorized management","approver":{"type":"ROLE","roleCode":"MANAGEMENT_APPROVER"}}]'),
  ('MOVEMENT', 'Employee movement: department head, HR, management', '[{"name":"Department head","approver":{"type":"DEPARTMENT_HEAD"}},{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Authorized management","approver":{"type":"ROLE","roleCode":"MANAGEMENT_APPROVER"}}]'),
  ('TRAINING_REQUEST', 'Training request: supervisor, training officer', '[{"name":"Immediate supervisor","approver":{"type":"SUPERVISOR"}},{"name":"Training and development","approver":{"type":"ROLE","roleCode":"TRAINING_OFFICER,HR_MANAGER,GROUP_HR_ADMIN"}}]'),
  ('EVALUATION', 'Performance evaluation: department head, HR', '[{"name":"Department head","approver":{"type":"DEPARTMENT_HEAD"}},{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}}]'),
  ('DISCIPLINARY_DECISION', 'Disciplinary decision: HR manager, management', '[{"name":"HR manager","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Authorized management","approver":{"type":"ROLE","roleCode":"MANAGEMENT_APPROVER"}}]'),
  ('RESIGNATION', 'Resignation: supervisor, HR', '[{"name":"Immediate supervisor","approver":{"type":"SUPERVISOR"}},{"name":"HR","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}}]'),
  ('FINAL_PAY', 'Final pay: HR manager, Finance', '[{"name":"HR manager","approver":{"type":"ROLE","roleCode":"HR_MANAGER,GROUP_HR_ADMIN"}},{"name":"Finance","approver":{"type":"ROLE","roleCode":"FINANCE_PERSONNEL"}}]');
