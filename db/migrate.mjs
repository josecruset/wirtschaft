import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import pg from "pg";
export async function migrate(
  connectionString,
  directory = fileURLToPath(new URL("./migrations/", import.meta.url)),
) {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const files = (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (files.some((name) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(name)))
    throw new Error("Invalid migration filename");
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '30s'");
    await client.query("SELECT pg_advisory_xact_lock(74130603)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS _wirtschaft_migrations (name text PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const applied = await client.query(
      "SELECT name, checksum FROM _wirtschaft_migrations ORDER BY name",
    );
    if (applied.rows.some((row) => !files.includes(row.name)))
      throw new Error("Applied migration is missing");
    let count = 0;
    for (const name of files) {
      const sql = await readFile(resolve(directory, name), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const previous = applied.rows.find((row) => row.name === name);
      if (previous) {
        if (previous.checksum !== checksum)
          throw new Error("Applied migration checksum changed");
        continue;
      }
      if (applied.rows.some((row) => row.name > name))
        throw new Error("Out-of-order migration");
      // Migration SQL is trusted, reviewed repository code; no user input is accepted here.
      // Transaction control belongs to the runner, never to individual migration files.
      if (/\b(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql))
        throw new Error("Migration contains transaction control");
      await client.query(sql);
      await client.query(
        "INSERT INTO _wirtschaft_migrations (name, checksum) VALUES ($1, $2)",
        [name, checksum],
      );
      count++;
    }
    await client.query("COMMIT");
    return count;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  migrate(process.env.DATABASE_URL)
    .then((count) =>
      console.log(
        `Applied ${count} migrations; application schema is deferred to issue #4`,
      ),
    )
    .catch(() => {
      console.error(
        "Migration failed; inspect configuration and reviewed migration files",
      );
      process.exitCode = 1;
    });
}
