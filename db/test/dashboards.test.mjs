import { provisionManifest } from "../provision-manifest.mjs";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { provisionFormula } from "../provision-formula.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import pg from "pg";
import { request as httpRequest } from "node:http";
import { withDatabase, users, runtimeRole, asUser } from "./helpers.mjs";
import { comparisonFixtures } from "../fixtures/comparison.mjs";
import { provisionAuth } from "../provision-auth.mjs";
import { provisionPublicApi } from "../provision-api.mjs";
import {
  provisionDashboard,
  DASHBOARD_FUNCTIONS,
} from "../provision-dashboard.mjs";
import { rollback, migrate } from "../migrate.mjs";
const require = createRequire(import.meta.url);
const { createApp, createDocument } = require("../../apps/api/dist/app.js");
const { DatabaseService } = require("../../apps/api/dist/database.service.js");
const {
  StatisticsService,
} = require("../../apps/api/dist/statistics/service.js");
const { AuthDatabase } = require("../../apps/api/dist/auth/database.js");
const { AuthService } = require("../../apps/api/dist/auth/service.js");
const { authConfig } = require("../../apps/api/dist/auth/config.js");
const {
  DashboardDatabase,
  DASHBOARD_SIGNATURES,
} = require("../../apps/api/dist/dashboards/database.js");
const { digest, opaqueToken } = require("../../apps/api/dist/auth/crypto.js");
async function harness(run, limits = {}) {
  return withDatabase(
    async (ctx) => {
      const rows = await comparisonFixtures(ctx.client),
        account = await users(ctx.client);
      await ctx.client.query("UPDATE app_user SET email_verified_at=now()");
      async function actor(userId) {
        const session = opaqueToken(),
          csrf = opaqueToken();
        await ctx.client.query(
          "INSERT INTO auth_session(user_id,token_hash,csrf_hash,expires_at,absolute_expires_at) VALUES($1,$2,$3,now()+interval '1 hour',now()+interval '7 days')",
          [userId, digest(session), digest(csrf)],
        );
        return { session, csrf };
      }
      const alice = await actor(account.first),
        bob = await actor(account.second);
      const urls = [];
      for (const provision of [
        provisionPublicApi,
        provisionAuth,
        provisionDashboard,
        provisionFormula,
      ]) {
        const role = "dash_test_" + randomUUID().replaceAll("-", "");
        ctx.roles.push(role);
        await provision(ctx.url, role, "dashboard-fixture-not-a-secret");
        const url = new URL(ctx.url);
        url.username = role;
        url.password = "dashboard-fixture-not-a-secret";
        urls.push(url.toString());
      }
      const publicDb = new DatabaseService(urls[0], ctx.schema),
        authDb = new AuthDatabase(urls[1], ctx.schema),
        db = new DashboardDatabase(urls[2], ctx.schema);
      const {
        FormulaDatabase,
      } = require("../../apps/api/dist/formulas/database.js");
      const formulaDb = new FormulaDatabase(urls[3], ctx.schema);
      const auth = new AuthService(
        authDb,
        authConfig({
          AUTH_MODE: "local",
          AUTH_PUBLIC_ORIGIN: "http://127.0.0.1",
          AUTH_MAIL_MODE: "disabled",
        }),
      );
      const app = await createApp(publicDb, {
        authService: auth,
        dashboardDatabase: db,
        formulaDatabase: formulaDb,
        ...limits,
      });
      try {
        await app.listen(0, "127.0.0.1");
        const base = await app.getUrl();
        auth.config.publicOrigin = base;
        const request = async (
          path,
          method = "GET",
          body,
          version,
          who = alice,
          extra = {},
        ) => {
          const response = await new Promise((resolve, reject) => {
            const call = httpRequest(
              base + "/api/v1" + path,
              {
                method,
                headers: {
                  Host: new URL(base).host,
                  Origin: base,
                  ...(who
                    ? {
                        Cookie: "wirtschaft_session=" + who.session,
                        "X-CSRF-Token": who.csrf,
                      }
                    : {}),
                  ...(body
                    ? {
                        "Content-Type": "application/json",
                        "Content-Length": String(
                          Buffer.byteLength(JSON.stringify(body)),
                        ),
                      }
                    : {}),
                  ...(version ? { "If-Match": `"${version}"` } : {}),
                  ...extra,
                },
              },
              (res) => {
                const chunks = [];
                res.on("data", (chunk) => {
                  chunks.push(Buffer.from(chunk));
                });
                res.on("end", () =>
                  resolve({
                    status: res.statusCode,
                    headers: new globalThis.Headers(res.headers),
                    body: /json/.test(String(res.headers["content-type"]))
                      ? JSON.parse(Buffer.concat(chunks).toString())
                      : Buffer.concat(chunks),
                  }),
                );
              },
            );
            call.on("error", reject);
            if (body) call.write(JSON.stringify(body));
            call.end();
          });
          return response;
        };
        const create = async (title = "First dashboard", who = alice) => {
          const r = await request("/dashboards", "POST", { title }, null, who);
          assert.equal(r.status, 200, JSON.stringify(r.body));
          return r.body;
        };
        const params = {
          series: rows.map((r) => ({ seriesId: r.id })),
          from: "2023-12-01",
          to: "2024-06-01",
          mode: "level",
        };
        const tile = (request = params) => ({
          id: randomUUID(),
          title: "Exact chart",
          chartType: "line",
          layout: { x: 0, y: 0, w: 12, h: 4 },
          request,
        });
        const save = async (d, charts, who = alice, title = d.title) =>
          request(
            "/dashboards/" + d.id,
            "PUT",
            { title, description: "Synthetic fixture", charts },
            d.version,
            who,
          );
        await run({
          ...ctx,
          rows,
          account,
          alice,
          bob,
          actor,
          db,
          formulaDb,
          authDb,
          publicDb,
          request,
          create,
          save,
          tile,
          params,
          app,
          stats: app.get(StatisticsService),
        });
      } finally {
        await app.close();
      }
    },
    { seed: false },
  );
}
function input(t) {
  return {
    id: t.id,
    title: t.title,
    chartType: t.chartType,
    layout: t.layout,
    request: t.request,
    manifestId: t.manifestId,
  };
}
function contract(h, name, body) {
  const document = createDocument(h.app),
    ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  const validate = ajv.compile({
    ...document.components.schemas[name],
    components: document.components,
  });
  assert.equal(validate(body), true, JSON.stringify(validate.errors));
}
test("reviewed units are bound to source semantics: value corrections replay, changed definitions require operator re-review", () =>
  harness(async (h) => {
    const metadata = {
      kind: "index",
      role: "ordinary",
      currency: null,
      scale: "1",
      priceBasis: "none",
      periodBasis: "index",
      citation: "Synthetic reviewed definition",
    };
    await h.client.query(
      "INSERT INTO series_semantics(series_id,metadata) VALUES($1,$2)",
      [h.rows[0].id, metadata],
    );
    const fingerprint = (
      await h.client.query(
        "SELECT source_fingerprint FROM series_semantics WHERE series_id=$1",
        [h.rows[0].id],
      )
    ).rows[0].source_fingerprint;
    assert.match(fingerprint, /^[0-9a-f]{64}$/);
    const f = (await h.request("/formulas", "POST", formulaWrite(h.rows[0].id)))
      .body;
    const req = {
        kind: "formula",
        formulaVersionId: f.versions[0].id,
        from: "2024-01-01",
        to: "2024-04-01",
      },
      d = await h.create();
    assert.equal((await h.save(d, [h.tile(req)])).status, 200);
    const original = (await h.request("/dashboards/" + d.id)).body.charts[0]
      .result;
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',234,2,'correction')",
      [h.rows[0].id],
    );
    assert.deepEqual(
      (await h.request("/dashboards/" + d.id)).body.charts[0].result,
      original,
    );
    await assert.rejects(
      h.client.query("UPDATE series SET unit='percent' WHERE id=$1", [
        h.rows[0].id,
      ]),
      (e) => e.code === "23514",
    );
    await h.client.query(
      "UPDATE indicator SET definition=definition||' (reviewed correction)' WHERE id=(SELECT indicator_id FROM series WHERE id=$1)",
      [h.rows[0].id],
    );
    assert.equal(
      (await h.request("/formulas/preview", "POST", req)).status,
      404,
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts[0].state,
      "unavailable",
    );
    await h.client.query(
      "UPDATE series_semantics SET metadata=$2 WHERE series_id=$1",
      [
        h.rows[0].id,
        { ...metadata, citation: "Synthetic explicit operator re-review" },
      ],
    );
    const preview = await h.request("/formulas/preview", "POST", req);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.unit, "index");
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts[0].state,
      "unavailable",
    );
  }));
