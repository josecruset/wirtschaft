import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { migrate, rollback } from "../migrate.mjs";
import {
  withDatabase,
  ids,
  users,
  seedSql,
  runtimeRole,
  asUser,
} from "./helpers.mjs";
const rejected = (promise, code = "23514") =>
  assert.rejects(promise, (error) => error.code === code);
async function append(
  client,
  {
    start = "2000-01-01",
    end = "2000-02-01",
    revision = 2,
    vintage = "v2",
    value = 102,
    status = "final",
    reason = null,
    published = null,
  } = {},
) {
  return client.query(
    `INSERT INTO observation (series_id, period_start, period_end, revision_no, source_vintage, value, data_status, status_reason, source_published_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *, imported_at::text AS imported_text`,
    [
      ids.series,
      start,
      end,
      revision,
      vintage,
      value,
      status,
      reason,
      published,
    ],
  );
}
const asOf = (client, cutoff, limit = 1000, after = null) =>
  client.query("SELECT * FROM observations_as_of($1,$2,$3,$4,$5,$6)", [
    ids.series,
    cutoff,
    "2000-01-01",
    "2001-01-01",
    limit,
    after,
  ]);

test("all 18 draft tables migrate, rerun, rollback and reapply deterministically", async () => {
  await withDatabase(
    async ({ client, url, schema }) => {
      const draft = await readFile(
        new URL("../schema.sql", import.meta.url),
        "utf8",
      );
      const expected = [...draft.matchAll(/CREATE TABLE (\w+)/g)]
        .map((match) => match[1])
        .sort();
      const actual = (
        await client.query(
          "SELECT tablename FROM pg_tables WHERE schemaname=$1 AND tablename <> '_wirtschaft_migrations' ORDER BY tablename",
          [schema],
        )
      ).rows.map((row) => row.tablename);
      assert.equal(actual.length, 27);
      assert.deepEqual(
        actual,
        [
          ...expected,
          "auth_mail_outbox",
          "import_job",
          "import_payload",
          "observation_lineage",
          "observation_manifest",
          "dashboard_revision_manifest",
          "formula_dependency",
          "formula_manifest_version",
          "series_semantics",
        ].sort(),
      );
      const snapshot = async () =>
        (
          await client.query(
            `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY tablename,indexname`,
            [schema],
          )
        ).rows;
      const before = await snapshot();
      assert.equal(await migrate(url), 0);
      await assert.rejects(
        rollback(url, "0001_domain.sql"),
        /exactly the latest/,
      );
      await rollback(url, "0014_account_controls.sql");
      await rollback(url, "0013_auth_mail_outbox.sql");
      await rollback(url, "0012_catalog_constraint_form.sql");
      await rollback(url, "0011_reviewed_catalog.sql");
      await rollback(url, "0010_official_families.sql");
      await rollback(url, "0009_cross_analysis.sql");
      assert.equal(
        await rollback(url, "0008_formula_capabilities.sql"),
        "0008_formula_capabilities.sql",
      );
      assert.equal(
        await rollback(url, "0007_dashboard_capabilities.sql"),
        "0007_dashboard_capabilities.sql",
      );
      assert.equal(
        await rollback(url, "0006_observation_manifests.sql"),
        "0006_observation_manifests.sql",
      );
      assert.equal(
        await rollback(url, "0005_auth_capabilities.sql"),
        "0005_auth_capabilities.sql",
      );
      assert.equal(
        await rollback(url, "0004_public_api.sql"),
        "0004_public_api.sql",
      );
      assert.equal(
        await rollback(url, "0003_import_lineage.sql"),
        "0003_import_lineage.sql",
      );
      assert.equal(
        await rollback(url, "0002_integrity.sql"),
        "0002_integrity.sql",
      );
      assert.equal(await rollback(url, "0001_domain.sql"), "0001_domain.sql");
      assert.deepEqual(
        (await client.query("SELECT name FROM _wirtschaft_migrations")).rows,
        [],
      );
      assert.equal(
        (
          await client.query(
            "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema=$1",
            [schema],
          )
        ).rows[0].n,
        1,
      );
      assert.equal(await migrate(url), 14);
      assert.deepEqual(await snapshot(), before);
    },
    { seed: false, bootstrapLedger: true },
  );
});

