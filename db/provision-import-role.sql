-- Run manually as role/schema administrator in the target schema after migrations.
-- No login or credential is created. Grant this group ONLY to a separate trusted importer login.
-- The API role must never be a member. Do not grant it to an untrusted SQL client.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wirtschaft_ingest') THEN
        CREATE ROLE wirtschaft_ingest NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO wirtschaft_ingest', current_schema());
    GRANT SELECT, INSERT ON data_source, dataset, indicator, region, series, observation,
        import_job, import_payload, observation_lineage TO wirtschaft_ingest;
    GRANT UPDATE ON dataset, series, import_job TO wirtschaft_ingest;
    GRANT SELECT ON observation_latest TO wirtschaft_ingest;
    GRANT USAGE ON SEQUENCE observation_id_seq TO wirtschaft_ingest;
END;
$$;
