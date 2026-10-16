-- Preserve operational receipts and pending mail. Roll application images back without destroying evidence.
DO $$ BEGIN IF EXISTS(SELECT FROM auth_mail_outbox) THEN RAISE EXCEPTION 'Retained mail receipts exist; rollback images only'; END IF; END $$;
DROP FUNCTION auth_mail_stats();
DROP FUNCTION auth_mail_finish(uuid,uuid,boolean,text);
DROP FUNCTION auth_mail_claim(uuid);
DROP FUNCTION auth_mail_issue(text,text,text,text);
DROP FUNCTION auth_mail_register(text,text,text,text,text);
DROP FUNCTION auth_mail_capacity();
DROP FUNCTION auth_mail_sweep();
DROP TABLE auth_mail_outbox;