const formulaWrite = (seriesId, name = "Synthetic private formula") => ({
  name,
  spec: {
    formatVersion: 1,
    ast: { op: "input", name: "x" },
    bindings: { x: { seriesId } },
  },
});
test("formula security: actual LOGIN cannot read private tables/helpers, forge owner GUC or bypass mutation CSRF; drift fails closed", () =>
  harness(async (h) => {
    const made = await h.request(
      "/formulas",
      "POST",
      formulaWrite(h.rows[0].id),
    );
    assert.equal(made.status, 200);
    for (const sql of [
      "SELECT * FROM formula",
      "SELECT * FROM app_user",
      "SELECT * FROM formula_dependency",
      "SELECT formula_versions(NULL,NULL)",
      "SELECT formula_manifest_valid('{}',NULL,false)",
      "SELECT formula_manifest_save(NULL,NULL,'{}')",
    ])
      await assert.rejects(
        h.formulaDb.pool.query(sql),
        (e) => e.code === "42501",
      );
    const forged = await h.formulaDb
      .transaction(async (c) => {
        await c.query("SELECT set_config('wirtschaft.user_id',$1,true)", [
          h.account.first,
        ]);
        return h.formulaDb.call(c, [
          digest(h.bob.session),
          null,
          "get",
          made.body.id,
          null,
          {},
        ]);
      })
      .then(
        () => null,
        (e) => e,
      );
    assert.equal(forged.status, 404);
    const noCsrf = await h.formulaDb.transaction((c) =>
      h.formulaDb.call(c, [
        digest(h.alice.session),
        null,
        "delete",
        made.body.id,
        made.body.version,
        {},
      ]),
    );
    assert.deepEqual(noCsrf, { error: "unauthorized" });
    for (const extra of [
      { "X-CSRF-Token": "" },
      { Origin: "https://example.invalid" },
    ])
      assert.equal(
        (
          await h.request(
            "/formulas",
            "POST",
            formulaWrite(h.rows[0].id),
            null,
            h.alice,
            extra,
          )
        ).status,
        403,
      );
    assert.equal(
      (
        await h.request("/formulas", "GET", null, null, null, {
          "X-User-Id": h.account.first,
          "X-Admin": "true",
          Authorization: "Bearer forged",
        })
      ).status,
      401,
    );
    const role = (await h.formulaDb.pool.query("SELECT current_user AS name"))
      .rows[0].name;
    await h.client.query(`GRANT SELECT ON formula TO "${role}"`);
    await assert.rejects(h.formulaDb.assertRole(), /Unsafe formula role/);
    assert.equal((await h.request("/formulas")).status, 503);
    await h.client.query(`REVOKE SELECT ON formula FROM "${role}"`);
    await h.formulaDb.assertRole();
  }));
test("formula versions serialize concurrent If-Match writes and enforce retained version capacity without partial changes", () =>
  harness(async (h) => {
    const body = formulaWrite(h.rows[0].id),
      f = (await h.request("/formulas", "POST", body)).body;
    const race = await Promise.all(
      ["A", "B"].map((name) =>
        h.request("/formulas/" + f.id, "PUT", { ...body, name }, f.version),
      ),
    );
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
    let doc = race.find((r) => r.status === 200).body;
    assert.equal(doc.versions.length, 2);
    for (let i = 2; i < 20; i++) {
      const r = await h.request(
        "/formulas/" + f.id,
        "PUT",
        { ...body, name: "Version " + (i + 1) },
        doc.version,
      );
      assert.equal(r.status, 200, JSON.stringify(r.body));
      doc = r.body;
    }
    const full = await h.request("/formulas/" + f.id, "PUT", body, doc.version);
    assert.equal(full.status, 409);
    assert.equal(full.body.code, "storage_limit");
    const again = (await h.request("/formulas/" + f.id)).body;
    assert.equal(again.versions.length, 20);
    assert.equal(again.version, doc.version);
    await rollback(h.url, "0014_account_controls.sql");
    await rollback(h.url, "0013_auth_mail_outbox.sql");
    await rollback(h.url, "0012_catalog_constraint_form.sql");
    await rollback(h.url, "0011_reviewed_catalog.sql");
    await rollback(h.url, "0010_official_families.sql");
    await rollback(h.url, "0009_cross_analysis.sql");
    await assert.rejects(
      rollback(h.url, "0008_formula_capabilities.sql"),
      /Formula evidence/,
    );
  }));
test("formula active quota is freed by deletion while historical evidence is retained", () =>
  harness(async (h) => {
    const body = formulaWrite(h.rows[0].id);
    await h.client.query("UPDATE dataset SET is_public=false");
    assert.equal((await h.request("/formulas", "POST", body)).status, 404);
    assert.equal((await h.request("/formulas")).body.usage.formulas, 0);
    await h.client.query("UPDATE dataset SET is_public=true");
    const first = (await h.request("/formulas", "POST", body)).body;
    assert.equal(
      (await h.request("/formulas/" + first.id, "DELETE", {}, first.version))
        .status,
      200,
    );
    for (let i = 1; i <= 20; i++)
      assert.equal(
        (
          await h.request("/formulas", "POST", {
            ...body,
            name: "Formula " + i,
          })
        ).status,
        200,
      );
    const denied = await h.request("/formulas", "POST", body);
    assert.equal(denied.status, 409);
    assert.equal(denied.body.code, "storage_limit");
    const list = (await h.request("/formulas")).body;
    assert.equal(list.items.length, 20);
    assert.equal(list.usage.archivedFormulas, 1);
    assert.equal(list.usage.formulas, 20);
  }));
test("derived dependencies pin versions, reject cycles/foreign input, require transitive sharing and withhold withdrawn source revisions", () =>
  harness(async (h) => {
    const a = (
      await h.request(
        "/formulas",
        "POST",
        formulaWrite(h.rows[0].id, "Private denominator"),
      )
    ).body;
    const bBody = {
      name: "Private derived",
      spec: {
        formatVersion: 1,
        ast: {
          op: "multiply",
          left: { op: "input", name: "x" },
          right: { op: "decimal", value: "2" },
        },
        bindings: { x: { formulaVersionId: a.versions[0].id } },
      },
    };
    assert.equal(
      (await h.request("/formulas", "POST", bBody, null, h.bob)).status,
      404,
    );
    const b = (await h.request("/formulas", "POST", bBody)).body;
    const cyclic = {
      ...bBody,
      spec: {
        ...bBody.spec,
        bindings: { x: { formulaVersionId: b.versions[0].id } },
      },
    };
    assert.equal(
      (await h.request("/formulas/" + a.id, "PUT", cyclic, a.version)).status,
      404,
    );
    assert.equal(
      (await h.request("/formulas/" + a.id)).body.version,
      a.version,
    );
    const d = await h.create(),
      saved = await h.save(d, [
        h.tile({
          kind: "formula",
          formulaVersionId: b.versions[0].id,
          from: "2024-01-01",
          to: "2024-04-01",
        }),
      ]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const loaded = (await h.request("/dashboards/" + d.id)).body;
    await h.request(
      `/formulas/${b.id}/result-sharing`,
      "POST",
      { resultSharing: true },
      b.version,
    );
    assert.equal(
      (
        await h.request(
          `/dashboards/${d.id}/shares`,
          "POST",
          { revisionNo: loaded.revisionNo, days: 1 },
          loaded.version,
        )
      ).status,
      404,
    );
    const opted = await h.request(
      `/formulas/${a.id}/result-sharing`,
      "POST",
      { resultSharing: true },
      a.version,
    );
    assert.equal(opted.status, 200);
    const share = await h.request(
      `/dashboards/${d.id}/shares`,
      "POST",
      { revisionNo: loaded.revisionNo, days: 1 },
      loaded.version,
    );
    assert.equal(share.status, 200, JSON.stringify(share.body));
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage,data_status,status_reason) VALUES($1,'2024-01-01','2024-02-01',NULL,2,'withdrawn','retracted','Synthetic source withdrawal')",
      [h.rows[0].id],
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts[0].state,
      "unavailable",
    );
    assert.equal(
      (
        await h.request(
          "/shares/resolve",
          "POST",
          { token: share.body.token },
          null,
          null,
        )
      ).body.charts[0].state,
      "unavailable",
    );
    assert.equal(
      (
        await h.request(`/dashboards/${d.id}/exports`, "POST", {
          revisionNo: loaded.revisionNo,
          chartId: loaded.charts[0].id,
          format: "csv",
          offset: 0,
          limit: 24,
        })
      ).status,
      404,
    );
  }));
