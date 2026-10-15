// Staging only: read mounted secrets inside the process, never into Docker's Env metadata.
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const paths = {
  api: "/app/dist/main.js",
  worker: "/app/dist/main.js",
  bootstrap: "/app/db/bootstrap.mjs",
  importer: "/app/dist/import/cli.js",
};
async function main() {
  const mode = process.argv[2];
  if (!Object.hasOwn(paths, mode)) throw new Error("mode");
  const names =
    mode === "api"
      ? [
          "DATABASE_URL",
          "AUTH_DATABASE_URL",
          "MANIFEST_DATABASE_URL",
          "DASHBOARD_DATABASE_URL",
          "FORMULA_DATABASE_URL",
        ]
      : ["DATABASE_URL"];
  for (const name of names) {
    if (
      process.env[name] ||
      !/^\/run\/secrets\/[a-z_]+$/.test(process.env[name + "_FILE"] ?? "")
    )
      throw new Error("secret input");
    const s = fs.readFileSync(process.env[name + "_FILE"], "utf8").trim();
    if (s.length > 4096 || !s.startsWith("postgresql://") || /[\r\n]/.test(s))
      throw new Error("secret value");
    process.env[name] = s;
  }
  if (mode === "bootstrap") {
    const input = JSON.parse(
      fs.readFileSync("/run/secrets/runtime_passwords", "utf8"),
    );
    const keys = [
      "API",
      "AUTH",
      "MANIFEST",
      "DASHBOARD",
      "FORMULA",
      "WORKER",
      "IMPORTER",
    ].map((s) => s + "_DB_PASSWORD");
    if (Object.keys(input).length !== keys.length)
      throw new Error("password inputs");
    for (const key of keys) {
      if (
        typeof input[key] !== "string" ||
        !/^[A-Za-z0-9_-]{16,128}$/.test(input[key]) ||
        input[key].startsWith("replace-")
      )
        throw new Error("password inputs");
      process.env[key] = input[key];
    }
  }
  process.argv = [process.argv[0], paths[mode], ...process.argv.slice(3)];
  const loaded = await import(pathToFileURL(paths[mode]).href);
  if (mode === "importer") await loaded.main();
}
main().catch(() => {
  console.error("Staging process failed; inspect protected configuration");
  process.exitCode = 1;
});
