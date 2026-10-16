import { readFileSync } from "node:fs";
import { Client } from "pg";
import { CATALOG, EXPANDED_REVIEW, entry, indicatorCode } from "./expanded";
import { importCatalog, reviewCatalog } from "./catalog-importer";
import { ImportError } from "./source";
async function main() {
  const [action, id, from, to] = process.argv.slice(2);
  if (action === "list") {
    console.log(
      JSON.stringify(
        CATALOG.map((a) => ({
          id: indicatorCode(a),
          name: a.name,
          category: a.category,
          regions: a.regions,
        })),
      ),
    );
    return;
  }
  if (!["import", "publish", "withdraw"].includes(action ?? ""))
    throw new ImportError("explicit_action_required");
  const a = entry(id ?? "");
  const url = process.env.DATABASE_URL_FILE
    ? readFileSync(process.env.DATABASE_URL_FILE, "utf8").trim()
    : process.env.DATABASE_URL;
  if (!url) throw new ImportError("database_configuration");
  const c = new Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
  });
  await c.connect();
  try {
    if (action === "import")
      console.log(
        JSON.stringify({
          id,
          ...(await importCatalog(c, a, {
            from: from ?? "",
            to: to ?? "",
            sourceReview: EXPANDED_REVIEW,
          })),
        }),
      );
    else {
      if (from !== EXPANDED_REVIEW)
        throw new ImportError("source_review_required");
      await reviewCatalog(c, a, from, action === "publish");
      console.log(JSON.stringify({ id, action }));
    }
  } finally {
    await c.end();
  }
}
main().catch((e) => {
  console.error(
    JSON.stringify({
      error: e instanceof ImportError ? e.code : "catalog_operation_failed",
    }),
  );
  process.exitCode = 1;
});
