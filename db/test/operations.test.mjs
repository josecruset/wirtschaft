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
      /private application/,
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
