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
import { rollback } from "../migrate.mjs";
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
                let data = "";
                res.setEncoding("utf8");
                res.on("data", (chunk) => {
                  data += chunk;
                });
                res.on("end", () =>
                  resolve({
                    status: res.statusCode,
                    headers: new globalThis.Headers(res.headers),
                    body: data ? JSON.parse(data) : {},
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
test("owner dashboard CRUD, exact multi-chart revisions, duplicate/layout saves and immutable composite provenance", () =>
  harness(async (h) => {
    assert.deepEqual(DASHBOARD_SIGNATURES, DASHBOARD_FUNCTIONS);
    assert.equal(Object.keys(createDocument(h.app).paths).length, 28);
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
    await assert.rejects(
      rollback(h.url, "0007_dashboard_capabilities.sql"),
      /Dashboard ownership or evidence exists/,
    );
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
