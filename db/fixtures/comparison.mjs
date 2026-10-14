// Synthetic local/CI fixtures only. Never invoked by application startup.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
const require = createRequire(import.meta.url);
const { importHicp } = require("../../apps/worker/dist/import/importer.js");
const { SOURCE_REVIEW } = require("../../apps/worker/dist/import/source.js");
const { transport } = require("../../apps/worker/test/hicp-fixture.cjs");
export async function comparisonFixtures(client) {
  await client.query(
    await readFile(
      new URL("../provision-import-role.sql", import.meta.url),
      "utf8",
    ),
  );
  const batch = await importHicp(
    client,
    {
      from: "2024-01",
      to: "2024-05",
      sourceReview: SOURCE_REVIEW,
      history: "retained-snapshots",
      publish: true,
    },
    transport((data, query) => {
      if (query.get("geo") === "ES") {
        for (const key of Object.keys(data.value)) data.value[key] += 10;
        data.value[1] = null;
        data.status = { 1: "C" };
      }
      return data;
    }),
    () => {},
  );
  await client.query(
    "UPDATE dataset SET title='Synthetic HICP demonstration — not official measurements', description='Public synthetic DE/ES fixture for local UI tests. Not an official Eurostat dataset snapshot.' WHERE id=$1",
    [batch.datasetId],
  );
  return (
    await client.query(
      "SELECT s.id,r.code FROM series s JOIN region r ON r.id=s.region_id WHERE s.dataset_id=$1 ORDER BY r.code",
      [batch.datasetId],
    )
  ).rows;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const url = process.env.TEST_DATABASE_URL;
  if (
    process.env.SEED_FIXTURES !== "1" ||
    !url ||
    !new URL(url).pathname.endsWith("_test")
  )
    throw new Error(
      "Explicit SEED_FIXTURES=1 and dedicated TEST_DATABASE_URL ending in _test required",
    );
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await comparisonFixtures(client);
    console.log(
      "Published synthetic DE/ES comparison fixture (not official measurements)",
    );
  } finally {
    await client.end();
  }
}
