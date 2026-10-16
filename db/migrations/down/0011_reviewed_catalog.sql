-- Refuse to destroy retained observations or audited imports. Roll back application images instead.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM import_job WHERE source_review='official-catalog-2026-10-16') THEN
 RAISE EXCEPTION 'Retained catalog imports exist; preserve evidence and roll back images only';
 END IF;
END $$;
ALTER TABLE import_job DROP CONSTRAINT import_job_reviewed_family_check;
ALTER TABLE import_job ADD CONSTRAINT import_job_reviewed_family_check CHECK (
 (source_code='ESTAT' AND dataset_code='prc_hicp_minr' AND source_review='eurostat-hicp-2026-10-14') OR
 (source_code='ESTAT' AND dataset_code IN ('une_rt_m','demo_pjan','demo_find')
   AND source_review='eurostat-' || dataset_code || '-2026-10-15' AND NOT publish_requested) OR
 (source_code='BLS' AND dataset_code='LNS14000000' AND source_review='bls-cps-2026-10-15' AND NOT publish_requested));
ALTER TABLE import_payload DROP CONSTRAINT import_payload_region_code_check;
ALTER TABLE import_payload ADD CONSTRAINT import_payload_region_code_check CHECK(region_code IN ('DE','ES','EU27_2020','EA20','EA21','US'));
CREATE OR REPLACE FUNCTION protect_official_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.external_code IN ('une_rt_m','une_rt_m_nsa','demo_pjan','demo_find','LNS14000000')
   AND NEW.is_public AND (TG_OP='INSERT' OR NOT OLD.is_public) AND is_import_operator() AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) THEN
   RAISE EXCEPTION 'Separate operator publication required' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$$;
