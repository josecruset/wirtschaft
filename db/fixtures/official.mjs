// Retained REAL public statistical measurements, not invented observations. Isolated test DBs only.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {
  importOfficial,
  importHicp,
} = require("../../apps/worker/dist/import/importer.js");
const { FAMILIES, SOURCE_REVIEW } = {
  ...require("../../apps/worker/dist/import/families.js"),
  ...require("../../apps/worker/dist/import/source.js"),
};
const inventory = JSON.parse(
  await readFile(
    new URL("../../docs/sources/retrieval-inventory.json", import.meta.url),
    "utf8",
  ),
);
export function officialTransport(transform = (raw) => raw) {
  return {
    sleep: async () => {},
    fetch: async (url) => {
      const match = inventory.records.find((r) => r.url === url);
      if (!match) throw new Error("No retained source response");
      const raw = await readFile(
        new URL("../../docs/sources/" + match.fixture, import.meta.url),
        "utf8",
      );
      return new Response(transform(raw, url), {
        headers: { "content-type": "application/json" },
      });
    },
  };
}
export async function officialFixtures(
  client,
  { live = false, includeHicp = false } = {},
) {
  const database = (await client.query("SELECT current_database() AS name"))
    .rows[0].name;
  if (!database.endsWith("_test"))
    throw new Error(
      "Official acceptance data requires isolated _test database",
    );
  const result = [];
  for (const family of Object.keys(FAMILIES)) {
    const a = FAMILIES[family],
      opts = {
        from: a.annual ? "2021" : "2024-01",
        to: a.annual ? "2024" : "2024-12",
        sourceReview: a.review,
        history: "retained-snapshots",
      };
    result.push({
      family,
      ...(await importOfficial(
        client,
        family,
        opts,
        live ? undefined : officialTransport(),
        () => {},
      )),
    });
  }
  if (includeHicp)
    result.push({
      family: "hicp",
      ...(await importHicp(
        client,
        {
          from: "2024-01",
          to: "2024-12",
          sourceReview: SOURCE_REVIEW,
          history: "retained-snapshots",
        },
        undefined,
        () => {},
      )),
    });
  return result;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  if (process.env.SEED_FIXTURES !== "1" || !process.env.TEST_DATABASE_URL)
    throw new Error("Explicit test fixture opt-in required");
  const { default: pg } = await import("pg");
  const { reviewOfficialFamily } =
    await import("../review-official-family.mjs");
  const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await c.connect();
  try {
    await officialFixtures(c);
    for (const f of Object.keys(FAMILIES))
      await reviewOfficialFamily(c, f, {
        sourceReview: FAMILIES[f].review,
        publish: true,
      });
    console.log(
      "Published retained REAL official source snapshots in isolated test database only",
    );
  } finally {
    await c.end();
  }
}