test("formula capabilities: private immutable versions, IDOR, pinned correction replay and explicit redacted result sharing", () =>
  harness(async (h) => {
    await h.formulaDb.assertRole();
    const write = (multiplier) => ({
      name: "Private definition",
      spec: {
        formatVersion: 1,
        ast: {
          op: "multiply",
          left: { op: "input", name: "x" },
          right: { op: "decimal", value: multiplier },
        },
        bindings: { x: { seriesId: h.rows[0].id } },
      },
    });
    assert.equal(
      (await h.request("/formulas", "POST", write("2"), null, null)).status,
      401,
    );
    const created = await h.request("/formulas", "POST", write("2"));
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const f = created.body;
    contract(h, "FormulaDocument", f);
    assert.equal(f.versions.length, 1);
    assert.equal(
      (await h.request("/formulas/" + f.id, "GET", null, null, h.bob)).status,
      404,
    );
    const req = {
      kind: "formula",
      formulaVersionId: f.versions[0].id,
      from: "2024-01-01",
      to: "2024-04-01",
    };
    assert.equal(
      (await h.request("/formulas/preview", "POST", req, null, h.bob)).status,
      404,
    );
    const preview = await h.request("/formulas/preview", "POST", req);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.kind, "derived");
    contract(h, "FormulaResult", preview.body);
    const d = await h.create("Formula dashboard");
    const saved = await h.save(d, [h.tile(req)]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    let loaded = (await h.request("/dashboards/" + d.id)).body;
    const original = JSON.stringify(loaded.charts[0].result);
    // The old #18 LOGIN retains only comparison-v1 save/load, never formula definitions.
    const manifestRole =
      "manifest_boundary_" + randomUUID().replaceAll("-", "");
    h.roles.push(manifestRole);
    await provisionManifest(h.url, manifestRole, "fixture-only-not-a-secret");
    const manifestUrl = new URL(h.url);
    manifestUrl.username = manifestRole;
    manifestUrl.password = "fixture-only-not-a-secret";
    const {
        ManifestDatabase,
      } = require("../../apps/api/dist/manifests/database.js"),
      manifestDb = new ManifestDatabase(manifestUrl.toString(), h.schema);
    try {
      await manifestDb.assertRole();
      const payload = (
        await h.client.query(
          "SELECT canonical_payload FROM observation_manifest WHERE id=$1",
          [loaded.charts[0].manifestId],
        )
      ).rows[0].canonical_payload;
      const boundary = await manifestDb.transaction(async (c) => [
        await manifestDb.call(c, "manifest_load(text,uuid,boolean)", [
          digest(h.alice.session),
          loaded.charts[0].manifestId,
          true,
        ]),
        await manifestDb.call(c, "manifest_save(text,text,text)", [
          digest(h.alice.session),
          digest(h.alice.csrf),
          payload,
        ]),
      ]);
      assert.deepEqual(boundary, [null, null]);
    } finally {
      await manifestDb.onModuleDestroy();
    }

    const exportBody = {
      revisionNo: loaded.revisionNo,
      chartId: loaded.charts[0].id,
      format: "csv",
      offset: 0,
      limit: 24,
    };
    const csv = await h.request(
      `/dashboards/${d.id}/exports`,
      "POST",
      exportBody,
    );
    assert.equal(csv.status, 200, JSON.stringify(csv.body));
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.ok(
      csv.body.toString().includes(loaded.charts[0].result.periods[0].value),
    );
    assert.ok(csv.body.toString().includes('"parameters"'));
    const xlsx = await h.request(`/dashboards/${d.id}/exports`, "POST", {
      ...exportBody,
      format: "xlsx",
    });
    assert.equal(xlsx.status, 200);
    assert.equal(xlsx.body.readUInt32LE(0), 0x04034b50);
    assert.equal(
      (
        await h.request(
          `/dashboards/${d.id}/exports`,
          "POST",
          exportBody,
          null,
          h.bob,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await h.request(
          `/dashboards/${d.id}/exports`,
          "POST",
          exportBody,
          null,
          null,
        )
      ).status,
      401,
    );

    assert.equal(loaded.charts[0].state, "available");
    for (const table of [
      "formula_version",
      "formula_input",
      "formula_manifest_version",
    ]) {
      await assert.rejects(
        h.client.query(`UPDATE ${table} SET owner_user_id=owner_user_id`),
        (e) => e.code === "23514",
      );
      await assert.rejects(
        h.client.query(`TRUNCATE ${table} CASCADE`),
        (e) => e.code === "23514",
      );
    }
    const changed = await h.request(
      "/formulas/" + f.id,
      "PUT",
      write("3"),
      f.version,
    );
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.versions.length, 2);
    assert.equal(
      (await h.request("/formulas/" + f.id, "PUT", write("4"), f.version))
        .status,
      409,
    );
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',333,2,'formula-correction')",
      [h.rows[0].id],
    );
    loaded = (await h.request("/dashboards/" + d.id)).body;
    assert.equal(JSON.stringify(loaded.charts[0].result), original);
    assert.equal(
      (
        await h.request(
          `/dashboards/${d.id}/shares`,
          "POST",
          { revisionNo: loaded.revisionNo, days: 1 },
          loaded.version,
        )
      ).status,
      404,
    );
    const opted = await h.request(
      `/formulas/${f.id}/result-sharing`,
      "POST",
      { resultSharing: true },
      changed.body.version,
    );
    assert.equal(opted.status, 200, JSON.stringify(opted.body));
    const shared = await h.request(
      `/dashboards/${d.id}/shares`,
      "POST",
      { revisionNo: loaded.revisionNo, days: 1 },
      loaded.version,
    );
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    const read = await h.request(
      "/shares/resolve",
      "POST",
      { token: shared.body.token },
      null,
      null,
    );
    assert.equal(read.status, 200);
    assert.equal(read.body.charts[0].state, "available");
    contract(h, "SharedDashboardDto", read.body);
    const serialized = JSON.stringify(read.body);
    for (const privateValue of [
      f.id,
      f.versions[0].id,
      "Private definition",
      "formulaVersionId",
      '"bindings":',
      '"ast":',
    ])
      assert.ok(!serialized.includes(privateValue), privateValue);
    await h.request(
      `/formulas/${f.id}/result-sharing`,
      "POST",
      { resultSharing: false },
      opted.body.version,
    );
    assert.equal(
      (
        await h.request(
          "/shares/resolve",
          "POST",
          { token: shared.body.token },
          null,
          null,
        )
      ).body.charts[0].state,
      "unavailable",
    );
    // Source withdrawal hides private evidence too; no replacement latest calculation.
    await h.client.query("UPDATE dataset SET is_public=false");
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts[0].state,
      "unavailable",
    );
  }));
test("owner dashboard CRUD, exact multi-chart revisions, duplicate/layout saves and immutable composite provenance", () =>
  harness(async (h) => {
    assert.deepEqual(DASHBOARD_SIGNATURES, DASHBOARD_FUNCTIONS);
    assert.equal(Object.keys(createDocument(h.app).paths).length, 38);
    const d = await h.create(),
      second = await h.create("Second");
    let s = await h.save(d, [h.tile(), { ...h.tile(), chartType: "table" }]);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    let loaded = (await h.request("/dashboards/" + d.id)).body;
    assert.equal(loaded.charts.length, 2);
    assert.ok(loaded.charts.every((t) => t.state === "available" && t.result));
    assert.equal(loaded.charts[0].manifestId, loaded.charts[1].manifestId);
    const original = JSON.stringify(loaded.charts[0].result);
    assert.equal((await h.request("/dashboards")).body.usage.manifests, 1);
    const nochange = await h.save(loaded, loaded.charts.map(input));
    assert.equal(nochange.body.version, loaded.version);
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',222,2,'correction')",
      [h.rows[0].id],
    );
    s = await h.save(
      loaded,
      loaded.charts.map((t, i) => ({
        ...input(t),
        title: i ? "Other" : "Renamed",
        layout: { x: 0, y: i * 4, w: 12, h: 4 },
      })),
    );
    assert.equal(s.status, 200);
    loaded = (await h.request("/dashboards/" + d.id)).body;
    assert.equal(JSON.stringify(loaded.charts[0].result), original);
    assert.equal((await h.request("/dashboards")).body.usage.manifests, 1);
    const rev = (await h.request("/dashboards/" + d.id + "/revisions/2")).body;
    assert.equal(rev.charts[0].title, "Exact chart");
    assert.equal(JSON.stringify(rev.charts[0].result), original);
    const changed = {
      ...input(loaded.charts[0]),
      request: { ...h.params, mode: "index", basePeriod: "2024-01-01" },
    };
    delete changed.manifestId;
    s = await h.save(loaded, [changed, input(loaded.charts[1])]);
    assert.equal(s.status, 200);
    assert.equal((await h.request("/dashboards")).body.usage.manifests, 2);
    for (const sql of [
      "UPDATE dashboard_revision SET snapshot='{}'",
      "DELETE FROM dashboard_revision",
      "TRUNCATE dashboard_revision CASCADE",
      "DELETE FROM dashboard_revision_manifest",
    ])
      await assert.rejects(h.client.query(sql), (e) => e.code === "23514");
    await assert.rejects(
      h.client.query(
        "UPDATE dashboard_chart SET manifest_id=(SELECT id FROM observation_manifest LIMIT 1),owner_user_id=$1",
        [h.account.second],
      ),
      (e) => e.code === "23503",
    );
    await rollback(h.url, "0014_account_controls.sql");
    await rollback(h.url, "0013_auth_mail_outbox.sql");
    await rollback(h.url, "0012_catalog_constraint_form.sql");
    await rollback(h.url, "0011_reviewed_catalog.sql");
    await rollback(h.url, "0010_official_families.sql");
    await rollback(h.url, "0009_cross_analysis.sql");
    await rollback(h.url, "0008_formula_capabilities.sql");
    await assert.rejects(
      rollback(h.url, "0007_dashboard_capabilities.sql"),
      /Dashboard ownership or evidence exists/,
    );
    await migrate(h.url);
    await provisionAuth(
      h.url,
      new URL(h.authDb.pool.options.connectionString).username,
      "dashboard-fixture-not-a-secret",
    );
    await provisionFormula(
      h.url,
      new URL(h.formulaDb.pool.options.connectionString).username,
      "dashboard-fixture-not-a-secret",
    );
    // Current API requires the current auth capability contract after the rollback refusal check.
    assert.equal(
      (
        await h.request(
          "/dashboards/" + second.id,
          "DELETE",
          {},
          second.version,
        )
      ).status,
      200,
    );
    assert.equal((await h.request("/dashboards/" + second.id)).status, 404);
  }));
