import pg from "pg";
export const DASHBOARD_FUNCTIONS = [
  "dashboard_operation(text,text,text,uuid,integer,jsonb)",
  "dashboard_resolve(text,uuid,integer,boolean)",
];
export async function provisionDashboard(connectionString, user, password) {
  if (
    !/^[a-z][a-z0-9_]{2,62}$/.test(user ?? "") ||
    [
      "wirtschaft_ingest",
      "wirtschaft_auth_executor",
      "wirtschaft_dashboard_executor",
      "wirtschaft_manifest_executor",
    ].includes(user) ||
    !/^[A-Za-z0-9_-]{16,128}$/.test(password ?? "") ||
    password.startsWith("replace-")
  )
    throw new Error(
      "Separate protected DASHBOARD_DB_USER/DASHBOARD_DB_PASSWORD required",
    );
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74130609)");
    const existing = (
      await client.query("SELECT * FROM pg_roles WHERE rolname=$1", [user])
    ).rows[0];
    if (
      existing &&
      (existing.rolsuper ||
        existing.rolbypassrls ||
        existing.rolcreaterole ||
        existing.rolcreatedb ||
        existing.rolreplication ||
        !existing.rolcanlogin ||
        existing.rolinherit)
    )
      throw new Error("Unsafe existing dashboard role");
    if (!existing)
      await client.query(
        `CREATE ROLE "${user}" LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${password}'`,
      );
    const schema = (await client.query("SELECT current_schema() AS name"))
      .rows[0].name;
    const quoted = '"' + schema.replaceAll('"', '""') + '"';
    await client.query(`GRANT USAGE ON SCHEMA ${quoted} TO "${user}"`);
    for (const signature of DASHBOARD_FUNCTIONS)
      await client.query(
        `GRANT EXECUTE ON FUNCTION ${quoted}.${signature} TO "${user}"`,
      );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}
if (process.argv[1]?.endsWith("provision-dashboard.mjs"))
  provisionDashboard(
    process.env.DATABASE_URL,
    process.env.DASHBOARD_DB_USER,
    process.env.DASHBOARD_DB_PASSWORD,
  )
    .then(() =>
      console.log(
        "Separate dashboard capability login ready; existing credentials retained",
      ),
    )
    .catch(() => {
      console.error(
        "Dashboard role provisioning failed; inspect protected configuration",
      );
      process.exitCode = 1;
    });