test("synthetic seed is repeatable, keeps provenance and never creates accounts", async () => {
  await withDatabase(async ({ client }) => {
    await client.query(seedSql);
    assert.equal(
      (await client.query("SELECT count(*)::int AS n FROM observation")).rows[0]
        .n,
      2,
    );
    assert.equal(
      (await client.query("SELECT count(*)::int AS n FROM app_user")).rows[0].n,
      0,
    );
    assert.equal(
      (
        await client.query(
          "SELECT source_published_at FROM observation LIMIT 1",
        )
      ).rows[0].source_published_at,
      null,
    );
  });
});

test("FKs, case-insensitive account uniqueness, Argon2id/digest constraints and session cascade", async () => {
  await withDatabase(async ({ client }) => {
    const { first, hash } = await users(client);
    await rejected(
      client.query(
        "INSERT INTO app_user(username,email,password_hash) VALUES ('FIXTURE_ALICE','different@example.invalid',$1)",
        [hash],
      ),
      "23505",
    );
    await rejected(
      client.query(
        "INSERT INTO app_user(username,email,password_hash) VALUES ('another','ALICE@EXAMPLE.INVALID',$1)",
        [hash],
      ),
      "23505",
    );
    await rejected(
      client.query(
        "INSERT INTO app_user(username,email,password_hash) VALUES ('bad','bad@example.invalid','plaintext')",
      ),
    );
    await rejected(
      client.query(
        "INSERT INTO dataset(data_source_id,external_code,title) VALUES (gen_random_uuid(),'bad','bad')",
      ),
      "23503",
    );
    await client.query(
      "INSERT INTO auth_session(user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '1 day')",
      [first, "a".repeat(64)],
    );
    await client.query(
      "INSERT INTO auth_one_time_token(user_id,purpose,token_hash,expires_at) VALUES ($1,'verify_email',$2,now()+interval '1 day')",
      [first, "b".repeat(64)],
    );
    await rejected(
      client.query(
        "INSERT INTO auth_session(user_id,token_hash,expires_at) VALUES ($1,'not-a-digest',now()+interval '1 day')",
        [first],
      ),
    );
    await rejected(
      client.query(
        "INSERT INTO auth_session(user_id,token_hash,expires_at) VALUES ($1,$2,now()-interval '1 day')",
        [first, "c".repeat(64)],
      ),
    );
    await client.query("DELETE FROM app_user WHERE id=$1", [first]);
    assert.equal(
      (await client.query("SELECT count(*)::int AS n FROM auth_session"))
        .rows[0].n,
      0,
    );
    assert.equal(
      (await client.query("SELECT count(*)::int AS n FROM auth_one_time_token"))
        .rows[0].n,
      0,
    );
  });
});

test("missing, suppressed and retracted values are explicit nulls; zero is measured and history cannot change", async () => {
  await withDatabase(async ({ client }) => {
    await rejected(append(client, { value: null }));
    await rejected(
      append(client, { status: "missing", value: 1, reason: "missing" }),
    );
    await rejected(append(client, { status: "missing", value: null }));
    await rejected(append(client, { value: "NaN" }));
    await append(client, { value: 0 });
    assert.equal(
      (
        await client.query(
          "SELECT value FROM observation_latest WHERE series_id=$1",
          [ids.series],
        )
      ).rows[0].value,
      "0.0000000000",
    );
    await append(client, {
      revision: 3,
      vintage: "v3",
      value: null,
      status: "suppressed",
      reason: "synthetic suppression",
    });
    await rejected(client.query("UPDATE observation SET value=9"));
    await rejected(client.query("DELETE FROM observation"));
    await rejected(client.query("TRUNCATE observation CASCADE"));
    await rejected(
      client.query("DELETE FROM series WHERE id=$1", [ids.series]),
      "23503",
    );
    await rejected(
      client.query("UPDATE series SET unit='changed' WHERE id=$1", [
        ids.series,
      ]),
    );
    await rejected(
      append(client, {
        revision: 4,
        vintage: "future",
        published: "9999-01-01",
      }),
    );
  });
});