test("HTTP ownership, nested revision/share/manifest IDOR, CSRF/Host/Origin and strict input bounds fail closed", () =>
  harness(async (h) => {
    let d = await h.create();
    d = (await h.save(d, [h.tile()])).body;
    for (const suffix of ["", "/revisions", "/revisions/2", "/shares"])
      assert.equal(
        (
          await h.request(
            "/dashboards/" + d.id + suffix,
            "GET",
            undefined,
            undefined,
            h.bob,
          )
        ).status,
        404,
      );
    assert.equal(
      (
        await h.request("/dashboards", "GET", undefined, undefined, null, {
          "X-User-Id": h.account.first,
          "X-Admin": "true",
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await h.request("/dashboards", "POST", {
          title: "bad",
          ownerUserId: h.account.first,
        })
      ).status,
      400,
    );
    for (const headers of [
      { Origin: "https://evil.invalid" },
      { Host: "evil.invalid" },
      { "Sec-Fetch-Site": "cross-site" },
      { "X-CSRF-Token": h.bob.csrf },
    ])
      assert.equal(
        (
          await h.request(
            "/dashboards",
            "POST",
            { title: "bad" },
            null,
            h.alice,
            headers,
          )
        ).status,
        403,
      );
    const loaded = (await h.request("/dashboards/" + d.id)).body;
    assert.equal(
      (await h.save({ ...loaded, version: 1 }, loaded.charts.map(input)))
        .status,
      409,
    );
    assert.equal(
      (
        await h.save(
          loaded,
          Array.from({ length: 9 }, () => h.tile()),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await h.save(loaded, [
          { ...h.tile(), layout: { x: 11, y: 0, w: 12, h: 4 } },
        ])
      ).status,
      400,
    );
    assert.equal(
      (
        await h.save(loaded, [
          { ...h.tile(), request: { ...h.params, formula: "alert(1)" } },
        ])
      ).status,
      400,
    );
    const bd = await h.create("Bob", h.bob),
      b = (await h.save(bd, [h.tile()], h.bob)).body;
    assert.equal(
      (await h.save(loaded, [{ ...h.tile(), id: b.charts[0].id }])).status,
      404,
    );
    assert.equal(
      (
        await h.save(loaded, [
          { ...input(loaded.charts[0]), manifestId: b.charts[0].manifestId },
        ])
      ).status,
      404,
    );
    assert.equal(
      (
        await h.request(
          "/dashboards/" + d.id + "/shares/" + randomUUID(),
          "DELETE",
          {},
          d.version,
        )
      ).status,
      404,
    );
  }));
test("reviewed share/public revisions, digest-only secret, redaction, expiry/revocation/delete/disabled account", () =>
  harness(async (h) => {
    let d = await h.create();
    d = (await h.save(d, [h.tile()])).body;
    assert.equal(
      (
        await h.request(
          "/public/dashboards/" + d.id,
          "GET",
          undefined,
          null,
          null,
        )
      ).status,
      404,
    );
    const share = await h.request(
      "/dashboards/" + d.id + "/shares",
      "POST",
      { revisionNo: 2, days: 7 },
      d.version,
    );
    assert.equal(share.status, 200, "Share creation status");
    d.version = share.body.version;
    const stored = (
      await h.client.query("SELECT token_hash FROM dashboard_share_link")
    ).rows[0];
    assert.equal(stored.token_hash, digest(share.body.token));
    assert.notEqual(stored.token_hash, share.body.token);
    const resolve = () =>
      h.request(
        "/shares/resolve",
        "POST",
        { token: share.body.token },
        null,
        null,
      );
    const publicResult = await resolve();
    assert.equal(publicResult.status, 200);
    assert.equal(publicResult.headers.get("cache-control"), "no-store");
    assert.equal(publicResult.body.revisionNo, 2);
    for (const privateValue of [
      h.account.first,
      h.alice.session,
      share.body.token,
      d.charts[0].id,
      d.charts[0].manifestId,
    ])
      assert.ok(!JSON.stringify(publicResult.body).includes(privateValue));
    assert.ok(!JSON.stringify(publicResult.body).includes("manifestId"));
    assert.ok(!JSON.stringify(publicResult.body).includes("owner"));
    d = (await h.save(d, d.charts.map(input), h.alice, "New draft")).body;
    assert.equal((await resolve()).body.title, "First dashboard");
    let pub = await h.request(
      "/dashboards/" + d.id + "/publication",
      "POST",
      { visibility: "public", revisionNo: 2 },
      d.version,
    );
    assert.equal(pub.status, 200);
    d.version = pub.body.version;
    const broad = await runtimeRole(h);
    assert.equal(
      (await asUser(h.client, broad, null, "SELECT * FROM dashboard")).rowCount,
      0,
    );
    assert.equal(
      (await asUser(h.client, broad, null, "SELECT * FROM dashboard_chart"))
        .rowCount,
      0,
    );
    assert.equal(
      (
        await h.request(
          "/public/dashboards/" + d.id,
          "GET",
          undefined,
          null,
          null,
        )
      ).body.title,
      "First dashboard",
    );
    await h.client.query(
      "UPDATE app_user SET account_status='disabled' WHERE id=$1",
      [h.account.first],
    );
    assert.equal((await resolve()).status, 404);
    assert.equal((await h.request("/dashboards/" + d.id)).status, 401);
    await h.client.query(
      "UPDATE app_user SET account_status='active' WHERE id=$1",
      [h.account.first],
    );
    await h.client.query(
      "UPDATE dashboard_share_link SET expires_at=clock_timestamp()-interval '1 second',created_at=clock_timestamp()-interval '2 seconds'",
    );
    assert.equal((await resolve()).status, 404);
    const again = await h.request(
      "/dashboards/" + d.id + "/shares",
      "POST",
      { revisionNo: 2, days: 1 },
      d.version,
    );
    d.version = again.body.version;
    assert.equal(
      (
        await h.request(
          "/dashboards/" + d.id + "/shares/" + again.body.id,
          "DELETE",
          {},
          d.version,
          h.bob,
        )
      ).status,
      404,
    );
    let revoked = await h.request(
      "/dashboards/" + d.id + "/shares/" + again.body.id,
      "DELETE",
      {},
      d.version,
    );
    assert.equal(revoked.status, 200);
    d.version = revoked.body.version;
    assert.equal(
      (
        await h.request(
          "/shares/resolve",
          "POST",
          { token: again.body.token },
          null,
          null,
        )
      ).status,
      404,
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id, "DELETE", {}, d.version)).status,
      200,
    );
    assert.equal(
      (
        await h.request(
          "/public/dashboards/" + d.id,
          "GET",
          undefined,
          null,
          null,
        )
      ).status,
      404,
    );
    assert.ok(
      Number(
        (await h.client.query("SELECT count(*) FROM observation_manifest"))
          .rows[0].count,
      ) > 0,
    );
  }));
test("corrections stay pinned; withdrawal/license/retraction withhold original values for owner and shared reads", () =>
  harness(async (h) => {
    let d = await h.create();
    d = (await h.save(d, [h.tile()])).body;
    const s = await h.request(
      "/dashboards/" + d.id + "/shares",
      "POST",
      { revisionNo: 2, days: 7 },
      d.version,
    );
    const resolve = () =>
      h.request("/shares/resolve", "POST", { token: s.body.token }, null, null);
    const before = (await resolve()).body.charts[0].result;
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',888,2,'later')",
      [h.rows[0].id],
    );
    assert.deepEqual((await resolve()).body.charts[0].result, before);
    const dataset =
      h.rows[0].dataset_id ??
      (
        await h.client.query("SELECT dataset_id FROM series WHERE id=$1", [
          h.rows[0].id,
        ])
      ).rows[0].dataset_id;
    async function withheld() {
      for (const r of [
        await resolve(),
        await h.request("/dashboards/" + d.id),
      ]) {
        assert.equal(r.status, 200);
        assert.equal(r.body.charts[0].state, "unavailable");
        assert.equal(r.body.charts[0].result, undefined);
        assert.equal(r.body.charts[0].payload, undefined);
      }
    }
    await h.client.query("UPDATE dataset SET is_public=false WHERE id=$1", [
      dataset,
    ]);
    await withheld();
    await h.client.query("UPDATE dataset SET is_public=true WHERE id=$1", [
      dataset,
    ]);
    await h.client.query("UPDATE data_source SET license_name='changed'");
    await withheld();
    await h.client.query("UPDATE data_source SET license_name=$1", [
      before.series[0].metadata.dataset.source.license,
    ]);
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage,data_status,status_reason) VALUES($1,'2024-01-01','2024-02-01',NULL,3,'withdrawn','retracted','fixture withdrawal')",
      [h.rows[0].id],
    );
    await withheld();
  }));
