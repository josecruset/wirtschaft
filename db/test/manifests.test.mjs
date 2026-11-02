import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import pg from "pg";
import { withDatabase, users } from "./helpers.mjs";
import { comparisonFixtures } from "../fixtures/comparison.mjs";
import { provisionAuth } from "../provision-auth.mjs";
import { provisionPublicApi } from "../provision-api.mjs";
import {
  provisionManifest,
  MANIFEST_FUNCTIONS,
} from "../provision-manifest.mjs";
import { rollback } from "../migrate.mjs";
const require = createRequire(import.meta.url);
const { createApp, createDocument } = require("../../apps/api/dist/app.js");
const { DatabaseService } = require("../../apps/api/dist/database.service.js");
const {
  StatisticsService,
} = require("../../apps/api/dist/statistics/service.js");
const {
  ManifestDatabase,
  MANIFEST_SIGNATURES,
} = require("../../apps/api/dist/manifests/database.js");
const { AuthDatabase } = require("../../apps/api/dist/auth/database.js");
const { ManifestService } = require("../../apps/api/dist/manifests/service.js");
const {
  canonical,
  checksum,
  replayManifest,
  captureManifest,
} = require("../../apps/api/dist/manifests/model.js");
const { digest, opaqueToken } = require("../../apps/api/dist/auth/crypto.js");
async function harness(run) {
  return withDatabase(
    async (ctx) => {
      const rows = await comparisonFixtures(ctx.client);
      const account = await users(ctx.client);
      await ctx.client.query("UPDATE app_user SET email_verified_at=now()");
      const actor = async (userId) => {
        const session = opaqueToken(),
          csrf = opaqueToken();
        await ctx.client.query(
          "INSERT INTO auth_session(user_id,token_hash,csrf_hash,expires_at,absolute_expires_at) VALUES($1,$2,$3,now()+interval '1 hour',now()+interval '7 days')",
          [userId, digest(session), digest(csrf)],
        );
        return { session, csrf };
      };
      const alice = await actor(account.first),
        bob = await actor(account.second);
      const role = "manifest_" + randomUUID().replaceAll("-", ""),
        pub = "public_" + randomUUID().replaceAll("-", "");
      ctx.roles.push(role, pub);
      await provisionManifest(ctx.url, role, "manifest-fixture-not-a-secret");
      await provisionPublicApi(ctx.url, pub, "public-fixture-not-a-secret");
      const privateUrl = new URL(ctx.url);
      privateUrl.username = role;
      privateUrl.password = "manifest-fixture-not-a-secret";
      const publicUrl = new URL(ctx.url);
      publicUrl.username = pub;
      publicUrl.password = "public-fixture-not-a-secret";
      const database = new DatabaseService(publicUrl.toString(), ctx.schema),
        privateDb = new ManifestDatabase(privateUrl.toString(), ctx.schema);
      const app = await createApp(database, { manifestDatabase: privateDb });
      try {
        await app.listen(0, "127.0.0.1");
        const base = await app.getUrl();
        const service = app.get(ManifestService),
          stats = app.get(StatisticsService);
        const parameters = {
          series: rows.map((r) => ({ seriesId: r.id })),
          from: "2023-12-01",
          to: "2024-06-01",
          mode: "level",
        };
        const pin = (p = parameters, a = alice) =>
          service.create(a.session, a.csrf, p);
        const reopen = (id, a = alice) => service.replay(a.session, id);
        await run({
          ...ctx,
          rows,
          account,
          alice,
          bob,
          role,
          pub,
          database,
          privateDb,
          service,
          stats,
          base,
          parameters,
          pin,
          reopen,
          actor,
          app,
        });
      } finally {
        await app.close();
      }
    },
    { seed: false },
  );
}
const unavailable = { state: "unavailable" };
test("immutable manifest round-trip: exact levels/index arithmetic, gaps, source attribution and labels survive corrections", async () =>
  harness(async (h) => {
    assert.deepEqual(MANIFEST_FUNCTIONS, MANIFEST_SIGNATURES);
    const saved = await h.pin();
    assert.equal(saved.state, "available");
    assert.deepEqual(await h.reopen(saved.id), {
      state: "available",
      canonicalResult: saved.canonicalResult,
      checksum: saved.checksum,
    });
    const result = JSON.parse(saved.canonicalResult);
    assert.equal(result.periods[0].values[0].observation, null);
    assert.equal(result.periods[2].values[1].observation.status, "suppressed");
    const index = await h.pin({
      ...h.parameters,
      mode: "index",
      basePeriod: "2024-01-01",
    });
    assert.equal(index.state, "available");
    const renamed = "Updated source label";
    await h.client.query("UPDATE data_source SET name=$1", [renamed]);
    await h.client.query("UPDATE dataset SET title='Corrected current title'");
    await h.client.query("UPDATE indicator SET name='Updated indicator label'");
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',999,2,'correction')",
      [h.rows[0].id],
    );
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,source_vintage) VALUES($1,'2023-12-01','2024-01-01',99,'filled-later')",
      [h.rows[0].id],
    );
    for (const original of [saved, index]) {
      const replay = await h.reopen(original.id);
      assert.equal(replay.state, "available");
      assert.equal(replay.canonicalResult, original.canonicalResult);
      assert.ok(!replay.canonicalResult.includes(renamed));
    }
    const stored = (
      await h.client.query("SELECT * FROM observation_manifest WHERE id=$1", [
        saved.id,
      ])
    ).rows[0];
    assert.equal(stored.checksum, checksum(stored.canonical_payload));
    assert.ok(!stored.canonical_payload.includes(h.alice.session));
    for (const sql of [
      "UPDATE observation_manifest SET canonical_payload='{}'",
      "DELETE FROM observation_manifest",
      "TRUNCATE observation_manifest CASCADE",
    ])
      await assert.rejects(h.client.query(sql), (e) => e.code === "23514");
    await rollback(h.url, "0014_account_controls.sql");
    await rollback(h.url, "0013_auth_mail_outbox.sql");
    await rollback(h.url, "0012_catalog_constraint_form.sql");
    await rollback(h.url, "0011_reviewed_catalog.sql");
    await rollback(h.url, "0010_official_families.sql");
    await rollback(h.url, "0009_cross_analysis.sql");
    await rollback(h.url, "0008_formula_capabilities.sql");
    await rollback(h.url, "0007_dashboard_capabilities.sql");
    await assert.rejects(
      rollback(h.url, "0006_observation_manifests.sql"),
      /Manifest evidence exists/,
    );
  }));
