import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { withDatabase } from "./helpers.mjs";
import { comparisonFixtures } from "../fixtures/comparison.mjs";
import { provisionPublicApi } from "../provision-api.mjs";
const require = createRequire(import.meta.url);
const { createApp, createDocument } = require("../../apps/api/dist/app.js");
const { DatabaseService } = require("../../apps/api/dist/database.service.js");
const bounds = { from: "2024-01-01", to: "2024-06-01" };
async function withComparison(run, globalRequestsPerMinute = 1200) {
  await withDatabase(
    async (context) => {
      const rows = await comparisonFixtures(context.client);
      const role = "compare_" + randomUUID().replaceAll("-", "");
      context.roles.push(role);
      await provisionPublicApi(
        context.url,
        role,
        "public-api-fixture-not-a-secret",
      );
      const url = new URL(context.url);
      url.username = role;
      url.password = "public-api-fixture-not-a-secret";
      const database = new DatabaseService(url.toString(), context.schema);
      const app = await createApp(database, { globalRequestsPerMinute });
      await app.listen(0, "127.0.0.1");
      const base = await app.getUrl();
      const doc = createDocument(app);
      const ajv = new Ajv({ strict: false });
      addFormats(ajv);
      const schema =
        doc.paths["/api/v1/analysis/compare"].post.responses[200].content[
          "application/json"
        ].schema;
      const validate = ajv.compile({ ...schema, components: doc.components });
      const problem = ajv.compile({
        $ref: "#/components/schemas/ProblemResponse",
        components: doc.components,
      });
      const body = { ...bounds, series: rows.map((r) => ({ seriesId: r.id })) };
      const post = async (input = body, status = 200, headers = {}) => {
        const response = await fetch(base + "/api/v1/analysis/compare", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(input),
        });
        const result = await response.json();
        assert.equal(response.status, status, JSON.stringify(result));
        const validator = status === 200 ? validate : problem;
        assert.ok(validator(result), JSON.stringify(validator.errors));
        assert.equal(response.headers.get("cache-control"), "no-store");
        return { response, result };
      };
      try {
        await run({ ...context, database, app, base, rows, body, post });
      } finally {
        await app.close();
      }
    },
    { seed: false },
  );
}

test("anonymous comparison preserves input order, exact source/revision lineage, gaps and computed baseline", async () => {
  await withComparison(async ({ body, post, rows }) => {
    const { result } = await post({
      ...body,
      series: [...body.series].reverse(),
    });
    assert.deepEqual(
      result.series.map((s) => s.metadata.id),
      rows.map((r) => r.id).reverse(),
    );
    assert.equal(result.periods.length, 5);
    assert.equal(result.periods[0].values[0].value, "110.0000000000");
    assert.equal(result.periods[1].values[0].value, null);
    assert.equal(result.periods[1].values[0].observation.status, "suppressed");
    assert.match(
      result.periods[0].values[0].observation.payloadSha256,
      /^[a-f0-9]{64}$/,
    );
    assert.ok(result.warnings.some((w) => w.includes("not annual inflation")));
    const indexed = (
      await post({ ...body, mode: "index", basePeriod: "2024-01-01" })
    ).result;
    assert.deepEqual(
      indexed.periods[0].values.map((v) => v.value),
      ["100.0000000000", "100.0000000000"],
    );
    assert.equal(indexed.series[1].baseline.value, "110.0000000000");
    assert.equal(indexed.periods[1].values[1].value, null);
    assert.equal(indexed.periods[2].values[1].value, "101.8181818182");
    await post({ ...body, mode: "index", basePeriod: "2024-02-01" }, 422);
    const absent = (await post({ ...body, from: "2023-12-01" })).result;
    assert.equal(absent.periods[0].values[0].observation, null);
    assert.equal(absent.periods[0].values[0].value, null);
  });
});

