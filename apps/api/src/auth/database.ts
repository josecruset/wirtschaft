import { ServiceUnavailableException } from "@nestjs/common";
import { Pool } from "pg";
export const AUTH_SIGNATURES = [
  "auth_credentials(text)",
  "auth_register(text,text,text,text)",
  "auth_issue_token(text,text,text)",
  "auth_create_session(uuid,text,text,text)",
  "auth_session_lookup(text)",
  "auth_rotate_session(text,text,text,text)",
  "auth_revoke_sessions(text,text,boolean)",
  "auth_consume_token(text,text,text)",
  "auth_mail_register(text,text,text,text,text)",
  "auth_mail_issue(text,text,text,text)",
  "auth_mail_claim(uuid)",
  "auth_mail_finish(uuid,uuid,boolean,text)",
  "auth_mail_stats()",
  "auth_account_export(text,text,text)",
  "auth_close_account(text,text,text)",
] as const;
export class AuthDatabase {
  readonly pool: Pool;
  constructor(
    connectionString: string,
    private readonly schema = process.env.DATABASE_SCHEMA ?? "public",
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
      throw new Error("Invalid auth schema");
    const url = new URL(connectionString);
    url.searchParams.delete("options");
    this.pool = new Pool({
      connectionString: url.toString(),
      max: 2,
      connectionTimeoutMillis: 2000,
      query_timeout: 5000,
      statement_timeout: 4000,
      options: `-c search_path=${schema},pg_catalog`,
    });
    this.pool.on("error", () =>
      console.error("Authentication database unavailable"),
    );
  }
  async assertRole() {
    const signatures = AUTH_SIGNATURES.map((s) => `${this.schema}.${s}`);
    const result = await this.pool.query(
      `WITH tables AS MATERIALIZED (SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$2 AND c.relkind IN ('r','v','m','f','p')),
      sequences AS MATERIALIZED (SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$2 AND c.relkind='S')
      SELECT current_user=session_user AND current_schema()=$2
      AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
      AND NOT pg_has_role(current_user,'wirtschaft_auth_executor','MEMBER')
      AND NOT coalesce(pg_has_role(current_user,to_regrole('wirtschaft_ingest'),'MEMBER'),false)
      AND NOT has_schema_privilege(current_user,$2,'CREATE')
      AND NOT EXISTS(SELECT FROM tables c WHERE
        (pg_has_role(current_user,c.relowner,'MEMBER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')))
      AND NOT EXISTS(SELECT FROM sequences c WHERE (pg_has_role(current_user,c.relowner,'MEMBER') OR has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE')))
      AND EXISTS(SELECT FROM pg_roles e WHERE e.rolname='wirtschaft_auth_executor' AND NOT e.rolcanlogin AND NOT e.rolsuper AND NOT e.rolbypassrls AND NOT e.rolcreaterole AND NOT e.rolcreatedb AND NOT e.rolreplication)
      AND NOT has_schema_privilege('wirtschaft_auth_executor',$2,'CREATE')
      AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member='wirtschaft_auth_executor'::regrole)
      AND NOT EXISTS(SELECT FROM tables c WHERE
        CASE WHEN c.relname IN ('dashboard','dashboard_revision','dashboard_share_link','formula','formula_version','observation_manifest') THEN has_table_privilege('wirtschaft_auth_executor',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') WHEN c.relname='auth_mail_outbox' THEN has_table_privilege('wirtschaft_auth_executor',c.oid,'TRUNCATE,REFERENCES,TRIGGER') WHEN c.relname IN ('app_user','auth_session','auth_one_time_token')
          THEN has_table_privilege('wirtschaft_auth_executor',c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER')
          ELSE has_any_column_privilege('wirtschaft_auth_executor',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege('wirtschaft_auth_executor',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') END)
      AND NOT EXISTS(SELECT FROM sequences c WHERE has_sequence_privilege('wirtschaft_auth_executor',c.oid,'USAGE,SELECT,UPDATE'))
      AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$2 AND p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE') AND p.oid NOT IN (SELECT unnest($1::regprocedure[])::oid))
      AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN (SELECT unnest($1::regprocedure[])::oid) AND p.prosecdef AND p.proowner='wirtschaft_auth_executor'::regrole AND has_function_privilege(current_user,p.oid,'EXECUTE')
        AND replace(array_to_string(p.proconfig,','),' ','')=$3)=15
      AND (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$2 AND c.relname IN ('app_user','auth_session','auth_one_time_token','auth_mail_outbox','dashboard','dashboard_revision','dashboard_share_link','formula','formula_version','observation_manifest') AND c.relrowsecurity AND c.relforcerowsecurity)=10 AS safe
      FROM pg_roles r WHERE r.rolname=session_user`,
      [
        signatures,
        this.schema,
        `search_path=pg_catalog,${this.schema},pg_temp`,
      ],
    );
    if (!result.rows[0]?.safe)
      throw new Error("Unsafe authentication database role");
  }
  async call<T>(
    signature: (typeof AUTH_SIGNATURES)[number],
    values: unknown[],
  ): Promise<T> {
    try {
      await this.assertRole();
      const name = signature.split("(")[0];
      if (!AUTH_SIGNATURES.includes(signature))
        throw new Error("Unknown capability");
      const result = await this.pool.query(
        `SELECT ${name}(${values.map((_, i) => "$" + (i + 1)).join(",")}) AS value`,
        values,
      );
      return result.rows[0].value as T;
    } catch {
      throw new ServiceUnavailableException();
    }
  }
  async close() {
    await this.pool.end();
  }
}
