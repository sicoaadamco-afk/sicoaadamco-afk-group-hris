-- Audit trail is append-only: block UPDATE, DELETE and TRUNCATE at the database level,
-- so not even the application account can silently alter history.
CREATE OR REPLACE FUNCTION hris_block_audit_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION hris_block_audit_change();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs FOR EACH STATEMENT EXECUTE FUNCTION hris_block_audit_change();
--> statement-breakpoint
-- Employee master records are never hard-deleted (archive instead).
CREATE OR REPLACE FUNCTION hris_block_employee_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Employee records cannot be deleted; archive them instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER employees_no_delete BEFORE DELETE ON employees FOR EACH ROW EXECUTE FUNCTION hris_block_employee_delete();
--> statement-breakpoint
CREATE TRIGGER employment_records_no_delete BEFORE DELETE ON employment_records FOR EACH ROW EXECUTE FUNCTION hris_block_employee_delete();
--> statement-breakpoint
CREATE TRIGGER employee_documents_no_delete BEFORE DELETE ON employee_documents FOR EACH ROW EXECUTE FUNCTION hris_block_employee_delete();
--> statement-breakpoint
-- Data-quality constraints the ORM schema cannot express.
ALTER TABLE positions ADD CONSTRAINT positions_headcount_nonneg CHECK (approved_headcount >= 0);
--> statement-breakpoint
ALTER TABLE employees ADD CONSTRAINT employees_contract_after_hire CHECK (contract_end_date IS NULL OR contract_end_date >= date_hired);
--> statement-breakpoint
ALTER TABLE employees ADD CONSTRAINT employees_separation_after_hire CHECK (separation_date IS NULL OR separation_date >= date_hired);
--> statement-breakpoint
ALTER TABLE salary_grades ADD CONSTRAINT salary_grades_range CHECK (min_monthly IS NULL OR max_monthly IS NULL OR min_monthly <= max_monthly);
--> statement-breakpoint
-- Fast name search for the employee directory.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS employee_personal_last_trgm ON employee_personal USING gin (last_name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS employee_personal_first_trgm ON employee_personal USING gin (first_name gin_trgm_ops);
