import pg from "pg";
export async function provisionPublicApi(connectionString, user, password) {
  if (
    !/^[a-z][a-z0-9_]{2,62}$/.test(user ?? "") ||
    user === "wirtschaft_ingest" ||
    !/^[A-Za-z0-9_-]{16,128}$/.test(password ?? "") ||
    password.startsWith("replace-")
  )
    throw new Error(
      "Provide separate protected API_DB_USER/API_DB_PASSWORD inputs",
    );
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74130606)");
    const existing = (
      await client.query("SELECT * FROM pg_roles WHERE rolname=$1", [user])
    ).rows[0];
    if (existing) {
      if (
        existing.rolsuper ||
        existing.rolbypassrls ||
        existing.rolcreaterole ||
        existing.rolcreatedb ||
        existing.rolreplication ||
        !existing.rolcanlogin
      )
        throw new Error("Refusing unsafe existing API role");
      // Existing credentials are not silently rotated. Readiness verifies the configured login.
    } else {
      // Both identifiers and credential characters were allowlisted above; never log this SQL.
      await client.query(
        `CREATE ROLE "${user}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`,
      );
    }
    const schema = (await client.query("SELECT current_schema() AS name"))
      .rows[0].name;
    const identifier = '"' + schema.replaceAll('"', '""') + '"';
    await client.query(`GRANT USAGE ON SCHEMA ${identifier} TO "${user}"`);
    await client.query(
      `GRANT SELECT ON indicator,region,data_source,dataset,series,observation,observation_latest,public_observation_provenance,public_series_semantics TO "${user}"`,
    );
    await client.query(
      `ALTER ROLE "${user}" SET default_transaction_read_only=on`,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}
if (process.argv[1]?.endsWith("provision-api.mjs")) {
  provisionPublicApi(
    process.env.DATABASE_URL,
    process.env.API_DB_USER,
    process.env.API_DB_PASSWORD,
  )
    .then(() =>
      console.log("Public API role provisioned; existing credentials retained"),
    )
    .catch(() => {
      console.error(
        "API role provisioning failed; check protected configuration and grants",
      );
      process.exitCode = 1;
    });
}
