DO $$ BEGIN
 IF EXISTS(SELECT FROM formula_version) OR EXISTS(SELECT FROM observation_manifest WHERE canonical_payload::jsonb->>'formatVersion'='2') OR EXISTS(SELECT FROM series_semantics) THEN RAISE EXCEPTION 'Formula evidence or reviewed semantics exists; retain migration 0008'; END IF;
END $$;
DROP FUNCTION dashboard_document(dashboard,dashboard_revision,boolean,boolean);
CREATE OR REPLACE FUNCTION manifest_accessible(m jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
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

CREATE OR REPLACE FUNCTION manifest_save(digest text,csrf text,payload text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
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

CREATE OR REPLACE FUNCTION dashboard_document(d dashboard,r dashboard_revision,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE tile jsonb; m observation_manifest; tiles jsonb='[]'; allowed boolean;
BEGIN
 FOR tile IN SELECT x FROM jsonb_array_elements(r.snapshot->'charts') x LOOP
  SELECT * INTO m FROM observation_manifest WHERE id=(tile->>'manifestId')::uuid AND owner_user_id=d.owner_user_id;
  allowed=FOUND AND EXISTS(SELECT FROM dashboard_revision_manifest WHERE revision_id=r.id AND owner_user_id=d.owner_user_id AND chart_id=(tile->>'id')::uuid AND manifest_id=m.id);
  IF allowed THEN allowed=manifest_accessible(m.canonical_payload::jsonb); END IF;
  -- Internal payloads are computed and redacted before HTTP serialization.
  tiles=tiles||jsonb_build_array(tile||jsonb_build_object('state',CASE WHEN allowed THEN 'available' ELSE 'unavailable' END)||
   CASE WHEN allowed AND include_payload THEN jsonb_build_object('payload',m.canonical_payload,'checksum',m.checksum) ELSE '{}'::jsonb END);
 END LOOP;
 RETURN jsonb_build_object('id',d.id,'version',d.version_no,'revisionNo',r.revision_no,'title',r.snapshot->>'title','description',r.snapshot->>'description','charts',tiles,'visibility',d.visibility,'publishedRevisionNo',d.published_revision_no);
END $$;

CREATE OR REPLACE FUNCTION dashboard_operation(session_digest text,csrf_digest text,action text,target uuid,expected integer,arg jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; d dashboard; r dashboard_revision; tile jsonb; clean jsonb; charts jsonb='[]'; mid uuid; rid uuid; rev integer; cfg jsonb; existing dashboard_chart; shid uuid; n integer;
BEGIN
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
    mid=manifest_save(session_digest,csrf_digest,tile->>'payload');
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
  IF arg->>'visibility'='public' AND EXISTS(SELECT FROM jsonb_array_elements(dashboard_document(d,r,false)->'charts') t WHERE t->>'state'<>'available') THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  UPDATE dashboard SET visibility=arg->>'visibility',published_revision_no=CASE WHEN arg->>'visibility'='public' THEN r.revision_no ELSE NULL END,version_no=version_no+1 WHERE id=d.id RETURNING * INTO d;
 ELSIF action='share' THEN
  IF EXISTS(SELECT FROM jsonb_array_elements(dashboard_document(d,r,false)->'charts') t WHERE t->>'state'<>'available') THEN RETURN jsonb_build_object('error','unavailable'); END IF;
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
 RETURN dashboard_document(d,r,include_payload);
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END $$;
DROP FUNCTION formula_operation(text,text,text,uuid,integer,jsonb),formula_manifest_save(text,text,text),formula_manifest_valid(jsonb,uuid,boolean),formula_versions(uuid,uuid);
DROP TABLE formula_manifest_version,formula_dependency,series_semantics;
DROP FUNCTION review_series_semantics(),series_semantics_fingerprint(series,indicator);
DROP TRIGGER formula_evidence_immutable ON formula_version;
DROP TRIGGER formula_evidence_no_truncate ON formula_version;
DROP TRIGGER formula_evidence_immutable ON formula_input;
DROP TRIGGER formula_evidence_no_truncate ON formula_input;
ALTER TABLE formula DROP COLUMN version_no,DROP COLUMN result_sharing,DROP COLUMN deleted_at;
ALTER TABLE formula_version DROP COLUMN display_name;
ALTER TABLE observation_manifest DROP CONSTRAINT observation_manifest_format_check;
ALTER TABLE observation_manifest ADD CHECK((canonical_payload::jsonb->>'formatVersion') IS NOT DISTINCT FROM '1');
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['formula','formula_version','formula_input'] LOOP
  EXECUTE format('DROP POLICY formula_capability_read ON %I',t);
  EXECUTE format('DROP POLICY formula_capability_insert ON %I',t);
 END LOOP;
END $$;
DROP POLICY formula_capability_insert ON observation_manifest;
DROP POLICY formula_capability_update ON formula;
DROP POLICY formula_manifest_read ON observation_manifest;
DROP POLICY formula_account_lookup ON app_user;
DROP POLICY formula_session_lookup ON auth_session;
DROP POLICY formula_dataset_lock ON dataset;
DROP POLICY formula_source_lock ON data_source;
DROP POLICY formula_series_lock ON series;
DROP POLICY formula_dashboard_lookup ON dashboard;
DROP POLICY formula_chart_lookup ON dashboard_chart;
DROP POLICY formula_chart_input_lookup ON dashboard_chart_input;
DROP POLICY formula_share_lookup ON dashboard_share_link;
REVOKE ALL ON formula,formula_version,formula_input,observation_manifest,series,indicator,dataset,data_source,observation,public_observation_provenance,dashboard,dashboard_chart,dashboard_chart_input,dashboard_share_link FROM wirtschaft_formula_executor;
REVOKE SELECT(id,account_status,email_verified_at) ON app_user FROM wirtschaft_formula_executor;
REVOKE SELECT(user_id,token_hash,csrf_hash,revoked_at,expires_at,absolute_expires_at) ON auth_session FROM wirtschaft_formula_executor;
REVOKE UPDATE(id) ON dataset,data_source,series FROM wirtschaft_formula_executor;
REVOKE EXECUTE ON FUNCTION manifest_owner(text,text),manifest_accessible(jsonb) FROM wirtschaft_formula_executor;

CREATE OR REPLACE FUNCTION manifest_load(digest text,target uuid,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; row observation_manifest;
BEGIN
 uid=manifest_owner(digest);
 IF uid IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO row FROM observation_manifest WHERE id=target AND owner_user_id=uid;
 IF NOT FOUND OR NOT manifest_accessible(row.canonical_payload::jsonb) THEN RETURN NULL; END IF;
 RETURN CASE WHEN include_payload THEN jsonb_build_object('payload',row.canonical_payload,'checksum',row.checksum) ELSE '{}'::jsonb END;
END $$;
DO $$ DECLARE signature text; ns text=current_schema(); BEGIN
 FOREACH signature IN ARRAY ARRAY['manifest_accessible(jsonb)','manifest_save(text,text,text)','manifest_load(text,uuid,boolean)','dashboard_document(dashboard,dashboard_revision,boolean)','dashboard_operation(text,text,text,uuid,integer,jsonb)','dashboard_resolve(text,uuid,integer,boolean)'] LOOP
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',signature,ns);
 END LOOP;
END $$;
