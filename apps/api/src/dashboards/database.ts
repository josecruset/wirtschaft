import { DashboardError } from "./error";
import {
  HttpException,
  NotFoundException,
  UnauthorizedException,
  ServiceUnavailableException,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { Pool, type PoolClient } from "pg";
export const DASHBOARD_SIGNATURES = [
  "dashboard_operation(text,text,text,uuid,integer,jsonb)",
  "dashboard_resolve(text,uuid,integer,boolean)",
] as const;
export class DashboardDatabase implements OnModuleInit, OnModuleDestroy {
  readonly pool: Pool;
  constructor(
    url: string,
    private readonly schema = process.env.DATABASE_SCHEMA ?? "public",
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
      throw new Error("Invalid dashboard schema");
    const connection = new URL(url);
    connection.searchParams.delete("options");
    this.pool = new Pool({
      connectionString: connection.toString(),
      max: 2,
      connectionTimeoutMillis: 2000,
      query_timeout: 12000,
      statement_timeout: 10000,
      options: `-c search_path=${schema},pg_catalog`,
    });
    this.pool.on("error", () =>
      console.error("Dashboard database unavailable"),
    );
  }
  async onModuleInit() {
    await this.assertRole();
  }
  async onModuleDestroy() {
    await this.pool.end();
  }
  async assertRole(client: Pick<PoolClient, "query"> = this.pool) {
    const r = await client.query(
      `WITH objects AS MATERIALIZED (SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN('r','v','m','p','f'))
    SELECT current_user=session_user AND current_schema()=$1 AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication AND NOT r.rolinherit
    AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid)
    AND NOT has_schema_privilege(current_user,$1,'CREATE')
    AND NOT EXISTS(SELECT FROM objects c WHERE pg_has_role(current_user,c.relowner,'MEMBER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
    AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind='S' AND has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE'))
    AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE') AND p.oid NOT IN(SELECT unnest($2::regprocedure[])::oid))
    AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN(SELECT unnest($2::regprocedure[])::oid) AND p.prosecdef AND p.proowner='wirtschaft_dashboard_executor'::regrole AND has_function_privilege(current_user,p.oid,'EXECUTE') AND replace(array_to_string(p.proconfig,','),' ','')=$3)=2
    AND EXISTS(SELECT FROM pg_roles e WHERE e.rolname='wirtschaft_dashboard_executor' AND NOT e.rolcanlogin AND NOT e.rolsuper AND NOT e.rolbypassrls AND NOT e.rolcreaterole AND NOT e.rolcreatedb AND NOT e.rolreplication)
    AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member='wirtschaft_dashboard_executor'::regrole)
    AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname IN('dashboard_document','manifest_owner','manifest_accessible') AND has_function_privilege(current_user,p.oid,'EXECUTE'))
    AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prosecdef AND has_function_privilege('wirtschaft_dashboard_executor',p.oid,'EXECUTE') AND p.proname NOT IN('dashboard_operation','dashboard_resolve','manifest_save','formula_manifest_save','formula_manifest_valid','analysis_manifest_valid'))
    AND NOT has_schema_privilege('wirtschaft_dashboard_executor',$1,'CREATE')
    AND (SELECT count(*) FROM objects c WHERE c.relname IN('dashboard','dashboard_chart','dashboard_share_link','dashboard_revision','dashboard_revision_manifest','observation_manifest','app_user','auth_session','dataset','data_source','series','observation') AND c.relrowsecurity AND c.relforcerowsecurity)=12
    AND NOT EXISTS(SELECT FROM objects c WHERE pg_has_role('wirtschaft_dashboard_executor',c.relowner,'MEMBER') OR has_table_privilege('wirtschaft_dashboard_executor',c.oid,'TRUNCATE,REFERENCES,TRIGGER') OR (c.relname<>'dashboard_chart' AND has_table_privilege('wirtschaft_dashboard_executor',c.oid,'DELETE')) OR (c.relname NOT IN('dashboard','dashboard_chart','dashboard_share_link','dashboard_revision','dashboard_revision_manifest') AND has_table_privilege('wirtschaft_dashboard_executor',c.oid,'INSERT')) OR (c.relname NOT IN('dashboard','dashboard_chart','dashboard_share_link') AND has_table_privilege('wirtschaft_dashboard_executor',c.oid,'UPDATE')))
    AND NOT EXISTS(SELECT FROM objects c WHERE c.relname NOT IN('dashboard','dashboard_chart','dashboard_share_link','dashboard_revision','dashboard_revision_manifest','dashboard_chart_input','formula','formula_version','observation_manifest','series','dataset','data_source','observation','public_observation_provenance','app_user','auth_session') AND has_any_column_privilege('wirtschaft_dashboard_executor',c.oid,'SELECT'))
    AND NOT EXISTS(SELECT FROM pg_attribute a JOIN objects c ON c.oid=a.attrelid WHERE a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('wirtschaft_dashboard_executor',c.oid,a.attnum,'UPDATE') AND c.relname NOT IN('dashboard','dashboard_chart','dashboard_share_link') AND NOT(c.relname IN('dataset','data_source') AND a.attname='id'))
    AND NOT EXISTS(SELECT FROM pg_attribute a JOIN objects c ON c.oid=a.attrelid WHERE c.relname IN('app_user','auth_session') AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('wirtschaft_dashboard_executor',c.oid,a.attnum,'SELECT') AND NOT(c.relname='app_user' AND a.attname IN('id','account_status','email_verified_at') OR c.relname='auth_session' AND a.attname IN('user_id','token_hash','csrf_hash','revoked_at','expires_at','absolute_expires_at')))
    AND EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname='dashboard_document' AND NOT p.prosecdef AND p.proowner='wirtschaft_dashboard_executor'::regrole AND replace(array_to_string(p.proconfig,','),' ','')=$3)
    AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN(SELECT unnest($4::regprocedure[])::oid) AND p.proowner='wirtschaft_manifest_executor'::regrole AND has_function_privilege('wirtschaft_dashboard_executor',p.oid,'EXECUTE') AND replace(array_to_string(p.proconfig,','),' ','')=$3)=3
    AND (to_regprocedure($1||'.analysis_manifest_valid(jsonb,uuid,boolean)') IS NULL OR EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure($1||'.analysis_manifest_valid(jsonb,uuid,boolean)') AND p.prosecdef AND p.proowner='wirtschaft_formula_executor'::regrole AND replace(array_to_string(p.proconfig,','),' ','')=$3 AND has_function_privilege('wirtschaft_dashboard_executor',p.oid,'EXECUTE') AND NOT has_function_privilege(current_user,p.oid,'EXECUTE')))
 AS safe FROM pg_roles r WHERE r.rolname=session_user`,
      [
        this.schema,
        DASHBOARD_SIGNATURES.map((s) => this.schema + "." + s),
        `search_path=pg_catalog,${this.schema},pg_temp`,
        [
          "manifest_owner(text,text)",
          "manifest_accessible(jsonb)",
          "manifest_save(text,text,text)",
        ].map((s) => this.schema + "." + s),
      ],
    );
    if (!r.rows[0]?.safe) throw new Error("Unsafe dashboard role");
  }
  async transaction<T>(run: (c: PoolClient) => Promise<T>): Promise<T> {
    let c: PoolClient | undefined;
    try {
      c = await this.pool.connect();
      await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await c.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
      await this.assertRole(c);
      const result = await run(c);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      if (c) await c.query("ROLLBACK").catch(() => {});
      if (e instanceof HttpException) throw e;
      if ((e as { code?: string })?.code === "P0003")
        throw new DashboardError(
          "storage_limit",
          "Das Speicherlimit ist erreicht. Unveränderliche Revisionsbelege werden nicht automatisch gelöscht. Prüfen Sie die Speicheranzeige.",
        );
      if ((e as { code?: string })?.code === "P0002")
        throw new NotFoundException();
      if ((e as { code?: string })?.code === "P0004")
        throw new UnauthorizedException();
      throw new ServiceUnavailableException();
    } finally {
      c?.release();
    }
  }
  async call<T>(
    c: PoolClient,
    signature: (typeof DASHBOARD_SIGNATURES)[number],
    values: unknown[],
  ): Promise<T> {
    if (!DASHBOARD_SIGNATURES.includes(signature))
      throw new Error("Invalid capability");
    return (
      await c.query(
        `SELECT ${signature.split("(")[0]}(${values.map((_, i) => "$" + (i + 1)).join(",")}) AS value`,
        values,
      )
    ).rows[0].value as T;
  }
}
