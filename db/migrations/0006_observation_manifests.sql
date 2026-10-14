-- Private, append-only evidence. Neither anonymous statistics nor auth logins gain privileges.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='wirtschaft_manifest_executor') THEN
  CREATE ROLE wirtschaft_manifest_executor NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='wirtschaft_manifest_executor' AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
 OR EXISTS(SELECT FROM pg_auth_members WHERE member='wirtschaft_manifest_executor'::regrole) THEN RAISE EXCEPTION 'Unsafe manifest executor'; END IF;
END $$;
CREATE TABLE observation_manifest (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 canonical_payload text NOT NULL CHECK(octet_length(canonical_payload) BETWEEN 1 AND 8388608),
 checksum char(64) NOT NULL CHECK(checksum ~ '^[0-9a-f]{64}$' AND checksum=encode(sha256(convert_to(canonical_payload,'UTF8')),'hex')),
 CHECK((canonical_payload::jsonb->>'formatVersion') IS NOT DISTINCT FROM '1'),
 UNIQUE(id,owner_user_id), UNIQUE(owner_user_id,checksum)
);
CREATE INDEX observation_manifest_owner_idx ON observation_manifest(owner_user_id,created_at DESC,id);
CREATE TRIGGER observation_manifest_immutable BEFORE UPDATE OR DELETE ON observation_manifest FOR EACH ROW EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER observation_manifest_no_truncate BEFORE TRUNCATE ON observation_manifest FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation();
ALTER TABLE observation_manifest ENABLE ROW LEVEL SECURITY;
ALTER TABLE observation_manifest FORCE ROW LEVEL SECURITY;
CREATE POLICY manifest_executor_read ON observation_manifest FOR SELECT TO wirtschaft_manifest_executor USING(true);
CREATE POLICY manifest_executor_insert ON observation_manifest FOR INSERT TO wirtschaft_manifest_executor WITH CHECK(true);
GRANT SELECT,INSERT ON observation_manifest TO wirtschaft_manifest_executor;
CREATE POLICY manifest_user_lookup ON app_user FOR SELECT TO wirtschaft_manifest_executor USING(true);
CREATE POLICY manifest_session_lookup ON auth_session FOR SELECT TO wirtschaft_manifest_executor USING(true);
GRANT SELECT(id,account_status,email_verified_at) ON app_user TO wirtschaft_manifest_executor;
GRANT SELECT(user_id,token_hash,csrf_hash,revoked_at,expires_at,absolute_expires_at) ON auth_session TO wirtschaft_manifest_executor;
GRANT SELECT ON series,dataset,data_source,observation,public_observation_provenance TO wirtschaft_manifest_executor;
-- PostgreSQL row locks require UPDATE privileges: only id columns, with policies denying actual writes.
GRANT UPDATE(id) ON dataset,data_source TO wirtschaft_manifest_executor;
CREATE POLICY manifest_dataset_lock ON dataset FOR UPDATE TO wirtschaft_manifest_executor USING(is_public) WITH CHECK(false);
CREATE POLICY manifest_source_lock ON data_source FOR UPDATE TO wirtschaft_manifest_executor USING(EXISTS(SELECT FROM dataset d WHERE d.data_source_id=data_source.id AND d.is_public)) WITH CHECK(false);

