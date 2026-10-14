import { migrate } from "./migrate.mjs";
import { provisionPublicApi } from "./provision-api.mjs";
import { provisionAuth } from "./provision-auth.mjs";
try {
  await migrate(process.env.DATABASE_URL);
  await provisionPublicApi(
    process.env.DATABASE_URL,
    process.env.API_DB_USER,
    process.env.API_DB_PASSWORD,
  );
  if (process.env.AUTH_DB_USER === process.env.API_DB_USER)
    throw new Error("Distinct runtime roles required");
  await provisionAuth(
    process.env.DATABASE_URL,
    process.env.AUTH_DB_USER,
    process.env.AUTH_DB_PASSWORD,
  );
  console.log("Migrations and separate public/authentication roles ready");
} catch {
  console.error(
    "Database bootstrap failed; inspect protected configuration and reviewed migrations",
  );
  process.exitCode = 1;
}