test("vintages are append-only/idempotent and asOf is stable knowledge-time, including retractions", async () => {
  await withDatabase(async ({ client }) => {
    const first = (
      await client.query(
        "SELECT imported_at::text AS cutoff FROM observation WHERE series_id=$1",
        [ids.series],
      )
    ).rows[0].cutoff;
    assert.equal((await asOf(client, "1900-01-01")).rowCount, 0);
    await rejected(append(client, { revision: 4 }));
    await rejected(append(client, { end: "2000-02-02" }));
    const second = await append(client);
    const cutoff = second.rows[0].imported_text;
    assert.equal((await append(client)).rowCount, 0);
    await rejected(append(client, { value: 999 }));
    assert.equal((await asOf(client, first)).rows[0].revision_no, 1);
    assert.equal((await asOf(client, cutoff)).rows[0].revision_no, 2);
    const third = await append(client, {
      revision: 3,
      vintage: "v3",
      value: null,
      status: "retracted",
      reason: "withdrawn fixture",
    });
    assert.equal((await asOf(client, cutoff)).rows[0].value, "102.0000000000");
    const latest = (await asOf(client, third.rows[0].imported_text)).rows[0];
    assert.equal(latest.data_status, "retracted");
    assert.equal(latest.value, null);
    await client.query(
      `INSERT INTO observation(series_id,period_start,period_end,revision_no,source_vintage,value,imported_at)
      VALUES ($1,'2000-01-01','2000-02-01',4,'backdated',103,'1900-01-01')`,
      [ids.series],
    );
    assert.equal((await asOf(client, first)).rows[0].revision_no, 1);
    await rejected(asOf(client, first, 10001), "22023");
    assert.equal((await asOf(client, first, 1, "2000-01-01")).rowCount, 0);
  });
});

test("concurrent exact vintage retries create only one revision", async () => {
  await withDatabase(async ({ client, url }) => {
    const other = new pg.Client({ connectionString: url });
    await other.connect();
    try {
      const results = await Promise.all([append(client), append(other)]);
      assert.deepEqual(results.map((result) => result.rowCount).sort(), [0, 1]);
      assert.equal(
        (
          await client.query(
            "SELECT count(*)::int AS n FROM observation WHERE series_id=$1",
            [ids.series],
          )
        ).rows[0].n,
        2,
      );
    } finally {
      await other.end();
    }
  });
});

test("calendar frequency boundaries, weekly anchor, metadata and source identity are validated", async () => {
  await withDatabase(async ({ client }) => {
    assert.deepEqual(
      (
        await client.query(
          "SELECT frequency_name(code) AS word FROM unnest(ARRAY['D','W','M','Q','Y']) code",
        )
      ).rows.map((row) => row.word),
      ["daily", "weekly", "monthly", "quarterly", "annual"],
    );
    for (const [frequency, start, end] of [
      ["D", "2000-01-01", "2000-01-02"],
      ["W", "2000-01-03", "2000-01-10"],
      ["Q", "2000-01-01", "2000-04-01"],
      ["Y", "2000-01-01", "2001-01-01"],
    ]) {
      const series = (
        await client.query(
          `INSERT INTO series(indicator_id,region_id,dataset_id,frequency,unit) VALUES ($1,$2,$3,$4,'fixture_index') RETURNING id`,
          [ids.indicator, ids.de, ids.dataset, frequency],
        )
      ).rows[0].id;
      await client.query(
        "INSERT INTO observation(series_id,period_start,period_end,value,source_vintage) VALUES($1,$2,$3,1,'fixture')",
        [series, start, end],
      );
      await rejected(
        client.query(
          "INSERT INTO observation(series_id,period_start,period_end,value,source_vintage) VALUES($1,$2,$3,1,'wrong')",
          [series, start, "2000-05-01"],
        ),
      );
    }
    await rejected(
      client.query(
        "UPDATE series SET time_zone='Nonexistent/Zone' WHERE id=$1",
        [ids.otherSeries],
      ),
    );
    await rejected(
      client.query(
        "INSERT INTO series(indicator_id,region_id,dataset_id,frequency,unit,external_series_code) VALUES ($1,$2,$3,'M','other','FIXTURE_DE')",
        [ids.indicator, ids.de, ids.dataset],
      ),
      "23505",
    );
  });
});

