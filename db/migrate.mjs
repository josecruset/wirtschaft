import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import pg from "pg";
import { assertNoTransactionControl } from "./sql-statements.mjs";
const defaultDirectory = fileURLToPath(
  new URL("./migrations/", import.meta.url),
);
async function readMigrations(directory) {
  const names = (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (names.some((name) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(name)))
    throw new Error("Invalid migration filename");
  const downNames = (
    await readdir(resolve(directory, "down")).catch((error) => {
      if (error.code === "ENOENT" && names.length === 0) return [];
      throw error;
    })
  )
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (JSON.stringify(names) !== JSON.stringify(downNames))
    throw new Error("Every migration needs a matching rollback file");
  if (new Set(names.map((name) => name.slice(0, 4))).size !== names.length)
    throw new Error("Duplicate migration version");
  return Promise.all(
    names.map(async (name) => {
      const up = await readFile(resolve(directory, name), "utf8");
      const down = await readFile(resolve(directory, "down", name), "utf8");
      assertNoTransactionControl(up);
      assertNoTransactionControl(down);
      const hash = (text) => createHash("sha256").update(text).digest("hex");
      return { name, up, down, checksum: hash(up), down_checksum: hash(down) };
    }),
  );
}
async function transaction(connectionString, run) {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '30s'");
    await client.query("SELECT pg_advisory_xact_lock(74130603)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS _wirtschaft_migrations (name text PRIMARY KEY, checksum char(64) NOT NULL, down_checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    // The merged bootstrap ledger is empty; never invent rollback checksums for applied legacy files.
    await client.query(
      "ALTER TABLE _wirtschaft_migrations ADD COLUMN IF NOT EXISTS down_checksum char(64)",
    );
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}
async function verifyLedger(client, migrations) {
  const { rows } = await client.query(
    "SELECT name, checksum, down_checksum FROM _wirtschaft_migrations ORDER BY name",
  );
  for (const [index, row] of rows.entries()) {
    const file = migrations[index];
    if (!migrations.some((migration) => migration.name === row.name))
      throw new Error("Applied migration is missing");
    if (!file || file.name !== row.name)
      throw new Error("Out-of-order migration");
    if (
      file.checksum !== row.checksum ||
      file.down_checksum !== row.down_checksum
    )
      throw new Error("Applied migration checksum changed");
  }
  await client.query(
    "ALTER TABLE _wirtschaft_migrations ALTER COLUMN down_checksum SET NOT NULL",
  );
  return rows;
}
export async function migrate(connectionString, directory = defaultDirectory) {
  const migrations = await readMigrations(directory);
  return transaction(connectionString, async (client) => {
    const applied = await verifyLedger(client, migrations);
    for (const file of migrations.slice(applied.length)) {
      await client.query(file.up);
      await client.query(
        "INSERT INTO _wirtschaft_migrations (name, checksum, down_checksum) VALUES ($1, $2, $3)",
        [file.name, file.checksum, file.down_checksum],
      );
    }
    return migrations.length - applied.length;
  });
}
export async function rollback(
  connectionString,
  expectedName,
  directory = defaultDirectory,
) {
  if (!expectedName)
    throw new Error("Explicit latest migration name is required for rollback");
  const migrations = await readMigrations(directory);
  return transaction(connectionString, async (client) => {
    const applied = await verifyLedger(client, migrations);
    const latest = applied.at(-1);
    if (!latest || latest.name !== expectedName)
      throw new Error(
        "Rollback must name exactly the latest applied migration",
      );
    const file = migrations.find((item) => item.name === latest.name);
    await client.query(file.down);
    await client.query("DELETE FROM _wirtschaft_migrations WHERE name = $1", [
      latest.name,
    ]);
    return latest.name;
  });
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const operation = process.argv[2] ?? "up";
  const task =
    operation === "up"
      ? migrate(process.env.DATABASE_URL)
      : operation === "down"
        ? rollback(process.env.DATABASE_URL, process.argv[3])
        : Promise.reject(new Error("Unknown migration operation"));
  task
    .then((result) => console.log(`Migration ${operation} complete: ${result}`))
    .catch(() => {
      console.error(
        "Migration failed; inspect configuration and reviewed migration files",
      );
      process.exitCode = 1;
    });
}
