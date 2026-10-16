import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { withDatabase } from "./helpers.mjs";
import { provisionPublicApi } from "../provision-api.mjs";
const require = createRequire(import.meta.url);
const { createApp, createDocument } = require("../../apps/api/dist/app.js");
const { DatabaseService } = require("../../apps/api/dist/database.service.js");
const {
  OBSERVATIONS_SQL,
} = require("../../apps/api/dist/statistics/service.js");
const { importHicp } = require("../../apps/worker/dist/import/importer.js");
const { SOURCE_REVIEW } = require("../../apps/worker/dist/import/source.js");
const { transport } = require("../../apps/worker/test/hicp-fixture.cjs");
const provisionImport = await readFile(
  new URL("../provision-import-role.sql", import.meta.url),
  "utf8",
);
const options = {
  from: "2024-01",
  to: "2024-03",
  sourceReview: SOURCE_REVIEW,
  history: "retained-snapshots",
};
const PASSWORD = "public-api-fixture-not-a-secret"; // Public disposable fixture only, never production.
async function apiRole(context) {
  const role = "public_" + randomUUID().replaceAll("-", "");
  await provisionPublicApi(context.url, role, PASSWORD);
  context.roles.push(role);
  const url = new URL(context.url);
  url.username = role;
  url.password = PASSWORD;
  return { role, url: url.toString() };
}
async function withApi(context, run, { globalRequestsPerMinute = 1000 } = {}) {
  const { role, url } = await apiRole(context);
  const database = new DatabaseService(url, context.schema);
  const app = await createApp(database, { globalRequestsPerMinute });
  try {
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    const document = createDocument(app);
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats(ajv);
    const validators = new Map();
    const get = async (path, status = 200, headers = {}) => {
      const response = await fetch(base + "/api/v1" + path, { headers });
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      assert.match(
        response.headers.get("content-type"),
        status === 200 ? /application\/json/ : /application\/problem\+json/,
      );
      const route = path
        .split("?")[0]
        .replace(
          /\/series\/[^/]+\/observations$/,
          "/series/{seriesId}/observations",
        );
      const schema =
        status === 200
          ? document.paths["/api/v1" + route]?.get.responses[200].content[
              "application/json"
            ].schema
          : { $ref: "#/components/schemas/ProblemResponse" };
      if (schema) {
        const key = JSON.stringify(schema);
        if (!validators.has(key))
          validators.set(
            key,
            ajv.compile({ ...schema, components: document.components }),
          );
        const validate = validators.get(key);
        assert.ok(validate(body), JSON.stringify(validate.errors));
      }
      return { body, response };
    };
    await run({ get, base, app, database, role, url, document });
  } finally {
    await app.close();
  }
}
async function imported(
  context,
  { publish = false, transform = (x) => x } = {},
) {
  await context.client.query(provisionImport);
  return importHicp(
    context.client,
    { ...options, publish },
    transport(transform),
    () => {},
  );
}
async function privateSeries(client) {
  const source = (
    await client.query(
      "INSERT INTO data_source (name) VALUES ('Private source marker') RETURNING id",
    )
  ).rows[0].id;
  const dataset = (
    await client.query(
      "INSERT INTO dataset (data_source_id,external_code,title) VALUES ($1,'private-code','Unpublished dataset marker') RETURNING id",
      [source],
    )
  ).rows[0].id;
  const indicator = (
    await client.query(
      "INSERT INTO indicator (code,name,category,definition,canonical_unit) VALUES ('PRIVATE_PRICE','Private indicator marker','private','Private fixture','percent') RETURNING id",
    )
  ).rows[0].id;
  const region = (
    await client.query(
      "INSERT INTO region (code,name,kind) VALUES ('XX','Private region marker','country') RETURNING id",
    )
  ).rows[0].id;
  const series = (
    await client.query(
      "INSERT INTO series (indicator_id,region_id,dataset_id,frequency,unit) VALUES ($1,$2,$3,'M','percent') RETURNING id",
      [indicator, region, dataset],
    )
  ).rows[0].id;
  const observation = (
    await client.query(
      "INSERT INTO observation (series_id,period_start,period_end,value,source_vintage) VALUES ($1,'2024-01-01','2024-02-01',44,'private-v1') RETURNING id",
      [series],
    )
  ).rows[0].id;
  return { source, dataset, indicator, region, series, observation };
}
const bounds = "from=2024-01-01&to=2024-04-01";
const allCatalog = ["indicators", "regions", "sources", "datasets", "series"];