test("aggregate memberships reject overlapping intervals and permit adjacent boundaries", async () => {
  await withDatabase(async ({ client }) => {
    await client.query(
      "INSERT INTO region_membership VALUES ($1,$2,'2000-01-01','2010-01-01')",
      [ids.eu, ids.de],
    );
    await rejected(
      client.query(
        "INSERT INTO region_membership VALUES ($1,$2,'2009-01-01',NULL)",
        [ids.eu, ids.de],
      ),
      "23P01",
    );
    await rejected(
      client.query(
        "INSERT INTO region_membership VALUES ($1,$2,'2000-01-01',NULL)",
        [ids.de, ids.es],
      ),
    );
    await rejected(
      client.query("UPDATE region SET kind='country' WHERE id=$1", [ids.eu]),
    );
    await client.query(
      "INSERT INTO region_membership VALUES ($1,$2,'2010-01-01',NULL)",
      [ids.eu, ids.de],
    );
    await rejected(
      client.query(
        "INSERT INTO region_membership VALUES ($1,$1,'2000-01-01',NULL)",
        [ids.eu],
      ),
    );
  });
});

async function graph(client, owner) {
  const formula = (
    await client.query(
      "INSERT INTO formula(owner_user_id,name) VALUES ($1,'fixture formula') RETURNING id",
      [owner],
    )
  ).rows[0].id;
  const version = (
    await client.query(
      "INSERT INTO formula_version(formula_id,owner_user_id,version_no,expression) VALUES($1,$2,1,'{}') RETURNING id",
      [formula, owner],
    )
  ).rows[0].id;
  await client.query(
    "INSERT INTO formula_input(formula_version_id,owner_user_id,variable_name,series_id) VALUES ($1,$2,'x',$3)",
    [version, owner, ids.series],
  );
  const dashboard = (
    await client.query(
      "INSERT INTO dashboard(owner_user_id,title) VALUES ($1,'fixture dashboard') RETURNING id",
      [owner],
    )
  ).rows[0].id;
  const chart = (
    await client.query(
      "INSERT INTO dashboard_chart(dashboard_id,owner_user_id,chart_type) VALUES($1,$2,'line') RETURNING id",
      [dashboard, owner],
    )
  ).rows[0].id;
  await client.query(
    "INSERT INTO dashboard_chart_input(chart_id,owner_user_id,ordinal,formula_version_id) VALUES ($1,$2,0,$3)",
    [chart, owner, version],
  );
  await client.query(
    "INSERT INTO dashboard_revision(dashboard_id,owner_user_id,revision_no,snapshot) VALUES ($1,$2,1,'{}')",
    [dashboard, owner],
  );
  return { formula, version, dashboard, chart };
}

test("non-superuser RLS protects owners, nested resources, secrets and admin operations", async () => {
  await withDatabase(async (ctx) => {
    const { client } = ctx;
    const { first, second } = await users(client);
    const a = await graph(client, first);
    await graph(client, second);
    const role = await runtimeRole(ctx);
    for (const table of [
      "dashboard",
      "dashboard_chart",
      "dashboard_chart_input",
      "dashboard_revision",
      "formula",
      "formula_version",
      "formula_input",
    ]) {
      assert.equal(
        (await asUser(client, role, first, `SELECT * FROM ${table}`)).rowCount,
        1,
        table,
      );
      assert.equal(
        (await asUser(client, role, null, `SELECT * FROM ${table}`)).rowCount,
        0,
        table,
      );
      assert.equal(
        (
          await asUser(
            client,
            role,
            second,
            `UPDATE ${table} SET owner_user_id=$1 WHERE owner_user_id=$1`,
            [first],
          )
        ).rowCount,
        0,
        table,
      );
    }
    await rejected(
      asUser(
        client,
        role,
        first,
        "INSERT INTO dashboard(owner_user_id,title) VALUES ($1,'spoof')",
        [second],
      ),
      "42501",
    );
    await rejected(
      asUser(
        client,
        role,
        first,
        "INSERT INTO dashboard_chart(dashboard_id,owner_user_id,chart_type) VALUES($1,$2,'line')",
        [a.dashboard, second],
      ),
      "42501",
    );
    for (const table of ["app_user", "auth_session", "auth_one_time_token"])
      assert.equal(
        (await asUser(client, role, first, `SELECT * FROM ${table}`)).rowCount,
        0,
      );
    await rejected(
      asUser(
        client,
        role,
        first,
        "INSERT INTO dataset(data_source_id,external_code,title) VALUES($1,'admin','forged')",
        [ids.source],
      ),
      "42501",
    );
    await client.query("UPDATE formula SET visibility='public' WHERE id=$1", [
      a.formula,
    ]);
    await client.query("UPDATE dashboard SET visibility='public' WHERE id=$1", [
      a.dashboard,
    ]);
    assert.equal(
      (await asUser(client, role, null, "SELECT * FROM dashboard_chart_input"))
        .rowCount,
      0,
    );
    assert.equal(
      (await asUser(client, role, null, "SELECT * FROM formula_input"))
        .rowCount,
      1,
    );
    assert.equal(
      (await asUser(client, role, null, "SELECT * FROM observation_latest"))
        .rowCount,
      2,
    );
    await client.query("UPDATE dataset SET is_public=false WHERE id=$1", [
      ids.dataset,
    ]);
    assert.equal(
      (await asUser(client, role, null, "SELECT * FROM observation_latest"))
        .rowCount,
      0,
    );
  });
});

