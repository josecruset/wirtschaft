-- Active resources and retained historical evidence have separate, explicit budgets.
-- No observation, manifest, formula version or dashboard revision is changed or removed.
DO $$ DECLARE def text; BEGIN
 SELECT pg_get_functiondef('dashboard_operation(text,text,text,uuid,integer,jsonb)'::regprocedure) INTO def;
 IF position('FROM dashboard WHERE owner_user_id=uid)' IN def)=0 THEN RAISE EXCEPTION 'Unexpected dashboard quota implementation'; END IF;
 def=replace(def,'FROM dashboard WHERE owner_user_id=uid)','FROM dashboard WHERE owner_user_id=uid AND deleted_at IS NULL)');
 def=replace(def,'''dashboardLimit'',10,','''dashboardLimit'',10,''archivedDashboards'',(SELECT count(*) FROM dashboard WHERE owner_user_id=uid AND deleted_at IS NOT NULL),''dashboardHistoryLimit'',1000,');
 def=replace(def,'IF action=''create'' THEN','IF action=''create'' THEN
  IF (SELECT count(*) FROM dashboard WHERE owner_user_id=uid)>=1000 THEN RETURN jsonb_build_object(''error'',''quota''); END IF;');
 EXECUTE def;
 SELECT pg_get_functiondef('formula_operation(text,text,text,uuid,integer,jsonb)'::regprocedure) INTO def;
 IF position('FROM formula WHERE owner_user_id=uid)' IN def)=0 THEN RAISE EXCEPTION 'Unexpected formula quota implementation'; END IF;
 def=replace(def,'FROM formula WHERE owner_user_id=uid)','FROM formula WHERE owner_user_id=uid AND deleted_at IS NULL)');
 def=replace(def,'''formulaLimit'',20,','''formulaLimit'',20,''archivedFormulas'',(SELECT count(*) FROM formula WHERE owner_user_id=uid AND deleted_at IS NOT NULL),''formulaHistoryLimit'',1000,');
 def=replace(def,'IF action=''create'' THEN','IF action=''create'' THEN
   IF (SELECT count(*) FROM formula WHERE owner_user_id=uid)>=1000 THEN RETURN jsonb_build_object(''error'',''quota''); END IF;');
 EXECUTE def;
END $$;
ALTER TABLE app_user ADD COLUMN closed_at timestamptz;
-- This executor can read personal resources only through the session-bound export capability.
GRANT SELECT ON dashboard,dashboard_revision,dashboard_share_link,formula,formula_version,observation_manifest TO wirtschaft_auth_executor;
CREATE POLICY auth_export_dashboard ON dashboard FOR SELECT TO wirtschaft_auth_executor USING(true);
CREATE POLICY auth_export_revisions ON dashboard_revision FOR SELECT TO wirtschaft_auth_executor USING(true);
CREATE POLICY auth_export_shares ON dashboard_share_link FOR SELECT TO wirtschaft_auth_executor USING(true);
CREATE POLICY auth_export_formulas ON formula FOR SELECT TO wirtschaft_auth_executor USING(true);
CREATE POLICY auth_export_formula_versions ON formula_version FOR SELECT TO wirtschaft_auth_executor USING(true);
CREATE POLICY auth_export_manifests ON observation_manifest FOR SELECT TO wirtschaft_auth_executor USING(true);
CREATE FUNCTION auth_account_export(session_digest text,section text,after_id text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE u jsonb; uid uuid; items jsonb; cursor uuid; budget integer;
BEGIN
 u=auth_session_lookup(session_digest);
 IF u IS NULL THEN RETURN NULL; END IF;
 uid=(u->>'id')::uuid;
 IF after_id IS NOT NULL AND after_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
 cursor=after_id::uuid;budget=CASE WHEN section='manifests' THEN 1 ELSE 10 END;
 IF section='account' THEN
  SELECT jsonb_build_array(jsonb_build_object('id',id,'username',username,'email',email,'displayName',display_name,'status',account_status,'emailVerifiedAt',email_verified_at,'createdAt',created_at,'updatedAt',updated_at,'closedAt',closed_at)) INTO items FROM app_user WHERE id=uid;
 ELSIF section='dashboards' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) INTO items FROM (SELECT * FROM dashboard WHERE owner_user_id=uid AND (cursor IS NULL OR id>cursor) ORDER BY id LIMIT budget) r;
 ELSIF section='dashboard_revisions' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) INTO items FROM (SELECT * FROM dashboard_revision WHERE owner_user_id=uid AND (cursor IS NULL OR id>cursor) ORDER BY id LIMIT budget) r;
 ELSIF section='shares' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) INTO items FROM (SELECT id,dashboard_id,owner_user_id,revision_no,created_at,expires_at,revoked_at FROM dashboard_share_link WHERE owner_user_id=uid AND (cursor IS NULL OR id>cursor) ORDER BY id LIMIT budget) r;
 ELSIF section='formulas' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) INTO items FROM (SELECT * FROM formula WHERE owner_user_id=uid AND (cursor IS NULL OR id>cursor) ORDER BY id LIMIT budget) r;
 ELSIF section='formula_versions' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) INTO items FROM (SELECT * FROM formula_version WHERE owner_user_id=uid AND (cursor IS NULL OR id>cursor) ORDER BY id LIMIT budget) r;
 ELSIF section='manifests' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) INTO items FROM (SELECT * FROM observation_manifest WHERE owner_user_id=uid AND (cursor IS NULL OR id>cursor) ORDER BY id LIMIT budget) r;
 ELSE RETURN NULL; END IF;
 RETURN jsonb_build_object('section',section,'items',items,'nextCursor',CASE WHEN section<>'account' AND jsonb_array_length(items)=budget THEN items->(jsonb_array_length(items)-1)->>'id' ELSE NULL END);
