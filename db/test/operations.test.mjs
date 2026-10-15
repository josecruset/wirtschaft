import pg from "pg";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { withDatabase } from "./helpers.mjs";
import { provisionOperations } from "../provision-operations.mjs";
test("operation logins are separate, idempotent and cannot read accounts/dashboards or elevate", () =>
  withDatabase(async (ctx) => {
    const worker = "probe_" + randomUUID().replaceAll("-", ""),
      importer = "import_" + randomUUID().replaceAll("-", "");
    ctx.roles.push(worker, importer);
    const args = {
      worker,
      workerPassword: "synthetic-probe-password-2026",
      importer,
      importerPassword: "synthetic-import-password-2026",
    };
    await provisionOperations(ctx.url, args);
    await provisionOperations(ctx.url, args);
    for (const role of [worker, importer]) {
      await ctx.client.query("BEGIN");
      await ctx.client.query(`SET LOCAL ROLE ${role}`);
      assert.equal((await ctx.client.query("SELECT 1 AS ok")).rows[0].ok, 1);
      await assert.rejects(
        ctx.client.query(`SELECT * FROM ${ctx.schema}.app_user`),
        { code: "42501" },
      );
      await ctx.client.query("ROLLBACK");
      await ctx.client.query("BEGIN");
      await ctx.client.query(`SET LOCAL ROLE ${role}`);
      await assert.rejects(
        ctx.client.query(`SELECT * FROM ${ctx.schema}.dashboard`),
        { code: "42501" },
      );
      await ctx.client.query("ROLLBACK");
      const url = new URL(ctx.url);
      url.username = role;
      url.password =
        role === worker ? args.workerPassword : args.importerPassword;
      const login = new pg.Client({ connectionString: url.toString() });
      await login.connect();
      try {
        await assert.rejects(login.query("SET ROLE wirtschaft_auth_executor"), {
          code: "42501",
        });
      } finally {
        await login.end();
      }
    }
    assert.equal(
      (
        await ctx.client.query(
          "SELECT has_table_privilege($1,$2,'INSERT') AS ok",
          [importer, ctx.schema + ".observation"],
        )
      ).rows[0].ok,
      true,
    );
    assert.equal(
      (
        await ctx.client.query(
          "SELECT has_table_privilege($1,$2,'INSERT') AS ok",
          [worker, ctx.schema + ".observation"],
        )
      ).rows[0].ok,
      false,
    );
    await ctx.client.query(
      `GRANT SELECT ON ${ctx.schema}.app_user TO ${importer}`,
    );
    await assert.rejects(
      provisionOperations(ctx.url, args),
      /Unexpected operation privilege/,
    );
    await ctx.client.query(
      `REVOKE SELECT ON ${ctx.schema}.app_user FROM ${importer}`,
    );
    await ctx.client.query(`ALTER ROLE ${worker} CREATEDB`);
    await assert.rejects(
      provisionOperations(ctx.url, args),
      /Unsafe operation/,
    );
  }));