test("composite FKs prevent cross-owner versions/charts/formulas and publication protects private formulas", async () => {
  await withDatabase(async ({ client }) => {
    const { first, second } = await users(client);
    const a = await graph(client, first);
    const b = await graph(client, second);
    await rejected(
      client.query(
        "INSERT INTO formula_version(formula_id,owner_user_id,version_no,expression) VALUES($1,$2,2,'{}')",
        [a.formula, second],
      ),
      "23503",
    );
    await rejected(
      client.query(
        "UPDATE dashboard_chart_input SET formula_version_id=$1 WHERE chart_id=$2",
        [b.version, a.chart],
      ),
      "23503",
    );
    await rejected(
      client.query("UPDATE dashboard_chart SET dashboard_id=$1 WHERE id=$2", [
        b.dashboard,
        a.chart,
      ]),
      "23503",
    );
    await rejected(
      client.query("UPDATE dashboard SET visibility='public' WHERE id=$1", [
        a.dashboard,
      ]),
    );
    await rejected(
      client.query(
        "INSERT INTO dashboard_share_link(dashboard_id,owner_user_id,token_hash) VALUES($1,$2,$3)",
        [a.dashboard, first, "d".repeat(64)],
      ),
    );
    await client.query("UPDATE formula SET visibility='public' WHERE id=$1", [
      a.formula,
    ]);
    await client.query(
      "INSERT INTO dashboard_share_link(dashboard_id,owner_user_id,token_hash) VALUES($1,$2,$3)",
      [a.dashboard, first, "d".repeat(64)],
    );
    await rejected(
      client.query("UPDATE formula SET visibility='private' WHERE id=$1", [
        a.formula,
      ]),
    );
    await client.query(
      "UPDATE dashboard_share_link SET revoked_at=now() WHERE dashboard_id=$1",
      [a.dashboard],
    );
    await client.query("UPDATE formula SET visibility='private' WHERE id=$1", [
      a.formula,
    ]);
    await rejected(
      client.query(
        "UPDATE dashboard_share_link SET revoked_at=NULL WHERE dashboard_id=$1",
        [a.dashboard],
      ),
    );
    await rejected(
      client.query("DELETE FROM formula WHERE id=$1", [a.formula]),
      "23514",
    );
    await rejected(
      client.query("DELETE FROM app_user WHERE id=$1", [first]),
      "23514",
    );
    for (const table of [
      "formula",
      "formula_version",
      "formula_input",
      "dashboard",
      "dashboard_chart",
      "dashboard_chart_input",
      "dashboard_share_link",
      "dashboard_revision",
    ]) {
      assert.ok(
        (
          await client.query(
            `SELECT count(*)::int AS n FROM ${table} WHERE owner_user_id=$1`,
            [first],
          )
        ).rows[0].n > 0,
        table,
      );
    }
  });
});

test("concurrent dashboard publication and formula privacy changes cannot expose private formulas", async () => {
  await withDatabase(async ({ client, url }) => {
    const { first } = await users(client);
    const a = await graph(client, first);
    await client.query("UPDATE formula SET visibility='public' WHERE id=$1", [
      a.formula,
    ]);
    const other = new pg.Client({ connectionString: url });
    await other.connect();
    const change = async (connection, sql, id) => {
      await connection.query("BEGIN");
      try {
        await connection.query(sql, [id]);
        await connection.query("COMMIT");
        return true;
      } catch (error) {
        await connection.query("ROLLBACK");
        assert.equal(error.code, "23514");
        return false;
      }
    };
    try {
      const results = await Promise.all([
        change(
          client,
          "UPDATE dashboard SET visibility='public' WHERE id=$1",
          a.dashboard,
        ),
        change(
          other,
          "UPDATE formula SET visibility='private' WHERE id=$1",
          a.formula,
        ),
      ]);
      assert.deepEqual(results.sort(), [false, true]);
    } finally {
      await other.end();
    }
  });
});

