import {
  ServiceUnavailableException,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { Pool, type PoolClient } from "pg";
export const MANIFEST_SIGNATURES = [
  "manifest_save(text,text,text)",
  "manifest_load(text,uuid,boolean)",
] as const;
export class ManifestDatabase implements OnModuleInit, OnModuleDestroy {
  readonly pool: Pool;
  constructor(
    url: string,
    private readonly schema = process.env.DATABASE_SCHEMA ?? "public",
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
      throw new Error("Invalid manifest schema");
    const connection = new URL(url);
    connection.searchParams.delete("options");
    this.pool = new Pool({
      connectionString: connection.toString(),
      max: 2,
      connectionTimeoutMillis: 2000,
      query_timeout: 5000,
      statement_timeout: 4000,
      options: `-c search_path=${schema},pg_catalog`,
    });
    this.pool.on("error", () => console.error("Manifest database unavailable"));
  }
  async onModuleInit() {
    await this.assertRole();
  }
  async onModuleDestroy() {
    await this.pool.end();
  }
  async assertRole(client: Pick<PoolClient, "query"> = this.pool) {
    const r = await client.query(
      `WITH objects AS MATERIALIZED (SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','v','m','p','f')),
   seq AS MATERIALIZED (SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind='S')
   SELECT current_user=session_user AND current_schema()=$1 AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication AND NOT r.rolinherit
   AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid)
   AND NOT has_schema_privilege(current_user,$1,'CREATE')
   AND NOT EXISTS(SELECT FROM objects c WHERE pg_has_role(current_user,c.relowner,'MEMBER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
   AND NOT EXISTS(SELECT FROM seq c WHERE has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE'))
   AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE') AND p.oid NOT IN (SELECT unnest($2::regprocedure[])::oid))
   AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN(SELECT unnest($2::regprocedure[])::oid) AND p.prosecdef AND p.proowner='wirtschaft_manifest_executor'::regrole AND has_function_privilege(current_user,p.oid,'EXECUTE') AND replace(array_to_string(p.proconfig,','),' ','')=$3)=2
   AND EXISTS(SELECT FROM pg_roles e WHERE e.rolname='wirtschaft_manifest_executor' AND NOT e.rolcanlogin AND NOT e.rolsuper AND NOT e.rolbypassrls AND NOT e.rolcreaterole AND NOT e.rolcreatedb AND NOT e.rolreplication)
   AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member='wirtschaft_manifest_executor'::regrole)
   AND NOT has_schema_privilege('wirtschaft_manifest_executor',$1,'CREATE')
   AND (SELECT count(*) FROM objects c WHERE c.relname IN ('observation_manifest','app_user','auth_session','dataset','data_source','series','observation') AND c.relrowsecurity AND c.relforcerowsecurity)=7
   AND NOT EXISTS(SELECT FROM objects c WHERE has_table_privilege('wirtschaft_manifest_executor',c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER,UPDATE') OR (c.relname<>'observation_manifest' AND has_table_privilege('wirtschaft_manifest_executor',c.oid,'INSERT')))
   AND NOT EXISTS(SELECT FROM pg_attribute a JOIN objects c ON c.oid=a.attrelid WHERE a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('wirtschaft_manifest_executor',c.oid,a.attnum,'UPDATE') AND NOT (c.relname IN ('dataset','data_source') AND a.attname='id'))
   AND NOT EXISTS(SELECT FROM objects c WHERE c.relname NOT IN ('observation_manifest','series','dataset','data_source','observation','public_observation_provenance','app_user','auth_session') AND has_any_column_privilege('wirtschaft_manifest_executor',c.oid,'SELECT'))
   AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid IN (SELECT oid FROM objects WHERE relname IN ('app_user','auth_session')) AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('wirtschaft_manifest_executor',a.attrelid,a.attnum,'SELECT') AND NOT
     (a.attrelid IN(SELECT oid FROM objects WHERE relname='app_user') AND a.attname IN ('id','account_status','email_verified_at') OR a.attrelid IN(SELECT oid FROM objects WHERE relname='auth_session') AND a.attname IN ('user_id','token_hash','csrf_hash','revoked_at','expires_at','absolute_expires_at')))
   AND (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname IN ('manifest_owner','manifest_accessible') AND NOT p.prosecdef AND p.proowner='wirtschaft_manifest_executor'::regrole AND replace(array_to_string(p.proconfig,','),' ','')=$3)=2
   AND NOT EXISTS(SELECT FROM seq c WHERE has_sequence_privilege('wirtschaft_manifest_executor',c.oid,'USAGE,SELECT,UPDATE')) AS safe FROM pg_roles r WHERE r.rolname=session_user`,
      [
        this.schema,
        MANIFEST_SIGNATURES.map((s) => this.schema + "." + s),
        `search_path=pg_catalog,${this.schema},pg_temp`,
      ],
    );
    if (!r.rows[0]?.safe) throw new Error("Unsafe manifest role");
  }
  async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("SET LOCAL idle_in_transaction_session_timeout='12s'");
      await this.assertRole(client);
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch {
      if (client) await client.query("ROLLBACK").catch(() => {});
      throw new ServiceUnavailableException();
    } finally {
      client?.release();
    }
  }
  async call<T>(
    client: PoolClient,
    signature: (typeof MANIFEST_SIGNATURES)[number],
    values: unknown[],
  ): Promise<T> {
    if (!MANIFEST_SIGNATURES.includes(signature))
      throw new Error("Invalid capability");
    const r = await client.query(
      `SELECT ${signature.split("(")[0]}(${values.map((_, i) => "$" + (i + 1)).join(",")}) AS value`,
      values,
    );
    return r.rows[0].value as T;
  }
}