test("anonymous HTTP catalog stays empty until explicit publication; guessed/private IDs and raw lineage are inaccessible", async () => {
  await withDatabase(
    async (context) => {
      const batch = await imported(context);
      const privateData = await privateSeries(context.client);
      const privateHicp = (
        await context.client.query(
          "SELECT id FROM series WHERE dataset_id=$1 LIMIT 1",
          [batch.datasetId],
        )
      ).rows[0].id;
      await withApi(context, async ({ get, database, role }) => {
        for (const endpoint of allCatalog)
          assert.deepEqual((await get("/" + endpoint)).body, {
            items: [],
            nextCursor: null,
          });
        const unknown = (
          await get(`/series/${randomUUID()}/observations?${bounds}`, 404)
        ).body;
        assert.deepEqual(
          (
            await get(`/series/${privateHicp}/observations?${bounds}`, 404, {
              "X-User-Role": "admin",
              Cookie: "session=forged",
              Authorization: "Bearer forged",
            })
          ).body,
          unknown,
        );
        await context.client.query(
          "UPDATE dataset SET is_public=true WHERE id=$1",
          [batch.datasetId],
        );
        const catalog = (await get("/series")).body;
        assert.equal(catalog.items.length, 2);
        assert.deepEqual(catalog.items.map((s) => s.region.code).sort(), [
          "DE",
          "ES",
        ]);
        for (const s of catalog.items) {
          assert.equal(s.unit, "index");
          assert.equal(s.baseYear, 2025);
          assert.equal(s.frequency, "monthly");
          assert.equal(s.seasonalAdjustment, "unadjusted");
          assert.match(s.methodology, /ECOICOP version 2/);
          assert.match(s.dataset.attribution, /Eurostat/);
          assert.match(s.dataset.licenseUrl, /copyright-notice/);
          assert.match(s.warnings[0], /not annual inflation percent/);
        }
        assert.equal(
          (await get("/indicators?code=PRIVATE_PRICE")).body.items.length,
          0,
        );
        assert.equal((await get("/regions?code=XX")).body.items.length, 0);
        assert.equal((await get("/sources?q=Private")).body.items.length, 0);
        assert.equal(
          (await get(`/datasets?sourceId=${privateData.source}`)).body.items
            .length,
          0,
        );
        for (const filter of [
          `datasetId=${privateData.dataset}`,
          `indicatorId=${privateData.indicator}`,
          `regionId=${privateData.region}`,
          "region=XX",
          "unit=percent",
        ])
          assert.equal((await get("/series?" + filter)).body.items.length, 0);
        assert.deepEqual(
          (
            await get(
              `/series/${privateData.series}/observations?${bounds}`,
              404,
            )
          ).body,
          unknown,
        );
        for (const table of [
          "auth_session",
          "app_user",
          "auth_one_time_token",
          "formula",
          "dashboard",
          "auth_mail_outbox",
          "import_job",
          "import_payload",
          "observation_lineage",
          "_wirtschaft_migrations",
        ])
          await assert.rejects(database.pool.query(`SELECT * FROM ${table}`), {
            code: "42501",
          });
        const connection = await database.pool.connect();
        try {
          await connection.query(
            "SELECT set_config('wirtschaft.user_id',$1,false)",
            [randomUUID()],
          );
          await connection.query("SET default_transaction_read_only=off");
          assert.equal(
            (
              await connection.query("SELECT * FROM observation WHERE id=$1", [
                privateData.observation,
              ])
            ).rowCount,
            0,
          );
          assert.equal(
            (
              await connection.query(
                "SELECT * FROM public_observation_provenance WHERE observation_id=$1",
                [privateData.observation],
              )
            ).rowCount,
            0,
          );
          await assert.rejects(
            connection.query("UPDATE dataset SET is_public=true"),
            { code: "42501" },
          );
          assert.equal(
            (
              await connection.query(
                "SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
              )
            ).rows[0].rolsuper,
            false,
          );
        } finally {
          connection.release();
        }
        assert.equal(
          (
            await context.client.query(
              "SELECT rolbypassrls FROM pg_roles WHERE rolname=$1",
              [role],
            )
          ).rows[0].rolbypassrls,
          false,
        );
      });
    },
    { seed: false },
  );
});

