-- Durable encrypted authentication mail. No recipient or raw one-time secret is stored here.
CREATE TABLE auth_mail_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 purpose text NOT NULL CHECK(purpose IN ('verify_email','reset_password')),
 token_hash char(64) UNIQUE REFERENCES auth_one_time_token(token_hash) ON DELETE SET NULL,
 ciphertext text,
 expires_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','leased','accepted','failed','expired')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8),
 next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_id uuid,
 lease_until timestamptz,
 finished_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 error_code text CHECK(error_code IN ('provider_unavailable','payload_invalid','attempts_exhausted','token_inactive')),
 CHECK ((state IN ('queued','leased') AND token_hash IS NOT NULL AND ciphertext IS NOT NULL AND length(ciphertext) BETWEEN 60 AND 4096 AND ciphertext ~ '^v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]+$' AND finished_at IS NULL)
  OR (state IN ('accepted','failed','expired') AND token_hash IS NULL AND ciphertext IS NULL AND finished_at IS NOT NULL)),
 CHECK((state='leased' AND lease_id IS NOT NULL AND lease_until IS NOT NULL) OR (state<>'leased' AND lease_id IS NULL AND lease_until IS NULL))
);
CREATE INDEX auth_mail_due_idx ON auth_mail_outbox(next_attempt_at,created_at) WHERE state IN ('queued','leased');
ALTER TABLE auth_mail_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_mail_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY auth_executor_mail ON auth_mail_outbox TO wirtschaft_auth_executor USING (true) WITH CHECK (true);
REVOKE ALL ON auth_mail_outbox FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON auth_mail_outbox TO wirtschaft_auth_executor;

CREATE FUNCTION auth_mail_sweep() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 -- Tokens replaced/consumed by the existing workflow cannot be delivered again.
 UPDATE auth_mail_outbox o SET state='expired',ciphertext=NULL,token_hash=NULL,lease_id=NULL,lease_until=NULL,finished_at=clock_timestamp(),error_code='token_inactive'
 WHERE state IN ('queued','leased') AND (expires_at<=clock_timestamp() OR NOT EXISTS(
 SELECT FROM auth_one_time_token t JOIN app_user u ON u.id=t.user_id WHERE t.token_hash=o.token_hash AND t.consumed_at IS NULL AND t.expires_at>clock_timestamp() AND u.account_status='active'));
 -- Operational receipts contain no identity once terminal; bounded seven-day monitoring window.
 DELETE FROM auth_mail_outbox WHERE finished_at<clock_timestamp()-interval '7 days';
END $$;
CREATE FUNCTION auth_mail_capacity() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(74130619);
 PERFORM auth_mail_sweep();
 -- Check global capacity before looking up identity: full queues do not enumerate accounts.
 IF (SELECT count(*) FROM auth_mail_outbox WHERE state IN ('queued','leased'))>=100
 OR (SELECT count(*) FROM auth_mail_outbox WHERE created_at>clock_timestamp()-interval '24 hours')>=100 THEN
  RAISE EXCEPTION 'Mail capacity unavailable' USING ERRCODE='P0003';
 END IF;
