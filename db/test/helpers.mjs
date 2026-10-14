import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { migrate } from "../migrate.mjs";
export const connection = process.env.TEST_DATABASE_URL;
if (!connection || !new URL(connection).pathname.endsWith("_test"))
  throw new Error("Use a dedicated TEST_DATABASE_URL ending in _test");
export const ids = {
  source: "00000000-0000-4000-8000-000000000001",
  dataset: "00000000-0000-4000-8000-000000000002",
  indicator: "00000000-0000-4000-8000-000000000003",
  de: "00000000-0000-4000-8000-000000000011",
  es: "00000000-0000-4000-8000-000000000012",
  eu: "00000000-0000-4000-8000-000000000013",
  series: "00000000-0000-4000-8000-000000000101",
  otherSeries: "00000000-0000-4000-8000-000000000102",
};
export const seedSql = await readFile(
  new URL("../seed.sql", import.meta.url),
  "utf8",
);
export async function withDatabase(
  run,
  { seed = true, bootstrapLedger = false } = {},
) {
  const schema = "test_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({ connectionString: connection });
  await admin.connect();
  const url = new URL(connection);
  url.searchParams.set("options", "-c search_path=" + schema + ",public");
  const client = new pg.Client({ connectionString: url.toString() });
  const roles = [];
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    if (bootstrapLedger)
      await admin.query(
        `CREATE TABLE ${schema}._wirtschaft_migrations (name text PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`,
      );
    await migrate(url.toString());
    await client.connect();
    if (seed) await client.query(seedSql);
    await run({ schema, client, url: url.toString(), admin, roles });
  } finally {
    await client.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    for (const role of roles) {
      await admin.query(`DROP OWNED BY ${role}`);
      await admin.query(`DROP ROLE ${role}`);
    }
    await admin.end();
  }
}
export async function users(client) {
  // Deliberately synthetic PHC-shaped strings; no secret/password is generated or usable here.
  const hash =
    "$argon2id$v=19$m=19456,t=2,p=1$" + "A".repeat(16) + "$" + "B".repeat(32);
  const first = (
    await client.query(
      "INSERT INTO app_user (username,email,password_hash) VALUES ($1,$2,$3) RETURNING id",
      ["fixture_alice", "alice@example.invalid", hash],
    )
  ).rows[0].id;
  const second = (
    await client.query(
      "INSERT INTO app_user (username,email,password_hash) VALUES ($1,$2,$3) RETURNING id",
      ["fixture_bob", "bob@example.invalid", hash],
    )
  ).rows[0].id;
  return { first, second, hash };
}
export async function runtimeRole(context) {
  const role = "role_" + randomUUID().replaceAll("-", "");
  await context.admin.query(
    `CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
  );
  context.roles.push(role);
  await context.admin.query(
    `GRANT USAGE ON SCHEMA ${context.schema}, public TO ${role}`,
  );
  await context.admin.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${context.schema} TO ${role}`,
  );
  // Intentionally grant SELECT to credential tables too: RLS must still default-deny them.
  await context.admin.query(
    `GRANT USAGE ON ALL SEQUENCES IN SCHEMA ${context.schema} TO ${role}`,
  );
  return role;
}
export async function asUser(client, role, owner, query, values = []) {
  await client.query("BEGIN");
  try {
    await client.query(`SET LOCAL ROLE ${role}`);
    if (owner)
      await client.query("SELECT set_config('wirtschaft.user_id', $1, true)", [
        owner,
      ]);
    const result = await client.query(query, values);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