test("comparison refuses private/withdrawn/absent IDs equally, forged privileges and incompatible semantics", async () => {
  await withComparison(async ({ client, rows, body, post }) => {
    for (const [column, value, code] of [
      ["unit", "percent", "incompatible_unit"],
      ["base_year", 2015, "incompatible_base"],
      ["methodology_variant", "CPI national", "incompatible_definition"],
      ["time_zone", "Europe/Madrid", "incompatible_calendar"],
      ["frequency", "Q", "incompatible_calendar"],
      ["seasonal_adjustment", "seasonally_adjusted", "incompatible_unit"],
    ]) {
      const dataset = (
        await client.query(
          "INSERT INTO dataset (data_source_id,external_code,title,is_public) SELECT data_source_id,$1,'Synthetic incompatible fixture',true FROM dataset LIMIT 1 RETURNING id",
          ["clone-" + column],
        )
      ).rows[0].id;
      const clone = (
        await client.query(
          "INSERT INTO series (indicator_id,region_id,dataset_id,frequency,unit,base_year,seasonal_adjustment,methodology_variant,time_zone) SELECT indicator_id,region_id,$2,frequency,unit,base_year,seasonal_adjustment,methodology_variant,time_zone FROM series WHERE id=$1 RETURNING id",
          [rows[1].id, dataset],
        )
      ).rows[0].id;
      await client.query(`UPDATE series SET ${column}=$2 WHERE id=$1`, [
        clone,
        value,
      ]);
      assert.equal(
        (
          await post(
            { ...body, series: [body.series[0], { seriesId: clone }] },
            422,
          )
        ).result.code,
        code,
      );
    }
    const unknown = await post(
      { ...body, series: [{ seriesId: randomUUID() }, body.series[1]] },
      404,
    );
    await client.query("UPDATE dataset SET is_public=false");
    const hidden = await post(body, 404, {
      "X-User-Role": "admin",
      Authorization: "Bearer forged",
      Cookie: "session=forged",
      "X-Forwarded-For": "127.0.0.1",
    });
    assert.deepEqual(hidden.result, unknown.result);
  });
});

test("comparison rejects malformed JSON, unsupported encoding/media, hostile selections and excess computation", async () => {
  await withComparison(async ({ base, body, post, client, rows }) => {
    for (const change of [
      { series: [] },
      { series: [body.series[0], body.series[0]] },
      { series: Array(9).fill(body.series[0]) },
      { series: [{ seriesId: "invalid" }, body.series[1]] },
      { from: "2024-02-30" },
      { from: "2024-07-01" },
      { to: "2040-01-01" },
      { extra: "forbidden" },
      { mode: "sql" },
      { mode: "index" },
      { basePeriod: "2024-01-01" },
      { asOf: "2100-01-01T00:00:00Z" },
      {
        series: [
          { ...body.series[0], revisionNo: 1, sourceVintage: "x" },
          body.series[1],
        ],
      },
      {
        asOf: "2025-01-01T00:00:00Z",
        series: [{ ...body.series[0], revisionNo: 1 }, body.series[1]],
      },
    ])
      await post({ ...body, ...change }, 400);
    for (const [payload, contentType, expected] of [
      ["{", "application/json", 400],
      ['{"from":"' + "x".repeat(17000) + '"}', "application/json", 413],
      [JSON.stringify(body), "text/plain", 415],
    ]) {
      const r = await fetch(base + "/api/v1/analysis/compare", {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: payload,
      });
      assert.equal(r.status, expected);
      assert.match(r.headers.get("content-type"), /application\/problem\+json/);
      assert.equal(
        Object.keys(await r.json())
          .sort()
          .join(),
        "status,title,type",
      );
    }
    const daily = (
      await client.query(
        "INSERT INTO series (indicator_id,region_id,dataset_id,frequency,unit,base_year,methodology_variant,time_zone) SELECT indicator_id,region_id,dataset_id,'D',unit,base_year,methodology_variant,time_zone FROM series WHERE id=ANY($1::uuid[]) RETURNING id",
        [rows.map((r) => r.id)],
      )
    ).rows;
    await post(
      {
        ...body,
        series: daily.map((s) => ({ seriesId: s.id })),
        from: "2020-01-01",
        to: "2026-01-01",
      },
      400,
    );
    const encoded = await fetch(base + "/api/v1/analysis/compare", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
      },
      body: "not-gzip",
    });
    assert.equal(encoded.status, 415);
  });
});