test("PG17 operation allowlist rejects sequence/routine/schema/column/PUBLIC and inherited privilege drift", () =>
  withDatabase(async (ctx) => {
    const suffix = randomUUID().replaceAll("-", ""),
      worker = "probe_" + suffix,
      importer = "import_" + suffix,
      extra = "extra_" + suffix;
    ctx.roles.push(worker, importer, extra);
    const args = {
      worker,
      workerPassword: "synthetic-probe-password-2026",
      importer,
      importerPassword: "synthetic-import-password-2026",
    };
    await provisionOperations(ctx.url, args);
    const s = ctx.schema,
      admin = (await ctx.client.query("SELECT current_user name")).rows[0].name;
    const q = (n) => '"' + n.replaceAll('"', '""') + '"';
    await ctx.client.query(
      `CREATE ROLE ${extra} NOLOGIN; CREATE SEQUENCE ${s}.review_seq; CREATE FUNCTION ${s}.review_fn() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'; REVOKE ALL ON FUNCTION ${s}.review_fn() FROM PUBLIC; CREATE PROCEDURE ${s}.review_proc() LANGUAGE sql AS 'SELECT 1'; REVOKE ALL ON PROCEDURE ${s}.review_proc() FROM PUBLIC; CREATE SCHEMA outside_${suffix};`,
    );
    try {
      await provisionOperations(ctx.url, args);
      const cases = [
        [
          `GRANT wirtschaft_ingest TO ${importer} WITH INHERIT FALSE`,
          `GRANT wirtschaft_ingest TO ${importer} WITH INHERIT TRUE`,
        ],
        [
          `ALTER DEFAULT PRIVILEGES IN SCHEMA ${s} GRANT SELECT ON TABLES TO ${worker}`,
          `ALTER DEFAULT PRIVILEGES IN SCHEMA ${s} REVOKE SELECT ON TABLES FROM ${worker}`,
        ],
        [
          `GRANT USAGE ON SEQUENCE ${s}.review_seq TO ${worker}`,
          `REVOKE USAGE ON SEQUENCE ${s}.review_seq FROM ${worker}`,
        ],
        [
          `GRANT UPDATE ON SEQUENCE ${s}.observation_id_seq TO ${importer}`,
          `REVOKE UPDATE ON SEQUENCE ${s}.observation_id_seq FROM ${importer}`,
        ],
        [
          `GRANT USAGE ON SEQUENCE ${s}.review_seq TO PUBLIC`,
          `REVOKE USAGE ON SEQUENCE ${s}.review_seq FROM PUBLIC`,
        ],
        [
          `ALTER SEQUENCE ${s}.review_seq OWNER TO ${worker}`,
          `ALTER SEQUENCE ${s}.review_seq OWNER TO ${q(admin)}`,
        ],
        [
          `GRANT EXECUTE ON FUNCTION ${s}.review_fn() TO ${worker}`,
          `REVOKE EXECUTE ON FUNCTION ${s}.review_fn() FROM ${worker}`,
        ],
        [
          `GRANT EXECUTE ON FUNCTION ${s}.review_fn() TO wirtschaft_ingest`,
          `REVOKE EXECUTE ON FUNCTION ${s}.review_fn() FROM wirtschaft_ingest`,
        ],
        [
          `GRANT EXECUTE ON FUNCTION ${s}.review_fn() TO PUBLIC`,
          `REVOKE EXECUTE ON FUNCTION ${s}.review_fn() FROM PUBLIC`,
        ],
        [
          `GRANT EXECUTE ON PROCEDURE ${s}.review_proc() TO ${importer}`,
          `REVOKE EXECUTE ON PROCEDURE ${s}.review_proc() FROM ${importer}`,
        ],
        [
          `ALTER FUNCTION ${s}.review_fn() OWNER TO ${importer}`,
          `ALTER FUNCTION ${s}.review_fn() OWNER TO ${q(admin)}`,
        ],
        [
          `GRANT CREATE ON SCHEMA ${s} TO ${importer}`,
          `REVOKE CREATE ON SCHEMA ${s} FROM ${importer}`,
        ],
        [
          `GRANT CREATE ON SCHEMA ${s} TO PUBLIC`,
          `REVOKE CREATE ON SCHEMA ${s} FROM PUBLIC`,
        ],
        [
          `GRANT USAGE ON SCHEMA outside_${suffix} TO ${worker}`,
          `REVOKE USAGE ON SCHEMA outside_${suffix} FROM ${worker}`,
        ],
        [
          `ALTER SCHEMA outside_${suffix} OWNER TO wirtschaft_ingest`,
          `ALTER SCHEMA outside_${suffix} OWNER TO ${q(admin)}`,
        ],
        [
          `GRANT SELECT(email) ON ${s}.app_user TO ${importer}`,
          `REVOKE SELECT(email) ON ${s}.app_user FROM ${importer}`,
        ],
        [
          `GRANT SELECT ON ${s}.app_user TO PUBLIC`,
          `REVOKE SELECT ON ${s}.app_user FROM PUBLIC`,
        ],
        [
          `GRANT TRUNCATE ON ${s}.dataset TO ${importer}`,
          `REVOKE TRUNCATE ON ${s}.dataset FROM ${importer}`,
        ],
        [
          `GRANT INSERT ON ${s}.dataset TO ${importer} WITH GRANT OPTION`,
          `REVOKE ALL ON ${s}.dataset FROM ${importer}`,
        ],
        [`GRANT ${extra} TO ${worker}`, `REVOKE ${extra} FROM ${worker}`],
        [
          `GRANT ${extra} TO wirtschaft_ingest`,
          `REVOKE ${extra} FROM wirtschaft_ingest`,
        ],
        [
          `GRANT wirtschaft_ingest TO ${importer} WITH ADMIN OPTION`,
          `REVOKE ADMIN OPTION FOR wirtschaft_ingest FROM ${importer}`,
        ],
      ];
      for (const [grant, revoke] of cases) {
        await ctx.client.query(grant);
        try {
          await assert.rejects(
            provisionOperations(ctx.url, args),
            /Unexpected|Import group/,
            grant,
          );
        } finally {
          await ctx.client.query(revoke);
        }
      }
      await provisionOperations(ctx.url, args);
      assert.equal(
        (
          await ctx.client.query(
            "SELECT has_sequence_privilege($1,$2,'USAGE') ok",
            [importer, s + ".observation_id_seq"],
          )
        ).rows[0].ok,
        true,
      );
    } finally {
      await ctx.client.query(`DROP SCHEMA outside_${suffix} CASCADE`);
    }
  }));