test("bounded high-volume period retrieval uses the observation index without planner overrides", async () => {
  await withDatabase(async ({ client }) => {
    const series = (
      await client.query(
        "INSERT INTO series(indicator_id,region_id,dataset_id,frequency,unit) VALUES($1,$2,$3,'D','bulk_fixture') RETURNING id",
        [ids.indicator, ids.de, ids.dataset],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO observation(series_id,period_start,period_end,source_vintage,value) SELECT $1,date '2000-01-01'+n,date '2000-01-02'+n,'bulk-fixture',n FROM generate_series(0,9999) n",
      [series],
    );
    await client.query("ANALYZE observation");
    const plan = (
      await client.query(
        "EXPLAIN (FORMAT JSON) SELECT * FROM observation WHERE series_id=$1 AND period_start >= '2001-01-01' AND period_start < '2001-01-05' ORDER BY period_start, revision_no DESC",
        [series],
      )
    ).rows[0]["QUERY PLAN"];
    assert.match(
      JSON.stringify(plan),
      /observation_(series_period_idx|series_id_period_start_revision_no_key)/,
    );
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS n FROM observation WHERE series_id=$1",
          [series],
        )
      ).rows[0].n,
      10000,
    );
  });
});

test("asOf waits for in-flight appends and reads a fresh committed snapshot", async () => {
  await withDatabase(async ({ client, url }) => {
    const reader = new pg.Client({ connectionString: url });
    await reader.connect();
    try {
      await client.query("BEGIN");
      const added = await append(client);
      const cutoff = added.rows[0].imported_text;
      const readerPid = (await reader.query("SELECT pg_backend_pid() AS pid"))
        .rows[0].pid;
      const resultPromise = asOf(reader, cutoff);
      // pg_locks is server evidence that the reader actually reached the blocked lock request.
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        waiting = (
          await client.query(
            "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted) AS waiting",
            [readerPid],
          )
        ).rows[0].waiting;
      }
      assert.equal(waiting, true);
      await client.query("COMMIT");
      assert.equal((await resultPromise).rows[0].revision_no, 2);
    } finally {
      await client.query("ROLLBACK");
      await reader.end();
    }
  });
});

test("dated release order, same-release corrections and transaction isolation are explicit", async () => {
  await withDatabase(async ({ client }) => {
    await append(client, { published: "2020-01-01" });
    await append(client, {
      revision: 3,
      vintage: "same-release-correction",
      published: "2020-01-01",
      value: 104,
    });
    await rejected(
      append(client, {
        revision: 4,
        vintage: "older-release",
        published: "2019-01-01",
      }),
    );
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await rejected(asOf(client, "2020-01-01"), "22023");
    await client.query("ROLLBACK");
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await rejected(
      append(client, { revision: 4, vintage: "isolation" }),
      "22023",
    );
    await client.query("ROLLBACK");
  });
});

test("membership creation serializes with changes to its aggregate kind", async () => {
  await withDatabase(async ({ client, url }) => {
    const other = new pg.Client({ connectionString: url });
    await other.connect();
    try {
      const otherPid = (await other.query("SELECT pg_backend_pid() AS pid"))
        .rows[0].pid;
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO region_membership VALUES ($1,$2,'2000-01-01',NULL)",
        [ids.eu, ids.de],
      );
      const change = other.query(
        "UPDATE region SET kind='country' WHERE id=$1",
        [ids.eu],
      );
      // Attach the rejection handler immediately while the UPDATE is still blocked.
      const denied = rejected(change);
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        waiting = (
          await client.query(
            "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid=$1 AND NOT granted) AS waiting",
            [otherPid],
          )
        ).rows[0].waiting;
      }
      assert.equal(waiting, true);
      await client.query("COMMIT");
      await denied;
      assert.equal(
        (await client.query("SELECT kind FROM region WHERE id=$1", [ids.eu]))
          .rows[0].kind,
        "aggregate",
      );
    } finally {
      await client.query("ROLLBACK");
      await other.end();
    }
  });
});
