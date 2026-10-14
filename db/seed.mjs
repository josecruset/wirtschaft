import { readFile } from "node:fs/promises";
import pg from "pg";
const connection = process.env.DATABASE_URL;
if (
  !connection ||
  !/_(test|dev)$/.test(new URL(connection).pathname) ||
  process.env.SEED_FIXTURES !== "1"
)
  throw new Error(
    "Synthetic seed requires SEED_FIXTURES=1 and a dedicated _test or _dev database",
  );
const client = new pg.Client({ connectionString: connection });
await client.connect();
try {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query(
    await readFile(new URL("./seed.sql", import.meta.url), "utf8"),
  );
  await client.query("COMMIT");
  console.log(
    "Synthetic fixture seed complete; no accounts or real statistical data created",
  );
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
