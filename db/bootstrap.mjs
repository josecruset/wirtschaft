import { provisionOperations } from "./provision-operations.mjs";
import { provisionFormula } from "./provision-formula.mjs";
import { migrate } from "./migrate.mjs";
import { provisionPublicApi } from "./provision-api.mjs";
import { provisionAuth } from "./provision-auth.mjs";
import { provisionManifest } from "./provision-manifest.mjs";
import { provisionDashboard } from "./provision-dashboard.mjs";
try {
  const roles = [
    "API",
    "AUTH",
    "MANIFEST",
    "DASHBOARD",
    "FORMULA",
    ...(process.env.WORKER_DB_USER ? ["WORKER"] : []),
    ...(process.env.IMPORTER_DB_USER ? ["IMPORTER"] : []),
  ].map((n) => process.env[n + "_DB_USER"]);
  if (
    roles.some((r) => !r) ||
    new Set(roles).size !== roles.length ||
    roles.includes(new URL(process.env.DATABASE_URL).username)
  )
    throw new Error("Distinct bootstrap and runtime principals required");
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
  if (
    [process.env.API_DB_USER, process.env.AUTH_DB_USER].includes(
      process.env.MANIFEST_DB_USER,
    )
  )
    throw new Error("Distinct manifest role required");
  await provisionManifest(
    process.env.DATABASE_URL,
    process.env.MANIFEST_DB_USER,
    process.env.MANIFEST_DB_PASSWORD,
  );
  if (
    [
      process.env.API_DB_USER,
      process.env.AUTH_DB_USER,
      process.env.MANIFEST_DB_USER,
    ].includes(process.env.DASHBOARD_DB_USER)
  )
    throw new Error("Distinct dashboard role required");
  await provisionDashboard(
    process.env.DATABASE_URL,
    process.env.DASHBOARD_DB_USER,
    process.env.DASHBOARD_DB_PASSWORD,
  );
  if (
    [
      process.env.API_DB_USER,
      process.env.AUTH_DB_USER,
      process.env.MANIFEST_DB_USER,
      process.env.DASHBOARD_DB_USER,
    ].includes(process.env.FORMULA_DB_USER)
  )
    throw new Error("Distinct formula role required");
  await provisionFormula(
    process.env.DATABASE_URL,
    process.env.FORMULA_DB_USER,
    process.env.FORMULA_DB_PASSWORD,
  );
  if (process.env.WORKER_DB_USER)
    await provisionOperations(process.env.DATABASE_URL, {
      worker: process.env.WORKER_DB_USER,
      workerPassword: process.env.WORKER_DB_PASSWORD,
      importer: process.env.IMPORTER_DB_USER,
      importerPassword: process.env.IMPORTER_DB_PASSWORD,
    });
  console.log("Migrations and separate public/authentication roles ready");
} catch {
  console.error(
    "Database bootstrap failed; inspect protected configuration and reviewed migrations",
  );
  process.exitCode = 1;
}
