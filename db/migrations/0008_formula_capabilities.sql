-- Version-pinned formulas. Definitions remain private; sharing is an explicit opt-in
-- for redacted computed results only. Existing comparison-v1 evidence is unchanged.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='wirtschaft_formula_executor') THEN
  CREATE ROLE wirtschaft_formula_executor NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='wirtschaft_formula_executor' AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) OR EXISTS(SELECT FROM pg_auth_members WHERE member='wirtschaft_formula_executor'::regrole) THEN RAISE EXCEPTION 'Unsafe formula executor'; END IF;
END $$;
ALTER TABLE formula ADD COLUMN version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0);
ALTER TABLE formula ADD COLUMN result_sharing boolean NOT NULL DEFAULT false;
ALTER TABLE formula ADD COLUMN deleted_at timestamptz;
ALTER TABLE formula_version ADD COLUMN display_name text NOT NULL DEFAULT '' CHECK(length(display_name)<=120);
CREATE TABLE formula_dependency (
 formula_version_id uuid NOT NULL, owner_user_id uuid NOT NULL, dependency_version_id uuid NOT NULL,
 PRIMARY KEY(formula_version_id,dependency_version_id),
 FOREIGN KEY(formula_version_id,owner_user_id) REFERENCES formula_version(id,owner_user_id) ON DELETE RESTRICT,
 FOREIGN KEY(dependency_version_id,owner_user_id) REFERENCES formula_version(id,owner_user_id) ON DELETE RESTRICT,
 CHECK(formula_version_id<>dependency_version_id)
);
CREATE TABLE formula_manifest_version (
 manifest_id uuid NOT NULL, owner_user_id uuid NOT NULL, formula_version_id uuid NOT NULL,
 PRIMARY KEY(manifest_id,formula_version_id),
 FOREIGN KEY(manifest_id,owner_user_id) REFERENCES observation_manifest(id,owner_user_id) ON DELETE RESTRICT,
 FOREIGN KEY(formula_version_id,owner_user_id) REFERENCES formula_version(id,owner_user_id) ON DELETE RESTRICT
);
-- Reviewed operator metadata, not inferred from names and never user-writable.
CREATE TABLE series_semantics (
 series_id uuid PRIMARY KEY REFERENCES series(id) ON DELETE RESTRICT,
 source_fingerprint char(64) NOT NULL CHECK(source_fingerprint ~ '^[0-9a-f]{64}$'),
 metadata jsonb NOT NULL CHECK(jsonb_typeof(metadata)='object' AND metadata->>'kind' IN('quantity','currency','index','rate') AND metadata->>'role' IN('ordinary','population','gdp','price_index') AND metadata->>'scale' IN('1','10','100','1000','1000000','1000000000') AND metadata->>'priceBasis' IN('nominal','real','none') AND metadata->>'periodBasis' IN('average','total','end','index') AND length(metadata->>'citation') BETWEEN 1 AND 2000)
);
-- Reviewed classifications are bound to the exact source semantics. Corrections
-- of values do not invalidate them; a changed unit/base/definition requires review.
CREATE FUNCTION series_semantics_fingerprint(s series,i indicator) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(s.unit,s.base_year,s.frequency,s.seasonal_adjustment,s.methodology_variant,s.time_zone,s.week_starts_on,s.indicator_id,s.region_id,i.definition)::text,'UTF8')),'hex');
$$;
CREATE FUNCTION review_series_semantics() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fingerprint text;
BEGIN
 SELECT series_semantics_fingerprint(s,i) INTO fingerprint FROM series s JOIN indicator i ON i.id=s.indicator_id WHERE s.id=NEW.series_id;
 IF fingerprint IS NULL THEN RAISE EXCEPTION 'Unknown reviewed source' USING ERRCODE='23514'; END IF;
 NEW.source_fingerprint=fingerprint;
 RETURN NEW;
