import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import pg from "pg";
import { withDatabase, runtimeRole, asUser } from "./helpers.mjs";
const require = createRequire(import.meta.url);
const { importHicp } = require("../../apps/worker/dist/import/importer.js");
const {
  SOURCE_REVIEW,
  digest,
} = require("../../apps/worker/dist/import/source.js");
const { transport } = require("../../apps/worker/test/hicp-fixture.cjs");
const provision = await readFile(
  new URL("../provision-import-role.sql", import.meta.url),
  "utf8",
);
const options = {
  from: "2024-01",
  to: "2024-03",
  sourceReview: SOURCE_REVIEW,
  history: "retained-snapshots",
};
const quiet = () => {};
const count = async (client, table) =>
  (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
async function importerRole(context) {
  await context.client.query(provision);
  const role = "ingest_" + randomUUID().replaceAll("-", "");
  await context.admin.query(
    `CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
  );
  context.roles.push(role);
  await context.admin.query(`GRANT wirtschaft_ingest TO ${role}`);
  await context.client.query(`SET ROLE ${role}`);
  return role;
}

test("restricted offline importer stores provenance privately, is idempotent and preserves A-B-A revisions", async () => {
  await withDatabase(
    async (context) => {
      const { client } = context;
      await importerRole(context);
      await assert.rejects(client.query("SELECT * FROM auth_session"), {
        code: "42501",
      });
      const first = await importHicp(client, options, transport(), quiet);
      assert.equal(first.metrics.inserted, 6);
      assert.equal(
        (await client.query("SELECT is_public FROM dataset")).rows[0].is_public,
        false,
      );
      const original = (
        await client.query(
          "SELECT id,value::text,source_vintage,imported_at FROM observation ORDER BY id",
        )
      ).rows;
      assert.equal(
        (await importHicp(client, options, transport(), quiet)).metrics
          .inserted,
        0,
      );
      const changed = transport((data) => {
        data.value[0] = 99;
        data.updated = "2025-02-15T11:00:00+0100";
        return data;
      });
      assert.equal(
        (await importHicp(client, options, changed, quiet)).metrics.inserted,
        2,
      );
      assert.equal(
        (
          await importHicp(
            client,
            options,
            transport((data) => {
              data.updated = "2025-03-15T11:00:00+0100";
              return data;
            }),
            quiet,
          )
        ).metrics.inserted,
        2,
      );
      assert.equal(await count(client, "observation"), 10);
      assert.deepEqual(
        (
          await client.query(
            "SELECT id,value::text,source_vintage,imported_at FROM observation WHERE revision_no=1 ORDER BY id",
          )
        ).rows,
        original,
      );
      assert.equal(
        (
          await client.query(
            "SELECT count(*)::int AS n FROM observation WHERE source_published_at IS NOT NULL",
          )
        ).rows[0].n,
        0,
      );
      assert.equal(await count(client, "observation_lineage"), 10);
      const payloads = (await client.query("SELECT * FROM import_payload"))
        .rows;
      for (const payload of payloads) {
        assert.equal(payload.sha256, digest(payload.raw_body));
        assert.match(payload.request_url, /ec.europa.eu/);
        assert.match(payload.attribution, /Eurostat/);
        assert.ok(payload.source_updated_at);
        assert.match(payload.license_url, /copyright-notice/);
      }
      await assert.rejects(
        client.query("UPDATE import_payload SET raw_body='changed'"),
        { code: "42501" },
      );
      await assert.rejects(client.query("DELETE FROM observation_lineage"), {
        code: "42501",
      });
      await client.query("RESET ROLE");
      await assert.rejects(
        client.query("UPDATE import_payload SET raw_body='changed'"),
        { code: "23514" },
      );
      await assert.rejects(client.query("DELETE FROM observation_lineage"), {
        code: "23514",
      });
      await assert.rejects(client.query("UPDATE import_job SET metrics='{}'"), {
        code: "23514",
      });
      const publicRole = await runtimeRole(context);
      assert.equal(
        (await asUser(client, publicRole, null, "SELECT * FROM observation"))
          .rowCount,
        0,
      );
      assert.equal(
        (await asUser(client, publicRole, null, "SELECT * FROM import_payload"))
          .rowCount,
        0,
      );
      await assert.rejects(
        asUser(
          client,
          publicRole,
          null,
          "INSERT INTO import_job (source_code,dataset_code,from_month,to_month,source_review,history_scope) VALUES ('ESTAT','prc_hicp_minr','2024-01-01','2024-03-01',$1,'retained-snapshots')",
          [SOURCE_REVIEW],
        ),
      );
      assert.equal(
        (
          await asUser(
            client,
            publicRole,
            null,
            "UPDATE dataset SET is_public=true",
          )
        ).rowCount,
        0,
      );
    },
    { seed: false },
  );
});

test("successful explicit publication is atomic; HTTP and validation failures never publish partial ranges", async () => {
  await withDatabase(
    async (context) => {
      const { client } = context;
      await importerRole(context);
      let requests = 0;
      const partial = transport();
      const originalFetch = partial.fetch;
      partial.fetch = async (url) =>
        ++requests === 1
          ? originalFetch(url)
          : new Response(null, { status: 503 });
      await assert.rejects(
        importHicp(client, { ...options, publish: true }, partial, quiet),
        /http_retry_exhausted/,
      );
      assert.equal(await count(client, "observation"), 0);
      assert.equal(await count(client, "dataset"), 0);
      assert.equal(await count(client, "import_payload"), 1);
      assert.equal(
        (await client.query("SELECT state,error_code FROM import_job")).rows[0]
          .state,
        "failed",
      );
      const bad = transport((data) => {
        if (data.dimension.geo.category.index.ES === 0)
          data.value[1] = "not numeric";
        return data;
      });
      await assert.rejects(
        importHicp(client, { ...options, publish: true }, bad, quiet),
        /invalid_value/,
      );
      assert.equal(await count(client, "observation"), 0);
      const valid = transport((data) => {
        delete data.value[1];
        data.value[2] = null;
        data.status = { 2: "C" };
        return data;
      });
      const result = await importHicp(
        client,
        { ...options, publish: true },
        valid,
        quiet,
      );
      assert.equal(result.metrics.missing, 2);
      assert.equal(result.metrics.suppressed, 2);
      await client.query("RESET ROLE");
      const role = await runtimeRole(context);
      assert.equal(
        (await asUser(client, role, null, "SELECT * FROM observation"))
          .rowCount,
        6,
      );
      assert.equal(
        (await asUser(client, role, null, "SELECT * FROM import_job")).rowCount,
        0,
      );
      // Broad table grants and a forged identity GUC must not confer the import capability.
      await assert.rejects(
        asUser(
          client,
          role,
          null,
          "INSERT INTO observation_lineage (observation_id,payload_id,content_sha256) VALUES (1,'00000000-0000-4000-8000-000000000001',repeat('a',64))",
        ),
      );
    },
    { seed: false },
  );
});

test("reject unknown official revision reconstruction, duplicate entries, stale and torn source snapshots", async () => {
  await withDatabase(
    async (context) => {
      const { client } = context;
      await importerRole(context);
      await assert.rejects(
        importHicp(
          client,
          { ...options, history: "complete-official" },
          transport(),
          quiet,
        ),
        /official_revision_history_unavailable/,
      );
      assert.equal(await count(client, "import_job"), 0);
      await importHicp(client, options, transport(), quiet);
      await assert.rejects(
        importHicp(
          client,
          options,
          transport((data) => {
            data.updated = "2024-01-01T00:00:00Z";
            return data;
          }),
          quiet,
        ),
        /stale_source_snapshot/,
      );
      await assert.rejects(
        importHicp(
          client,
          options,
          transport((data) => {
            if (data.dimension.geo.category.index.ES === 0)
              data.updated = "2025-02-01T00:00:00Z";
            return data;
          }),
          quiet,
        ),
        /inconsistent_source_snapshot/,
      );
      await assert.rejects(
        importHicp(
          client,
          options,
          transport((data) =>
            JSON.stringify(data).replace('"0":100', '"0":100,"0":101'),
          ),
          quiet,
        ),
        /duplicate_source_key/,
      );
      assert.equal(await count(client, "observation"), 6);
      const metadata = await importHicp(
        client,
        options,
        transport((data) => {
          data.label = "metadata changed";
          return data;
        }),
        quiet,
      );
      assert.equal(metadata.metrics.inserted, 0);
    },
    { seed: false },
  );
});

test("database failure midway through publication rolls back observations/catalog and logs failure", async () => {
  await withDatabase(
    async (context) => {
      const { client } = context;
      await importerRole(context);
      await client.query("RESET ROLE");
      await client.query(
        `CREATE FUNCTION reject_second_country() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.external_series_code='M.I25.TOTAL.ES' THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_country BEFORE INSERT ON series FOR EACH ROW EXECUTE FUNCTION reject_second_country()`,
      );
      const log = [];
      await assert.rejects(
        importHicp(
          client,
          { ...options, publish: true },
          transport(),
          (event) => log.push(event),
        ),
        /database_failure/,
      );
      assert.equal(await count(client, "observation"), 0);
      assert.equal(await count(client, "dataset"), 0);
      assert.equal(await count(client, "observation_lineage"), 0);
      assert.equal(
        (await client.query("SELECT state FROM import_job")).rows[0].state,
        "failed",
      );
      assert.ok(!JSON.stringify(log).includes("fixture failure"));
    },
    { seed: false },
  );
});

test("concurrent invocation fails busy before fetching, releases locks and retries without duplicate revisions", async () => {
  await withDatabase(
    async (context) => {
      const { client, url } = context;
      await importerRole(context);
      const second = new pg.Client({ connectionString: url });
      await second.connect();
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let entered;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      const waiting = transport();
      const original = waiting.fetch;
      let calls = 0;
      waiting.fetch = async (url) => {
        if (++calls === 1) {
          entered();
          await gate;
        }
        return original(url);
      };
      const first = importHicp(client, options, waiting, quiet);
      try {
        await started;
        await assert.rejects(
          importHicp(
            second,
            options,
            {
              sleep: async () => {},
              fetch: async () => {
                throw new Error("must not fetch");
              },
            },
            quiet,
          ),
          /import_busy/,
        );
        release();
        assert.equal((await first).metrics.inserted, 6);
        assert.equal(
          (await importHicp(second, options, transport(), quiet)).metrics
            .inserted,
          0,
        );
        assert.equal(await count(client, "observation"), 6);
      } finally {
        release();
        await first;
        await second.end();
      }
    },
    { seed: false },
  );
});

test("real HTTP fixture transport and multi-chunk range reconcile; late HTTP failure preserves public history", async () => {
  await withDatabase(
    async (context) => {
      const { client } = context;
      await importerRole(context);
      const fixtureTransport = transport();
      let requests = 0,
        fail = false;
      const server = createServer(async (request, response) => {
        requests++;
        if (fail && requests === 4) {
          response.writeHead(400).end();
          return;
        }
        const upstream = await fixtureTransport.fetch(
          "https://ec.europa.eu" + request.url,
        );
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(await upstream.text());
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const liveFixture = {
        sleep: async () => {},
        fetch: async (url, init) =>
          fetch(
            "http://127.0.0.1:" +
              server.address().port +
              new URL(url).pathname +
              new URL(url).search,
            init,
          ),
      };
      const range = {
        ...options,
        from: "2023-01",
        to: "2024-01",
        publish: true,
      };
      try {
        const result = await importHicp(client, range, liveFixture, quiet);
        assert.equal(requests, 4);
        assert.equal(result.metrics.inserted, 26);
        assert.equal(result.metrics.payloads, 4);
        requests = 0;
        fail = true;
        await assert.rejects(
          importHicp(client, range, liveFixture, quiet),
          /http_status/,
        );
        assert.equal(await count(client, "observation"), 26);
        assert.equal(
          (await client.query("SELECT is_public FROM dataset")).rows[0]
            .is_public,
          true,
        );
        assert.equal(
          (
            await client.query(
              "SELECT count(*)::int AS n FROM observation WHERE revision_no<>1",
            )
          ).rows[0].n,
          0,
        );
      } finally {
        server.close();
        await once(server, "close");
      }
    },
    { seed: false },
  );
});