test("real restricted dashboard login denies direct/private access and rejects privilege/RLS drift", () =>
  harness(async (h) => {
    await h.db.assertRole();
    await h.publicDb.ready();
    await h.authDb.assertRole();
    for (const sql of [
      "SELECT * FROM dashboard",
      "SELECT * FROM observation_manifest",
      "SELECT email FROM app_user",
      "SELECT * FROM auth_session",
      "SELECT * FROM import_payload",
      "SELECT manifest_load(NULL,NULL,true)",
      "SELECT auth_session_lookup(NULL)",
    ])
      await assert.rejects(h.db.pool.query(sql), (e) => e.code === "42501");
    const role = new URL(h.db.pool.options.connectionString).username;
    await h.client.query(`GRANT SELECT ON dashboard TO ${role}`);
    await assert.rejects(h.db.assertRole());
    await h.client.query(`REVOKE SELECT ON dashboard FROM ${role}`);
    await h.db.assertRole();
    await h.client.query(
      `GRANT EXECUTE ON FUNCTION manifest_owner(text,text) TO ${role}`,
    );
    await assert.rejects(h.db.assertRole());
    await h.client.query(
      `REVOKE EXECUTE ON FUNCTION manifest_owner(text,text) FROM ${role}`,
    );
    await h.db.assertRole();
    await h.client.query(`GRANT wirtschaft_ingest TO ${role}`);
    await assert.rejects(h.db.assertRole());
    await h.client.query(`REVOKE wirtschaft_ingest FROM ${role}`);
    await h.db.assertRole();
    await h.client.query(
      "ALTER TABLE dashboard_revision_manifest NO FORCE ROW LEVEL SECURITY",
    );
    await assert.rejects(h.db.assertRole());
    await h.client.query(
      "ALTER TABLE dashboard_revision_manifest FORCE ROW LEVEL SECURITY",
    );
    await h.db.assertRole();
    await h.client.query("SET ROLE wirtschaft_dashboard_executor");
    try {
      await assert.rejects(
        h.client.query("SELECT email,password_hash FROM app_user"),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        h.client.query("UPDATE dataset SET id=id"),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        h.client.query("DELETE FROM observation_manifest"),
        (e) => e.code === "42501",
      );
    } finally {
      await h.client.query("RESET ROLE");
    }
  }));
test("A/B save and share/revoke conflicts serialize, rollback evidence on quota and expired sessions mid-save", () =>
  harness(async (h) => {
    let d = await h.create();
    const race = await Promise.all([
      h.save(d, [h.tile()]),
      h.save(d, [h.tile({ ...h.params, from: "2024-01-01" })]),
    ]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await h.request("/dashboards")).body.usage.manifests, 1);
    d = (await h.request("/dashboards/" + d.id)).body;
    const shares = await Promise.all([
      h.request(
        "/dashboards/" + d.id + "/shares",
        "POST",
        { revisionNo: 2, days: 1 },
        d.version,
      ),
      h.request(
        "/dashboards/" + d.id + "/shares",
        "POST",
        { revisionNo: 2, days: 1 },
        d.version,
      ),
    ]);
    assert.deepEqual(shares.map((r) => r.status).sort(), [200, 409]);
    d = (await h.request("/dashboards/" + d.id)).body;
    const granted = shares.find((s) => s.status === 200).body;
    const race2 = await Promise.all([
      h.save(d, d.charts.map(input), h.alice, "Edited"),
      h.request(
        "/dashboards/" + d.id + "/shares/" + granted.id,
        "DELETE",
        {},
        d.version,
      ),
    ]);
    assert.deepEqual(race2.map((r) => r.status).sort(), [200, 409]);
    d = (await h.request("/dashboards/" + d.id)).body;
    const original = h.stats.comparisonInputs.bind(h.stats);
    h.stats.comparisonInputs = async (...args) => {
      const v = await original(...args);
      await h.client.query(
        "UPDATE auth_session SET revoked_at=clock_timestamp() WHERE token_hash=$1",
        [digest(h.alice.session)],
      );
      return v;
    };
    const changed = {
      ...input(d.charts[0]),
      request: { ...h.params, to: "2024-05-01" },
    };
    delete changed.manifestId;
    assert.equal((await h.save(d, [changed])).status, 401);
    assert.equal(
      Number(
        (await h.client.query("SELECT count(*) FROM observation_manifest"))
          .rows[0].count,
      ),
      1,
    );
  }));
test("bounded manifest/revision/share/dashboard quotas are atomic and retain evidence after removal", () =>
  harness(async (h) => {
    let d = await h.create();
    const first = h.tile();
    d = (await h.save(d, [first])).body;
    // Each explicit changed window captures new evidence; layout changes never do.
    for (let i = 0; i < 19; i++) {
      const changed = {
        ...input(d.charts[0]),
        request: {
          ...h.params,
          from: `${i < 12 ? 2022 : 2023}-${String((i % 12) + 1).padStart(2, "0")}-01`,
        },
      };
      delete changed.manifestId;
      const s = await h.save(d, [changed]);
      assert.equal(s.status, 200, JSON.stringify(s.body));
      d = s.body;
    }
    assert.equal((await h.request("/dashboards")).body.usage.manifests, 20);
    const changed = {
      ...input(d.charts[0]),
      request: { ...h.params, from: "2021-01-01" },
    };
    delete changed.manifestId;
    const fail = await h.save(d, [changed]);
    assert.equal(fail.status, 409);
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.version,
      d.version,
    );
    assert.equal(
      Number(
        (await h.client.query("SELECT count(*) FROM observation_manifest"))
          .rows[0].count,
      ),
      20,
    );
    for (let i = 0; i < 5; i++) {
      const sh = await h.request(
        "/dashboards/" + d.id + "/shares",
        "POST",
        { revisionNo: d.revisionNo, days: 1 },
        d.version,
      );
      assert.equal(sh.status, 200);
      d.version = sh.body.version;
    }
    assert.equal(
      (
        await h.request(
          "/dashboards/" + d.id + "/shares",
          "POST",
          { revisionNo: d.revisionNo, days: 1 },
          d.version,
        )
      ).status,
      409,
    );
    for (let i = 0; i < 9; i++) await h.create("Other " + i);
    assert.equal(
      (await h.request("/dashboards", "POST", { title: "Over quota" })).status,
      409,
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id, "DELETE", {}, d.version)).status,
      200,
    );
    assert.equal((await h.request("/dashboards")).body.usage.dashboards, 9);
    assert.equal(
      (await h.request("/dashboards")).body.usage.archivedDashboards,
      1,
    );
    await h.create("Replacement after deletion");
    assert.equal((await h.request("/dashboards")).body.usage.dashboards, 10);
    assert.equal((await h.request("/dashboards")).body.usage.manifests, 20);
  }));