END $$;
CREATE TRIGGER series_semantics_review BEFORE INSERT OR UPDATE ON series_semantics FOR EACH ROW EXECUTE FUNCTION review_series_semantics();
ALTER TABLE series_semantics ENABLE ROW LEVEL SECURITY;
ALTER TABLE series_semantics FORCE ROW LEVEL SECURITY;
CREATE POLICY semantics_read ON series_semantics FOR SELECT USING(EXISTS(SELECT FROM series s WHERE s.id=series_id));
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['formula_dependency','formula_manifest_version'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['formula_version','formula_input','formula_dependency','formula_manifest_version'] LOOP
  EXECUTE format('CREATE TRIGGER formula_evidence_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_observation_mutation()',t);
  EXECUTE format('CREATE TRIGGER formula_evidence_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation()',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['formula','formula_version','formula_input','formula_dependency','formula_manifest_version'] LOOP
  EXECUTE format('CREATE POLICY formula_capability_read ON %I FOR SELECT TO wirtschaft_formula_executor USING(true)',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['formula','formula_version','formula_input','formula_dependency','formula_manifest_version','observation_manifest'] LOOP
  EXECUTE format('CREATE POLICY formula_capability_insert ON %I FOR INSERT TO wirtschaft_formula_executor WITH CHECK(true)',t);
 END LOOP;
END $$;
CREATE POLICY formula_capability_update ON formula FOR UPDATE TO wirtschaft_formula_executor USING(true) WITH CHECK(true);
CREATE POLICY formula_manifest_read ON observation_manifest FOR SELECT TO wirtschaft_formula_executor USING(true);
CREATE POLICY formula_account_lookup ON app_user FOR SELECT TO wirtschaft_formula_executor USING(true);
CREATE POLICY formula_session_lookup ON auth_session FOR SELECT TO wirtschaft_formula_executor USING(true);
CREATE POLICY formula_dataset_lock ON dataset FOR UPDATE TO wirtschaft_formula_executor USING(is_public) WITH CHECK(false);
CREATE POLICY formula_source_lock ON data_source FOR UPDATE TO wirtschaft_formula_executor USING(EXISTS(SELECT FROM dataset d WHERE d.data_source_id=data_source.id AND d.is_public)) WITH CHECK(false);
GRANT SELECT,INSERT,UPDATE ON formula TO wirtschaft_formula_executor;
GRANT SELECT,INSERT ON formula_version,formula_input,formula_dependency,formula_manifest_version,observation_manifest TO wirtschaft_formula_executor;
GRANT SELECT ON series_semantics,series,indicator,dataset,data_source,observation,public_observation_provenance,dashboard,dashboard_chart,dashboard_chart_input,formula_version TO wirtschaft_formula_executor;
-- The pre-existing graph visibility trigger reads these owner graphs on formula writes.
CREATE POLICY formula_dashboard_lookup ON dashboard FOR SELECT TO wirtschaft_formula_executor USING(true);
CREATE POLICY formula_chart_lookup ON dashboard_chart FOR SELECT TO wirtschaft_formula_executor USING(true);
CREATE POLICY formula_chart_input_lookup ON dashboard_chart_input FOR SELECT TO wirtschaft_formula_executor USING(true);
GRANT SELECT(id,account_status,email_verified_at) ON app_user TO wirtschaft_formula_executor;
GRANT SELECT(user_id,token_hash,csrf_hash,revoked_at,expires_at,absolute_expires_at) ON auth_session TO wirtschaft_formula_executor;
GRANT UPDATE(id) ON dataset,data_source,series TO wirtschaft_formula_executor;
GRANT UPDATE(series_id) ON series_semantics TO wirtschaft_formula_executor;
CREATE POLICY formula_series_lock ON series FOR UPDATE TO wirtschaft_formula_executor USING(EXISTS(SELECT FROM dataset d WHERE d.id=series.dataset_id AND d.is_public)) WITH CHECK(false);
CREATE POLICY formula_semantics_lock ON series_semantics FOR UPDATE TO wirtschaft_formula_executor USING(EXISTS(SELECT FROM series s WHERE s.id=series_id)) WITH CHECK(false);
GRANT EXECUTE ON FUNCTION manifest_owner(text,text),manifest_accessible(jsonb) TO wirtschaft_formula_executor;

CREATE FUNCTION formula_versions(uid uuid,root uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE result jsonb; total integer;
BEGIN
 -- UNION deduplicates shared descendants and terminates even for hostile legacy cycles.
 WITH RECURSIVE closure(id) AS (SELECT root UNION SELECT d.dependency_version_id FROM formula_dependency d JOIN closure c ON d.formula_version_id=c.id WHERE d.owner_user_id=uid)
 SELECT count(*),jsonb_agg(jsonb_build_object('id',v.id,'formulaId',v.formula_id,'versionNo',v.version_no,'name',v.display_name,'spec',v.expression) ORDER BY v.id)
 INTO total,result FROM closure c LEFT JOIN formula_version v ON v.id=c.id AND v.owner_user_id=uid LEFT JOIN formula f ON f.id=v.formula_id AND f.owner_user_id=uid
 WHERE v.id IS NOT NULL AND f.deleted_at IS NULL;
 IF total NOT BETWEEN 1 AND 8 OR NOT EXISTS(SELECT FROM formula_version v JOIN formula f ON f.id=v.formula_id WHERE v.id=root AND v.owner_user_id=uid AND f.deleted_at IS NULL) THEN RETURN NULL; END IF;
 RETURN result;
END $$;

CREATE FUNCTION formula_operation(session_digest text,csrf_digest text,action text,target uuid,expected integer,arg jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; f formula; v formula_version; b record; dep uuid; versions jsonb; ids uuid[]; result jsonb; nid uuid;
BEGIN
 IF action NOT IN('list','get','resolve') AND csrf_digest IS NULL THEN RETURN jsonb_build_object('error','unauthorized'); END IF;
 uid=manifest_owner(session_digest,CASE WHEN action IN('list','get','resolve') THEN NULL ELSE csrf_digest END);
 IF uid IS NULL THEN RETURN jsonb_build_object('error','unauthorized'); END IF;
 IF current_setting('transaction_isolation')<>'read committed' OR jsonb_typeof(arg) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
 IF action='list' THEN RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'version',version_no,'resultSharing',result_sharing,'versions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',fv.id,'versionNo',fv.version_no) ORDER BY fv.version_no DESC) FROM formula_version fv WHERE fv.formula_id=formula.id),'[]'::jsonb)) ORDER BY created_at,id) FROM formula WHERE owner_user_id=uid AND deleted_at IS NULL),'[]'::jsonb),'usage',jsonb_build_object('formulas',(SELECT count(*) FROM formula WHERE owner_user_id=uid),'formulaLimit',20,'versionLimit',20)); END IF;
 IF action='resolve' THEN
  versions=formula_versions(uid,target);
  IF versions IS NULL THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
  SELECT array_agg(DISTINCT (e.value->>'seriesId')::uuid) INTO ids FROM jsonb_array_elements(versions) x CROSS JOIN LATERAL jsonb_each(x->'spec'->'bindings') e WHERE e.value ? 'seriesId';
  IF cardinality(ids) NOT BETWEEN 1 AND 8 OR (SELECT count(*) FROM series WHERE id=ANY(ids))<>cardinality(ids) THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
  IF EXISTS(SELECT FROM series_semantics review JOIN series s ON s.id=review.series_id JOIN indicator i ON i.id=s.indicator_id WHERE review.series_id=ANY(ids) AND review.source_fingerprint IS DISTINCT FROM series_semantics_fingerprint(s,i)) THEN RAISE EXCEPTION 'Stale semantic review' USING ERRCODE='P0002'; END IF;
  result=jsonb_build_object('versions',versions,'reviews',coalesce((SELECT jsonb_object_agg(series_id,source_fingerprint) FROM series_semantics WHERE series_id=ANY(ids)),'{}'::jsonb),'calendar',(SELECT CASE frequency WHEN 'D' THEN 'daily' WHEN 'W' THEN 'weekly' WHEN 'M' THEN 'monthly' WHEN 'Q' THEN 'quarterly' WHEN 'Y' THEN 'annual' END FROM series WHERE id=ids[1]),'semantics',coalesce((SELECT jsonb_object_agg(series_id,metadata) FROM series_semantics WHERE series_id=ANY(ids)),'{}'::jsonb));
  IF manifest_owner(session_digest) IS DISTINCT FROM uid THEN RETURN jsonb_build_object('error','unauthorized'); END IF;
  RETURN result;
 END IF;
 IF action NOT IN('get','create','update','delete','sharing') THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
 IF action<>'get' THEN PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,9)); END IF;
 IF action<>'create' THEN
  SELECT * INTO f FROM formula WHERE id=target AND owner_user_id=uid AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
  IF action<>'get' AND f.version_no IS DISTINCT FROM expected THEN RETURN jsonb_build_object('error','conflict'); END IF;
 END IF;
 IF action IN('create','update') THEN
  IF arg->>'name' IS NULL OR length(arg->>'name') NOT BETWEEN 1 AND 120 OR octet_length(arg::text)>16384 OR EXISTS(SELECT FROM jsonb_object_keys(arg) k WHERE k NOT IN('name','spec')) OR jsonb_typeof(arg->'spec') IS DISTINCT FROM 'object' OR arg->'spec'->>'formatVersion' IS DISTINCT FROM '1' OR jsonb_typeof(arg->'spec'->'bindings') IS DISTINCT FROM 'object' OR jsonb_typeof(arg->'spec'->'ast') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
  IF action='create' THEN
   IF (SELECT count(*) FROM formula WHERE owner_user_id=uid)>=20 THEN RETURN jsonb_build_object('error','quota'); END IF;
   INSERT INTO formula(owner_user_id,name) VALUES(uid,arg->>'name') RETURNING * INTO f;
  ELSIF (SELECT count(*) FROM formula_version WHERE formula_id=f.id)>=20 THEN RETURN jsonb_build_object('error','quota'); END IF;
  nid=gen_random_uuid();
  -- All dependencies are immutable older versions of the same owner. A formula cannot
  -- reference any of its own ancestors, including an older version of itself.
  FOR b IN SELECT * FROM jsonb_each(arg->'spec'->'bindings') LOOP
   IF b.key !~ '^[A-Za-z][A-Za-z0-9_]{0,31}$' OR (SELECT count(*) FROM jsonb_object_keys(b.value))<>1 THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
   IF b.value ? 'seriesId' THEN
    IF NOT EXISTS(SELECT FROM series WHERE id=(b.value->>'seriesId')::uuid) THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
   ELSIF b.value ? 'formulaVersionId' THEN
    versions=formula_versions(uid,(b.value->>'formulaVersionId')::uuid);
    IF versions IS NULL OR EXISTS(SELECT FROM jsonb_array_elements(versions) x WHERE x->>'formulaId'=f.id::text) THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
   ELSE RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
  END LOOP;
  INSERT INTO formula_version(id,formula_id,owner_user_id,version_no,expression,display_name) VALUES(nid,f.id,uid,coalesce((SELECT max(version_no)+1 FROM formula_version WHERE formula_id=f.id),1),arg->'spec',arg->>'name') RETURNING * INTO v;
  FOR b IN SELECT * FROM jsonb_each(v.expression->'bindings') LOOP
   IF b.value ? 'seriesId' THEN INSERT INTO formula_input(formula_version_id,owner_user_id,variable_name,series_id) VALUES(v.id,uid,b.key,(b.value->>'seriesId')::uuid);
   ELSE INSERT INTO formula_dependency(formula_version_id,owner_user_id,dependency_version_id) VALUES(v.id,uid,(b.value->>'formulaVersionId')::uuid) ON CONFLICT DO NOTHING; END IF;
  END LOOP;
  versions=formula_versions(uid,v.id);
  IF versions IS NULL THEN RAISE EXCEPTION 'Dependency quota' USING ERRCODE='P0003'; END IF;
  UPDATE formula SET name=arg->>'name',version_no=version_no+CASE WHEN action='update' THEN 1 ELSE 0 END WHERE id=f.id RETURNING * INTO f;
 ELSIF action='delete' THEN UPDATE formula SET deleted_at=clock_timestamp(),result_sharing=false,version_no=version_no+1 WHERE id=f.id RETURNING * INTO f;
 ELSIF action='sharing' THEN
  IF jsonb_typeof(arg->'resultSharing') IS DISTINCT FROM 'boolean' OR (SELECT count(*) FROM jsonb_object_keys(arg))<>1 THEN RAISE EXCEPTION 'Formula unavailable' USING ERRCODE='P0002'; END IF;
  UPDATE formula SET result_sharing=(arg->>'resultSharing')::boolean,version_no=version_no+1 WHERE id=f.id RETURNING * INTO f;
 END IF;
 IF manifest_owner(session_digest,CASE WHEN action='get' THEN NULL ELSE csrf_digest END) IS DISTINCT FROM uid THEN RAISE EXCEPTION 'Session expired' USING ERRCODE='P0004'; END IF;
 RETURN jsonb_build_object('id',f.id,'name',f.name,'version',f.version_no,'resultSharing',f.result_sharing,'versions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'formulaId',formula_id,'versionNo',version_no,'name',display_name,'spec',expression) ORDER BY version_no DESC) FROM formula_version WHERE formula_id=f.id AND owner_user_id=uid),'[]'::jsonb));
END $$;

CREATE FUNCTION formula_manifest_valid(m jsonb,uid uuid,shared boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE x jsonb; v formula_version; f formula; actual jsonb; ids uuid[];
BEGIN
 IF m->>'formatVersion' IS DISTINCT FROM '2' OR m->>'kind' IS DISTINCT FROM 'formula-execution' OR jsonb_typeof(m->'versions') IS DISTINCT FROM 'array' OR jsonb_array_length(m->'versions') NOT BETWEEN 1 AND 8 THEN RETURN false; END IF;
 actual=formula_versions(uid,(m->'parameters'->>'formulaVersionId')::uuid);
 IF actual IS NULL OR actual IS DISTINCT FROM m->'versions' THEN RETURN false; END IF;
 FOR x IN SELECT j FROM jsonb_array_elements(actual) j ORDER BY j->>'formulaId' LOOP
  SELECT * INTO f FROM formula WHERE id=(x->>'formulaId')::uuid AND owner_user_id=uid AND deleted_at IS NULL FOR SHARE NOWAIT;
  IF NOT FOUND OR (shared AND NOT f.result_sharing) THEN RETURN false; END IF;
 END LOOP;
 SELECT array_agg(DISTINCT (e.value->>'seriesId')::uuid ORDER BY (e.value->>'seriesId')::uuid) INTO ids FROM jsonb_array_elements(actual) item CROSS JOIN LATERAL jsonb_each(item->'spec'->'bindings') e WHERE e.value ? 'seriesId';
 IF ids IS DISTINCT FROM ARRAY(SELECT (i->'series'->>'id')::uuid FROM jsonb_array_elements(m->'inputs') i ORDER BY 1) THEN RETURN false; END IF;
 PERFORM 1 FROM series_semantics WHERE series_id=ANY(ids) ORDER BY series_id FOR SHARE NOWAIT;
 FOR x IN SELECT item FROM jsonb_array_elements(m->'inputs') item ORDER BY item->'series'->>'id' LOOP
  PERFORM 1 FROM series s JOIN indicator i ON i.id=s.indicator_id
   WHERE s.id=(x->'series'->>'id')::uuid AND s.unit=x->'series'->>'unit' AND s.base_year IS NOT DISTINCT FROM (x->'series'->>'baseYear')::integer
   AND s.indicator_id=(x->'series'->>'indicatorId')::uuid AND s.region_id=(x->'series'->>'regionId')::uuid
   AND s.methodology_variant=x->'series'->>'methodology' AND s.seasonal_adjustment=x->'series'->>'seasonalAdjustment'
   AND s.time_zone=x->'series'->>'timeZone' AND s.week_starts_on=(x->'series'->>'weekStartsOn')::integer
   AND CASE s.frequency WHEN 'D' THEN 'daily' WHEN 'W' THEN 'weekly' WHEN 'M' THEN 'monthly' WHEN 'Q' THEN 'quarterly' WHEN 'Y' THEN 'annual' END=x->'series'->>'frequency'
   AND i.definition=x->'series'->'indicator'->>'definition' FOR SHARE OF s NOWAIT;
  IF NOT FOUND THEN RETURN false; END IF;
 END LOOP;
 IF EXISTS(SELECT FROM series_semantics review JOIN series s ON s.id=review.series_id JOIN indicator i ON i.id=s.indicator_id WHERE review.series_id=ANY(ids) AND review.source_fingerprint IS DISTINCT FROM series_semantics_fingerprint(s,i)) THEN RETURN false; END IF;
 IF m->'semantics' IS DISTINCT FROM coalesce((SELECT jsonb_object_agg(series_id,metadata) FROM series_semantics WHERE series_id=ANY(ids)),'{}'::jsonb) THEN RETURN false; END IF;
 RETURN true;
EXCEPTION WHEN lock_not_available OR invalid_text_representation OR invalid_parameter_value THEN RETURN false;
END $$;

CREATE FUNCTION formula_manifest_save(digest text,csrf text,payload text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; m jsonb; mid uuid; fingerprint text; x jsonb;
BEGIN
 uid=manifest_owner(digest,csrf);
 IF uid IS NULL OR csrf IS NULL OR octet_length(payload)>8388608 THEN RETURN NULL; END IF;
 m=payload::jsonb;
 IF NOT formula_manifest_valid(m,uid,false) OR NOT manifest_accessible(m) THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,18));
 fingerprint=encode(sha256(convert_to(payload,'UTF8')),'hex');
 SELECT id INTO mid FROM observation_manifest WHERE owner_user_id=uid AND checksum=fingerprint;
 IF mid IS NOT NULL THEN RETURN mid; END IF;
 IF (SELECT count(*) FROM observation_manifest WHERE owner_user_id=uid)>=20 THEN RETURN NULL; END IF;
 IF manifest_owner(digest,csrf) IS DISTINCT FROM uid THEN RETURN NULL; END IF;
 INSERT INTO observation_manifest(owner_user_id,canonical_payload,checksum) VALUES(uid,payload,fingerprint) RETURNING id INTO mid;
 FOR x IN SELECT j FROM jsonb_array_elements(m->'versions') j LOOP
  INSERT INTO formula_manifest_version(manifest_id,owner_user_id,formula_version_id) VALUES(mid,uid,(x->>'id')::uuid);
 END LOOP;
 RETURN mid;
END $$;

-- The function replacements below preserve comparison-v1 semantics and add only
-- the independently validated formula-v2 branch. They are intentionally contained
-- in this new migration, never edits to an already applied migration.

DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='observation_manifest'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%formatVersion%' LOOP EXECUTE format('ALTER TABLE observation_manifest DROP CONSTRAINT %I',c.conname); END LOOP;
END $$;
ALTER TABLE observation_manifest ADD CONSTRAINT observation_manifest_format_check CHECK(coalesce(canonical_payload::jsonb->>'formatVersion' IN('1','2'),false));
CREATE OR REPLACE FUNCTION manifest_accessible(m jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE item jsonb; sid uuid; ds uuid; src uuid; obs jsonb; total integer=0; n integer=0; size integer; derived boolean=false;
BEGIN

 IF m->>'formatVersion'='2' THEN
  IF m->>'kind' IS DISTINCT FROM 'formula-execution' OR m->'algorithm' IS DISTINCT FROM '{"id":"formula-v1","precision":60,"places":10,"rounding":"half-even","missing":"propagate","maxDepth":8,"maxNodes":64,"maxVersions":8,"maxWork":128000}'::jsonb OR jsonb_typeof(m->'selection') IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  derived=true;
  m=m||jsonb_build_object('parameters',m->'selection','formatVersion',1,'kind','observation-selection','algorithm','{"id":"comparison-v1","decimalPrecision":60,"decimalPlaces":10,"rounding":"half-even"}'::jsonb);
 END IF;
 IF current_setting('transaction_isolation')<>'read committed' THEN RETURN false; END IF;
 IF jsonb_typeof(m->'inputs') IS DISTINCT FROM 'array' OR jsonb_typeof(m->'grid') IS DISTINCT FROM 'array'
 OR jsonb_array_length(m->'inputs') NOT BETWEEN (CASE WHEN derived THEN 1 ELSE 2 END) AND 8 OR jsonb_array_length(m->'grid')>2000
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

CREATE OR REPLACE FUNCTION manifest_save(digest text,csrf text,payload text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; existing uuid; result uuid; doc jsonb; fingerprint text;
BEGIN
 uid=manifest_owner(digest,csrf);
 IF uid IS NULL OR csrf IS NULL OR octet_length(payload)>8388608 THEN RETURN NULL; END IF;
 doc=payload::jsonb;
 IF doc->>'formatVersion' IS DISTINCT FROM '1' OR NOT manifest_accessible(doc) THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,18));
 fingerprint=encode(sha256(convert_to(payload,'UTF8')),'hex');
 SELECT id INTO existing FROM observation_manifest WHERE owner_user_id=uid AND checksum=fingerprint;
 IF existing IS NOT NULL THEN RETURN existing; END IF;
 IF (SELECT count(*) FROM observation_manifest WHERE owner_user_id=uid)>=20 THEN RETURN NULL; END IF;
 IF manifest_owner(digest,csrf) IS DISTINCT FROM uid THEN RETURN NULL; END IF;
 INSERT INTO observation_manifest(owner_user_id,canonical_payload,checksum) VALUES(uid,payload,fingerprint) RETURNING id INTO result;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION dashboard_document(d dashboard,r dashboard_revision,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE tile jsonb; m observation_manifest; tiles jsonb='[]'; allowed boolean;
BEGIN
 FOR tile IN SELECT x FROM jsonb_array_elements(r.snapshot->'charts') x LOOP
  SELECT * INTO m FROM observation_manifest WHERE id=(tile->>'manifestId')::uuid AND owner_user_id=d.owner_user_id;
  allowed=FOUND AND EXISTS(SELECT FROM dashboard_revision_manifest WHERE revision_id=r.id AND owner_user_id=d.owner_user_id AND chart_id=(tile->>'id')::uuid AND manifest_id=m.id);
  IF allowed THEN allowed=manifest_accessible(m.canonical_payload::jsonb); END IF;
  IF allowed AND m.canonical_payload::jsonb->>'formatVersion'='2' THEN allowed=formula_manifest_valid(m.canonical_payload::jsonb,d.owner_user_id,false); END IF;
  -- Internal payloads are computed and redacted before HTTP serialization.
  tiles=tiles||jsonb_build_array(tile||jsonb_build_object('state',CASE WHEN allowed THEN 'available' ELSE 'unavailable' END)||
   CASE WHEN allowed AND include_payload THEN jsonb_build_object('payload',m.canonical_payload,'checksum',m.checksum) ELSE '{}'::jsonb END);
 END LOOP;
 RETURN jsonb_build_object('id',d.id,'version',d.version_no,'revisionNo',r.revision_no,'title',r.snapshot->>'title','description',r.snapshot->>'description','charts',tiles,'visibility',d.visibility,'publishedRevisionNo',d.published_revision_no);
END $$;


CREATE FUNCTION dashboard_document(d dashboard,r dashboard_revision,include_payload boolean,shared boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE doc jsonb; tile jsonb; m observation_manifest; tiles jsonb='[]';
BEGIN
 doc=dashboard_document(d,r,include_payload);
 FOR tile IN SELECT x FROM jsonb_array_elements(doc->'charts') x LOOP
  SELECT * INTO m FROM observation_manifest WHERE id=(tile->>'manifestId')::uuid AND owner_user_id=d.owner_user_id;
  IF shared AND FOUND AND m.canonical_payload::jsonb->>'formatVersion'='2' AND NOT formula_manifest_valid(m.canonical_payload::jsonb,d.owner_user_id,true) THEN
   tile=(tile-'payload'-'checksum')||jsonb_build_object('state','unavailable');
  END IF;
  tiles=tiles||jsonb_build_array(tile);
 END LOOP;
 RETURN doc||jsonb_build_object('charts',tiles);
END $$;


CREATE OR REPLACE FUNCTION dashboard_operation(session_digest text,csrf_digest text,action text,target uuid,expected integer,arg jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; d dashboard; r dashboard_revision; tile jsonb; clean jsonb; charts jsonb='[]'; mid uuid; rid uuid; rev integer; cfg jsonb; existing dashboard_chart; shid uuid; n integer;
BEGIN
 IF action NOT IN('list','get','revisions','shares') AND csrf_digest IS NULL THEN RETURN jsonb_build_object('error','unauthorized'); END IF;
 uid=manifest_owner(session_digest,CASE WHEN action IN('list','get','revisions','shares') THEN NULL ELSE csrf_digest END);
 IF uid IS NULL THEN RETURN jsonb_build_object('error','unauthorized'); END IF;
 IF current_setting('transaction_isolation')<>'read committed' THEN RETURN jsonb_build_object('error','unavailable'); END IF;
 IF jsonb_typeof(arg) IS DISTINCT FROM 'object' THEN RETURN jsonb_build_object('error','invalid'); END IF;
 IF action IN('share','publish') AND (arg->>'revisionNo' IS NULL OR (arg->>'revisionNo')::integer NOT BETWEEN 1 AND 50) THEN RETURN jsonb_build_object('error','invalid'); END IF;
 IF action='list' THEN RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'title',title,'version',version_no,'revisionNo',latest_revision_no,'visibility',visibility) ORDER BY updated_at DESC,id) FROM dashboard WHERE owner_user_id=uid AND deleted_at IS NULL),'[]'::jsonb),
  'usage',jsonb_build_object('dashboards',(SELECT count(*) FROM dashboard WHERE owner_user_id=uid),'dashboardLimit',10,'manifests',(SELECT count(*) FROM observation_manifest WHERE owner_user_id=uid),'manifestLimit',20,'manifestBytes',(SELECT coalesce(sum(octet_length(canonical_payload)),0) FROM observation_manifest WHERE owner_user_id=uid),'manifestByteLimit',8388608,'revisionLimit',50,'chartLimit',8)); END IF;
 IF action='create' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,9));
  IF (SELECT count(*) FROM dashboard WHERE owner_user_id=uid)>=10 THEN RETURN jsonb_build_object('error','quota'); END IF;
  IF arg->>'title' IS NULL OR EXISTS(SELECT FROM jsonb_object_keys(arg) k WHERE k<>'title') OR length(arg->>'title') NOT BETWEEN 1 AND 120 OR octet_length(arg::text)>16384 THEN RETURN jsonb_build_object('error','invalid'); END IF;
  INSERT INTO dashboard(owner_user_id,title) VALUES(uid,arg->>'title') RETURNING * INTO d;
  INSERT INTO dashboard_revision(dashboard_id,owner_user_id,revision_no,snapshot) VALUES(d.id,uid,1,jsonb_build_object('title',d.title,'description','','charts','[]'::jsonb)) RETURNING * INTO r;
  UPDATE dashboard SET latest_revision_no=1 WHERE id=d.id RETURNING * INTO d;
  IF manifest_owner(session_digest,csrf_digest) IS DISTINCT FROM uid THEN RAISE EXCEPTION 'Session expired' USING ERRCODE='P0004'; END IF;
  RETURN dashboard_document(d,r,false);
 END IF;
 IF action IN('open','save','delete','publish','share','revoke') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,9));
  SELECT * INTO d FROM dashboard WHERE id=target AND owner_user_id=uid AND deleted_at IS NULL FOR UPDATE;
 ELSE
  SELECT * INTO d FROM dashboard WHERE id=target AND owner_user_id=uid AND deleted_at IS NULL;
 END IF;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','unavailable'); END IF;
 IF action IN('open','save','delete','publish','share','revoke') AND d.version_no IS DISTINCT FROM expected THEN RETURN jsonb_build_object('error','conflict'); END IF;
 SELECT * INTO r FROM dashboard_revision WHERE dashboard_id=d.id AND owner_user_id=uid AND revision_no=coalesce((arg->>'revisionNo')::integer,d.latest_revision_no);
 IF NOT FOUND THEN RETURN jsonb_build_object('error','unavailable'); END IF;
 IF action='open' THEN RETURN dashboard_document(d,r,false); END IF;
 IF action='get' THEN RETURN dashboard_document(d,r,coalesce((arg->>'payload')::boolean,true)); END IF;
 IF action='revisions' THEN RETURN jsonb_build_object('items',(SELECT jsonb_agg(jsonb_build_object('revisionNo',revision_no,'savedAt',saved_at,'title',snapshot->>'title') ORDER BY revision_no DESC) FROM dashboard_revision WHERE dashboard_id=d.id AND owner_user_id=uid)); END IF;
 IF action='shares' THEN RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'revisionNo',revision_no,'expiresAt',expires_at,'revokedAt',revoked_at) ORDER BY created_at DESC) FROM dashboard_share_link WHERE dashboard_id=d.id AND owner_user_id=uid),'[]'::jsonb)); END IF;
 IF action='save' THEN
  IF arg->>'title' IS NULL OR arg->>'description' IS NULL OR EXISTS(SELECT FROM jsonb_object_keys(arg) k WHERE k NOT IN('title','description','charts')) OR jsonb_typeof(arg->'charts') IS DISTINCT FROM 'array' OR jsonb_array_length(arg->'charts')>8 OR length(arg->>'title') NOT BETWEEN 1 AND 120 OR length(arg->>'description')>1000 THEN RETURN jsonb_build_object('error','invalid'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,18));
  FOR tile IN SELECT x FROM jsonb_array_elements(arg->'charts') x LOOP
   IF jsonb_typeof(tile) IS DISTINCT FROM 'object' OR EXISTS(SELECT FROM jsonb_object_keys(tile) k WHERE k NOT IN('id','title','chartType','layout','request','manifestId','payload'))
    OR length(tile->>'title') NOT BETWEEN 1 AND 120 OR tile->>'chartType' NOT IN('line','table')
    OR jsonb_typeof(tile->'layout') IS DISTINCT FROM 'object' OR EXISTS(SELECT FROM jsonb_object_keys(tile->'layout') k WHERE k NOT IN('x','y','w','h'))
    OR (tile->'layout'->>'x')::integer NOT BETWEEN 0 AND 11 OR (tile->'layout'->>'y')::integer NOT BETWEEN 0 AND 100
    OR (tile->'layout'->>'w')::integer NOT BETWEEN 1 AND 12 OR (tile->'layout'->>'h')::integer NOT BETWEEN 1 AND 12
    OR (tile->'layout'->>'x')::integer+(tile->'layout'->>'w')::integer>12 THEN RETURN jsonb_build_object('error','invalid'); END IF;
   SELECT * INTO existing FROM dashboard_chart WHERE id=(tile->>'id')::uuid;
   IF FOUND AND (existing.dashboard_id<>d.id OR existing.owner_user_id<>uid) THEN RETURN jsonb_build_object('error','unavailable'); END IF;
   IF tile ? 'payload' THEN
    IF tile->'request' IS DISTINCT FROM (tile->>'payload')::jsonb->'parameters' THEN RETURN jsonb_build_object('error','invalid'); END IF;
    IF (tile->>'payload')::jsonb->>'formatVersion'='2' THEN mid=formula_manifest_save(session_digest,csrf_digest,tile->>'payload'); ELSE mid=manifest_save(session_digest,csrf_digest,tile->>'payload'); END IF;
    IF mid IS NULL THEN IF manifest_owner(session_digest,csrf_digest) IS DISTINCT FROM uid THEN RAISE EXCEPTION 'Session expired' USING ERRCODE='P0004'; END IF; IF (SELECT count(*) FROM observation_manifest WHERE owner_user_id=uid)>=20 THEN RAISE EXCEPTION 'Manifest quota' USING ERRCODE='P0003'; END IF; RAISE EXCEPTION 'Dashboard evidence unavailable' USING ERRCODE='P0002'; END IF;
   ELSE
    mid=(tile->>'manifestId')::uuid;
    IF NOT EXISTS(SELECT FROM observation_manifest m WHERE m.id=mid AND m.owner_user_id=uid AND m.canonical_payload::jsonb->'parameters'=tile->'request') THEN RETURN jsonb_build_object('error','unavailable'); END IF;
   END IF;
   clean=(tile-'payload'-'manifestId')||jsonb_build_object('manifestId',mid);
   charts=charts||jsonb_build_array(clean);
  END LOOP;
  cfg=jsonb_build_object('title',arg->>'title','description',arg->>'description','charts',charts);
  IF octet_length(cfg::text)>16384 OR (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(charts) x)<>jsonb_array_length(charts) THEN RAISE EXCEPTION 'Invalid configuration' USING ERRCODE='P0002'; END IF;
  IF cfg=r.snapshot THEN RETURN dashboard_document(d,r,false); END IF;
  IF d.latest_revision_no>=50 THEN RAISE EXCEPTION 'Revision quota' USING ERRCODE='P0003'; END IF;
  rev=d.latest_revision_no+1;
  INSERT INTO dashboard_revision(dashboard_id,owner_user_id,revision_no,snapshot) VALUES(d.id,uid,rev,cfg) RETURNING id INTO rid;
  -- Current tiles are mutable; every historical snapshot keeps separate immutable owner-composite references.
  DELETE FROM dashboard_chart WHERE dashboard_id=d.id AND owner_user_id=uid;
  FOR tile IN SELECT x FROM jsonb_array_elements(charts) x LOOP
   INSERT INTO dashboard_chart(id,dashboard_id,owner_user_id,title,chart_type,layout_x,layout_y,layout_w,layout_h,settings,manifest_id)
    VALUES((tile->>'id')::uuid,d.id,uid,tile->>'title',tile->>'chartType',(tile->'layout'->>'x')::integer,(tile->'layout'->>'y')::integer,(tile->'layout'->>'w')::integer,(tile->'layout'->>'h')::integer,tile->'request',(tile->>'manifestId')::uuid);
   INSERT INTO dashboard_revision_manifest(revision_id,owner_user_id,chart_id,manifest_id) VALUES(rid,uid,(tile->>'id')::uuid,(tile->>'manifestId')::uuid);
  END LOOP;
  UPDATE dashboard SET title=arg->>'title',description=arg->>'description',latest_revision_no=rev,version_no=version_no+1 WHERE id=d.id RETURNING * INTO d;
  SELECT * INTO r FROM dashboard_revision WHERE id=rid;
 ELSIF action='delete' THEN
  UPDATE dashboard SET deleted_at=clock_timestamp(),visibility='private',published_revision_no=NULL,version_no=version_no+1 WHERE id=d.id RETURNING * INTO d;
  UPDATE dashboard_share_link SET revoked_at=clock_timestamp() WHERE dashboard_id=d.id AND owner_user_id=uid AND revoked_at IS NULL;
 ELSIF action='publish' THEN
  IF arg->>'visibility' NOT IN('private','public') THEN RETURN jsonb_build_object('error','invalid'); END IF;
  IF arg->>'visibility'='public' AND EXISTS(SELECT FROM jsonb_array_elements(dashboard_document(d,r,false,true)->'charts') t WHERE t->>'state'<>'available') THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  UPDATE dashboard SET visibility=arg->>'visibility',published_revision_no=CASE WHEN arg->>'visibility'='public' THEN r.revision_no ELSE NULL END,version_no=version_no+1 WHERE id=d.id RETURNING * INTO d;
 ELSIF action='share' THEN
  IF EXISTS(SELECT FROM jsonb_array_elements(dashboard_document(d,r,false,true)->'charts') t WHERE t->>'state'<>'available') THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  IF (SELECT count(*) FROM dashboard_share_link WHERE dashboard_id=d.id)>=50 OR (SELECT count(*) FROM dashboard_share_link WHERE dashboard_id=d.id AND revoked_at IS NULL AND expires_at>clock_timestamp())>=5 THEN RETURN jsonb_build_object('error','quota'); END IF;
  IF arg->>'days' IS NULL OR arg->>'digest' IS NULL OR (arg->>'days')::integer NOT BETWEEN 1 AND 30 OR arg->>'digest' !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('error','invalid'); END IF;
  INSERT INTO dashboard_share_link(dashboard_id,owner_user_id,token_hash,expires_at,revision_no) VALUES(d.id,uid,arg->>'digest',clock_timestamp()+make_interval(days=>(arg->>'days')::integer),r.revision_no) RETURNING id INTO shid;
  UPDATE dashboard SET version_no=version_no+1 WHERE id=d.id RETURNING * INTO d;
  IF manifest_owner(session_digest,csrf_digest) IS DISTINCT FROM uid THEN RAISE EXCEPTION 'Session expired' USING ERRCODE='P0004'; END IF;
  RETURN jsonb_build_object('id',shid,'version',d.version_no,'revisionNo',r.revision_no);
 ELSIF action='revoke' THEN
  UPDATE dashboard_share_link SET revoked_at=clock_timestamp() WHERE id=(arg->>'shareId')::uuid AND dashboard_id=d.id AND owner_user_id=uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  UPDATE dashboard SET version_no=version_no+1 WHERE id=d.id RETURNING * INTO d;
 ELSE RETURN jsonb_build_object('error','invalid');
 END IF;
 IF manifest_owner(session_digest,csrf_digest) IS DISTINCT FROM uid THEN RAISE EXCEPTION 'Session expired' USING ERRCODE='P0004'; END IF;
 RETURN dashboard_document(d,r,false);