test("late commit with early imported_at changes timestamp asOf but never pinned MVCC observation selection", async () =>
  harness(async (h) => {
    const writer = new pg.Client({ connectionString: h.url });
    await writer.connect();
    try {
      await writer.query("BEGIN");
      const pending = (
        await writer.query(
          "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',777,2,'early-time-late-commit') RETURNING id::text,imported_at",
          [h.rows[0].id],
        )
      ).rows[0];
      const original = h.stats.comparisonInputs.bind(h.stats);
      h.stats.comparisonInputs = async (...args) => {
        const data = await original(...args);
        assert.ok(Date.parse(data.snapshotAt) > pending.imported_at.valueOf());
        await writer.query("COMMIT");
        return data;
      };
      const saved = await h.pin();
      assert.equal(saved.state, "available");
      const pinned = JSON.parse(saved.canonicalResult);
      assert.equal(pinned.periods[1].values[0].observation.revisionNo, 1);
      h.stats.comparisonInputs = original;
      const later = await original(h.parameters.series, {
        ...h.parameters,
        asOf: pinned.snapshotAt,
      });
      assert.equal(
        later.inputs[0].observations.find((o) => o.periodStart === "2024-01-01")
          .id,
        pending.id,
      );
      assert.equal(
        (await h.reopen(saved.id)).canonicalResult,
        saved.canonicalResult,
      );
    } finally {
      await writer.query("ROLLBACK");
      await writer.end();
    }
  }));
