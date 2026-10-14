-- Capability rollback retains accounts, token digests and revoked legacy-session evidence.
DROP FUNCTION auth_credentials(text);
DROP FUNCTION auth_register(text,text,text,text);
DROP FUNCTION auth_issue_token(text,text,text);
DROP FUNCTION auth_create_session(uuid,text,text,text);
DROP FUNCTION auth_session_lookup(text);
DROP FUNCTION auth_rotate_session(text,text,text,text);
DROP FUNCTION auth_revoke_sessions(text,text,boolean);
DROP FUNCTION auth_consume_token(text,text,text);
DROP POLICY auth_executor_users ON app_user;
DROP POLICY auth_executor_sessions ON auth_session;
DROP POLICY auth_executor_tokens ON auth_one_time_token;
REVOKE SELECT,INSERT,UPDATE ON app_user,auth_session,auth_one_time_token FROM wirtschaft_auth_executor;
DROP INDEX auth_session_active_user_idx;
DROP INDEX auth_token_active_user_idx;
ALTER TABLE auth_session DROP CONSTRAINT auth_session_absolute_chk;
ALTER TABLE auth_session DROP COLUMN csrf_hash;
ALTER TABLE auth_session DROP COLUMN absolute_expires_at;
-- Global NOLOGIN executor and separately provisioned login remain inert; no automatic DROP ROLE.
