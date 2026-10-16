import pg from "pg";
export const AUTH_FUNCTIONS = [
  "auth_credentials(text)",
  "auth_register(text,text,text,text)",
  "auth_issue_token(text,text,text)",
  "auth_create_session(uuid,text,text,text)",
  "auth_session_lookup(text)",
  "auth_rotate_session(text,text,text,text)",
  "auth_revoke_sessions(text,text,boolean)",
  "auth_consume_token(text,text,text)",
  "auth_mail_register(text,text,text,text,text)",
  "auth_mail_issue(text,text,text,text)",
  "auth_mail_claim(uuid)",
  "auth_mail_finish(uuid,uuid,boolean,text)",
  "auth_mail_stats()",
  "auth_account_export(text,text,text)",
  "auth_close_account(text,text,text)",
];
export async function provisionAuth(connectionString, user, password) {
  if (
    !/^[a-z][a-z0-9_]{2,62}$/.test(user ?? "") ||
    ["wirtschaft_ingest", "wirtschaft_auth_executor"].includes(user) ||
    !/^[A-Za-z0-9_-]{16,128}$/.test(password ?? "") ||
    password.startsWith("replace-")
  )
    throw new Error(
      "Separate protected AUTH_DB_USER/AUTH_DB_PASSWORD required",
    );
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74130607)");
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
        !existing.rolcanlogin)
    )
      throw new Error("Unsafe existing auth role");
    if (!existing)
      await client.query(
        `CREATE ROLE "${user}" LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${password}'`,
      );
    const schema = (await client.query("SELECT current_schema() AS name"))
      .rows[0].name;
    const quoted = '"' + schema.replaceAll('"', '""') + '"';
    await client.query(`GRANT USAGE ON SCHEMA ${quoted} TO "${user}"`);
    for (const signature of AUTH_FUNCTIONS)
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
if (process.argv[1]?.endsWith("provision-auth.mjs"))
  provisionAuth(
    process.env.DATABASE_URL,
    process.env.AUTH_DB_USER,
    process.env.AUTH_DB_PASSWORD,
  )
    .then(() =>
      console.log(
        "Separate authentication capability login ready; existing credentials retained",
      ),
    )
    .catch(() => {
      console.error(
        "Auth role provisioning failed; inspect protected configuration",
      );
      process.exitCode = 1;
    });
