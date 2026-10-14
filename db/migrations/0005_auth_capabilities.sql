-- Authentication capabilities: no account/table privileges for the public API or auth login.
-- A trusted NOLOGIN executor has only identity-table rights and owns the pinned SQL functions.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='wirtschaft_auth_executor') THEN
    CREATE ROLE wirtschaft_auth_executor NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='wirtschaft_auth_executor' AND
      (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN
    RAISE EXCEPTION 'Unsafe authentication executor';
  END IF;
END $$;
ALTER TABLE auth_session ADD COLUMN csrf_hash char(64) CHECK (csrf_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE auth_session ADD COLUMN absolute_expires_at timestamptz;
ALTER TABLE auth_session ADD CONSTRAINT auth_session_absolute_chk CHECK (absolute_expires_at IS NULL OR absolute_expires_at >= expires_at);
-- Legacy sessions have no CSRF binding and must not survive this security upgrade.
UPDATE auth_session SET revoked_at=coalesce(revoked_at,clock_timestamp());
CREATE INDEX auth_session_active_user_idx ON auth_session(user_id,created_at DESC) WHERE revoked_at IS NULL;
CREATE INDEX auth_token_active_user_idx ON auth_one_time_token(user_id,purpose,created_at DESC) WHERE consumed_at IS NULL;
CREATE POLICY auth_executor_users ON app_user TO wirtschaft_auth_executor USING (true) WITH CHECK (true);
CREATE POLICY auth_executor_sessions ON auth_session TO wirtschaft_auth_executor USING (true) WITH CHECK (true);
CREATE POLICY auth_executor_tokens ON auth_one_time_token TO wirtschaft_auth_executor USING (true) WITH CHECK (true);
GRANT SELECT,INSERT,UPDATE ON app_user,auth_session,auth_one_time_token TO wirtschaft_auth_executor;

CREATE FUNCTION auth_credentials(identity text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$
 SELECT jsonb_build_object('id',id,'passwordHash',password_hash)
 FROM app_user WHERE lower(email)=identity OR lower(username)=identity LIMIT 1;
$$;
CREATE FUNCTION auth_register(uname text,mail text,phc text,verification_hash text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid;
BEGIN
 IF uname<>lower(uname) OR mail<>lower(mail) OR phc !~ '^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$' OR verification_hash !~ '^[0-9a-f]{64}$' THEN
   RAISE EXCEPTION 'Invalid authentication input' USING ERRCODE='23514';
 END IF;
 INSERT INTO app_user(username,email,password_hash) VALUES(uname,mail,phc) ON CONFLICT DO NOTHING RETURNING id INTO uid;
 IF uid IS NULL THEN RETURN false; END IF;
 INSERT INTO auth_one_time_token(user_id,purpose,token_hash,expires_at) VALUES(uid,'verify_email',verification_hash,clock_timestamp()+interval '24 hours');
 RETURN true;
END $$;
CREATE FUNCTION auth_issue_token(mail text,kind text,digest text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE u app_user; lifetime interval;
BEGIN
 IF kind NOT IN ('verify_email','reset_password') OR digest !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid token' USING ERRCODE='23514'; END IF;
 SELECT * INTO u FROM app_user WHERE lower(email)=mail AND account_status='active' FOR UPDATE;
 IF NOT FOUND OR (kind='verify_email' AND u.email_verified_at IS NOT NULL) THEN RETURN false; END IF;
 -- Retain expired/consumed digest evidence, invalidate previous links before issuing a replacement.
 UPDATE auth_one_time_token SET consumed_at=clock_timestamp() WHERE user_id=u.id AND purpose=kind AND consumed_at IS NULL;
 lifetime=CASE kind WHEN 'verify_email' THEN interval '24 hours' ELSE interval '30 minutes' END;
 INSERT INTO auth_one_time_token(user_id,purpose,token_hash,expires_at) VALUES(u.id,kind,digest,clock_timestamp()+lifetime);
 RETURN true;
END $$;
CREATE FUNCTION auth_create_session(uid uuid,expected_phc text,digest text,csrf text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE u app_user; expiry timestamptz;
BEGIN
 SELECT * INTO u FROM app_user WHERE id=uid FOR UPDATE;
 IF NOT FOUND OR u.account_status<>'active' OR u.email_verified_at IS NULL OR u.password_hash IS DISTINCT FROM expected_phc THEN RETURN NULL; END IF;
 IF digest !~ '^[0-9a-f]{64}$' OR csrf !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid session' USING ERRCODE='23514'; END IF;
 UPDATE auth_session SET revoked_at=clock_timestamp() WHERE user_id=uid AND revoked_at IS NULL AND
   (expires_at<=clock_timestamp() OR id NOT IN (SELECT id FROM auth_session WHERE user_id=uid AND revoked_at IS NULL AND expires_at>clock_timestamp() ORDER BY created_at DESC,id DESC LIMIT 4));
 expiry=clock_timestamp()+interval '12 hours';
 INSERT INTO auth_session(user_id,token_hash,csrf_hash,expires_at,absolute_expires_at) VALUES(uid,digest,csrf,expiry,clock_timestamp()+interval '7 days');
 RETURN jsonb_build_object('id',u.id,'username',u.username,'email',u.email,'emailVerified',true,'expiresAt',expiry);
END $$;
CREATE FUNCTION auth_session_lookup(digest text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$
 SELECT jsonb_build_object('id',u.id,'username',u.username,'email',u.email,'emailVerified',true,'expiresAt',s.expires_at,'csrfHash',s.csrf_hash)
 FROM auth_session s JOIN app_user u ON u.id=s.user_id
 WHERE s.token_hash=digest AND s.revoked_at IS NULL AND s.csrf_hash IS NOT NULL AND s.expires_at>clock_timestamp()
   AND s.absolute_expires_at>clock_timestamp() AND u.account_status='active' AND u.email_verified_at IS NOT NULL;
$$;
CREATE FUNCTION auth_rotate_session(old_digest text,csrf text,new_digest text,new_csrf text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; u app_user; old auth_session; expiry timestamptz;
BEGIN
 SELECT user_id INTO uid FROM auth_session WHERE token_hash=old_digest;
 IF uid IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO u FROM app_user WHERE id=uid FOR UPDATE;
 SELECT * INTO old FROM auth_session WHERE token_hash=old_digest FOR UPDATE;
 IF old.revoked_at IS NOT NULL OR old.csrf_hash IS DISTINCT FROM csrf OR old.expires_at<=clock_timestamp()
   OR old.absolute_expires_at IS NULL OR old.absolute_expires_at<=clock_timestamp() OR u.account_status<>'active' OR u.email_verified_at IS NULL THEN RETURN NULL; END IF;
 IF new_digest !~ '^[0-9a-f]{64}$' OR new_csrf !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid session' USING ERRCODE='23514'; END IF;
 UPDATE auth_session SET revoked_at=clock_timestamp(),last_used_at=clock_timestamp() WHERE id=old.id;
 expiry=least(clock_timestamp()+interval '12 hours',old.absolute_expires_at);
 INSERT INTO auth_session(user_id,token_hash,csrf_hash,expires_at,absolute_expires_at) VALUES(uid,new_digest,new_csrf,expiry,old.absolute_expires_at);
 RETURN jsonb_build_object('id',u.id,'username',u.username,'email',u.email,'emailVerified',true,'expiresAt',expiry);
END $$;
CREATE FUNCTION auth_revoke_sessions(digest text,csrf text,revoke_all boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; s auth_session;
BEGIN
 SELECT user_id INTO uid FROM auth_session WHERE token_hash=digest;
 IF uid IS NULL THEN RETURN false; END IF;
 PERFORM 1 FROM app_user WHERE id=uid AND account_status='active' AND email_verified_at IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO s FROM auth_session WHERE token_hash=digest FOR UPDATE;
 IF s.revoked_at IS NOT NULL OR s.csrf_hash IS DISTINCT FROM csrf OR s.expires_at<=clock_timestamp() OR s.absolute_expires_at IS NULL OR s.absolute_expires_at<=clock_timestamp() THEN RETURN false; END IF;
 UPDATE auth_session SET revoked_at=clock_timestamp() WHERE user_id=uid AND revoked_at IS NULL AND (revoke_all OR id=s.id);
 RETURN true;
END $$;
CREATE FUNCTION auth_consume_token(digest text,kind text,new_phc text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE uid uuid; t auth_one_time_token;
BEGIN
 IF kind NOT IN ('verify_email','reset_password') THEN RETURN false; END IF;
 SELECT user_id INTO uid FROM auth_one_time_token WHERE token_hash=digest AND purpose=kind;
 IF uid IS NULL THEN RETURN false; END IF;
 -- All identity mutations lock user first, then session/token: refresh/reset races serialize.
 PERFORM 1 FROM app_user WHERE id=uid AND account_status='active' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO t FROM auth_one_time_token WHERE token_hash=digest AND purpose=kind FOR UPDATE;
 IF t.consumed_at IS NOT NULL OR t.expires_at<=clock_timestamp() THEN RETURN false; END IF;
 IF kind='reset_password' AND (new_phc IS NULL OR new_phc !~ '^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$') THEN RAISE EXCEPTION 'Invalid hash' USING ERRCODE='23514'; END IF;
 UPDATE auth_one_time_token SET consumed_at=clock_timestamp() WHERE id=t.id;
 IF kind='verify_email' THEN
   UPDATE app_user SET email_verified_at=coalesce(email_verified_at,clock_timestamp()),updated_at=clock_timestamp() WHERE id=uid;
 ELSE
   UPDATE app_user SET password_hash=new_phc,updated_at=clock_timestamp() WHERE id=uid;
   UPDATE auth_session SET revoked_at=clock_timestamp() WHERE user_id=uid AND revoked_at IS NULL;
   UPDATE auth_one_time_token SET consumed_at=clock_timestamp() WHERE user_id=uid AND consumed_at IS NULL;
 END IF;
 RETURN true;
END $$;
-- Atomic ownership, fixed path and revocation of default PUBLIC execution for every new function.
DO $$ DECLARE f record; ns text=current_schema(); BEGIN
 EXECUTE format('GRANT USAGE,CREATE ON SCHEMA %I TO wirtschaft_auth_executor',ns);
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ns AND p.proname IN
   ('auth_credentials','auth_register','auth_issue_token','auth_create_session','auth_session_lookup','auth_rotate_session','auth_revoke_sessions','auth_consume_token') LOOP
   EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',f.signature,ns);
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
   EXECUTE format('ALTER FUNCTION %s OWNER TO wirtschaft_auth_executor',f.signature);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM wirtschaft_auth_executor',ns);
END $$;