test("revision quota rolls back changed-manifest capture; retained snapshots cannot be pruned to bypass it", () =>
  harness(async (h) => {
    let d = await h.create();
    d = (await h.save(d, [h.tile()])).body;
    for (let i = 0; i < 48; i++) {
      const s = await h.save(d, d.charts.map(input), h.alice, "Revision " + i);
      assert.equal(s.status, 200);
      d = s.body;
    }
    assert.equal(d.revisionNo, 50);
    const changed = {
      ...input(d.charts[0]),
      request: { ...h.params, to: "2024-05-01" },
    };
    delete changed.manifestId;
    assert.equal((await h.save(d, [changed])).status, 409);
    assert.equal((await h.request("/dashboards")).body.usage.manifests, 1);
    assert.equal(
      (await h.request("/dashboards/" + d.id + "/revisions")).body.items.length,
      50,
    );
  }));
test("shares hold publication/license and revocation locks throughout pinned computation; busy withdrawals fail closed", () =>
  harness(async (h) => {
    let d = await h.create();
    d = (await h.save(d, [h.tile()])).body;
    const sh = await h.request(
      "/dashboards/" + d.id + "/shares",
      "POST",
      { revisionNo: 2, days: 1 },
      d.version,
    );
    d.version = sh.body.version;
    const ds = (
      await h.client.query("SELECT dataset_id FROM series WHERE id=$1", [
        h.rows[0].id,
      ])
    ).rows[0].dataset_id;
    const writer = new pg.Client({ connectionString: h.url });
    await writer.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("UPDATE dataset SET is_public=false WHERE id=$1", [
        ds,
      ]);
      const read = await h.request(
        "/shares/resolve",
        "POST",
        { token: sh.body.token },
        null,
        null,
      );
      assert.equal(read.status, 200);
      assert.equal(read.body.charts[0].state, "unavailable");
      assert.equal(read.body.charts[0].result, undefined);
      await writer.query("ROLLBACK");
      await writer.query("BEGIN");
      await writer.query(
        "UPDATE data_source SET license_name='pending license'",
      );
      const license = await h.request(
        "/shares/resolve",
        "POST",
        { token: sh.body.token },
        null,
        null,
      );
      assert.equal(license.body.charts[0].state, "unavailable");
      await writer.query("ROLLBACK");
      await h.db.transaction(async (c) => {
        const grant = await h.db.call(
          c,
          "dashboard_resolve(text,uuid,integer,boolean)",
          [digest(sh.body.token), null, null, true],
        );
        assert.equal(grant.charts[0].state, "available");
        await writer.query("BEGIN");
        await writer.query("SET LOCAL lock_timeout='100ms'");
        await assert.rejects(
          writer.query(
            "UPDATE dashboard_share_link SET revoked_at=clock_timestamp() WHERE id=$1",
            [sh.body.id],
          ),
          (e) => e.code === "55P03",
        );
        await writer.query("ROLLBACK");
        await writer.query("BEGIN");
        await writer.query("SET LOCAL lock_timeout='100ms'");
        await assert.rejects(
          writer.query("UPDATE dataset SET is_public=false WHERE id=$1", [ds]),
          (e) => e.code === "55P03",
        );
        await writer.query("ROLLBACK");
      });
      await h.request(
        "/dashboards/" + d.id + "/shares/" + sh.body.id,
        "DELETE",
        {},
        d.version,
      );
      assert.equal(
        (
          await h.request(
            "/shares/resolve",
            "POST",
            { token: sh.body.token },
            null,
            null,
          )
        ).status,
        404,
      );
    } finally {
      await writer.query("ROLLBACK");
      await writer.end();
    }
  }));
test("private/share budgets are independent of public/auth quotas and ignore forwarded identities", () =>
  harness(
    async (h) => {
      assert.equal((await h.request("/dashboards")).status, 200);
      assert.equal((await h.request("/dashboards")).status, 200);
      const r = await h.request(
        "/dashboards",
        "GET",
        undefined,
        null,
        h.alice,
        { "X-Forwarded-For": "192.0.2.99", "X-User-Id": randomUUID() },
      );
      assert.equal(r.status, 429);
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.ok(r.headers.get("retry-after"));
      assert.equal((await h.request("/series")).status, 200);
      assert.equal((await h.request("/users/me")).status, 200);
      assert.equal(
        (
          await h.request("/dashboards", "POST", {
            title: "Separate write budget",
          })
        ).status,
        200,
      );
      for (let i = 0; i < 2; i++)
        assert.equal(
          (
            await h.request(
              "/shares/resolve",
              "POST",
              { token: opaqueToken() },
              null,
              null,
            )
          ).status,
          404,
        );
      assert.equal(
        (
          await h.request(
            "/shares/resolve",
            "POST",
            { token: opaqueToken() },
            null,
            null,
          )
        ).status,
        429,
      );
    },
    { dashboardRequestsPerMinute: 2 },
  ));
