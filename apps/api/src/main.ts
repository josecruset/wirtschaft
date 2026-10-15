import { createApp } from "./app";
async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  if (!process.env.AUTH_DATABASE_URL || !process.env.AUTH_PUBLIC_ORIGIN)
    throw new Error("Explicit independent auth configuration required");
  if (
    new URL(process.env.AUTH_DATABASE_URL).username ===
    new URL(process.env.DATABASE_URL).username
  )
    throw new Error("Distinct runtime database principals required");
  if (
    !process.env.MANIFEST_DATABASE_URL ||
    [process.env.DATABASE_URL, process.env.AUTH_DATABASE_URL].some(
      (url) =>
        new URL(url!).username ===
        new URL(process.env.MANIFEST_DATABASE_URL!).username,
    )
  )
    throw new Error("Independent manifest configuration required");
  if (
    !process.env.DASHBOARD_DATABASE_URL ||
    [
      process.env.DATABASE_URL,
      process.env.AUTH_DATABASE_URL,
      process.env.MANIFEST_DATABASE_URL,
    ].some(
      (url) =>
        new URL(url!).username ===
        new URL(process.env.DASHBOARD_DATABASE_URL!).username,
    )
  )
    throw new Error("Independent dashboard configuration required");
  if (
    !process.env.FORMULA_DATABASE_URL ||
    [
      process.env.DATABASE_URL,
      process.env.AUTH_DATABASE_URL,
      process.env.MANIFEST_DATABASE_URL,
      process.env.DASHBOARD_DATABASE_URL,
    ].some(
      (url) =>
        new URL(url!).username ===
        new URL(process.env.FORMULA_DATABASE_URL!).username,
    )
  )
    throw new Error("Independent formula configuration required");
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid PORT");
  const app = await createApp();
  await app.listen(port, "0.0.0.0");
}
main().catch(() => {
  console.error("API startup failed; check configuration");
  process.exitCode = 1;
});
