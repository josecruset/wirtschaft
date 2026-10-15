-- Extend the existing audit envelope; preserve all immutable observation/lineage rules.
ALTER TABLE import_job DROP CONSTRAINT import_job_source_code_check;
ALTER TABLE import_job DROP CONSTRAINT import_job_dataset_code_check;
ALTER TABLE import_job DROP CONSTRAINT import_job_source_review_check;
ALTER TABLE import_job ADD CONSTRAINT import_job_reviewed_family_check CHECK (
 (source_code='ESTAT' AND dataset_code='prc_hicp_minr' AND source_review='eurostat-hicp-2026-10-14') OR
 (source_code='ESTAT' AND dataset_code IN ('une_rt_m','demo_pjan','demo_find')
   AND source_review='eurostat-' || dataset_code || '-2026-10-15' AND NOT publish_requested) OR
 (source_code='BLS' AND dataset_code='LNS14000000' AND source_review='bls-cps-2026-10-15' AND NOT publish_requested)
);
ALTER TABLE import_payload DROP CONSTRAINT import_payload_region_code_check;
ALTER TABLE import_payload ADD CONSTRAINT import_payload_region_code_check CHECK (region_code IN ('DE','ES','EU27_2020','EA20','EA21','US'));
-- The ingest principal cannot expose these new families, including through direct SQL.
-- A separate schema operator must approve publication after source/method/value review.
CREATE FUNCTION protect_official_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.external_code IN ('une_rt_m','une_rt_m_nsa','demo_pjan','demo_find','LNS14000000')
   AND NEW.is_public AND (TG_OP='INSERT' OR NOT OLD.is_public) AND is_import_operator() AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) THEN
   RAISE EXCEPTION 'Separate operator publication required' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER official_family_publication BEFORE INSERT OR UPDATE ON dataset
 FOR EACH ROW EXECUTE FUNCTION protect_official_publication();
