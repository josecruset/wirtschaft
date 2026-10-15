// Separate schema-operator action; NEVER called by importer/startup. Owner approval required outside isolated tests.
import { createRequire } from "node:module";
import pg from "pg";
const require = createRequire(import.meta.url);
const { FAMILIES } = require("../apps/worker/dist/import/families.js");
export async function reviewOfficialFamily(
  client,
  family,
  { sourceReview, publish = false, withdraw = false } = {},
) {
  const a = Object.hasOwn(FAMILIES, family) ? FAMILIES[family] : null;
  if (!a || sourceReview !== a.review || publish === withdraw)
    throw new Error(
      "Explicit reviewed family and publication OR withdrawal required",
    );
  await client.query("BEGIN");
  try {
    const role = (
      await client.query(
        "SELECT is_import_operator() AS ingest, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser",
      )
    ).rows[0];
    if (role.ingest && !role.superuser)
      throw new Error(
        "Use a separate schema operator, not importer credentials",
      );
    const d = (
      await client.query(
        "SELECT d.id,d.source_url,d.methodology_url,d.last_imported_at,s.license_name,s.license_url,s.homepage_url FROM dataset d JOIN data_source s ON s.id=d.data_source_id WHERE s.name=$1 AND d.external_code=$2 FOR UPDATE OF d,s",
        [a.source, a.catalogCode ?? a.dataset],
      )
    ).rows[0];
    if (
      !d ||
      (publish &&
        (d.license_name !== a.licenseName ||
          d.license_url !== a.license ||
          d.homepage_url !== a.homepage ||
          d.source_url !== a.doi ||
          d.methodology_url !== a.metadata ||
          !d.last_imported_at))
    )
      throw new Error(
        "Source rights changed; withdraw directly and re-review before publication",
      );
    if (publish) {
      const rows = (
        await client.query(
          "SELECT s.*,i.definition,i.code indicator_code,r.code region_code FROM series s JOIN indicator i ON i.id=s.indicator_id JOIN region r ON r.id=s.region_id WHERE s.dataset_id=$1 FOR UPDATE OF s",
          [d.id],
        )
      ).rows;
      if (
        rows.length !== a.regions.length ||
        new Set(rows.map((s) => s.region_code)).size !== a.regions.length ||
        rows.some(
          (s) =>
            s.indicator_code !== a.indicator ||
            !a.regions.includes(s.region_code) ||
            s.first_available === null ||
            s.last_available === null ||
            s.unit !== a.unit ||
            s.methodology_variant !== a.method ||
            s.definition !== a.definition ||
            s.frequency !== (a.annual ? "Y" : "M") ||
            s.seasonal_adjustment !== a.adjustment ||
            s.base_year !== a.baseYear ||
            s.time_zone !== "UTC",
        )
      )
        throw new Error("Source semantics changed or incomplete import");
      // Jan-1 population is a start stock: formula-v1 has no start periodBasis.
      // Deliberately do not misclassify it as average population or an end stock.
      if (family !== "population")
        for (const s of rows)
          await client.query(
            `INSERT INTO series_semantics(series_id,metadata) VALUES($1,$2) ON CONFLICT(series_id) DO UPDATE SET metadata=EXCLUDED.metadata`,
            [
              s.id,
              {
                kind: "rate",
                role: "ordinary",
                currency: null,
                scale: "1",
                priceBasis: "none",
                periodBasis: "average",
                citation: `Operator source review ${a.review}: ${a.metadata}; ${a.method}. Rate over source reference period; not additive, not a per-capita/GDP/deflator denominator.`,
              },
            ],
          );
    }
    await client.query("UPDATE dataset SET is_public=$2 WHERE id=$1", [
      d.id,
      publish,
    ]);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const [family, review, action] = process.argv.slice(2);
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try {
    if (!process.env.DATABASE_URL || !["publish", "withdraw"].includes(action))
      throw new Error("configuration");
    await c.connect();
    await reviewOfficialFamily(c, family, {
      sourceReview: review,
      publish: action === "publish",
      withdraw: action === "withdraw",
    });
    console.log("Operator review applied");
  } catch {
    console.error(
      "Review failed; inspect family, operator privileges, license and methodology",
    );
    process.exitCode = 1;
  } finally {
    await c.end();
  }
}
