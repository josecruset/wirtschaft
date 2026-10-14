import { migrate } from "./migrate.mjs";
import { provisionPublicApi } from "./provision-api.mjs";
try {
  await migrate(process.env.DATABASE_URL);
  await provisionPublicApi(
    process.env.DATABASE_URL,
    process.env.API_DB_USER,
    process.env.API_DB_PASSWORD,
  );
  console.log("Migrations and separate public API role ready");
} catch {
  console.error(
    "Database bootstrap failed; inspect protected configuration and reviewed migrations",
  );
  process.exitCode = 1;
}