CREATE FUNCTION manifest_owner(digest text,csrf text DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
 SELECT u.id FROM app_user u JOIN auth_session s ON s.user_id=u.id WHERE s.token_hash=digest
 AND (csrf IS NULL OR s.csrf_hash=csrf) AND s.csrf_hash IS NOT NULL AND s.revoked_at IS NULL
 AND s.expires_at>clock_timestamp() AND s.absolute_expires_at>clock_timestamp()
 AND u.account_status='active' AND u.email_verified_at IS NOT NULL;
$$;
-- Only pinned references are examined. No replacement revision or newly filled missing period is selected.
CREATE FUNCTION manifest_accessible(m jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE item jsonb; sid uuid; ds uuid; src uuid; obs jsonb; total integer=0; n integer=0; size integer;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RETURN false; END IF;
 IF jsonb_typeof(m->'inputs') IS DISTINCT FROM 'array' OR jsonb_typeof(m->'grid') IS DISTINCT FROM 'array'
 OR jsonb_array_length(m->'inputs') NOT BETWEEN 2 AND 8 OR jsonb_array_length(m->'grid')>2000
 OR m->>'kind' IS DISTINCT FROM 'observation-selection' OR m->>'formatVersion' IS DISTINCT FROM '1'
 OR m->'algorithm' IS DISTINCT FROM '{"id":"comparison-v1","decimalPrecision":60,"decimalPlaces":10,"rounding":"half-even"}'::jsonb
 OR (m->'parameters'->>'to')::date <= (m->'parameters'->>'from')::date
 OR (m->'parameters'->>'to')::date - (m->'parameters'->>'from')::date > 3660 THEN RETURN false; END IF;
 IF (SELECT count(DISTINCT x->'series'->>'id') FROM jsonb_array_elements(m->'inputs') x)<>jsonb_array_length(m->'inputs') THEN RETURN false; END IF;
 -- Try-lock in deterministic order: return unavailable instead of blocking/deadlocking with imports.
 FOR sid IN SELECT (x->'series'->>'id')::uuid FROM jsonb_array_elements(m->'inputs') x ORDER BY 1 LOOP
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended(sid::text,4)) THEN RETURN false; END IF;
 END LOOP;
 FOR item IN SELECT x FROM jsonb_array_elements(m->'inputs') x LOOP
  sid=(item->'series'->>'id')::uuid;
  IF sid IS DISTINCT FROM (m->'parameters'->'series'->n->>'seriesId')::uuid THEN RETURN false; END IF;
  SELECT s.dataset_id,d.data_source_id INTO ds,src FROM series s JOIN dataset d ON d.id=s.dataset_id
   WHERE s.id=sid AND d.is_public AND d.id=(item->'series'->>'datasetId')::uuid AND d.data_source_id=(item->'series'->'dataset'->>'sourceId')::uuid;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM dataset WHERE id=ds AND is_public FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM data_source WHERE id=src AND license_name IS NOT DISTINCT FROM item->'series'->'dataset'->'source'->>'license'
    AND license_url IS NOT DISTINCT FROM item->'series'->'dataset'->'source'->>'licenseUrl' FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
  IF jsonb_typeof(item->'observations') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  size=jsonb_array_length(item->'observations'); total=total+size;
  IF size>2000 OR total>8000 THEN RETURN false; END IF;
  -- Bulk validation of exact immutable measurement identity/content (no substituted series/period/decimal).
  IF EXISTS(SELECT FROM jsonb_array_elements(item->'observations') j LEFT JOIN observation o ON o.id=(j->>'id')::bigint AND o.series_id=sid LEFT JOIN public_observation_provenance p ON p.observation_id=o.id
   WHERE o.id IS NULL OR o.period_start::text IS DISTINCT FROM j->>'periodStart' OR o.period_end::text IS DISTINCT FROM j->>'periodEnd'
   OR o.value::text IS DISTINCT FROM j->>'value' OR o.revision_no::text IS DISTINCT FROM j->>'revisionNo'
   OR o.source_vintage IS DISTINCT FROM j->>'sourceVintage' OR o.data_status IS DISTINCT FROM j->>'status'
   OR o.status_reason IS DISTINCT FROM j->>'statusReason'
   OR to_char(o.imported_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') IS DISTINCT FROM j->>'importedAt'
   OR to_char(o.source_published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') IS DISTINCT FROM j->>'publishedAt'
   OR p.payload_sha256 IS DISTINCT FROM j->>'payloadSha256' OR p.source_flags IS DISTINCT FROM j->>'sourceFlags'
   OR p.source_url IS DISTINCT FROM j->>'sourceUrl' OR p.attribution IS DISTINCT FROM j->>'attribution'
   OR to_char(p.retrieved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') IS DISTINCT FROM j->>'retrievedAt'
   OR to_char(p.source_updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') IS DISTINCT FROM j->>'sourceUpdatedAt' OR o.period_start<(m->'parameters'->>'from')::date OR o.period_start>=(m->'parameters'->>'to')::date) THEN RETURN false; END IF;
  -- A later tombstone revokes earlier pinned evidence, even if later positive values are imported.
  IF EXISTS(SELECT FROM jsonb_array_elements(m->'grid') g JOIN observation r ON r.series_id=sid AND r.period_start=(g->>'periodStart')::date AND r.data_status='retracted'
   LEFT JOIN observation pinned ON pinned.id=(g->'ids'->>n)::bigint AND pinned.series_id=sid
   WHERE pinned.id IS NULL OR r.revision_no>=pinned.revision_no) THEN RETURN false; END IF;
  n=n+1;
 END LOOP;
 RETURN true;
EXCEPTION WHEN lock_not_available OR invalid_text_representation OR datetime_field_overflow OR invalid_parameter_value THEN RETURN false;
END $$;
CREATE FUNCTION manifest_save(digest text,csrf text,payload text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; existing uuid; result uuid; doc jsonb; fingerprint text;
BEGIN
 uid=manifest_owner(digest,csrf);
 IF uid IS NULL OR csrf IS NULL OR octet_length(payload)>8388608 THEN RETURN NULL; END IF;
 doc=payload::jsonb;
 IF NOT manifest_accessible(doc) THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,18));
 fingerprint=encode(sha256(convert_to(payload,'UTF8')),'hex');
 SELECT id INTO existing FROM observation_manifest WHERE owner_user_id=uid AND checksum=fingerprint;
 IF existing IS NOT NULL THEN RETURN existing; END IF;
 IF (SELECT count(*) FROM observation_manifest WHERE owner_user_id=uid)>=20 THEN RETURN NULL; END IF;
 IF manifest_owner(digest,csrf) IS DISTINCT FROM uid THEN RETURN NULL; END IF;
 INSERT INTO observation_manifest(owner_user_id,canonical_payload,checksum) VALUES(uid,payload,fingerprint) RETURNING id INTO result;
 RETURN result;
END $$;
CREATE FUNCTION manifest_load(digest text,target uuid,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; row observation_manifest;
BEGIN
 uid=manifest_owner(digest);
 IF uid IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO row FROM observation_manifest WHERE id=target AND owner_user_id=uid;
 IF NOT FOUND OR NOT manifest_accessible(row.canonical_payload::jsonb) THEN RETURN NULL; END IF;
 RETURN CASE WHEN include_payload THEN jsonb_build_object('payload',row.canonical_payload,'checksum',row.checksum) ELSE '{}'::jsonb END;
END $$;
DO $$ DECLARE f record; ns text=current_schema(); BEGIN
 EXECUTE format('GRANT USAGE,CREATE ON SCHEMA %I TO wirtschaft_manifest_executor',ns);
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ns AND p.proname IN ('manifest_owner','manifest_accessible','manifest_save','manifest_load') LOOP
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',f.signature,ns);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
  EXECUTE format('ALTER FUNCTION %s OWNER TO wirtschaft_manifest_executor',f.signature);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM wirtschaft_manifest_executor',ns);
END $$;
