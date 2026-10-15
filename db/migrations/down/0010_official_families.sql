-- Never erase retained official imports to force a rollback.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM import_job WHERE dataset_code <> 'prc_hicp_minr') THEN
   RAISE EXCEPTION 'Retained official family audit prevents rollback' USING ERRCODE='23514';
 END IF;
END $$;
DROP TRIGGER official_family_publication ON dataset;
DROP FUNCTION protect_official_publication();
ALTER TABLE import_job DROP CONSTRAINT import_job_reviewed_family_check;
ALTER TABLE import_job ADD CONSTRAINT import_job_source_code_check CHECK (source_code='ESTAT');
ALTER TABLE import_job ADD CONSTRAINT import_job_dataset_code_check CHECK (dataset_code='prc_hicp_minr');
ALTER TABLE import_job ADD CONSTRAINT import_job_source_review_check CHECK (source_review='eurostat-hicp-2026-10-14');
ALTER TABLE import_payload DROP CONSTRAINT import_payload_region_code_check;
ALTER TABLE import_payload ADD CONSTRAINT import_payload_region_code_check CHECK (region_code IN ('DE','ES'));