END $$;
CREATE FUNCTION auth_close_account(session_digest text,csrf text,expected_phc text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; u app_user; s auth_session;
BEGIN
 SELECT user_id INTO uid FROM auth_session WHERE token_hash=session_digest;
 IF uid IS NULL THEN RETURN false; END IF;
 SELECT * INTO u FROM app_user WHERE id=uid FOR UPDATE;
 SELECT * INTO s FROM auth_session WHERE token_hash=session_digest FOR UPDATE;
 IF u.id IS NULL OR u.account_status<>'active' OR u.email_verified_at IS NULL OR s.csrf_hash IS NULL OR s.absolute_expires_at IS NULL OR u.password_hash IS DISTINCT FROM expected_phc OR s.csrf_hash IS DISTINCT FROM csrf OR s.revoked_at IS NOT NULL OR s.expires_at<=clock_timestamp() OR s.absolute_expires_at<=clock_timestamp() THEN RETURN false; END IF;
 UPDATE app_user SET account_status='disabled',closed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=uid;
 UPDATE auth_session SET revoked_at=clock_timestamp() WHERE user_id=uid AND revoked_at IS NULL;
 UPDATE auth_one_time_token SET consumed_at=clock_timestamp() WHERE user_id=uid AND consumed_at IS NULL;
 PERFORM auth_mail_sweep();
 RETURN true;
END $$;
DO $$ DECLARE f record; ns text=current_schema(); BEGIN
 EXECUTE format('GRANT USAGE,CREATE ON SCHEMA %I TO wirtschaft_auth_executor',ns);
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ns AND p.proname IN ('auth_account_export','auth_close_account') LOOP
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',f.signature,ns);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
  EXECUTE format('ALTER FUNCTION %s OWNER TO wirtschaft_auth_executor',f.signature);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM wirtschaft_auth_executor',ns);
END $$;

-- Anonymous operational counts make pending/overdue closure requests visible to the operator.
CREATE OR REPLACE FUNCTION auth_mail_stats() RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$
 SELECT jsonb_build_object('queued',count(*) FILTER(WHERE state='queued'),'leased',count(*) FILTER(WHERE state='leased'),
 'failed',count(*) FILTER(WHERE state='failed'),'accepted',count(*) FILTER(WHERE state='accepted'),
 'expired',count(*) FILTER(WHERE state='expired'),'oldestPendingSeconds',coalesce(extract(epoch FROM clock_timestamp()-min(created_at) FILTER(WHERE state IN ('queued','leased')))::integer,0),
 'closedAccountsPending',(SELECT count(*) FROM app_user WHERE closed_at IS NOT NULL),
 'closedAccountsOverdue',(SELECT count(*) FROM app_user WHERE closed_at<clock_timestamp()-interval '30 days')) FROM auth_mail_outbox;
$$;

DO $$ DECLARE ns text=current_schema(); BEGIN EXECUTE format('ALTER FUNCTION auth_mail_stats() SET search_path=pg_catalog,%I,pg_temp',ns); END $$;

DO $$ DECLARE ns text=current_schema(); BEGIN
 EXECUTE format('ALTER FUNCTION dashboard_operation(text,text,text,uuid,integer,jsonb) SET search_path=pg_catalog,%I,pg_temp',ns);
 EXECUTE format('ALTER FUNCTION formula_operation(text,text,text,uuid,integer,jsonb) SET search_path=pg_catalog,%I,pg_temp',ns);
END $$;
