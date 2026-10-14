-- Offline import capability is provisioned separately by an operator, never by an HTTP identity/GUC.
CREATE FUNCTION is_import_operator() RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wirtschaft_ingest'
        AND pg_has_role(current_user, oid, 'MEMBER'));
$$;

CREATE TABLE import_job (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_code text NOT NULL CHECK (source_code = 'ESTAT'),
    dataset_code text NOT NULL CHECK (dataset_code = 'prc_hicp_minr'),
    from_month date NOT NULL,
    to_month date NOT NULL,
    source_review text NOT NULL CHECK (source_review = 'eurostat-hicp-2026-10-14'),
    history_scope text NOT NULL CHECK (history_scope = 'retained-snapshots'),
    publish_requested boolean NOT NULL DEFAULT false,
    state text NOT NULL DEFAULT 'retrieving' CHECK (state IN ('retrieving','validated','succeeded','failed')),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    finished_at timestamptz,
    source_updated_at timestamptz,
    metrics jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metrics) = 'object'),
    error_code text,
    CHECK (from_month >= DATE '1996-01-01' AND extract(day FROM from_month) = 1
        AND extract(day FROM to_month) = 1 AND to_month >= from_month
        AND to_month < from_month + INTERVAL '120 months'),
    CHECK ((state IN ('succeeded','failed')) = (finished_at IS NOT NULL)),
    CHECK ((state = 'failed') = (error_code IS NOT NULL)),
    CHECK (finished_at IS NULL OR finished_at >= started_at)
);
CREATE INDEX import_job_source_state_idx ON import_job(dataset_code, state, source_updated_at DESC);
CREATE FUNCTION protect_import_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' OR OLD.state IN ('succeeded','failed') THEN
        RAISE EXCEPTION 'Completed import audit records are immutable' USING ERRCODE = '23514';
    END IF;
    IF ROW(OLD.id,OLD.source_code,OLD.dataset_code,OLD.from_month,OLD.to_month,OLD.source_review,
        OLD.history_scope,OLD.publish_requested,OLD.started_at)
        IS DISTINCT FROM ROW(NEW.id,NEW.source_code,NEW.dataset_code,NEW.from_month,NEW.to_month,
        NEW.source_review,NEW.history_scope,NEW.publish_requested,NEW.started_at)
        OR (NEW.state = 'succeeded' AND OLD.state <> 'validated')
        OR (OLD.state = 'validated' AND NEW.state = 'retrieving') THEN
        RAISE EXCEPTION 'Invalid import job transition' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER import_job_audit BEFORE UPDATE OR DELETE ON import_job
    FOR EACH ROW EXECUTE FUNCTION protect_import_job();
CREATE TRIGGER import_job_no_truncate BEFORE TRUNCATE ON import_job
    FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation();

CREATE TABLE import_payload (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid NOT NULL REFERENCES import_job(id) ON DELETE RESTRICT,
    request_url text NOT NULL,
    region_code text NOT NULL CHECK (region_code IN ('DE','ES')),
    retrieved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    raw_body text NOT NULL CHECK (octet_length(raw_body) <= 2097152),
    source_updated_at timestamptz,
    http_status integer NOT NULL CHECK (http_status = 200),
    attribution text NOT NULL,
    license_url text NOT NULL,
    metadata_url text NOT NULL,
    UNIQUE (job_id, request_url)
);
CREATE INDEX import_payload_job_idx ON import_payload(job_id);

CREATE TABLE observation_lineage (
    observation_id bigint PRIMARY KEY REFERENCES observation(id) ON DELETE RESTRICT,
    payload_id uuid NOT NULL REFERENCES import_payload(id) ON DELETE RESTRICT,
    source_flags text NOT NULL DEFAULT '' CHECK (length(source_flags) <= 20),
    content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE INDEX observation_lineage_payload_idx ON observation_lineage(payload_id);
CREATE TRIGGER import_payload_immutable BEFORE UPDATE OR DELETE ON import_payload
    FOR EACH ROW EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER import_payload_no_truncate BEFORE TRUNCATE ON import_payload
    FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER observation_lineage_immutable BEFORE UPDATE OR DELETE ON observation_lineage
    FOR EACH ROW EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER observation_lineage_no_truncate BEFORE TRUNCATE ON observation_lineage
    FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation();

ALTER TABLE import_job ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_job FORCE ROW LEVEL SECURITY;
ALTER TABLE import_payload ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_payload FORCE ROW LEVEL SECURITY;
ALTER TABLE observation_lineage ENABLE ROW LEVEL SECURITY;
ALTER TABLE observation_lineage FORCE ROW LEVEL SECURITY;
CREATE POLICY import_job_operator ON import_job USING (is_import_operator()) WITH CHECK (is_import_operator());
CREATE POLICY import_payload_operator ON import_payload FOR SELECT USING (is_import_operator());
CREATE POLICY import_payload_append ON import_payload FOR INSERT WITH CHECK (is_import_operator());
CREATE POLICY observation_lineage_operator ON observation_lineage FOR SELECT USING (is_import_operator());
CREATE POLICY observation_lineage_append ON observation_lineage FOR INSERT WITH CHECK (is_import_operator());
CREATE POLICY data_source_import ON data_source USING (is_import_operator()) WITH CHECK (is_import_operator());
CREATE POLICY dataset_import ON dataset USING (is_import_operator()) WITH CHECK (is_import_operator());
CREATE POLICY indicator_import ON indicator USING (is_import_operator()) WITH CHECK (is_import_operator());
CREATE POLICY region_import ON region USING (is_import_operator()) WITH CHECK (is_import_operator());
CREATE POLICY series_import ON series USING (is_import_operator()) WITH CHECK (is_import_operator());
CREATE POLICY observation_import_read ON observation FOR SELECT USING (is_import_operator());
CREATE POLICY observation_import_append ON observation FOR INSERT WITH CHECK (is_import_operator());
