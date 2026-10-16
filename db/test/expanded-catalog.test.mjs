import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { withDatabase } from "./helpers.mjs";
import { rollback } from "../migrate.mjs";
const require = createRequire(import.meta.url);
const {
  entry,
  EXPANDED_REVIEW,
  catalogCode,
} = require("../../apps/worker/dist/import/expanded.js");
const {
  importCatalog,
  reviewCatalog,
} = require("../../apps/worker/dist/import/catalog-importer.js");
const fixture = (name) =>
  readFile(
    new URL(
      `../../docs/sources/expanded-fixtures/${name}.json`,
      import.meta.url,
    ),
    "utf8",
  );
const provision = await readFile(
  new URL("../provision-import-role.sql", import.meta.url),
  "utf8",
);
test("expanded import is private, atomic, append-only and idempotent under the restricted ingest role; only separate operator can publish", () =>
  withDatabase(
    async (ctx) => {
      const c = ctx.client;
      await c.query(provision);
      const role = "expanded_" + randomUUID().replaceAll("-", "");
      ctx.roles.push(role);
      await ctx.admin.query(
        `CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
      );
      await ctx.admin.query(`GRANT wirtschaft_ingest TO ${role}`);
      await c.query(`SET ROLE ${role}`);
      const a = entry("WB:NY.GDP.MKTP.KD");
      const transport = {
        sleep: async () => {},
        fetch: async (url) =>
          new Response(
            await fixture(
              String(url).includes("/metadata?")
                ? "wb-gdp-rights"
                : String(url).includes("/country/")
                  ? "wb-gdp-data"
                  : "wb-gdp-metadata",
            ),
            { headers: { "content-type": "application/json" } },
          ),
      };
      const opts = { from: "2024", to: "2025", sourceReview: EXPANDED_REVIEW };
      await assert.rejects(
        importCatalog(c, a, { ...opts, publish: true }, transport),
        /separate_publication_required/,
      );
      assert.equal(
        (await importCatalog(c, a, opts, transport)).metrics.inserted,
        20,
      );
      assert.equal(
        (await importCatalog(c, a, opts, transport)).metrics.unchanged,
        20,
      );
      assert.equal(
        (
          await c.query(
            "SELECT is_public FROM dataset WHERE external_code=$1",
            [catalogCode(a)],
          )
        ).rows[0].is_public,
        false,
      );
      await assert.rejects(
        c.query("UPDATE dataset SET is_public=true WHERE external_code=$1", [
          catalogCode(a),
        ]),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        reviewCatalog(c, a, EXPANDED_REVIEW, true),
        /separate_publication_required/,
      );
      await c.query("RESET ROLE");
      await reviewCatalog(c, a, EXPANDED_REVIEW, true);
      assert.equal(
        (
          await c.query(
            "SELECT is_public FROM dataset WHERE external_code=$1",
            [catalogCode(a)],
          )
        ).rows[0].is_public,
        true,
      );
      const original = (
        await c.query(
          "SELECT id,value::text,source_vintage FROM observation ORDER BY id",
        )
      ).rows;
      await c.query(`SET ROLE ${role}`);
      const bad = {
        ...transport,
        fetch: async (url) => {
          const d = JSON.parse(
            await fixture(
              String(url).includes("/metadata?")
                ? "wb-gdp-rights"
                : String(url).includes("/country/")
                  ? "wb-gdp-data"
                  : "wb-gdp-metadata",
            ),
          );
          if (String(url).includes("/country/")) d[1][0].indicator.id = "WRONG";
          return new Response(JSON.stringify(d), {
            headers: { "content-type": "application/json" },
          });
        },
      };
      await assert.rejects(
        importCatalog(c, a, opts, bad),
        /dimension_mismatch/,
      );
      assert.deepEqual(
        (
          await c.query(
            "SELECT id,value::text,source_vintage FROM observation ORDER BY id",
          )
        ).rows,
        original,
      );
      await c.query("RESET ROLE");
      await reviewCatalog(c, a, EXPANDED_REVIEW, false);
      assert.equal(
        (
          await c.query(
            "SELECT is_public FROM dataset WHERE external_code=$1",
            [catalogCode(a)],
          )
        ).rows[0].is_public,
        false,
      );
      await rollback(ctx.url, "0014_account_controls.sql");
      await rollback(ctx.url, "0013_auth_mail_outbox.sql");
      await rollback(ctx.url, "0012_catalog_constraint_form.sql");
      await assert.rejects(
        rollback(ctx.url, "0011_reviewed_catalog.sql"),
        /Retained catalog imports/,
      );
      const e = entry("ECB:m3");
      await c.query(`SET ROLE ${role}`);
      const et = {
        sleep: async () => {},
        fetch: async () =>
          new Response(await fixture("ecb-m3-data"), {
            headers: {
              "content-type": "application/vnd.sdmx.data+json;version=1.0.0-wd",
            },
          }),
      };
      assert.equal(
        (
          await importCatalog(
            c,
            e,
            { from: "2025-01", to: "2025-12", sourceReview: EXPANDED_REVIEW },
            et,
          )
        ).metrics.inserted,
        12,
      );
      await c.query("RESET ROLE");
      await reviewCatalog(c, e, EXPANDED_REVIEW, true);
    },
    { seed: false },
  ));
