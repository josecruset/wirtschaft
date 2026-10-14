-- Refuse evidence loss: export/retain manifests and review retention before any destructive downgrade.
DO $$ BEGIN IF EXISTS(SELECT FROM observation_manifest) THEN RAISE EXCEPTION 'Manifest evidence exists; downgrade refused'; END IF; END $$;
DROP FUNCTION manifest_save(text,text,text);
DROP FUNCTION manifest_load(text,uuid,boolean);
DROP FUNCTION manifest_accessible(jsonb);
DROP FUNCTION manifest_owner(text,text);
DROP POLICY manifest_user_lookup ON app_user;
DROP POLICY manifest_session_lookup ON auth_session;
DROP POLICY manifest_dataset_lock ON dataset;
DROP POLICY manifest_source_lock ON data_source;
REVOKE SELECT(id,account_status,email_verified_at) ON app_user FROM wirtschaft_manifest_executor;
REVOKE SELECT(user_id,token_hash,csrf_hash,revoked_at,expires_at,absolute_expires_at) ON auth_session FROM wirtschaft_manifest_executor;
REVOKE SELECT ON series,dataset,data_source,observation,public_observation_provenance FROM wirtschaft_manifest_executor;
REVOKE UPDATE(id) ON dataset,data_source FROM wirtschaft_manifest_executor;
DROP TABLE observation_manifest;
-- Global roles/credentials are retained; no automatic DROP ROLE or evidence deletion.