test("HTTP observation contract preserves null/suppressed/retracted/zero, decimal precision and safe source timestamps", async () => {
  await withDatabase(
    async (context) => {
      await imported(context, {
        publish: true,
        transform: (data) => {
          data.value[0] = 0;
          delete data.value[1];
          data.value[2] = null;
          data.status = { 2: "C" };
          return data;
        },
      });
      const series = (
        await context.client.query(
          "SELECT id FROM series ORDER BY external_series_code",
        )
      ).rows;
      await withApi(context, async ({ get }) => {
        const result = (
          await get(`/series/${series[0].id}/observations?${bounds}`)
        ).body;
        assert.deepEqual(
          result.observations.map((o) => o.value),
          ["0.0000000000", null, null],
        );
        assert.deepEqual(
          result.observations.map((o) => o.status),
          ["final", "missing", "suppressed"],
        );
        for (const o of result.observations) {
          assert.equal(o.publishedAt, null);
          assert.ok(o.importedAt.endsWith("Z"));
          assert.equal(o.sourceUpdatedAt, "2025-01-15T10:00:00.000000Z");
          assert.ok(o.retrievedAt);
          assert.match(o.payloadSha256, /^[0-9a-f]{64}$/);
          assert.match(o.attribution, /Eurostat/);
          assert.equal(o.sourceUrl.includes("geo=DE"), true);
          assert.equal(o.rawBody, undefined);
          assert.equal(o.jobId, undefined);
        }
        await context.client.query(
          "INSERT INTO observation (series_id,period_start,period_end,revision_no,value,source_vintage,data_status,status_reason) VALUES ($1,'2024-01-01','2024-02-01',2,99999999999999999999.1234567890,'precision-fixture','final',NULL)",
          [series[0].id],
        );
        assert.equal(
          (await get(`/series/${series[0].id}/observations?${bounds}`)).body
            .observations[0].value,
          "99999999999999999999.1234567890",
        );
        await context.client.query(
          "INSERT INTO observation (series_id,period_start,period_end,revision_no,value,source_vintage,data_status,status_reason) VALUES ($1,'2024-01-01','2024-02-01',3,NULL,'retraction-fixture','retracted','Source withdrawal fixture')",
          [series[0].id],
        );
        const retracted = (
          await get(`/series/${series[0].id}/observations?${bounds}`)
        ).body.observations[0];
        assert.equal(retracted.value, null);
        assert.equal(retracted.status, "retracted");
        assert.equal(retracted.statusReason, "Source withdrawal fixture");
        assert.equal(retracted.revisionNo, 3);
      });
    },
    { seed: false },
  );
});