END $$;
CREATE FUNCTION auth_mail_register(uname text,mail text,phc text,digest text,sealed text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE expiry timestamptz;
BEGIN
 PERFORM auth_mail_capacity();
 IF NOT auth_register(uname,mail,phc,digest) THEN RETURN false; END IF;
 SELECT expires_at INTO STRICT expiry FROM auth_one_time_token WHERE token_hash=digest;
 INSERT INTO auth_mail_outbox(purpose,token_hash,ciphertext,expires_at) VALUES('verify_email',digest,sealed,expiry);
 RETURN true;
END $$;
CREATE FUNCTION auth_mail_issue(mail text,kind text,digest text,sealed text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE expiry timestamptz; uid uuid;
BEGIN
 PERFORM auth_mail_capacity();
 SELECT id INTO uid FROM app_user WHERE lower(email)=mail;
 IF uid IS NOT NULL AND ((SELECT count(*) FROM auth_one_time_token WHERE user_id=uid AND created_at>clock_timestamp()-interval '5 minutes')>=3
 OR (SELECT count(*) FROM auth_one_time_token WHERE user_id=uid AND created_at>clock_timestamp()-interval '24 hours')>=10) THEN RETURN false; END IF;
 IF NOT auth_issue_token(mail,kind,digest) THEN RETURN false; END IF;
 PERFORM auth_mail_sweep();
 SELECT expires_at INTO STRICT expiry FROM auth_one_time_token WHERE token_hash=digest;
 INSERT INTO auth_mail_outbox(purpose,token_hash,ciphertext,expires_at) VALUES(kind,digest,sealed,expiry);
 RETURN true;
END $$;
CREATE FUNCTION auth_mail_claim(lease uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE m auth_mail_outbox;
BEGIN
 IF lease IS NULL THEN RETURN NULL; END IF;
 PERFORM auth_mail_sweep();
 UPDATE auth_mail_outbox SET state='failed',ciphertext=NULL,token_hash=NULL,lease_id=NULL,lease_until=NULL,finished_at=clock_timestamp(),error_code='attempts_exhausted'
 WHERE state IN ('queued','leased') AND attempts>=8 AND (lease_until IS NULL OR lease_until<=clock_timestamp());
 SELECT * INTO m FROM auth_mail_outbox WHERE expires_at>clock_timestamp() AND attempts<8
 AND ((state='queued' AND next_attempt_at<=clock_timestamp()) OR (state='leased' AND lease_until<=clock_timestamp()))
 ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE auth_mail_outbox SET state='leased',attempts=attempts+1,lease_id=lease,lease_until=clock_timestamp()+interval '90 seconds' WHERE id=m.id;
 RETURN jsonb_build_object('id',m.id,'purpose',m.purpose,'ciphertext',m.ciphertext,'tokenHash',m.token_hash,'expiresAt',m.expires_at);
END $$;
CREATE FUNCTION auth_mail_finish(target uuid,lease uuid,accepted boolean,failure text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE m auth_mail_outbox;
BEGIN
 SELECT * INTO m FROM auth_mail_outbox WHERE id=target AND state='leased' AND lease_id=lease AND lease_until>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF accepted OR m.attempts>=8 OR failure='payload_invalid' THEN
 UPDATE auth_mail_outbox SET state=CASE WHEN accepted THEN 'accepted' ELSE 'failed' END,
 ciphertext=NULL,token_hash=NULL,lease_id=NULL,lease_until=NULL,finished_at=clock_timestamp(),
 error_code=CASE WHEN accepted THEN NULL WHEN failure='payload_invalid' THEN 'payload_invalid' ELSE 'attempts_exhausted' END WHERE id=target;
 ELSE
 UPDATE auth_mail_outbox SET state='queued',lease_id=NULL,lease_until=NULL,
 next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,30*power(2,m.attempts-1)::integer)),error_code='provider_unavailable' WHERE id=target;
 END IF;
 RETURN true;
END $$;
CREATE FUNCTION auth_mail_stats() RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$
 SELECT jsonb_build_object('queued',count(*) FILTER(WHERE state='queued'),'leased',count(*) FILTER(WHERE state='leased'),
 'failed',count(*) FILTER(WHERE state='failed'),'accepted',count(*) FILTER(WHERE state='accepted'),
 'expired',count(*) FILTER(WHERE state='expired'),'oldestPendingSeconds',coalesce(extract(epoch FROM clock_timestamp()-min(created_at) FILTER(WHERE state IN ('queued','leased')))::integer,0)) FROM auth_mail_outbox;
$$;
DO $$ DECLARE f record; ns text=current_schema(); BEGIN
 EXECUTE format('GRANT USAGE,CREATE ON SCHEMA %I TO wirtschaft_auth_executor',ns);
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ns AND p.proname IN
 ('auth_mail_sweep','auth_mail_capacity','auth_mail_register','auth_mail_issue','auth_mail_claim','auth_mail_finish','auth_mail_stats') LOOP
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,%I,pg_temp',f.signature,ns);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
  EXECUTE format('ALTER FUNCTION %s OWNER TO wirtschaft_auth_executor',f.signature);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM wirtschaft_auth_executor',ns);
END $$;