END $$;

CREATE OR REPLACE FUNCTION dashboard_resolve(share_digest text,public_id uuid,revision integer,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE d dashboard; r dashboard_revision; sh dashboard_share_link;
BEGIN
 IF share_digest IS NOT NULL THEN
  SELECT * INTO sh FROM dashboard_share_link WHERE token_hash=share_digest AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE NOWAIT;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO d FROM dashboard WHERE id=sh.dashboard_id AND owner_user_id=sh.owner_user_id AND deleted_at IS NULL FOR SHARE NOWAIT;
  revision=sh.revision_no;
 ELSE
  SELECT * INTO d FROM dashboard WHERE id=public_id AND deleted_at IS NULL AND visibility='public' AND published_revision_no IS NOT NULL FOR SHARE NOWAIT;
  revision=d.published_revision_no;
 END IF;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM app_user WHERE id=d.owner_user_id AND account_status='active' AND email_verified_at IS NOT NULL) THEN RETURN NULL; END IF;
 SELECT * INTO r FROM dashboard_revision WHERE dashboard_id=d.id AND owner_user_id=d.owner_user_id AND revision_no=revision;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- Only evidence reachable through this specific live grant/reviewed revision may be replayed.
 RETURN dashboard_document(d,r,include_payload,true);
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END $$;
GRANT SELECT ON dashboard_share_link TO wirtschaft_formula_executor;
CREATE POLICY formula_share_lookup ON dashboard_share_link FOR SELECT TO wirtschaft_formula_executor USING(true);
DO $$ DECLARE signature text; ns text=current_schema(); BEGIN
 FOREACH signature IN ARRAY ARRAY['formula_versions(uuid,uuid)','formula_operation(text,text,text,uuid,integer,jsonb)','formula_manifest_valid(jsonb,uuid,boolean)','formula_manifest_save(text,text,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO wirtschaft_formula_executor',signature);
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',signature,ns);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',signature);
 END LOOP;
 ALTER FUNCTION dashboard_document(dashboard,dashboard_revision,boolean,boolean) OWNER TO wirtschaft_dashboard_executor;
 EXECUTE format('ALTER FUNCTION dashboard_document(dashboard,dashboard_revision,boolean,boolean) SET search_path=pg_catalog,%I,pg_temp',ns);
 REVOKE ALL ON FUNCTION dashboard_document(dashboard,dashboard_revision,boolean,boolean) FROM PUBLIC;
 EXECUTE format('GRANT USAGE ON SCHEMA %I TO wirtschaft_formula_executor',ns);
