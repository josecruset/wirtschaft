-- Canonicalize the row-IN expression introduced by 0011. PostgreSQL first
-- constructs nested OR nodes for row-IN, then flattens them when its own
-- deparsed SQL is read again. Store that stable representation immediately;
-- the exact source/dataset allowlist and every publication restriction remain.
DO $$ DECLARE definition text; ns text=current_schema(); BEGIN
 SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
 WHERE conrelid='import_job'::regclass AND conname='import_job_reviewed_family_check';
 ALTER TABLE import_job DROP CONSTRAINT import_job_reviewed_family_check;
 EXECUTE format('ALTER TABLE %I.import_job ADD CONSTRAINT import_job_reviewed_family_check %s',ns,definition);
END $$;
