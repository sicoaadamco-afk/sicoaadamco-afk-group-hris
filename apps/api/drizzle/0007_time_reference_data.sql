-- Phase 4 permissions, grants, default schedules and leave types. Safe on existing installs.
INSERT INTO permissions (code, module, description) VALUES
  ('attendance.read', 'timekeeping', 'View attendance records, schedules and timekeeping reports'),
  ('attendance.manage', 'timekeeping', 'Import logs, assign schedules, recompute and validate attendance'),
  ('leave.read', 'leave', 'View leave applications and balances within scope'),
  ('leave.manage', 'leave', 'Configure leave types, adjust credits and file leave for others')
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, g.perm FROM roles r JOIN (VALUES
  ('SUPER_ADMIN', 'attendance.read'), ('SUPER_ADMIN', 'attendance.manage'), ('SUPER_ADMIN', 'leave.read'), ('SUPER_ADMIN', 'leave.manage'),
  ('GROUP_HR_ADMIN', 'attendance.read'), ('GROUP_HR_ADMIN', 'attendance.manage'), ('GROUP_HR_ADMIN', 'leave.read'), ('GROUP_HR_ADMIN', 'leave.manage'),
  ('HR_MANAGER', 'attendance.read'), ('HR_MANAGER', 'attendance.manage'), ('HR_MANAGER', 'leave.read'), ('HR_MANAGER', 'leave.manage'),
  ('HR_OFFICER', 'attendance.read'), ('HR_OFFICER', 'leave.read'), ('HR_OFFICER', 'leave.manage'),
  ('TIMEKEEPING_OFFICER', 'attendance.read'), ('TIMEKEEPING_OFFICER', 'attendance.manage'), ('TIMEKEEPING_OFFICER', 'leave.read'),
  ('PAYROLL_OFFICER', 'attendance.read'), ('PAYROLL_OFFICER', 'leave.read'),
  ('DEPARTMENT_HEAD', 'attendance.read'), ('DEPARTMENT_HEAD', 'leave.read'),
  ('DEPARTMENT_SUPERVISOR', 'attendance.read'), ('DEPARTMENT_SUPERVISOR', 'leave.read'),
  ('MANAGEMENT_VIEWER', 'attendance.read'), ('MANAGEMENT_VIEWER', 'leave.read')
) AS g(role, perm) ON g.role = r.code
JOIN permissions p ON p.code = g.perm
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO work_schedules (code, name, kind, days, grace_minutes, required_hours, core_start) VALUES
  ('OFFICE-MF', 'Office, Mon to Fri 8:00 to 17:00', 'FIXED', '{"mon":{"in":"08:00","out":"17:00","breakMinutes":60},"tue":{"in":"08:00","out":"17:00","breakMinutes":60},"wed":{"in":"08:00","out":"17:00","breakMinutes":60},"thu":{"in":"08:00","out":"17:00","breakMinutes":60},"fri":{"in":"08:00","out":"17:00","breakMinutes":60},"sat":null,"sun":null}', 10, NULL, NULL),
  ('BRANCH-MS', 'Branch, Mon to Sat 8:00 to 17:00', 'FIXED', '{"mon":{"in":"08:00","out":"17:00","breakMinutes":60},"tue":{"in":"08:00","out":"17:00","breakMinutes":60},"wed":{"in":"08:00","out":"17:00","breakMinutes":60},"thu":{"in":"08:00","out":"17:00","breakMinutes":60},"fri":{"in":"08:00","out":"17:00","breakMinutes":60},"sat":{"in":"08:00","out":"12:00","breakMinutes":0},"sun":null}', 10, NULL, NULL),
  ('PLANT-NIGHT', 'Plant night shift, 22:00 to 06:00', 'SHIFT', '{"mon":{"in":"22:00","out":"06:00","breakMinutes":60},"tue":{"in":"22:00","out":"06:00","breakMinutes":60},"wed":{"in":"22:00","out":"06:00","breakMinutes":60},"thu":{"in":"22:00","out":"06:00","breakMinutes":60},"fri":{"in":"22:00","out":"06:00","breakMinutes":60},"sat":null,"sun":null}', 5, NULL, NULL),
  ('FLEX-8', 'Flexible, 8 hours, core time from 10:00', 'FLEXIBLE', '{"mon":{"in":"07:00","out":"19:00","breakMinutes":60},"tue":{"in":"07:00","out":"19:00","breakMinutes":60},"wed":{"in":"07:00","out":"19:00","breakMinutes":60},"thu":{"in":"07:00","out":"19:00","breakMinutes":60},"fri":{"in":"07:00","out":"19:00","breakMinutes":60},"sat":null,"sun":null}', 0, 8, '10:00')
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
-- Defaults to review against company policy. Statutory items: service incentive leave (Labor Code Art. 95),
-- maternity (RA 11210), paternity (RA 8187), solo parent (RA 11861), VAWC (RA 9262), special leave for women (RA 9710).
INSERT INTO leave_types (code, name, paid, annual_credits, accrual, eligibility_months, gender, max_days_per_event, document_after_days, allow_half_day, counts_calendar_days, carryover_max, carryover_expiry_month, convertible_to_cash, sort_order) VALUES
  ('VL', 'Vacation leave', true, 15, 'MONTHLY', 6, NULL, NULL, NULL, true, false, 5, 3, true, 10),
  ('SL', 'Sick leave', true, 15, 'MONTHLY', 6, NULL, NULL, 2, true, false, 10, NULL, false, 20),
  ('EL', 'Emergency leave', true, 3, 'ANNUAL', 6, NULL, 3, NULL, true, false, 0, NULL, false, 30),
  ('BL', 'Bereavement leave', true, 0, 'PER_EVENT', 0, NULL, 3, NULL, false, false, 0, NULL, false, 40),
  ('ML', 'Maternity leave', true, 0, 'PER_EVENT', 0, 'FEMALE', 105, 0, false, true, 0, NULL, false, 50),
  ('PL', 'Paternity leave', true, 0, 'PER_EVENT', 0, 'MALE', 7, 0, false, false, 0, NULL, false, 60),
  ('SPL', 'Solo parent leave', true, 7, 'ANNUAL', 0, NULL, NULL, 0, true, false, 0, NULL, false, 70),
  ('VAWC', 'VAWC leave', true, 0, 'PER_EVENT', 0, NULL, 10, 0, false, false, 0, NULL, false, 80),
  ('SLW', 'Special leave for women', true, 0, 'PER_EVENT', 6, 'FEMALE', 60, 0, false, true, 0, NULL, false, 90),
  ('LWOP', 'Leave without pay', false, 0, 'PER_EVENT', 0, NULL, NULL, NULL, true, false, 0, NULL, false, 100)
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
ALTER TABLE leave_applications ADD CONSTRAINT leave_dates_chk CHECK (end_date >= start_date AND days > 0);
--> statement-breakpoint
ALTER TABLE attendance_days ADD CONSTRAINT attendance_minutes_chk CHECK (worked_minutes >= 0 AND late_minutes >= 0 AND undertime_minutes >= 0 AND overtime_minutes >= 0);
--> statement-breakpoint
-- The leave ledger is append-only: corrections are new ADJUSTMENT or REVERSAL rows.
CREATE OR REPLACE FUNCTION leave_ledger_append_only() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'leave_ledger is append-only'; END; $$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER leave_ledger_no_change BEFORE UPDATE OR DELETE ON leave_ledger FOR EACH ROW EXECUTE FUNCTION leave_ledger_append_only();