test("pagination pins cutoff/watermark across new historical revisions; exact/asOf/vintage selection is reproducible", async () => {
  await withDatabase(
    async (context) => {
      await imported(context, { publish: true });
      const id = (
        await context.client.query(
          "SELECT id FROM series WHERE external_series_code='M.I25.TOTAL.DE'",
        )
      ).rows[0].id;
      await withApi(context, async ({ get }) => {
        const first = (
          await get(`/series/${id}/observations?${bounds}&limit=1`)
        ).body;
        assert.ok(first.nextCursor);
        assert.equal(first.observations[0].revisionNo, 1);
        await imported(context, {
          transform: (data) => {
            data.value[0] = 99;
            data.value[1] = 999;
            data.updated = "2025-02-15T11:00:00+0100";
            return data;
          },
        });
        const later = (
          await get(
            `/series/${id}/observations?${bounds}&limit=2&cursor=${first.nextCursor}`,
          )
        ).body;
        assert.equal(later.snapshotAt, first.snapshotAt);
        assert.deepEqual(
          later.observations.map((o) => o.value),
          ["101.0000000000", "102.0000000000"],
        );
        const latest = (await get(`/series/${id}/observations?${bounds}`)).body;
        assert.equal(latest.observations[1].value, "999.0000000000");
        const historical = (
          await get(
            `/series/${id}/observations?${bounds}&asOf=${encodeURIComponent(first.snapshotAt)}`,
          )
        ).body;
        assert.deepEqual(
          historical.observations.map((o) => o.revisionNo),
          [1, 1, 1],
        );
        assert.deepEqual(
          (
            await get(`/series/${id}/observations?${bounds}&revisionNo=1`)
          ).body.observations.map((o) => o.revisionNo),
          [1, 1, 1],
        );
        const vintage = first.observations[0].sourceVintage;
        assert.equal(
          (
            await get(
              `/series/${id}/observations?${bounds}&sourceVintage=${encodeURIComponent(vintage)}`,
            )
          ).body.observations.length,
          1,
        );
        assert.equal(
          (
            await get(
              `/series/${id}/observations?${bounds}&asOf=2000-01-01T00:00:00Z`,
            )
          ).body.observations.length,
          0,
        );
        await get(
          `/series/${id}/observations?from=2024-02-01&to=2024-04-01&cursor=${first.nextCursor}`,
          400,
        );
        const catalog = (await get("/series?limit=1")).body;
        const next = (await get("/series?limit=1&cursor=" + catalog.nextCursor))
          .body;
        assert.notEqual(catalog.items[0].id, next.items[0].id);
        assert.equal(next.nextCursor, null);
        await get("/regions?cursor=" + catalog.nextCursor, 400);
        await context.client.query("UPDATE dataset SET is_public=false");
        await get(
          `/series/${id}/observations?${bounds}&cursor=${first.nextCursor}`,
          404,
        );
      });
    },
    { seed: false },
  );
});

test("invalid UUID/date/filter/cursor/limit requests fail predictably and bound SQL work", async () => {
  await withDatabase(
    async (context) => {
      await imported(context, { publish: true });
      const id = (await context.client.query("SELECT id FROM series LIMIT 1"))
        .rows[0].id;
      await withApi(context, async ({ get }) => {
        for (const query of [
          "limit=0",
          "limit=201",
          "limit=-1",
          "limit=1.5",
          "limit=2&limit=3",
          "frequency=M",
          "frequency=hourly",
          "indicatorId=bad",
          "unknown=private",
          "region=DE&regionId=" + randomUUID(),
          "from=2024-01-01",
          "from=2024-02-31&to=2024-04-01",
          "from=2024-04-01&to=2024-01-01",
          "cursor=garbage",
          "cursor=e30",
        ])
          await get("/series?" + query, 400);
        await get("/series/not-a-uuid/observations?" + bounds, 400);
        for (const query of [
          "",
          "from=2024-01-01",
          bounds + "&limit=10001",
          bounds + "&revisionNo=0",
          bounds + "&asOf=2025-02-31T00:00:00Z",
          bounds + "&asOf=2099-01-01T00:00:00Z",
          bounds + "&asOf=2024-01-01",
          bounds + "&revisionNo=1&sourceVintage=v1",
          "from=1800-01-01&to=2024-04-01",
        ])
          await get(`/series/${id}/observations?${query}`, 400);
        assert.equal(
          (
            await get(
              `/series/${id}/observations?${bounds}&sourceVintage=${encodeURIComponent("x' OR true --")}`,
            )
          ).body.observations.length,
          0,
        );
        assert.equal(
          (await get("/series?frequency=annual&unit=percent")).body.items
            .length,
          0,
        );
        const page = (
          await get(
            "/series?region=DE&frequency=monthly&unit=index&seasonalAdjustment=unadjusted",
          )
        ).body;
        assert.equal(page.items.length, 1);
      });
    },
    { seed: false },
  );
});

