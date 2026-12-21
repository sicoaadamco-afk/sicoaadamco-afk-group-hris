-- Phase 5 permissions, grants, statutory tables, pay components and integrity rules.
INSERT INTO permissions (code, module, description) VALUES
  ('payroll.read', 'payroll', 'View payroll runs, payslips, registers and remittance reports'),
  ('payroll.manage', 'payroll', 'Prepare, compute and release payroll; one-time adjustments; bank files'),
  ('payroll.settings', 'payroll', 'Maintain statutory tables and pay components'),
  ('compensation.read', 'payroll', 'View pay rates and salary history'),
  ('compensation.manage', 'payroll', 'Record pay rates for new hires and corrections'),
  ('loan.manage', 'payroll', 'Record government loans and manage employee loans'),
  ('benefit.manage', 'benefits', 'Manage benefit plans and enrollments')
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, g.perm FROM roles r JOIN (VALUES
  ('SUPER_ADMIN', 'payroll.read'), ('SUPER_ADMIN', 'payroll.manage'), ('SUPER_ADMIN', 'payroll.settings'), ('SUPER_ADMIN', 'compensation.read'), ('SUPER_ADMIN', 'compensation.manage'), ('SUPER_ADMIN', 'loan.manage'), ('SUPER_ADMIN', 'benefit.manage'),
  ('GROUP_HR_ADMIN', 'payroll.read'), ('GROUP_HR_ADMIN', 'payroll.settings'), ('GROUP_HR_ADMIN', 'compensation.read'), ('GROUP_HR_ADMIN', 'benefit.manage'),
  ('HR_MANAGER', 'payroll.read'), ('HR_MANAGER', 'compensation.read'), ('HR_MANAGER', 'compensation.manage'), ('HR_MANAGER', 'benefit.manage'),
  ('PAYROLL_OFFICER', 'payroll.read'), ('PAYROLL_OFFICER', 'payroll.manage'), ('PAYROLL_OFFICER', 'compensation.read'), ('PAYROLL_OFFICER', 'compensation.manage'), ('PAYROLL_OFFICER', 'loan.manage'), ('PAYROLL_OFFICER', 'benefit.manage'),
  ('FINANCE_PERSONNEL', 'payroll.read'), ('FINANCE_PERSONNEL', 'compensation.read')
) AS g(role, perm) ON g.role = r.code
JOIN permissions p ON p.code = g.perm
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- 2026 rates. Review whenever SSS, PhilHealth, Pag-IBIG or BIR issue a new circular, and add a new version with its effective date.
INSERT INTO statutory_tables (code, effective_from, data, reference) VALUES
  ('SSS', '2025-01-01', '{"eeRate":0.05,"erRate":0.10,"minMsc":5000,"maxMsc":35000,"step":500,"ec":{"belowMsc":15000,"low":10,"high":30}}', 'SSS Circular 2024-006 (RA 11199): 15% of MSC, ₱5,000 to ₱35,000'),
  ('PHILHEALTH', '2024-01-01', '{"rate":0.05,"floor":10000,"ceiling":100000}', 'RA 11223; PhilHealth Advisory 2025-0002: 5%, ₱10,000 floor, ₱100,000 ceiling'),
  ('PAGIBIG', '2024-02-01', '{"lowThreshold":1500,"eeLowRate":0.01,"eeRate":0.02,"erRate":0.02,"maxFundSalary":10000}', 'HDMF Circular 460: maximum fund salary ₱10,000'),
  ('WTAX_SEMI_MONTHLY', '2023-01-01', '{"brackets":[{"over":0,"base":0,"rate":0},{"over":10417,"base":0,"rate":0.15},{"over":16667,"base":937.5,"rate":0.20},{"over":33333,"base":4270.70,"rate":0.25},{"over":83333,"base":16770.70,"rate":0.30},{"over":333333,"base":91770.70,"rate":0.35}]}', 'RR 11-2018 Annex E (TRAIN), from 1 January 2023'),
  ('WTAX_MONTHLY', '2023-01-01', '{"brackets":[{"over":0,"base":0,"rate":0},{"over":20833,"base":0,"rate":0.15},{"over":33333,"base":1875,"rate":0.20},{"over":66667,"base":8541.80,"rate":0.25},{"over":166667,"base":33541.80,"rate":0.30},{"over":666667,"base":183541.80,"rate":0.35}]}', 'RR 11-2018 Annex E (TRAIN), from 1 January 2023'),
  ('PREMIUMS', '2000-01-01', '{"overtime":1.25,"restDay":1.30,"specialHoliday":1.30,"specialHolidayRestDay":1.50,"regularHoliday":2.00,"regularHolidayRestDay":2.60,"overtimeOnPremiumDay":1.30,"nightDiff":0.10}', 'Labor Code Arts. 86, 87, 93, 94'),
  ('OTHER_BENEFITS_CEILING', '2018-01-01', '{"amount":90000}', 'TRAIN (RA 10963): 13th month and other benefits up to ₱90,000 tax-exempt'),
  ('PAYROLL_SETTINGS', '2000-01-01', '{"statutory":"SPLIT"}', 'Company policy: statutory deductions split across the two cutoffs')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO pay_components (code, name, kind, taxable, part_of_basic, de_minimis, other_benefit, system, sort_order) VALUES
  ('BASIC', 'Basic salary', 'EARNING', true, true, false, false, true, 1),
  ('ABSENT', 'Absences and unpaid leave', 'EARNING', true, true, false, false, true, 2),
  ('TARDY', 'Late and undertime', 'EARNING', true, true, false, false, true, 3),
  ('OT', 'Overtime', 'EARNING', true, false, false, false, true, 10),
  ('OT_PREM', 'Overtime on rest day or holiday', 'EARNING', true, false, false, false, true, 11),
  ('RD', 'Rest day work', 'EARNING', true, false, false, false, true, 12),
  ('RH', 'Regular holiday premium', 'EARNING', true, false, false, false, true, 13),
  ('SH', 'Special day premium', 'EARNING', true, false, false, false, true, 14),
  ('RH_RD', 'Regular holiday on rest day', 'EARNING', true, false, false, false, true, 15),
  ('SH_RD', 'Special day on rest day', 'EARNING', true, false, false, false, true, 16),
  ('ND', 'Night differential', 'EARNING', true, false, false, false, true, 17),
  ('13TH', '13th month pay', 'EARNING', false, false, false, true, true, 18),
  ('SSS', 'SSS contribution', 'DEDUCTION', false, false, false, false, true, 1),
  ('PHIC', 'PhilHealth contribution', 'DEDUCTION', false, false, false, false, true, 2),
  ('HDMF', 'Pag-IBIG contribution', 'DEDUCTION', false, false, false, false, true, 3),
  ('WTAX', 'Withholding tax', 'DEDUCTION', false, false, false, false, true, 4),
  ('LOAN', 'Loan amortization', 'DEDUCTION', false, false, false, false, true, 5),
  ('BENEFIT', 'Benefit premium (employee share)', 'DEDUCTION', false, false, false, false, true, 6),
  ('RICE', 'Rice subsidy', 'EARNING', false, false, true, false, false, 30),
  ('TRANSPO', 'Transportation allowance', 'EARNING', true, false, false, false, false, 31),
  ('MEAL', 'Meal allowance', 'EARNING', true, false, false, false, false, 32),
  ('COLA', 'Cost of living allowance', 'EARNING', true, false, false, false, false, 33),
  ('COMMISSION', 'Sales commission', 'EARNING', true, false, false, false, false, 34),
  ('INCENTIVE', 'Productivity incentive', 'EARNING', false, false, false, true, false, 35),
  ('BONUS', 'Bonus', 'EARNING', false, false, false, true, false, 36),
  ('REFUND', 'Refund of deduction', 'EARNING', false, false, false, false, false, 37),
  ('ADJ_EARN', 'Pay adjustment (taxable)', 'EARNING', true, false, false, false, false, 38),
  ('UNIFORM', 'Uniform deduction', 'DEDUCTION', false, false, false, false, false, 30),
  ('CANTEEN', 'Canteen charges', 'DEDUCTION', false, false, false, false, false, 31),
  ('COOP', 'Cooperative dues', 'DEDUCTION', false, false, false, false, false, 32),
  ('OVERPAY', 'Recovery of overpayment', 'DEDUCTION', false, false, false, false, false, 33)
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
-- Released payslips cannot change (only the employee's viewed timestamp).
CREATE OR REPLACE FUNCTION payslips_locked() RETURNS trigger AS $$
DECLARE st payroll_run_status;
BEGIN
  SELECT status INTO st FROM payroll_runs WHERE id = OLD.run_id;
  IF st = 'RELEASED' THEN
    IF TG_OP = 'DELETE' OR NEW.lines IS DISTINCT FROM OLD.lines OR NEW.net_pay IS DISTINCT FROM OLD.net_pay OR NEW.gross_pay IS DISTINCT FROM OLD.gross_pay OR NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN
      RAISE EXCEPTION 'payslips of released payroll cannot be changed';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER payslips_lock BEFORE UPDATE OR DELETE ON payslips FOR EACH ROW EXECUTE FUNCTION payslips_locked();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION append_only() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END; $$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER loan_payments_no_change BEFORE UPDATE OR DELETE ON loan_payments FOR EACH ROW EXECUTE FUNCTION append_only();
--> statement-breakpoint
CREATE TRIGGER compensation_no_delete BEFORE DELETE ON compensation FOR EACH ROW EXECUTE FUNCTION append_only();
--> statement-breakpoint
ALTER TABLE payroll_runs ADD CONSTRAINT payroll_period_chk CHECK (period_end >= period_start);
--> statement-breakpoint
ALTER TABLE loans ADD CONSTRAINT loans_amount_chk CHECK (principal > 0 AND total_payable >= principal AND amortization > 0);