test("owner isolation, revoked/disabled/expired sessions, tampered values/IDs/parameters and immutable evidence", async () =>
  harness(async (h) => {
    const saved = await h.pin();
    assert.equal(saved.state, "available");
    assert.deepEqual(await h.reopen(saved.id, h.bob), unavailable);
    assert.deepEqual(await h.reopen(randomUUID(), h.bob), unavailable);
    assert.deepEqual(
      await h.reopen(saved.id, { session: opaqueToken() }),
      unavailable,
    );
    const wrong = await h.pin(h.parameters, { ...h.alice, csrf: h.bob.csrf });
    assert.deepEqual(wrong, unavailable);
    const row = (
      await h.client.query(
        "SELECT canonical_payload,checksum FROM observation_manifest WHERE id=$1",
        [saved.id],
      )
    ).rows[0];
    for (const change of [
      (m) => {
        m.inputs[0].observations[0].value = "42.0000000000";
      },
      (m) => {
        m.inputs[0].observations[0].id = "9223372036854775807";
      },
      (m) => {
        m.algorithm.id = "unapproved";
      },
      (m) => {
        m.grid[0].ids[0] = "1";
      },
      (m) => {
        m.resultChecksum = "a".repeat(64);
      },
      (m) => {
        m.inputs[0].observations[0].id = 1;
      },
    ]) {
      const m = JSON.parse(row.canonical_payload);
      change(m);
      const text = canonical(m);
      assert.equal(replayManifest(text, checksum(text)), null);
    }
    for (const change of [
      (m) => {
        m.inputs[0].observations[0].value = "42.0000000000";
      },
      (m) => {
        m.inputs[0].observations[0].id = "9223372036854775807";
      },
      (m) => {
        m.inputs[0].observations[0].sourceFlags = "fake";
      },
    ]) {
      const m = JSON.parse(row.canonical_payload);
      change(m);
      const value = await h.privateDb.transaction((c) =>
        h.privateDb.call(c, "manifest_save(text,text,text)", [
          digest(h.alice.session),
          digest(h.alice.csrf),
          canonical(m),
        ]),
      );
      assert.equal(value, null);
    }
    assert.equal(replayManifest(row.canonical_payload, "0".repeat(64)), null);
    await h.client.query(
      "UPDATE auth_session SET revoked_at=now() WHERE user_id=$1",
      [h.account.first],
    );
    assert.deepEqual(await h.reopen(saved.id), unavailable);
    const fresh = await h.actor(h.account.first);
    await h.client.query(
      "UPDATE app_user SET account_status='disabled' WHERE id=$1",
      [h.account.first],
    );
    assert.deepEqual(await h.reopen(saved.id, fresh), unavailable);
    await h.client.query(
      "UPDATE app_user SET account_status='active' WHERE id=$1",
      [h.account.first],
    );
    await h.client.query(
      "UPDATE auth_session SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE token_hash=$1",
      [digest(fresh.session)],
    );
    assert.deepEqual(await h.reopen(saved.id, fresh), unavailable);
  }));
test("withdrawal, changed licenses and later retraction withhold complete pinned results without erasing evidence", async () =>
  harness(async (h) => {
    const saved = await h.pin();
    assert.equal(saved.state, "available");
    await h.client.query("UPDATE dataset SET is_public=false");
    assert.deepEqual(await h.reopen(saved.id), unavailable);
    await h.client.query("UPDATE dataset SET is_public=true");
    assert.equal(
      (await h.reopen(saved.id)).canonicalResult,
      saved.canonicalResult,
    );
    const original = (
      await h.client.query("SELECT license_name FROM data_source")
    ).rows[0].license_name;
    await h.client.query(
      "UPDATE data_source SET license_name='Unapproved changed license'",
    );
    assert.deepEqual(await h.reopen(saved.id), unavailable);
    await h.client.query("UPDATE data_source SET license_name=$1", [original]);
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage,data_status,status_reason) VALUES($1,'2024-01-01','2024-02-01',NULL,2,'retraction','retracted','Withdrawn fixture')",
      [h.rows[0].id],
    );
    assert.deepEqual(await h.reopen(saved.id), unavailable);
    await h.client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',123,3,'republication')",
      [h.rows[0].id],
    );
    assert.deepEqual(await h.reopen(saved.id), unavailable);
    assert.equal(
      (await h.client.query("SELECT count(*)::int n FROM observation_manifest"))
        .rows[0].n,
      1,
    );
  }));
