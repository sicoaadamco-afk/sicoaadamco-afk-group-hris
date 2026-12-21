-- Phase 3 permissions and roles. Safe on existing installs; fresh installs get the same grants from the seed.
INSERT INTO permissions (code, module, description) VALUES
  ('recruitment.read', 'recruitment', 'View requisitions, vacancies, applicants and interviews'),
  ('recruitment.manage', 'recruitment', 'Manage vacancies, applicants, interviews and job offers'),
  ('requisition.create', 'recruitment', 'Submit manpower requests'),
  ('onboarding.manage', 'onboarding', 'Manage onboarding templates and checklists'),
  ('onboarding.task', 'onboarding', 'Complete onboarding tasks assigned to your group'),
  ('asset.read', 'assets', 'View company property and accountabilities'),
  ('asset.manage', 'assets', 'Issue, return and register company property')
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
INSERT INTO roles (code, name, description, is_system) VALUES
  ('IT_SUPPORT', 'IT Support', 'Creates accounts and issues equipment during onboarding; clears IT items at separation', true),
  ('ADMIN_SERVICES', 'Administration / General Services', 'Issues IDs, uniforms and company property; clears property at separation', true)
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, g.perm FROM roles r JOIN (VALUES
  ('SUPER_ADMIN', 'recruitment.read'), ('SUPER_ADMIN', 'recruitment.manage'), ('SUPER_ADMIN', 'requisition.create'), ('SUPER_ADMIN', 'onboarding.manage'), ('SUPER_ADMIN', 'onboarding.task'), ('SUPER_ADMIN', 'asset.read'), ('SUPER_ADMIN', 'asset.manage'),
  ('GROUP_HR_ADMIN', 'recruitment.read'), ('GROUP_HR_ADMIN', 'recruitment.manage'), ('GROUP_HR_ADMIN', 'requisition.create'), ('GROUP_HR_ADMIN', 'onboarding.manage'), ('GROUP_HR_ADMIN', 'onboarding.task'), ('GROUP_HR_ADMIN', 'asset.read'), ('GROUP_HR_ADMIN', 'asset.manage'),
  ('HR_MANAGER', 'recruitment.read'), ('HR_MANAGER', 'recruitment.manage'), ('HR_MANAGER', 'requisition.create'), ('HR_MANAGER', 'onboarding.manage'), ('HR_MANAGER', 'onboarding.task'), ('HR_MANAGER', 'asset.read'), ('HR_MANAGER', 'asset.manage'),
  ('HR_OFFICER', 'recruitment.read'), ('HR_OFFICER', 'recruitment.manage'), ('HR_OFFICER', 'onboarding.manage'), ('HR_OFFICER', 'onboarding.task'), ('HR_OFFICER', 'asset.read'),
  ('RECRUITMENT_OFFICER', 'recruitment.read'), ('RECRUITMENT_OFFICER', 'recruitment.manage'), ('RECRUITMENT_OFFICER', 'onboarding.manage'), ('RECRUITMENT_OFFICER', 'onboarding.task'), ('RECRUITMENT_OFFICER', 'employee.create'),
  ('DEPARTMENT_HEAD', 'requisition.create'), ('DEPARTMENT_HEAD', 'recruitment.read'), ('DEPARTMENT_HEAD', 'onboarding.task'),
  ('DEPARTMENT_SUPERVISOR', 'onboarding.task'),
  ('PAYROLL_OFFICER', 'onboarding.task'),
  ('IT_SUPPORT', 'org.read'), ('IT_SUPPORT', 'employee.read'), ('IT_SUPPORT', 'onboarding.task'), ('IT_SUPPORT', 'asset.read'), ('IT_SUPPORT', 'asset.manage'),
  ('ADMIN_SERVICES', 'org.read'), ('ADMIN_SERVICES', 'employee.read'), ('ADMIN_SERVICES', 'onboarding.task'), ('ADMIN_SERVICES', 'asset.read'), ('ADMIN_SERVICES', 'asset.manage')
) AS g(role, perm) ON g.role = r.code
JOIN permissions p ON p.code = g.perm -- only grants whose permission exists (fresh installs get them from the seed)
ON CONFLICT DO NOTHING;
