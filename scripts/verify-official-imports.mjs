// Explicit live acceptance in an ephemeral local test schema; no remote deployment/public release.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { withDatabase } from "../db/test/helpers.mjs";
import { officialFixtures } from "../db/fixtures/official.mjs";
import { reviewOfficialFamily } from "../db/review-official-family.mjs";
import { provisionPublicApi } from "../db/provision-api.mjs";
const require = createRequire(import.meta.url),
  { FAMILIES } = require("../apps/worker/dist/import/families.js");
const { createApp } = require("../apps/api/dist/app.js"),
  { DatabaseService } = require("../apps/api/dist/database.service.js");
await withDatabase(
  async (ctx) => {
    const { client } = ctx;
    await client.query(
      await readFile(
        new URL("../db/provision-import-role.sql", import.meta.url),
        "utf8",
      ),
    );
    const ingest = "live_ingest_" + randomUUID().replaceAll("-", "");
    ctx.roles.push(ingest);
    await ctx.admin.query(
      `CREATE ROLE ${ingest} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
    );
    await ctx.admin.query(`GRANT wirtschaft_ingest TO ${ingest}`);
    await client.query(`SET ROLE ${ingest}`);
    console.log(
      "Retrieving bounded official families into private isolated schema",
    );
    const initial = await officialFixtures(client, {
      live: true,
      includeHicp: true,
    });
    const privateDatasets = (
      await client.query(
        "SELECT external_code,is_public FROM dataset ORDER BY external_code",
      )
    ).rows;
    assert.ok(privateDatasets.every((d) => !d.is_public));
    console.log("Repeating source requests to verify idempotency");
    const repeated = await officialFixtures(client, {
      live: true,
      includeHicp: true,
    });
    assert.ok(repeated.every((r) => r.metrics.inserted === 0));
    const spots = (
      await client.query(
        `SELECT i.code,r.code geo,o.period_start::text,o.value::text FROM observation_latest o JOIN series s ON s.id=o.series_id JOIN indicator i ON i.id=s.indicator_id JOIN region r ON r.id=s.region_id WHERE (i.code='TOTAL_FERTILITY_RATE' AND r.code IN ('DE','ES') AND o.period_start='2024-01-01') OR (i.code='US_CPS_UNEMPLOYMENT' AND r.code='US' AND o.period_start='2024-01-01') ORDER BY i.code,r.code`,
      )
    ).rows;
    assert.deepEqual(
      spots.map((s) => s.value),
      ["1.3600000000", "1.1000000000", "3.7000000000"],
    );
    const payloads = (
      await client.query(
        "SELECT request_url,sha256,source_updated_at,retrieved_at,attribution FROM import_payload ORDER BY retrieved_at",
      )
    ).rows;
    await client.query("RESET ROLE");
    for (const f of Object.keys(FAMILIES))
      await reviewOfficialFamily(client, f, {
        sourceReview: FAMILIES[f].review,
        publish: true,
      });
    // HICP publication only inside this disposable local schema, for cross-domain acceptance.
    await client.query(
      "UPDATE dataset SET is_public=true WHERE external_code='prc_hicp_minr'",
    );
    const rows = (
      await client.query(
        "SELECT s.id,i.code,r.code geo FROM series s JOIN indicator i ON i.id=s.indicator_id JOIN region r ON r.id=s.region_id",
      )
    ).rows;
    const id = (code, geo) =>
      rows.find((s) => s.code === code && s.geo === geo).id;
    const role = "live_api_" + randomUUID().replaceAll("-", "");
    ctx.roles.push(role);
    await provisionPublicApi(ctx.url, role, "live-fixture-not-a-secret");
    const url = new URL(ctx.url);
    url.username = role;
    url.password = "live-fixture-not-a-secret";
    const app = await createApp(
      new DatabaseService(url.toString(), ctx.schema),
    );
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl(),
      analyses = [];
    const post = async (name, codes, geo, annual = false) => {
      const body = {
        kind: "analysis",
        from: annual ? "2021-01-01" : "2024-01-01",
        to: "2025-01-01",
        inputs: codes.map((code) => ({
          seriesId: id(code, geo),
          axis: "left",
          aggregation: "none",
        })),
        mode: "scatter",
        alignment: {
          policy: "exact",
          frequency: annual ? "annual" : "monthly",
        },
        normalization: { method: "none" },
        lag: 0,
        x: 0,
        y: 1,
        correlate: true,
      };
      const r = await fetch(base + "/api/v1/analysis/explore", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        result = await r.json();
      assert.equal(r.status, 200, JSON.stringify(result));
      assert.equal(result.periods.length, annual ? 4 : 12);
      const { sources: _sources, ...retainedResult } = result;
      void _sources;
      analyses.push({
        name,
        geo,
        request: { ...body, inputs: codes },
        result: retainedResult,
      });
    };
    try {
      for (const geo of ["DE", "ES"]) {
        await post(
          "Official prices versus labour market",
          ["HICP_TOTAL", "EU_ILO_UNEMPLOYMENT_NSA"],
          geo,
        );
        await post(
          "Official population stock versus fertility",
          ["POPULATION_JAN1", "TOTAL_FERTILITY_RATE"],
          geo,
          true,
        );
      }
      const artifact = {
        verifiedAt: new Date().toISOString(),
        scope:
          "Disposable local PostgreSQL _test schema; no public release/deployment. Schema removed after acceptance.",
        initial: initial.map((r) => ({ family: r.family, metrics: r.metrics })),
        repeated: repeated.map((r) => ({
          family: r.family,
          metrics: r.metrics,
        })),
        privateBeforeReview: privateDatasets,
        spotChecks: spots,
        payloads,
        analyses,
        warning:
          "Exploratory association only; neither causation nor statistical significance is established.",
      };
      await writeFile(
        new URL("../docs/sources/live-acceptance.json", import.meta.url),
        JSON.stringify(artifact, null, 2) + "\n",
      );
      console.log(
        "Live official-source acceptance passed; immutable evidence written",
      );
    } finally {
      await app.close();
    }
  },
  { seed: false },
);