test("restricted roles: no public/auth direct manifest access, no raw/private imports, guard drift and no new HTTP routes", async () =>
  harness(async (h) => {
    await h.privateDb.assertRole();
    await h.database.assertPublicRole();
    const authRole = "auth_" + randomUUID().replaceAll("-", "");
    await provisionAuth(h.url, authRole, "auth-fixture-not-a-secret");
    h.roles.push(authRole);
    const authUrl = new URL(h.url);
    authUrl.username = authRole;
    authUrl.password = "auth-fixture-not-a-secret";
    const authDb = new AuthDatabase(authUrl.toString(), h.schema);
    try {
      await authDb.assertRole();
      for (const sql of [
        "SELECT * FROM observation_manifest",
        "SELECT manifest_load(NULL,NULL,true)",
      ])
        await assert.rejects(authDb.pool.query(sql), (e) => e.code === "42501");
    } finally {
      await authDb.close();
    }

    for (const sql of [
      "SELECT * FROM observation_manifest",
      "SELECT * FROM app_user",
      "SELECT * FROM auth_session",
      "SELECT * FROM import_payload",
      "SELECT * FROM observation",
      "INSERT INTO observation_manifest(owner_user_id,canonical_payload,checksum) VALUES(gen_random_uuid(),'{}','fake')",
      "TRUNCATE observation_manifest",
    ])
      await assert.rejects(
        h.privateDb.pool.query(sql),
        (e) => e.code === "42501",
      );
    await h.client.query(`SET ROLE ${h.pub}`);
    try {
      await assert.rejects(
        h.client.query("SELECT * FROM observation_manifest"),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        h.client.query("SELECT manifest_load(NULL,NULL,true)"),
        (e) => e.code === "42501",
      );
    } finally {
      await h.client.query("RESET ROLE");
    }
    for (const path of [
      "/manifests",
      "/analysis/manifests",
      "/dashboards/" + randomUUID() + "/manifests",
    ])
      assert.equal(
        (
          await fetch(h.base + "/api/v1" + path, {
            headers: { "X-User-Id": h.account.first, "X-Admin": "true" },
          })
        ).status,
        404,
      );
    assert.equal(Object.keys(createDocument(h.app).paths).length, 38);
    await h.client.query(`GRANT SELECT ON observation_manifest TO ${h.role}`);
    await assert.rejects(h.privateDb.assertRole());
    await h.client.query(
      `REVOKE SELECT ON observation_manifest FROM ${h.role}`,
    );
    await h.privateDb.assertRole();
    await h.client.query(
      "GRANT SELECT(password_hash) ON app_user TO wirtschaft_manifest_executor",
    );
    try {
      await assert.rejects(h.privateDb.assertRole());
    } finally {
      await h.client.query(
        "REVOKE SELECT(password_hash) ON app_user FROM wirtschaft_manifest_executor",
      );
    }
    await h.client.query(
      "ALTER FUNCTION manifest_accessible(jsonb) SET search_path=public",
    );
    await assert.rejects(h.privateDb.assertRole());
  }));

