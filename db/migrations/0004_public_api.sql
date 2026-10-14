-- Catalog discovery reveals only metadata reachable from explicitly published datasets.
DROP POLICY indicator_public_read ON indicator;
CREATE POLICY indicator_public_read ON indicator FOR SELECT USING
    (EXISTS (SELECT 1 FROM series s WHERE s.indicator_id = indicator.id));
DROP POLICY region_public_read ON region;
CREATE POLICY region_public_read ON region FOR SELECT USING
    (EXISTS (SELECT 1 FROM series s WHERE s.region_id = region.id));

-- Deliberately owner-executed, security-barrier projection. The API receives no privileges
-- on raw import tables. The explicit publication predicate MUST remain inside this view.
CREATE VIEW public_observation_provenance WITH (security_barrier = true) AS
    SELECT o.id AS observation_id, p.sha256 AS payload_sha256, p.request_url AS source_url,
        p.retrieved_at, p.source_updated_at, p.attribution, l.source_flags
    FROM observation o JOIN series s ON s.id = o.series_id
    JOIN dataset d ON d.id = s.dataset_id AND d.is_public = true
    JOIN observation_lineage l ON l.observation_id = o.id
    JOIN import_payload p ON p.id = l.payload_id;
CREATE INDEX series_public_catalog_idx ON series(dataset_id, id);