test("API refuses bootstrap/superuser/extra-grant credentials and bounded HTTP quotas return documented 429", async () => {
  await withDatabase(
    async (context) => {
      const unsafe = new DatabaseService(context.url, context.schema);
      try {
        await assert.rejects(
          unsafe.assertPublicRole(),
          /Unsafe public API database role/,
        );
      } finally {
        await unsafe.onModuleDestroy();
      }
      await withApi(
        context,
        async ({ get, role, database, url }) => {
          await provisionPublicApi(
            context.url,
            role,
            "another-public-fixture-password",
          );
          await database.ready(); // Existing login/password is deliberately retained.
          await get("/series");
          await get("/series");
          await get("/series");
          const quota = await get("/series", 429);
          assert.ok(Number(quota.response.headers.get("retry-after")) >= 1);
          await context.client.query(
            `GRANT SELECT (id) ON auth_session TO "${role}"`,
          );
          await assert.rejects(
            database.assertPublicRole(),
            /Unsafe public API database role/,
          );
          await context.client.query(
            `REVOKE SELECT (id) ON auth_session FROM "${role}"`,
          );
          await context.client.query(
            "ALTER TABLE dataset DISABLE ROW LEVEL SECURITY",
          );
          await assert.rejects(
            database.assertPublicRole(),
            /Unsafe public API database role/,
          );
          await context.client.query(
            "ALTER TABLE dataset ENABLE ROW LEVEL SECURITY",
          );
          await context.client.query(`ALTER ROLE "${role}" BYPASSRLS`);
          await assert.rejects(
            database.assertPublicRole(),
            /Unsafe public API database role/,
          );
          await context.client.query(`ALTER ROLE "${role}" NOBYPASSRLS`);
          await context.client.query(
            `GRANT SELECT ON import_payload TO "${role}"`,
          );
          await assert.rejects(
            database.assertPublicRole(),
            /Unsafe public API database role/,
          );
          const newUnsafe = new DatabaseService(url, context.schema);
          const app = await createApp(newUnsafe);
          try {
            await assert.rejects(app.init(), /Unsafe public API database role/);
          } finally {
            await app.close();
          }
        },
        { globalRequestsPerMinute: 3 },
      );
    },
    { seed: false },
  );
});

test("published high-volume HTTP reads use observation indexes, and parallel readers share no blocked pool connections", async () => {
  await withDatabase(
    async (context) => {
      await imported(context, { publish: true });
      const catalog = (
        await context.client.query(
          "SELECT indicator_id,region_id,dataset_id FROM series LIMIT 1",
        )
      ).rows[0];
      const id = (
        await context.client.query(
          "INSERT INTO series (indicator_id,region_id,dataset_id,external_series_code,frequency,unit,methodology_variant) VALUES ($1,$2,$3,'synthetic-daily','D','index','Synthetic daily test only') RETURNING id",
          [catalog.indicator_id, catalog.region_id, catalog.dataset_id],
        )
      ).rows[0].id;
      await context.client.query(
        `INSERT INTO observation (series_id,period_start,period_end,value,source_vintage)
      SELECT $1,DATE '1990-01-01'+n,DATE '1990-01-02'+n,n,'synthetic-'||n FROM generate_series(0,9999) n`,
        [id],
      );
      await context.client.query("ANALYZE observation");
      await withApi(context, async ({ get, database }) => {
        const result = (
          await get(
            `/series/${id}/observations?from=1990-01-01&to=2018-01-01&limit=10000`,
          )
        ).body;
        assert.equal(result.observations.length, 10000);
        assert.equal(result.nextCursor, null);
        const plans = await database.pool.query(
          "EXPLAIN (FORMAT JSON) " + OBSERVATIONS_SQL,
          [
            id,
            "1991-01-01",
            "1991-01-10",
            new Date().toISOString(),
            "999999999",
            null,
            11,
            null,
            null,
          ],
        );
        assert.match(
          JSON.stringify(plans.rows),
          /observation_series_period_idx/,
        );
        const parallel = await Promise.all(
          Array.from({ length: 4 }, () =>
            get(`/series/${id}/observations?from=1991-01-01&to=1991-01-10`),
          ),
        );
        assert.ok(parallel.every((x) => x.body.observations.length === 9));
      });
    },
    { seed: false },
  );
});