test("comparison shares catalog capacity even with spoofed headers and leaves probes accessible", async () => {
  await withComparison(async ({ post, body, base }) => {
    await post();
    assert.equal((await fetch(base + "/api/v1/series")).status, 200);
    const result = await post(body, 429, { "X-Forwarded-For": "203.0.113.99" });
    assert.ok(Number(result.response.headers.get("retry-after")) >= 1);
    assert.equal((await fetch(base + "/api/v1/health")).status, 200);
  }, 2);
});

test("comparison reads one immutable snapshot across concurrent revisions, and asOf/exact vintage keep original measurements", async () => {
  await withComparison(async ({ body, post, rows, client, database }) => {
    const initial = (await post()).result;
    const first = initial.periods[0].values[0].observation;
    // Inject a real writer between series SELECTs; the repeatable-read snapshot must hide it everywhere.
    const transaction = database.prisma.$transaction.bind(database.prisma);
    let inserted = false;
    database.prisma.$transaction = (callback, options) =>
      transaction(async (tx) => {
        const query = tx.$queryRawUnsafe.bind(tx);
        const injectedQuery = async (sql, ...values) => {
          const result = await query(sql, ...values);
          if (!inserted && sql.includes("SELECT DISTINCT ON")) {
            inserted = true;
            for (const row of rows)
              await client.query(
                "INSERT INTO observation (series_id,period_start,period_end,revision_no,value,source_vintage) VALUES ($1,'2024-01-01','2024-02-01',2,999,'concurrent-revision')",
                [row.id],
              );
          }
          return result;
        };
        return callback(
          new Proxy(tx, {
            get: (target, property) =>
              property === "$queryRawUnsafe"
                ? injectedQuery
                : Reflect.get(target, property),
          }),
        );
      }, options);
    const during = (await post()).result;
    assert.deepEqual(
      during.periods[0].values.map((v) => v.value),
      ["100.0000000000", "110.0000000000"],
    );
    database.prisma.$transaction = transaction;
    assert.deepEqual(
      (await post()).result.periods[0].values.map((v) => v.value),
      ["999.0000000000", "999.0000000000"],
    );
    // Docker's DB clock and host Node clock can drift briefly under concurrent image builds.
    // Keep the API's future-asOf rejection intact; wait until this captured timestamp is past on the runtime clock.
    const skew = Date.parse(initial.snapshotAt) - Date.now();
    assert.ok(
      skew <= 2000,
      "isolated DB/runtime clocks must be within two seconds",
    );
    if (skew > 0)
      await new Promise((resolve) => setTimeout(resolve, skew + 10));
    assert.equal(
      (await post({ ...body, asOf: initial.snapshotAt })).result.periods[0]
        .values[0].observation.id,
      first.id,
    );
    assert.equal(
      (
        await post({
          ...body,
          series: body.series.map((s) => ({ ...s, revisionNo: 1 })),
        })
      ).result.periods[0].values[0].observation.id,
      first.id,
    );
    assert.equal(
      (
        await post({
          ...body,
          series: [
            { ...body.series[0], sourceVintage: first.sourceVintage },
            body.series[1],
          ],
        })
      ).result.periods[0].values[0].observation.id,
      first.id,
    );
    // Fresh public check must see a withdrawal during the transaction too.
    database.prisma.$transaction = async (...args) => {
      const result = await transaction(...args);
      await client.query("UPDATE dataset SET is_public=false");
      return result;
    };
    await post(body, 404);
  });
});