END $$;
GRANT EXECUTE ON FUNCTION formula_manifest_valid(jsonb,uuid,boolean),formula_manifest_save(text,text,text) TO wirtschaft_dashboard_executor;

CREATE OR REPLACE FUNCTION manifest_load(digest text,target uuid,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; row observation_manifest;
BEGIN
 uid=manifest_owner(digest);
 IF uid IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO row FROM observation_manifest WHERE id=target AND owner_user_id=uid;
 IF NOT FOUND OR row.canonical_payload::jsonb->>'formatVersion' IS DISTINCT FROM '1' OR NOT manifest_accessible(row.canonical_payload::jsonb) THEN RETURN NULL; END IF;
 RETURN CASE WHEN include_payload THEN jsonb_build_object('payload',row.canonical_payload,'checksum',row.checksum) ELSE '{}'::jsonb END;
END $$;
DO $$ DECLARE signature text; ns text=current_schema(); BEGIN
 FOREACH signature IN ARRAY ARRAY['manifest_accessible(jsonb)','manifest_save(text,text,text)','manifest_load(text,uuid,boolean)','dashboard_document(dashboard,dashboard_revision,boolean)','dashboard_operation(text,text,text,uuid,integer,jsonb)','dashboard_resolve(text,uuid,integer,boolean)'] LOOP
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',signature,ns);
 END LOOP;
END $$;

DO $$ DECLARE ns text=current_schema(); BEGIN
 ALTER FUNCTION series_semantics_fingerprint(series,indicator) OWNER TO wirtschaft_formula_executor;
 EXECUTE format('ALTER FUNCTION series_semantics_fingerprint(series,indicator) SET search_path=pg_catalog,%I,pg_temp',ns);
 EXECUTE format('ALTER FUNCTION review_series_semantics() SET search_path=pg_catalog,%I,pg_temp',ns);
 REVOKE ALL ON FUNCTION series_semantics_fingerprint(series,indicator),review_series_semantics() FROM PUBLIC;
END $$;
