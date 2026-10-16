-- Refuse to discard account closure requests. No personal or official evidence is deleted.
DO $$ BEGIN IF EXISTS(SELECT FROM app_user WHERE closed_at IS NOT NULL) THEN RAISE EXCEPTION 'Retained account closure requests; rollback images only'; END IF; END $$;
DROP FUNCTION auth_close_account(text,text,text);
DROP FUNCTION auth_account_export(text,text,text);
DROP POLICY auth_export_dashboard ON dashboard;
DROP POLICY auth_export_revisions ON dashboard_revision;
DROP POLICY auth_export_shares ON dashboard_share_link;
DROP POLICY auth_export_formulas ON formula;
DROP POLICY auth_export_formula_versions ON formula_version;
DROP POLICY auth_export_manifests ON observation_manifest;
REVOKE SELECT ON dashboard,dashboard_revision,dashboard_share_link,formula,formula_version,observation_manifest FROM wirtschaft_auth_executor;
CREATE OR REPLACE FUNCTION auth_mail_stats() RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$
 SELECT jsonb_build_object('queued',count(*) FILTER(WHERE state='queued'),'leased',count(*) FILTER(WHERE state='leased'),
 'failed',count(*) FILTER(WHERE state='failed'),'accepted',count(*) FILTER(WHERE state='accepted'),
 'expired',count(*) FILTER(WHERE state='expired'),'oldestPendingSeconds',coalesce(extract(epoch FROM clock_timestamp()-min(created_at) FILTER(WHERE state IN ('queued','leased')))::integer,0)) FROM auth_mail_outbox;
$$;

DO $$ DECLARE ns text=current_schema(); BEGIN EXECUTE format('ALTER FUNCTION auth_mail_stats() SET search_path=pg_catalog,%I,pg_temp',ns); END $$;
ALTER TABLE app_user DROP COLUMN closed_at;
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
    IF (tile->>'payload')::jsonb->>'formatVersion' IN('2','3') THEN mid=formula_manifest_save(session_digest,csrf_digest,tile->>'payload'); ELSE mid=manifest_save(session_digest,csrf_digest,tile->>'payload'); END IF;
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
CREATE OR REPLACE FUNCTION formula_operation(session_digest text,csrf_digest text,action text,target uuid,expected integer,arg jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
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

DO $$ DECLARE ns text=current_schema(); BEGIN
 EXECUTE format('ALTER FUNCTION dashboard_operation(text,text,text,uuid,integer,jsonb) SET search_path=pg_catalog,%I,pg_temp',ns);
 EXECUTE format('ALTER FUNCTION formula_operation(text,text,text,uuid,integer,jsonb) SET search_path=pg_catalog,%I,pg_temp',ns);
END $$;
