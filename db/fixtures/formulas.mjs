// Dedicated opt-in, synthetic browser fixture; no HTTP import/admin route.
import pg from "pg";
const url = process.env.TEST_DATABASE_URL,
  key = process.env.FORMULA_FIXTURE_KEY,
  action = process.argv[2];
if (
  process.env.SEED_FIXTURES !== "1" ||
  !url ||
  !new URL(url).pathname.endsWith("_test") ||
  !["desktop", "mobile"].includes(key) ||
  !["seed", "correct", "withdraw"].includes(action)
)
  throw new Error("Dedicated opted-in formula test fixture required");
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  const code = "formula-browser-" + key;
  if (action === "seed") {
    const source = (
      await client.query(
        "INSERT INTO data_source(name,homepage_url,license_name,license_url) VALUES($1,'https://example.invalid','Synthetic test only','https://example.invalid/license') RETURNING id",
        [code],
      )
    ).rows[0].id;
    const dataset = (
      await client.query(
        "INSERT INTO dataset(data_source_id,external_code,title,is_public) VALUES($1,$2,'Synthetic formula demonstration, not official statistics',true) RETURNING id",
        [source, code],
      )
    ).rows[0].id;
    const indicator = (
      await client.query(
        "INSERT INTO indicator(code,name,category,canonical_unit,definition) VALUES($1,$2,'Synthetic','index','Synthetic formula fixture, not official data') RETURNING id",
        [code, "Synthetic formula " + key],
      )
    ).rows[0].id;
    const region = (await client.query("SELECT id FROM region WHERE code='DE'"))
      .rows[0].id;
    const series = (
      await client.query(
        "INSERT INTO series(indicator_id,region_id,dataset_id,frequency,unit,base_year) VALUES($1,$2,$3,'M','index',2020) RETURNING id",
        [indicator, region, dataset],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) VALUES($1,'2024-01-01','2024-02-01',100.1234567890,1,'original'),($1,'2024-02-01','2024-03-01',110.1234567890,1,'original')",
      [series],
    );
  } else if (action === "correct") {
    await client.query(
      "INSERT INTO observation(series_id,period_start,period_end,value,revision_no,source_vintage) SELECT s.id,'2024-01-01','2024-02-01',333.1234567890,2,'correction' FROM series s JOIN dataset d ON d.id=s.dataset_id WHERE d.external_code=$1",
      [code],
    );
  } else
    await client.query(
      "UPDATE dataset SET is_public=false WHERE external_code=$1",
      [code],
    );
  await client.query("COMMIT");
  console.log("Synthetic formula fixture step completed");
} catch (e) {
  await client.query("ROLLBACK");
  throw e;
} finally {
  await client.end();
}
