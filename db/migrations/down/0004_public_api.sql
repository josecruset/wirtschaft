DROP INDEX series_public_catalog_idx;
DROP VIEW public_observation_provenance;
DROP POLICY region_public_read ON region;
CREATE POLICY region_public_read ON region FOR SELECT USING (true);
DROP POLICY indicator_public_read ON indicator;
CREATE POLICY indicator_public_read ON indicator FOR SELECT USING (true);