test("replay linearizes with dataset/series locks; concurrent withdrawal and revocation never silently expose stored values", async () =>
  harness(async (h) => {
    const saved = await h.pin();
    assert.equal(saved.state, "available");
    const reader = await h.privateDb.pool.connect();
    const writer = new pg.Client({ connectionString: h.url });
    await writer.connect();
    try {
      await reader.query("BEGIN");
      await h.privateDb.assertRole(reader);
      const data = await h.privateDb.call(
        reader,
        "manifest_load(text,uuid,boolean)",
        [digest(h.alice.session), saved.id, true],
      );
      assert.ok(data);
      const writerPid = (await writer.query("SELECT pg_backend_pid() pid"))
        .rows[0].pid;
      const withdrawing = writer.query("UPDATE dataset SET is_public=false");
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++)
        blocked = (
          await h.client.query(
            "SELECT EXISTS(SELECT FROM pg_locks WHERE pid=$1 AND NOT granted) blocked",
            [writerPid],
          )
        ).rows[0].blocked;
      assert.ok(
        blocked,
        "actual PostgreSQL publication update waits on replay lock",
      );
      assert.equal(
        replayManifest(data.payload, data.checksum),
        saved.canonicalResult,
      );
      await reader.query("COMMIT");
      await withdrawing;
      assert.deepEqual(await h.reopen(saved.id), unavailable);
      await h.client.query("UPDATE dataset SET is_public=true");
      await writer.query("BEGIN");
      await writer.query(
        "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',555,2,'pending-correction')",
        [h.rows[0].id],
      );
      assert.deepEqual(await h.reopen(saved.id), unavailable);
      await writer.query("ROLLBACK");
      assert.equal(
        (await h.reopen(saved.id)).canonicalResult,
        saved.canonicalResult,
      );
      const original = h.privateDb.call.bind(h.privateDb);
      let revoked = false;
      h.privateDb.call = async (...args) => {
        const result = await original(...args);
        if (
          args[1] === "manifest_load(text,uuid,boolean)" &&
          args[2][2] &&
          !revoked
        ) {
          revoked = true;
          await h.client.query(
            "UPDATE auth_session SET revoked_at=now() WHERE user_id=$1",
            [h.account.first],
          );
        }
        return result;
      };
      assert.deepEqual(await h.reopen(saved.id), unavailable);
    } finally {
      await reader.query("ROLLBACK");
      reader.release();
      await writer.query("ROLLBACK");
      await writer.end();
    }
  }));
test("strict manifest bounds, per-owner quota/idempotency and executor row-lock privileges cannot perform catalog writes", async () =>
  harness(async (h) => {
    const saved = await h.pin();
    assert.equal(saved.state, "available");
    const row = (
      await h.client.query(
        "SELECT canonical_payload FROM observation_manifest WHERE id=$1",
        [saved.id],
      )
    ).rows[0];
    const store = (text) =>
      h.privateDb.transaction((c) =>
        h.privateDb.call(c, "manifest_save(text,text,text)", [
          digest(h.alice.session),
          digest(h.alice.csrf),
          text,
        ]),
      );
    assert.equal(await store(row.canonical_payload), saved.id);
    for (let i = 1; i < 20; i++) {
      const m = JSON.parse(row.canonical_payload);
      m.selectionCutoff = new Date(
        Date.parse(m.selectionCutoff) + i,
      ).toISOString();
      const rebuilt = captureManifest(
        m.parameters,
        m.inputs,
        m.selectionCutoff,
      );
      assert.ok(await store(rebuilt.text));
    }
    const m = JSON.parse(row.canonical_payload);
    m.selectionCutoff = "2030-01-01T00:00:00Z";
    assert.equal(
      await store(
        captureManifest(m.parameters, m.inputs, m.selectionCutoff).text,
      ),
      null,
    );
    assert.equal(
      (await h.client.query("SELECT count(*)::int n FROM observation_manifest"))
        .rows[0].n,
      20,
    );
    for (const bad of [
      { ...h.parameters, to: "2040-01-01" },
      { ...h.parameters, series: Array(9).fill(h.parameters.series[0]) },
    ])
      await assert.rejects(h.pin(bad));
    const excessive = JSON.parse(row.canonical_payload);
    excessive.inputs[0].observations = Array(2001).fill(
      excessive.inputs[0].observations[0],
    );
    assert.throws(() =>
      captureManifest(
        excessive.parameters,
        excessive.inputs,
        excessive.selectionCutoff,
      ),
    );
    assert.equal(await store(" ".repeat(8388609)), null);
    await h.client.query("SET ROLE wirtschaft_manifest_executor");
    try {
      await assert.rejects(
        h.client.query("UPDATE dataset SET id=id"),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        h.client.query("UPDATE data_source SET id=id"),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        h.client.query("SELECT password_hash FROM app_user"),
        (e) => e.code === "42501",
      );
    } finally {
      await h.client.query("RESET ROLE");
    }
  }));
