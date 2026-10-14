-- Saved configurations and immutable revision references; no public/auth login grants.
-- Public reads resolve reviewed revisions through capabilities, never mutable draft rows.
ALTER POLICY dashboard_read ON dashboard USING(owner_user_id=current_owner_id());
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='wirtschaft_dashboard_executor') THEN
  CREATE ROLE wirtschaft_dashboard_executor NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='wirtschaft_dashboard_executor' AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) OR EXISTS(SELECT FROM pg_auth_members WHERE member='wirtschaft_dashboard_executor'::regrole) THEN RAISE EXCEPTION 'Unsafe dashboard executor'; END IF;
END $$;
ALTER TABLE dashboard ADD COLUMN version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0);
ALTER TABLE dashboard ADD COLUMN latest_revision_no integer NOT NULL DEFAULT 0 CHECK(latest_revision_no BETWEEN 0 AND 50);
ALTER TABLE dashboard ADD COLUMN published_revision_no integer;
ALTER TABLE dashboard ADD COLUMN deleted_at timestamptz;
ALTER TABLE dashboard_chart ADD COLUMN manifest_id uuid;
ALTER TABLE dashboard_chart ADD FOREIGN KEY(manifest_id,owner_user_id) REFERENCES observation_manifest(id,owner_user_id) ON DELETE RESTRICT;
ALTER TABLE dashboard_revision ADD UNIQUE(id,owner_user_id);
ALTER TABLE dashboard_revision ADD UNIQUE(dashboard_id,owner_user_id,revision_no);
ALTER TABLE dashboard_share_link ADD COLUMN revision_no integer;
ALTER TABLE dashboard_share_link ADD FOREIGN KEY(dashboard_id,owner_user_id,revision_no) REFERENCES dashboard_revision(dashboard_id,owner_user_id,revision_no) ON DELETE RESTRICT;
ALTER TABLE dashboard ADD FOREIGN KEY(id,owner_user_id,published_revision_no) REFERENCES dashboard_revision(dashboard_id,owner_user_id,revision_no) ON DELETE RESTRICT;
CREATE TABLE dashboard_revision_manifest (
 revision_id uuid NOT NULL, owner_user_id uuid NOT NULL, chart_id uuid NOT NULL, manifest_id uuid NOT NULL,
 PRIMARY KEY(revision_id,chart_id),
 FOREIGN KEY(revision_id,owner_user_id) REFERENCES dashboard_revision(id,owner_user_id) ON DELETE RESTRICT,
 FOREIGN KEY(manifest_id,owner_user_id) REFERENCES observation_manifest(id,owner_user_id) ON DELETE RESTRICT
);
ALTER TABLE dashboard_revision_manifest ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_revision_manifest FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_evidence_read ON dashboard_revision_manifest FOR SELECT TO wirtschaft_dashboard_executor USING(true);
CREATE POLICY dashboard_evidence_insert ON dashboard_revision_manifest FOR INSERT TO wirtschaft_dashboard_executor WITH CHECK(true);
CREATE TRIGGER dashboard_revision_immutable BEFORE UPDATE OR DELETE ON dashboard_revision FOR EACH ROW EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER dashboard_revision_no_truncate BEFORE TRUNCATE ON dashboard_revision FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER dashboard_revision_manifest_immutable BEFORE UPDATE OR DELETE ON dashboard_revision_manifest FOR EACH ROW EXECUTE FUNCTION reject_observation_mutation();
CREATE TRIGGER dashboard_revision_manifest_no_truncate BEFORE TRUNCATE ON dashboard_revision_manifest FOR EACH STATEMENT EXECUTE FUNCTION reject_observation_mutation();
CREATE INDEX dashboard_active_owner_idx ON dashboard(owner_user_id,updated_at DESC,id) WHERE deleted_at IS NULL;
GRANT SELECT,INSERT,UPDATE ON dashboard,dashboard_chart,dashboard_share_link TO wirtschaft_dashboard_executor;
GRANT DELETE ON dashboard_chart TO wirtschaft_dashboard_executor;
GRANT SELECT,INSERT ON dashboard_revision,dashboard_revision_manifest TO wirtschaft_dashboard_executor;
-- Visibility trigger inspects this graph, but issue #9 cannot write/use formulas.
GRANT SELECT ON dashboard_chart_input,formula,formula_version TO wirtschaft_dashboard_executor;
GRANT SELECT ON observation_manifest,series,dataset,data_source,observation,public_observation_provenance TO wirtschaft_dashboard_executor;
GRANT SELECT(id,account_status,email_verified_at) ON app_user TO wirtschaft_dashboard_executor;
GRANT SELECT(user_id,token_hash,csrf_hash,revoked_at,expires_at,absolute_expires_at) ON auth_session TO wirtschaft_dashboard_executor;
GRANT UPDATE(id) ON dataset,data_source TO wirtschaft_dashboard_executor;
CREATE POLICY dashboard_account_lookup ON app_user FOR SELECT TO wirtschaft_dashboard_executor USING(true);
CREATE POLICY dashboard_session_lookup ON auth_session FOR SELECT TO wirtschaft_dashboard_executor USING(true);
CREATE POLICY dashboard_manifest_lookup ON observation_manifest FOR SELECT TO wirtschaft_dashboard_executor USING(true);
CREATE POLICY dashboard_dataset_lock ON dataset FOR UPDATE TO wirtschaft_dashboard_executor USING(is_public) WITH CHECK(false);
CREATE POLICY dashboard_source_lock ON data_source FOR UPDATE TO wirtschaft_dashboard_executor USING(EXISTS(SELECT FROM dataset d WHERE d.data_source_id=data_source.id AND d.is_public)) WITH CHECK(false);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['dashboard','dashboard_chart','dashboard_share_link'] LOOP
  EXECUTE format('CREATE POLICY dashboard_capability ON %I TO wirtschaft_dashboard_executor USING(true) WITH CHECK(true)',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['dashboard_revision'] LOOP
  EXECUTE format('CREATE POLICY dashboard_capability_read ON %I FOR SELECT TO wirtschaft_dashboard_executor USING(true)',t);
  EXECUTE format('CREATE POLICY dashboard_capability_insert ON %I FOR INSERT TO wirtschaft_dashboard_executor WITH CHECK(true)',t);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION manifest_owner(text,text),manifest_accessible(jsonb),manifest_save(text,text,text) TO wirtschaft_dashboard_executor;

CREATE FUNCTION dashboard_document(d dashboard,r dashboard_revision,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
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
CREATE FUNCTION dashboard_operation(session_digest text,csrf_digest text,action text,target uuid,expected integer,arg jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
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
CREATE FUNCTION dashboard_resolve(share_digest text,public_id uuid,revision integer,include_payload boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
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
DO $$ DECLARE signature text; s text=current_schema(); BEGIN
 FOREACH signature IN ARRAY ARRAY['dashboard_document(dashboard,dashboard_revision,boolean)','dashboard_operation(text,text,text,uuid,integer,jsonb)','dashboard_resolve(text,uuid,integer,boolean)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO wirtschaft_dashboard_executor',signature);
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',signature,s);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',signature);
 END LOOP;
 EXECUTE format('GRANT USAGE ON SCHEMA %I TO wirtschaft_dashboard_executor',s);
END $$;