test("authorization is rechecked after pinned calculation: revoked owner session and disabled/expired share grant release no results", () =>
  harness(async (h) => {
    let d = await h.create();
    d = (await h.save(d, [h.tile()])).body;
    const sh = await h.request(
      "/dashboards/" + d.id + "/shares",
      "POST",
      { revisionNo: 2, days: 1 },
      d.version,
    );
    const call = h.db.call.bind(h.db);
    let mode = "session";
    h.db.call = async (c, signature, values) => {
      const result = await call(c, signature, values);
      if (
        result &&
        mode === "session" &&
        values[2] === "get" &&
        values[5]?.payload !== false
      ) {
        mode = "";
        await h.client.query(
          "UPDATE auth_session SET revoked_at=clock_timestamp() WHERE token_hash=$1",
          [digest(h.alice.session)],
        );
      } else if (
        result &&
        mode === "disabled" &&
        signature.startsWith("dashboard_resolve") &&
        values[3] === true
      ) {
        mode = "";
        await h.client.query(
          "UPDATE app_user SET account_status='disabled' WHERE id=$1",
          [h.account.first],
        );
      } else if (
        result &&
        mode === "expiry" &&
        signature.startsWith("dashboard_resolve") &&
        values[3] === true
      ) {
        mode = "";
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
      return result;
    };
    let r = await h.request("/dashboards/" + d.id);
    assert.equal(r.status, 401);
    assert.equal(r.body.charts, undefined);
    mode = "disabled";
    r = await h.request(
      "/shares/resolve",
      "POST",
      { token: sh.body.token },
      null,
      null,
    );
    assert.equal(r.status, 404);
    assert.equal(r.body.charts, undefined);
    await h.client.query(
      "UPDATE app_user SET account_status='active' WHERE id=$1",
      [h.account.first],
    );
    await h.client.query(
      "UPDATE dashboard_share_link SET expires_at=clock_timestamp()+interval '1 second' WHERE id=$1",
      [sh.body.id],
    );
    mode = "expiry";
    r = await h.request(
      "/shares/resolve",
      "POST",
      { token: sh.body.token },
      null,
      null,
    );
    assert.equal(r.status, 404);
    assert.equal(r.body.charts, undefined);
  }));

// Issue #17: reuse the actual independent LOGIN/HTTP/owner harness above.
const { crossAnalysisFixtures } =
  await import("../fixtures/cross-analysis.mjs");
async function crossFixture(h) {
  const rows = await crossAnalysisFixtures(h.client),
    ids = Object.fromEntries(rows.map((r) => [r.key, r.id]));
  const req = (a = "births", b = "crime", patch = {}) => ({
    kind: "analysis",
    inputs: [a, b].map((key) => ({
      seriesId: ids[key],
      axis: "left",
      aggregation: "none",
    })),
    from: "2021-01-01",
    to: "2025-01-01",
    mode: "scatter",
    alignment: { policy: "exact", frequency: "monthly" },
    normalization: { method: "none" },
    lag: 0,
    x: 0,
    y: 1,
    correlate: true,
    ...patch,
  });
  return { ids, req };
}
test("cross-analysis: real restricted HTTP supports independent measures, explicit modes, missingness, reviewed annual stock/flow and safe frequency refusals", () =>
  harness(async (h) => {
    const { req, ids } = await crossFixture(h);
    const doc = createDocument(h.app),
      ajv = new Ajv({ strict: false });
    addFormats(ajv);
    const validate = ajv.compile({
      $ref: "#/components/schemas/AnalysisResult",
      components: doc.components,
    });
    const post = async (body, status = 200, who = null) => {
      const r = await h.request("/analysis/explore", "POST", body, null, who);
      assert.equal(r.status, status, JSON.stringify(r.body));
      if (status === 200)
        assert.ok(validate(r.body), JSON.stringify(validate.errors));
      return r.body;
    };
    const r = await post(req());
    assert.equal(r.association.n, 47);
    assert.equal(r.association.missingPairs, 1);
    assert.equal(r.series[0].kind, "measurement");
    assert.equal(r.sources[1].observations.length, 48);
    assert.equal(
      (await post(req("births", "crime", { mode: "overlay" }), 422)).code,
      "incompatible_axis",
    );
    const dual = req("births", "crime", { mode: "dual-axis" });
    dual.inputs[1].axis = "right";
    await post(dual);
    await post(
      req("births", "crime", {
        mode: "overlay",
        normalization: { method: "index", basePeriod: "2021-01-01" },
      }),
    );
    const annual = req("births", "annual", {
      alignment: { policy: "aggregate", frequency: "annual" },
    });
    annual.inputs[0].aggregation = "sum";
    const annualResult = await post(annual);
    assert.equal(annualResult.periods.length, 4);
    assert.equal(annualResult.periods[0].values[0].value, "1332.0000000000");
    const stock = req("stock", "annual", {
      alignment: { policy: "aggregate", frequency: "annual" },
    });
    stock.inputs[0].aggregation = "end";
    assert.equal(
      (await post(stock)).periods[0].values[0].value,
      "122.0000000000",
    );
    const rate = req("unemployment", "annual", {
      alignment: { policy: "aggregate", frequency: "annual" },
    });
    rate.inputs[0].aggregation = "sum";
    assert.equal((await post(rate, 422)).code, "weights_required");
    await post(req("annual", "births"), 422);
    await post(req("quarterly", "annual"), 422);
    const quarter = req("quarterly", "annual", {
      alignment: { policy: "aggregate", frequency: "annual" },
    });
    quarter.inputs[0].aggregation = "sum";
    await post(quarter);
    await h.client.query(
      "UPDATE dataset SET is_public=false WHERE id=(SELECT dataset_id FROM series WHERE id=$1)",
      [ids.crime],
    );
    await post(req(), 404);
    assert.equal(
      (
        await h.publicDb.pool.query(
          "SELECT * FROM public_series_semantics WHERE series_id=$1",
          [ids.births],
        )
      ).rows.length,
      0,
    );
    await assert.rejects(
      h.publicDb.pool.query("SELECT * FROM series_semantics"),
      (e) => e.code === "42501",
    );
  }));
test("cross-analysis: pinned dashboard revisions and exports survive corrections, reject foreign IDs and withhold retractions, changed licenses and revoked shares", () =>
  harness(async (h) => {
    const { req, ids } = await crossFixture(h),
      d = await h.create("Synthetic cross-domain dashboard");
    const body = req("births", "crime", { lag: 1 });
    const t = h.tile(body);
    let save = await h.save(d, [t]);
    assert.equal(save.status, 200, JSON.stringify(save.body));
    let saved = (await h.request("/dashboards/" + d.id)).body;
    const original = saved.charts[0].result;
    assert.equal(original.profile.id, "cross-analysis-v1");
    assert.equal(original.pairs[0].yPeriod, "2021-02-01");
    const m = (
      await h.client.query(
        "SELECT canonical_payload FROM observation_manifest WHERE id=$1",
        [saved.charts[0].manifestId],
      )
    ).rows[0];
    assert.equal(JSON.parse(m.canonical_payload).formatVersion, 3);
    await rollback(h.url, "0014_account_controls.sql");
    await rollback(h.url, "0013_auth_mail_outbox.sql");
    await rollback(h.url, "0012_catalog_constraint_form.sql");
    await rollback(h.url, "0011_reviewed_catalog.sql");
    await rollback(h.url, "0010_official_families.sql");
    await assert.rejects(
      rollback(h.url, "0009_cross_analysis.sql"),
      /Cross-analysis evidence exists/,
    );
    await migrate(h.url);
    await provisionAuth(
      h.url,
      new URL(h.authDb.pool.options.connectionString).username,
      "dashboard-fixture-not-a-secret",
    );
    // Restore current account capabilities before continuing current-runtime HTTP checks.
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2021-01-01','2021-02-01',999,2,'synthetic-correction')",
      [ids.births],
    );
    assert.deepEqual(
      (await h.request("/dashboards/" + d.id)).body.charts[0].result,
      original,
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id, "GET", null, null, h.bob)).status,
      404,
    );
    assert.equal(
      (
        await h.request(
          "/dashboards/" + d.id + "/exports",
          "POST",
          {
            revisionNo: saved.revisionNo,
            chartId: t.id,
            format: "csv",
            offset: 0,
            limit: 24,
          },
          null,
          h.bob,
        )
      ).status,
      404,
    );
    const exported = await h.request(
      "/dashboards/" + d.id + "/exports",
      "POST",
      {
        revisionNo: saved.revisionNo,
        chartId: t.id,
        format: "csv",
        offset: 0,
        limit: 24,
      },
    );
    assert.equal(exported.status, 200);
    assert.ok(exported.body.toString().includes("100.0000000000"));
    assert.ok(!exported.body.toString().includes("999.0000000000"));
    const publicVersion = await h.request(
      "/dashboards/" + d.id + "/publication",
      "POST",
      { revisionNo: saved.revisionNo, visibility: "public" },
      saved.version,
    );
    assert.equal(publicVersion.status, 200, JSON.stringify(publicVersion.body));
    const shared = await h.request(
      "/public/dashboards/" + d.id,
      "GET",
      null,
      null,
      null,
    );
    assert.equal(shared.body.charts[0].state, "available");
    assert.ok(!JSON.stringify(shared.body).includes("manifestId"));
    const share = await h.request(
      "/dashboards/" + d.id + "/shares",
      "POST",
      { revisionNo: saved.revisionNo, days: 1 },
      publicVersion.body.version,
    );
    assert.equal(share.status, 200, JSON.stringify(share.body));
    assert.equal(
      (
        await h.request(
          "/shares/resolve",
          "POST",
          { token: share.body.token },
          null,
          null,
        )
      ).status,
      200,
    );
    await h.request(
      "/dashboards/" + d.id + "/shares/" + share.body.id,
      "DELETE",
      {},
      share.body.version,
    );
    assert.equal(
      (
        await h.request(
          "/shares/resolve",
          "POST",
          { token: share.body.token },
          null,
          null,
        )
      ).status,
      404,
    );
    await h.client.query(
      "UPDATE data_source SET license_name='Withdrawn synthetic license' WHERE id=(SELECT d.data_source_id FROM dataset d JOIN series s ON s.dataset_id=d.id WHERE s.id=$1)",
      [ids.births],
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts[0].state,
      "unavailable",
    );
    await h.client.query(
      "UPDATE data_source SET license_name='Synthetic fixtures only' WHERE id=(SELECT d.data_source_id FROM dataset d JOIN series s ON s.dataset_id=d.id WHERE s.id=$1)",
      [ids.births],
    );
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,data_status,status_reason,revision_no,source_vintage) VALUES($1,'2021-01-01','2021-02-01',NULL,'retracted','Synthetic withdrawal',3,'synthetic-retraction')",
      [ids.births],
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts[0].state,
      "unavailable",
    );
    assert.equal(
      (await h.request("/public/dashboards/" + d.id, "GET", null, null, null))
        .body.charts[0].state,
      "unavailable",
    );
  }));
test("cross-analysis: private formula-v1 versions use owner session/CSRF, exact denominator semantics, redacted sharing and revocation", () =>
  harness(async (h) => {
    const { req, ids } = await crossFixture(h);
    const formula = {
      name: "Private synthetic spending per person",
      spec: {
        formatVersion: 1,
        ast: {
          op: "per_capita",
          left: { op: "input", name: "s" },
          right: { op: "input", name: "p" },
        },
        bindings: {
          s: { seriesId: ids.spending },
          p: { seriesId: ids.population },
        },
      },
    };
    const created = await h.request("/formulas", "POST", formula);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const f = created.body;
    const r = req();
    r.inputs[0] = {
      formulaVersionId: f.versions[0].id,
      axis: "left",
      aggregation: "none",
    };
    assert.equal(
      (await h.request("/analysis/explore", "POST", r, null, null)).status,
      401,
    );
    assert.equal(
      (await h.request("/analysis/explore", "POST", r, null, h.bob)).status,
      404,
    );
    assert.equal(
      (
        await h.request("/analysis/explore", "POST", r, null, h.alice, {
          "X-CSRF-Token": "forged",
        })
      ).status,
      403,
    );
    const preview = await h.request("/analysis/explore", "POST", r);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.periods[0].values[0].value, "100.0000000000");
    assert.equal(preview.body.series[0].unit, "EUR/person (nominal)");
    const d = await h.create("Private synthetic derived comparison");
    const saved = await h.save(d, [h.tile(r)]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const dashboard = saved.body;
    const approved = await h.request(
      "/formulas/" + f.id + "/result-sharing",
      "POST",
      { resultSharing: true },
      f.version,
    );
    assert.equal(approved.status, 200);
    const published = await h.request(
      "/dashboards/" + d.id + "/publication",
      "POST",
      { revisionNo: dashboard.revisionNo, visibility: "public" },
      dashboard.version,
    );
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const shared = (
      await h.request("/public/dashboards/" + d.id, "GET", null, null, null)
    ).body;
    assert.equal(shared.charts[0].state, "available");
    const text = JSON.stringify(shared);
    assert.ok(!text.includes(f.versions[0].id));
    assert.ok(!text.includes("bindings"));
    assert.ok(!text.includes(formula.name));
    await h.request(
      "/formulas/" + f.id + "/result-sharing",
      "POST",
      { resultSharing: false },
      approved.body.version,
    );
    assert.equal(
      (await h.request("/public/dashboards/" + d.id, "GET", null, null, null))
        .body.charts[0].state,
      "unavailable",
    );
    await h.client.query(
      "UPDATE indicator SET definition=definition||' synthetic correction' WHERE id=(SELECT indicator_id FROM series WHERE id=$1)",
      [ids.spending],
    );
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts[0].state,
      "unavailable",
    );
  }));
