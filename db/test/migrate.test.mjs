import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrate, rollback } from "../migrate.mjs";
const connection = process.env.TEST_DATABASE_URL;
if (!connection || !new URL(connection).pathname.endsWith("_test"))
  throw new Error(
    "TEST_DATABASE_URL must name a dedicated database ending in _test",
  );
test("real PostgreSQL: empty bootstrap, concurrent reruns, checksum protection and atomic failure", async () => {
  const schema = "test_" + randomUUID().replaceAll("-", "");
  const directory = await mkdtemp(join(tmpdir(), "wirtschaft-migrate-"));
  const client = new pg.Client({ connectionString: connection });
  await client.connect();
  const url = new URL(connection);
  url.searchParams.set("options", "-c search_path=" + schema);
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await mkdir(join(directory, "down"));
    assert.equal(await migrate(url.toString(), directory), 0);
    const tables = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1",
      [schema],
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name),
      ["_wirtschaft_migrations"],
    );
    await writeFile(
      join(directory, "down", "0001_fixture.sql"),
      "DROP TABLE fixture;",
    );
    await writeFile(
      join(directory, "0001_fixture.sql"),
      "CREATE TABLE fixture (id integer PRIMARY KEY);",
    );
    assert.deepEqual(
      (
        await Promise.all([
          migrate(url.toString(), directory),
          migrate(url.toString(), directory),
        ])
      ).sort(),
      [0, 1],
    );
    await writeFile(
      join(directory, "0001_fixture.sql"),
      "CREATE TABLE changed (id integer);",
    );
    await assert.rejects(migrate(url.toString(), directory), /checksum/);
    await writeFile(
      join(directory, "0001_fixture.sql"),
      "CREATE TABLE fixture (id integer PRIMARY KEY);",
    );
    await writeFile(join(directory, "down", "0002_bad.sql"), "SELECT 1;");
    await writeFile(
      join(directory, "0002_bad.sql"),
      "CREATE TABLE rollback_fixture (id integer); SELECT invalid_column;",
    );
    await assert.rejects(migrate(url.toString(), directory));
    const rollbackState = await client.query("SELECT to_regclass($1) AS name", [
      schema + ".rollback_fixture",
    ]);
    assert.equal(rollbackState.rows[0].name, null);
    await rm(join(directory, "0002_bad.sql"));
    await rm(join(directory, "down", "0002_bad.sql"));
    await writeFile(join(directory, "0000_older.sql"), "SELECT 1;");
    await writeFile(join(directory, "down", "0000_older.sql"), "SELECT 1;");
    await assert.rejects(migrate(url.toString(), directory), /Out-of-order/);
    await rm(join(directory, "0000_older.sql"));
    await rm(join(directory, "down", "0000_older.sql"));
    await writeFile(join(directory, "0002_unsafe.sql"), "COMMIT;");
    await writeFile(join(directory, "down", "0002_unsafe.sql"), "SELECT 1;");
    await assert.rejects(
      migrate(url.toString(), directory),
      /transaction control/,
    );
    await rm(join(directory, "0002_unsafe.sql"));
    await rm(join(directory, "down", "0002_unsafe.sql"));
    await writeFile(join(directory, "down", "0001_fixture.sql"), "SELECT 1;");
    await assert.rejects(
      rollback(url.toString(), "0001_fixture.sql", directory),
      /checksum/,
    );
    await writeFile(
      join(directory, "down", "0001_fixture.sql"),
      "DROP TABLE fixture;",
    );
    await assert.rejects(
      rollback(url.toString(), undefined, directory),
      /Explicit/,
    );
    await writeFile(
      join(directory, "0002_down_failure.sql"),
      "CREATE TABLE preserved (id integer);",
    );
    await writeFile(
      join(directory, "down", "0002_down_failure.sql"),
      "DROP TABLE preserved; SELECT nonexistent_column;",
    );
    assert.equal(await migrate(url.toString(), directory), 1);
    await assert.rejects(
      rollback(url.toString(), "0002_down_failure.sql", directory),
    );
    assert.ok(
      (
        await client.query("SELECT to_regclass($1) AS name", [
          schema + ".preserved",
        ])
      ).rows[0].name,
    );
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS n FROM _wirtschaft_migrations",
        )
      ).rows[0].n,
      2,
    );
    await rm(join(directory, "0001_fixture.sql"));
    await rm(join(directory, "down", "0001_fixture.sql"));
    await assert.rejects(migrate(url.toString(), directory), /missing/);
  } finally {
    await client.query(`DROP SCHEMA ${schema} CASCADE`);
    await client.end();
    await rm(directory, { recursive: true, force: true });
  }
});
