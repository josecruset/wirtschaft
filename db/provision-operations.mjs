import pg from "pg";
import { validateOperationPrivileges } from "./operation-privileges.mjs";
import { readFile } from "node:fs/promises";
// Independent idle-probe and offline import logins. Never give either API capabilities.
export async function provisionOperations(
  url,
  { worker, workerPassword, importer, importerPassword },
) {
  const entries = [
    [worker, workerPassword, false],
    ...(importer ? [[importer, importerPassword, true]] : []),
  ];
  for (const [name, password] of entries)
    if (
      !/^[a-z][a-z0-9_]{2,62}$/.test(name ?? "") ||
      (name.startsWith("wirtschaft_") &&
        [
          "wirtschaft_ingest",
          "wirtschaft_auth_executor",
          "wirtschaft_manifest_executor",
          "wirtschaft_dashboard_executor",
          "wirtschaft_formula_executor",
        ].includes(name)) ||
      !/^[A-Za-z0-9_-]{16,128}$/.test(password ?? "") ||
      password.startsWith("replace-")
    )
      throw new Error("Independent protected operation principals required");
  if (importer === worker) throw new Error("Distinct operation roles required");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(74130611)");
    if (importer) {
      const group = (
        await c.query(
          "SELECT rolsuper,rolcanlogin,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication FROM pg_roles WHERE rolname='wirtschaft_ingest'",
        )
      ).rows[0];
      if (group && Object.values(group).some(Boolean))
        throw new Error("Unsafe import group");
      await c.query(
        await readFile(
          new URL("./provision-import-role.sql", import.meta.url),
          "utf8",
        ),
      );
    }
    for (const [name, password, ingest] of entries) {
      const old = (
        await c.query("SELECT * FROM pg_roles WHERE rolname=$1", [name])
      ).rows[0];
      if (
        old &&
        (old.rolsuper ||
          old.rolbypassrls ||
          old.rolcreaterole ||
          old.rolcreatedb ||
          old.rolreplication ||
          !old.rolcanlogin ||
          old.rolinherit !== ingest)
      )
        throw new Error("Unsafe operation role");
      if (!old)
        await c.query(
          `CREATE ROLE "${name}" LOGIN ${ingest ? "INHERIT" : "NOINHERIT"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${password}'`,
        );
      const memberships = (
        await c.query(
          "SELECT r.rolname,m.admin_option,m.inherit_option FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member WHERE u.rolname=$1",
          [name],
        )
      ).rows;
      if (memberships.some((r) => !ingest || r.rolname !== "wirtschaft_ingest"))
        throw new Error("Unexpected role membership");
      if (memberships.some((r) => r.admin_option || !r.inherit_option))
        throw new Error("Unexpected role administration option");
      if (ingest) await c.query(`GRANT wirtschaft_ingest TO "${name}"`);
    }
    if (importer) {
      const { rows } = await c.query(
        "SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='wirtschaft_ingest'",
      );
      if (rows.length)
        throw new Error("Import group must not inherit another role");
    }
    await validateOperationPrivileges(c, [
      [worker, false],
      ...(importer
        ? [
            [importer, true],
            ["wirtschaft_ingest", true],
          ]
        : []),
    ]);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    await c.end();
  }
}