test("cross-analysis: negative authorization, malformed requests and shared capture limits cannot be bypassed with forged headers", () =>
  harness(async (h) => {
    const { req } = await crossFixture(h);
    for (const bad of [
      req("births", "crime", { lag: 13 }),
      req("births", "crime", {
        alignment: { policy: "interpolate", frequency: "monthly" },
      }),
      { ...req(), ownerUserId: h.account.first },
      req("births", "crime", { to: "2050-01-01" }),
    ])
      assert.equal(
        (await h.request("/analysis/explore", "POST", bad)).status,
        400,
      );
    const foreign = req();
    foreign.inputs[0].seriesId = randomUUID();
    assert.equal(
      (
        await h.request("/analysis/explore", "POST", foreign, null, null, {
          "X-User-Id": h.account.first,
          "X-Admin": "true",
        })
      ).status,
      404,
    );
    assert.equal(
      (await h.request("/analysis/explore?owner=forged", "POST", req())).status,
      400,
    );
    for (let i = 0; i < 29; i++) {
      const r = await h.request(
        "/analysis/explore",
        "POST",
        req(),
        null,
        null,
        { "X-Forwarded-For": `192.0.2.${i}` },
      );
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    const denied = await h.request("/analysis/explore", "POST", req());
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get("cache-control"), "no-store");
    const d = await h.create("Capture-budget test");
    assert.equal((await h.save(d, [h.tile(req())])).status, 429);
    assert.equal(
      (await h.request("/dashboards/" + d.id)).body.charts.length,
      0,
    );
  }));
test("cross-analysis: multiple formula roots keep exact dependency ordering, scale conversions, price bases and every transitive share approval", () =>
  harness(async (h) => {
    const { req, ids } = await crossFixture(h);
    const create = async (name, op, left, right) => {
      const r = await h.request("/formulas", "POST", {
        name,
        spec: {
          formatVersion: 1,
          ast: {
            op,
            left: { op: "input", name: "a" },
            right: { op: "input", name: "b" },
          },
          bindings: { a: left, b: right },
        },
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    };
    const a = await create(
      "Synthetic share-sensitive denominator",
      "per_capita",
      { seriesId: ids.spending },
      { seriesId: ids.population },
    );
    const b = await create(
      "Synthetic GDP percentage",
      "percent_gdp",
      { seriesId: ids.spending },
      { seriesId: ids.gdp },
    );
    const c = await create(
      "Synthetic deflated per capita",
      "deflate",
      { formulaVersionId: a.versions[0].id },
      { seriesId: ids.prices },
    );
    const request = req();
    request.inputs = [
      { formulaVersionId: c.versions[0].id, axis: "left", aggregation: "none" },
      { formulaVersionId: b.versions[0].id, axis: "left", aggregation: "none" },
    ];
    const preview = await h.request("/analysis/explore", "POST", request);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.periods[0].values[0].value, "100.0000000000");
    assert.equal(preview.body.periods[0].values[1].value, "1.0000000000");
    assert.match(preview.body.series[0].unit, /real; Preise 2020/);
    const d = await h.create("Synthetic transitive comparison"),
      saved = await h.save(d, [h.tile(request)]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const publication = {
      revisionNo: saved.body.revisionNo,
      visibility: "public",
    };
    assert.equal(
      (
        await h.request(
          "/dashboards/" + d.id + "/publication",
          "POST",
          publication,
          saved.body.version,
        )
      ).status,
      404,
    );
    for (const f of [b, c])
      assert.equal(
        (
          await h.request(
            "/formulas/" + f.id + "/result-sharing",
            "POST",
            { resultSharing: true },
            f.version,
          )
        ).status,
        200,
      );
    assert.equal(
      (
        await h.request(
          "/dashboards/" + d.id + "/publication",
          "POST",
          publication,
          saved.body.version,
        )
      ).status,
      404,
    );
    const approved = await h.request(
      "/formulas/" + a.id + "/result-sharing",
      "POST",
      { resultSharing: true },
      a.version,
    );
    assert.equal(approved.status, 200);
    assert.equal(
      (
        await h.request(
          "/dashboards/" + d.id + "/publication",
          "POST",
          publication,
          saved.body.version,
        )
      ).status,
      200,
    );
    const shared = await h.request(
      "/public/dashboards/" + d.id,
      "GET",
      null,
      null,
      null,
    );
    assert.equal(shared.body.charts[0].state, "available");
    assert.ok(!JSON.stringify(shared.body).includes(a.versions[0].id));
    await h.request(
      "/formulas/" + a.id + "/result-sharing",
      "POST",
      { resultSharing: false },
      approved.body.version,
    );
    assert.equal(
      (await h.request("/public/dashboards/" + d.id, "GET", null, null, null))
        .body.charts[0].state,
      "unavailable",
    );
    // Runtime checks reject helper privilege drift without leaking private definitions.
    await h.client.query(
      "REVOKE EXECUTE ON FUNCTION analysis_manifest_valid(jsonb,uuid,boolean) FROM wirtschaft_dashboard_executor",
    );
    assert.equal((await h.request("/dashboards/" + d.id)).status, 503);
    await h.client.query(
      "GRANT EXECUTE ON FUNCTION analysis_manifest_valid(jsonb,uuid,boolean) TO wirtschaft_dashboard_executor",
    );
    await h.db.assertRole();
    await h.formulaDb.assertRole();
  }));

test("account closure immediately revokes real public/share resolutions and exports only owner evidence without share secrets", () =>
  harness(async (h) => {
    let d = await h.create("Closure fixture");
    d = (await h.save(d, [h.tile()])).body;
    const share = await h.request(
      "/dashboards/" + d.id + "/shares",
      "POST",
      { revisionNo: d.revisionNo, days: 1 },
      d.version,
    );
    assert.equal(share.status, 200);
    d.version = share.body.version;
    const publication = await h.request(
      "/dashboards/" + d.id + "/publication",
      "POST",
      { visibility: "public", revisionNo: d.revisionNo },
      d.version,
    );
    assert.equal(publication.status, 200);
    const resolve = () =>
      h.request(
        "/shares/resolve",
        "POST",
        { token: share.body.token },
        null,
        null,
      );
    const publicRead = () =>
      h.request("/public/dashboards/" + d.id, "GET", undefined, null, null);
    assert.equal((await resolve()).status, 200);
    assert.equal((await publicRead()).status, 200);
    for (const section of [
      "account",
      "dashboards",
      "dashboard_revisions",
      "shares",
      "formulas",
      "formula_versions",
      "manifests",
    ]) {
      const page = await h.request("/auth/export-account", "POST", { section });
      assert.equal(page.status, 200, JSON.stringify(page.body));
      assert.ok(!JSON.stringify(page.body).includes(share.body.token));
      assert.ok(!JSON.stringify(page.body).includes(digest(share.body.token)));
      assert.ok(!JSON.stringify(page.body).includes(h.account.second));
    }
    const expected = (
      await h.client.query("SELECT password_hash FROM app_user WHERE id=$1", [
        h.account.first,
      ])
    ).rows[0].password_hash;
    assert.equal(
      await h.authDb.call("auth_close_account(text,text,text)", [
        digest(h.alice.session),
        digest(h.alice.csrf),
        expected,
      ]),
      true,
    );
    assert.equal((await resolve()).status, 404);
    assert.equal((await publicRead()).status, 404);
    assert.equal((await h.request("/dashboards/" + d.id)).status, 401);
    assert.equal(
      (await h.client.query("SELECT count(*)::int n FROM observation_manifest"))
        .rows[0].n,
      1,
    );
  }));
