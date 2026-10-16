import { rollback } from "../migrate.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { withDatabase, runtimeRole, asUser } from "./helpers.mjs";
import { officialFixtures, officialTransport } from "../fixtures/official.mjs";
import { reviewOfficialFamily } from "../review-official-family.mjs";
import { provisionPublicApi } from "../provision-api.mjs";
const require = createRequire(import.meta.url),
  { importOfficial } = require("../../apps/worker/dist/import/importer.js"),
  { FAMILIES } = require("../../apps/worker/dist/import/families.js");
const { createApp } = require("../../apps/api/dist/app.js"),
  { DatabaseService } = require("../../apps/api/dist/database.service.js");
const options = (family) => ({
    from: FAMILIES[family].annual ? "2021" : "2024-01",
    to: FAMILIES[family].annual ? "2024" : "2024-12",
    sourceReview: FAMILIES[family].review,
    history: "retained-snapshots",
  }),
  quiet = () => {};
const provision = await readFile(
  new URL("../provision-import-role.sql", import.meta.url),
  "utf8",
);
async function role(ctx) {
  await ctx.client.query(provision);
  const r = "official_" + randomUUID().replaceAll("-", "");
  await ctx.admin.query(`CREATE ROLE ${r} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
  ctx.roles.push(r);
  await ctx.admin.query(`GRANT wirtschaft_ingest TO ${r}`);
  await ctx.client.query(`SET ROLE ${r}`);
  return r;
}
test("official families use restricted atomic importer, idempotency, observed revisions, private publication and rights withdrawal", async () =>
  withDatabase(
    async (ctx) => {
      const { client } = ctx,
        r = await role(ctx),
        results = await officialFixtures(client);
      assert.equal(results.length, 5);
      assert.equal(
        results.reduce((n, r) => n + r.metrics.inserted, 0),
        140,
      );
      assert.ok(
        (await client.query("SELECT is_public FROM dataset")).rows.every(
          (d) => !d.is_public,
        ),
      );
      const original = (
        await client.query(
          "SELECT id,value::text,source_vintage FROM observation ORDER BY id",
        )
      ).rows;
      assert.ok(
        (await officialFixtures(client)).every((r) => r.metrics.inserted === 0),
      );
      for (const family of ["fertility", "us-unemployment"]) {
        const revision = officialTransport((raw) => {
          const d = JSON.parse(raw);
          if (family === "fertility") {
            d.value[0] += 0.01;
          } else d.Results.series[0].data[0].value = "4.3";
          return JSON.stringify(d);
        });
        assert.equal(
          (
            await importOfficial(
              client,
              family,
              options(family),
              revision,
              quiet,
            )
          ).metrics.inserted,
          family === "fertility" ? 4 : 1,
        );
        assert.equal(
          (
            await importOfficial(
              client,
              family,
              options(family),
              officialTransport(),
              quiet,
            )
          ).metrics.inserted,
          family === "fertility" ? 4 : 1,
        );
      }
      assert.deepEqual(
        (
          await client.query(
            "SELECT id,value::text,source_vintage FROM observation WHERE revision_no=1 ORDER BY id",
          )
        ).rows,
        original,
      );
      await assert.rejects(
        importOfficial(
          client,
          "fertility",
          { ...options("fertility"), publish: true },
          officialTransport(),
          quiet,
        ),
        /separate_publication_required/,
      );
      await assert.rejects(
        client.query(
          "UPDATE dataset SET is_public=true WHERE external_code='demo_find'",
        ),
        { code: "42501" },
      );
      await client.query("RESET ROLE");
      const publicRole = await runtimeRole(ctx);
      assert.equal(
        (await asUser(client, publicRole, null, "SELECT * FROM observation"))
          .rowCount,
        0,
      );
      for (const family of Object.keys(FAMILIES))
        await reviewOfficialFamily(client, family, {
          sourceReview: FAMILIES[family].review,
          publish: true,
        });
      assert.equal(
        (await asUser(client, publicRole, null, "SELECT * FROM observation"))
          .rowCount,
        150,
      );
      assert.equal(
        (
          await client.query(
            "SELECT count(*)::int n FROM series_semantics m JOIN series s ON s.id=m.series_id JOIN dataset d ON d.id=s.dataset_id WHERE d.external_code='demo_pjan'",
          )
        ).rows[0].n,
        0,
      );
      await client.query(`SET ROLE ${r}`);
      assert.ok(
        (await officialFixtures(client)).every((x) => x.metrics.inserted === 0),
      );
      await client.query("RESET ROLE");
      await client.query(
        "UPDATE data_source SET license_url='https://example.invalid/revoked' WHERE name='Eurostat'",
      );
      await assert.rejects(
        reviewOfficialFamily(client, "fertility", {
          sourceReview: FAMILIES.fertility.review,
          publish: true,
        }),
        /rights changed/,
      );
      await reviewOfficialFamily(client, "fertility", {
        sourceReview: FAMILIES.fertility.review,
        withdraw: true,
      });
      await client.query(`SET ROLE ${r}`);
      await assert.rejects(
        importOfficial(
          client,
          "fertility",
          options("fertility"),
          officialTransport(),
          quiet,
        ),
        /catalog_definition_conflict/,
      );
      await client.query("RESET ROLE");
      assert.equal(
        (
          await client.query(
            "SELECT is_public FROM dataset WHERE external_code='demo_find'",
          )
        ).rows[0].is_public,
        false,
      );
    },
    { seed: false },
  ));
test("partial family downloads, retired source, schema changes, stale snapshots and missing revisions preserve history", async () =>
  withDatabase(
    async (ctx) => {
      const { client } = ctx;
      await role(ctx);
      await importOfficial(
        client,
        "population",
        options("population"),
        officialTransport(),
        quiet,
      );
      let calls = 0;
      const partial = officialTransport();
      const fetch = partial.fetch;
      partial.fetch = async (url) =>
        ++calls === 3 ? new Response(null, { status: 404 }) : fetch(url);
      await assert.rejects(
        importOfficial(
          client,
          "population",
          options("population"),
          partial,
          quiet,
        ),
        /http_status/,
      );
      for (const mutation of [
        (d) => d.id.reverse(),
        (d) => (d.updated = "2020-01-01T00:00:00Z"),
        (d) => (d.dimension.geo.category.index = { US: 0 }),
      ])
        await assert.rejects(
          importOfficial(
            client,
            "population",
            options("population"),
            officialTransport((raw) => {
              const d = JSON.parse(raw);
              mutation(d);
              return JSON.stringify(d);
            }),
            quiet,
          ),
        );
      const missing = await importOfficial(
        client,
        "population",
        options("population"),
        officialTransport((raw) => {
          const d = JSON.parse(raw);
          delete d.value[0];
          if (d.status) delete d.status[0];
          return JSON.stringify(d);
        }),
        quiet,
      );
      assert.equal(missing.metrics.missing, 4);
      assert.equal(missing.metrics.inserted, 4);
      assert.equal(
        (await client.query("SELECT count(*)::int n FROM observation")).rows[0]
          .n,
        20,
      );
      assert.equal(
        (
          await client.query(
            "SELECT count(*)::int n FROM observation WHERE revision_no=2 AND data_status='missing'",
          )
        ).rows[0].n,
        4,
      );
    },
    { seed: false },
  ));
test("actual official cross-domain HTTP analysis, incompatible US/EU methods, frequency guards and unpublished data denial", async () =>
  withDatabase(
    async (ctx) => {
      const { client } = ctx;
      await role(ctx);
      await officialFixtures(client);
      await client.query("RESET ROLE");
      const name = "official_api_" + randomUUID().replaceAll("-", "");
      ctx.roles.push(name);
      await provisionPublicApi(ctx.url, name, "official-test-not-a-secret");
      const u = new URL(ctx.url);
      u.username = name;
      u.password = "official-test-not-a-secret";
      const app = await createApp(
        new DatabaseService(u.toString(), ctx.schema),
      );
      await app.listen(0, "127.0.0.1");
      const base = await app.getUrl();
      const list = (
        await client.query(
          "SELECT s.id,i.code,r.code geo FROM series s JOIN indicator i ON i.id=s.indicator_id JOIN region r ON r.id=s.region_id",
        )
      ).rows;
      const id = (indicator, geo = "DE") =>
        list.find((s) => s.code === indicator && s.geo === geo).id;
      const body = {
        kind: "analysis",
        from: "2021-01-01",
        to: "2025-01-01",
        inputs: [
          {
            seriesId: id("POPULATION_JAN1"),
            axis: "left",
            aggregation: "none",
          },
          {
            seriesId: id("TOTAL_FERTILITY_RATE"),
            axis: "left",
            aggregation: "none",
          },
        ],
        mode: "scatter",
        alignment: { policy: "exact", frequency: "annual" },
        normalization: { method: "none" },
        lag: 0,
        x: 0,
        y: 1,
        correlate: true,
      };
      const post = async (b, status) => {
        const r = await fetch(base + "/api/v1/analysis/explore", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(b),
        });
        const v = await r.json();
        assert.equal(r.status, status, JSON.stringify(v));
        return v;
      };
      try {
        await post(body, 404);
        for (const f of Object.keys(FAMILIES))
          await reviewOfficialFamily(client, f, {
            sourceReview: FAMILIES[f].review,
            publish: true,
          });
        const result = await post(body, 200);
        assert.equal(result.periods.length, 4);
        assert.ok(JSON.stringify(result).includes("83456045"));
        assert.ok(result.warnings.length);
        const cross = {
          ...body,
          from: "2024-01-01",
          alignment: { policy: "exact", frequency: "monthly" },
          inputs: [
            {
              seriesId: id("EU_ILO_UNEMPLOYMENT"),
              axis: "left",
              aggregation: "none",
            },
            {
              seriesId: id("US_CPS_UNEMPLOYMENT", "US"),
              axis: "left",
              aggregation: "none",
            },
          ],
        };
        await post({ ...cross, mode: "overlay" }, 422);
        await post(cross, 200);
        await post({ ...body, inputs: [body.inputs[0], cross.inputs[0]] }, 422);
        await reviewOfficialFamily(client, "population", {
          sourceReview: FAMILIES.population.review,
          withdraw: true,
        });
        await post(body, 404);
      } finally {
        await app.close();
      }
    },
    { seed: false },
  ));

test("official source review, runtime denial and retained audit rollback guard fail closed", async () =>
  withDatabase(
    async (ctx) => {
      const { client } = ctx;
      const user = await runtimeRole(ctx);
      await client.query(`SET ROLE ${user}`);
      await assert.rejects(
        importOfficial(
          client,
          "fertility",
          options("fertility"),
          officialTransport(),
          quiet,
        ),
        /import_role_required/,
      );
      await client.query("RESET ROLE");
      await role(ctx);
      for (const change of [
        { sourceReview: "unreviewed" },
        { history: "complete-official" },
      ])
        await assert.rejects(
          importOfficial(
            client,
            "fertility",
            { ...options("fertility"), ...change },
            officialTransport(),
            quiet,
          ),
        );
      assert.equal(
        (await client.query("SELECT count(*)::int n FROM import_job")).rows[0]
          .n,
        0,
      );
      await importOfficial(
        client,
        "fertility",
        options("fertility"),
        officialTransport(),
        quiet,
      );
      await assert.rejects(
        reviewOfficialFamily(client, "fertility", {
          sourceReview: FAMILIES.fertility.review,
          publish: true,
        }),
        /separate schema operator/,
      );
      await client.query("RESET ROLE");
      await rollback(ctx.url, "0014_account_controls.sql");
      await rollback(ctx.url, "0013_auth_mail_outbox.sql");
      await rollback(ctx.url, "0012_catalog_constraint_form.sql");
      await rollback(ctx.url, "0011_reviewed_catalog.sql");
      await assert.rejects(
        rollback(ctx.url, "0010_official_families.sql"),
        /Retained official family audit/,
      );
      assert.equal(
        (await client.query("SELECT count(*)::int n FROM observation")).rows[0]
          .n,
        16,
      );
    },
    { seed: false },
  ));
