import {
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { Pool, type PoolClient } from "pg";
import { DashboardError } from "../dashboards/error";
export const FORMULA_SIGNATURES = [
  "formula_operation(text,text,text,uuid,integer,jsonb)",
] as const;
export class FormulaDatabase {
  readonly pool: Pool;
  constructor(
    url: string,
    private readonly schema = process.env.DATABASE_SCHEMA ?? "public",
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
      throw new Error("Invalid formula schema");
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
    this.pool.on("error", () => console.error("Formula database unavailable"));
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
    AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND has_function_privilege(current_user,p.oid,'EXECUTE') AND ((p.prosecdef AND p.oid<>$2::regprocedure::oid) OR p.proname IN('formula_versions','manifest_owner','manifest_accessible','series_semantics_fingerprint','review_series_semantics')))
    AND EXISTS(SELECT FROM pg_proc p WHERE p.oid=$2::regprocedure AND p.prosecdef AND p.proowner='wirtschaft_formula_executor'::regrole AND has_function_privilege(current_user,p.oid,'EXECUTE') AND replace(array_to_string(p.proconfig,','),' ','')=$3)
    AND EXISTS(SELECT FROM pg_roles e WHERE e.rolname='wirtschaft_formula_executor' AND NOT e.rolcanlogin AND NOT e.rolsuper AND NOT e.rolbypassrls AND NOT e.rolcreaterole AND NOT e.rolcreatedb AND NOT e.rolreplication)
    AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member='wirtschaft_formula_executor'::regrole)
    AND NOT has_schema_privilege('wirtschaft_formula_executor',$1,'CREATE')
    AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prosecdef AND has_function_privilege('wirtschaft_formula_executor',p.oid,'EXECUTE') AND p.proname NOT IN('formula_operation','formula_manifest_valid','formula_manifest_save','analysis_manifest_valid'))
    AND (SELECT count(*) FROM objects WHERE relname IN('formula','formula_version','formula_input','formula_dependency','formula_manifest_version','series_semantics','observation_manifest','app_user','auth_session','dataset','data_source','series','observation') AND relrowsecurity AND relforcerowsecurity)=13
    AND NOT EXISTS(SELECT FROM objects c WHERE pg_has_role('wirtschaft_formula_executor',c.relowner,'MEMBER') OR has_table_privilege('wirtschaft_formula_executor',c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER') OR (c.relname NOT IN('formula','formula_version','formula_input','formula_dependency','formula_manifest_version','observation_manifest') AND has_table_privilege('wirtschaft_formula_executor',c.oid,'INSERT')) OR (c.relname<>'formula' AND has_table_privilege('wirtschaft_formula_executor',c.oid,'UPDATE')))
    AND NOT EXISTS(SELECT FROM objects c WHERE c.relname NOT IN('formula','formula_version','formula_input','formula_dependency','formula_manifest_version','observation_manifest','series_semantics','series','indicator','dataset','data_source','observation','public_observation_provenance','app_user','auth_session','dashboard','dashboard_chart','dashboard_chart_input','dashboard_share_link') AND has_any_column_privilege('wirtschaft_formula_executor',c.oid,'SELECT'))
    AND NOT EXISTS(SELECT FROM pg_attribute a JOIN objects c ON c.oid=a.attrelid WHERE a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('wirtschaft_formula_executor',c.oid,a.attnum,'UPDATE') AND c.relname<>'formula' AND NOT(c.relname IN('dataset','data_source','series') AND a.attname='id' OR c.relname='series_semantics' AND a.attname='series_id'))
    AND NOT EXISTS(SELECT FROM pg_attribute a JOIN objects c ON c.oid=a.attrelid WHERE c.relname IN('app_user','auth_session') AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('wirtschaft_formula_executor',c.oid,a.attnum,'SELECT') AND NOT(c.relname='app_user' AND a.attname IN('id','account_status','email_verified_at') OR c.relname='auth_session' AND a.attname IN('user_id','token_hash','csrf_hash','revoked_at','expires_at','absolute_expires_at')))
    AND (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname IN('formula_versions','formula_operation','formula_manifest_valid','formula_manifest_save') AND p.proowner='wirtschaft_formula_executor'::regrole AND replace(array_to_string(p.proconfig,','),' ','')=$3)=4
 AND EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname='series_semantics_fingerprint' AND NOT p.prosecdef AND p.proowner='wirtschaft_formula_executor'::regrole AND replace(array_to_string(p.proconfig,','),' ','')=$3) AND (to_regprocedure($1||'.analysis_manifest_valid(jsonb,uuid,boolean)') IS NULL OR EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure($1||'.analysis_manifest_valid(jsonb,uuid,boolean)') AND p.prosecdef AND p.proowner='wirtschaft_formula_executor'::regrole AND replace(array_to_string(p.proconfig,','),' ','')=$3 AND has_function_privilege('wirtschaft_dashboard_executor',p.oid,'EXECUTE') AND NOT has_function_privilege(current_user,p.oid,'EXECUTE')))
 AS safe FROM pg_roles r WHERE r.rolname=session_user`,
      [
        this.schema,
        this.schema + "." + FORMULA_SIGNATURES[0],
        `search_path=pg_catalog,${this.schema},pg_temp`,
      ],
    );
    if (!r.rows[0]?.safe) throw new Error("Unsafe formula role");
  }
  async transaction<T>(run: (c: PoolClient) => Promise<T>) {
    let c: PoolClient | undefined;
    try {
      c = await this.pool.connect();
      await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await c.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
      await this.assertRole(c);
      const value = await run(c);
      await c.query("COMMIT");
      return value;
    } catch (e) {
      if (c) await c.query("ROLLBACK").catch(() => {});
      if (e instanceof HttpException) throw e;
      if ((e as { code?: string })?.code === "P0003")
        throw new DashboardError(
          "storage_limit",
          "Das Formel- oder Versionslimit ist erreicht. Revisionsbelege bleiben erhalten.",
        );
      if ((e as { code?: string })?.code === "P0004")
        throw new UnauthorizedException();
      if ((e as { code?: string })?.code === "P0002")
        throw new NotFoundException();
      throw new ServiceUnavailableException();
    } finally {
      c?.release();
    }
  }
  async call<T>(c: PoolClient, values: unknown[]): Promise<T> {
    return (
      await c.query(
        "SELECT formula_operation($1,$2,$3,$4,$5,$6) AS value",
        values,
      )
    ).rows[0].value as T;
  }
}
