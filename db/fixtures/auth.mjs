import pg from "pg";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { hashPassword } = require("../../apps/api/dist/auth/crypto.js");
const url = process.env.TEST_DATABASE_URL;
if (
  process.env.SEED_FIXTURES !== "1" ||
  !url ||
  !new URL(url).pathname.endsWith("_test")
)
  throw new Error("Dedicated opted-in test database required");
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  for (const [username, email] of [
    ["browser_fixture", "browser@example.invalid"],
    ["formula_fixture", "formula@example.invalid"],
    ["analysis_fixture", "analysis@example.invalid"],
  ])
    await client.query(
      "INSERT INTO app_user(username,email,password_hash,email_verified_at) VALUES($1,$2,$3,now()) ON CONFLICT DO NOTHING",
      [username, email, await hashPassword("Synthetic-Browser-Password-2026")],
    );
  console.log("Synthetic verified browser account fixture ready");
} finally {
  await client.end();
}
