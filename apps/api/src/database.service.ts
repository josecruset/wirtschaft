import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Pool } from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
@Injectable()
export class DatabaseService implements OnModuleDestroy, OnModuleInit {
  readonly pool: Pool;
  readonly prisma: PrismaClient;
  constructor(
    connectionString = process.env.DATABASE_URL,
    schema = process.env.DATABASE_SCHEMA ?? "public",
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
      throw new Error("Invalid database schema");
    this.pool = new Pool({
      connectionString,
      max: 4,
      connectionTimeoutMillis: 2000,
      query_timeout: 5000,
      statement_timeout: 4000,
      options: `-c search_path=${schema},public -c default_transaction_read_only=on`,
    });
    this.pool.on("error", () =>
      console.error("Public database connection failed"),
    );
    this.prisma = new PrismaClient({
      adapter: new PrismaPg(this.pool, { schema }),
    });
  }
  async onModuleInit() {
    await this.assertPublicRole();
  }
  async assertPublicRole(): Promise<void> {
    const result = await this.pool
      .query(`SELECT current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls
      AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication AND r.rolcanlogin
      AND NOT is_import_operator()
      AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=current_schema() AND c.relkind IN ('r','v') AND (
          pg_has_role(current_user,c.relowner,'MEMBER') OR has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')
          OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE')
          OR (c.relkind='r' AND c.relname IN ('indicator','region','data_source','dataset','series','observation') AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity))
          OR (c.relname NOT IN ('indicator','region','data_source','dataset','series','observation','observation_latest','public_observation_provenance','public_series_semantics') AND has_any_column_privilege(current_user,c.oid,'SELECT'))))
      AND has_table_privilege(current_user,'series','SELECT') AND has_table_privilege(current_user,'public_observation_provenance','SELECT') AS safe
      FROM pg_roles r WHERE r.rolname=session_user`);
    if (!result.rows[0]?.safe)
      throw new Error("Unsafe public API database role");
  }
  async ready(): Promise<void> {
    await this.assertPublicRole();
  }
  async onModuleDestroy(): Promise<void> {
    await this.prisma.$disconnect();
    await this.pool.end();
  }
}
