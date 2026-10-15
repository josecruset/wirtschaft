// Synthetic economic/demographic/social fixtures only; no network or official claims.
import pg from "pg";
import { pathToFileURL } from "node:url";
export async function crossAnalysisFixtures(client) {
  const existing = (
    await client.query(
      "SELECT id FROM dataset WHERE external_code='synthetic-cross-analysis' ",
    )
  ).rows[0];
  if (existing)
    return (
      await client.query(
        "SELECT id,external_series_code AS key FROM series WHERE dataset_id=$1 ORDER BY external_series_code",
        [existing.id],
      )
    ).rows;
  const source = (
    await client.query(
      "INSERT INTO data_source(name,homepage_url,license_name,license_url) VALUES('Synthetic cross-domain test source','https://example.invalid','Synthetic fixtures only','https://example.invalid/license') RETURNING id",
    )
  ).rows[0].id;
  const dataset = (
    await client.query(
      "INSERT INTO dataset(data_source_id,external_code,title,description,is_public) VALUES($1,'synthetic-cross-analysis','Synthetic cross-domain demonstration — NOT official statistics','Invented test values; no findings about real populations.',true) RETURNING id",
      [source],
    )
  ).rows[0].id;
  const region = (
    await client.query(
      "INSERT INTO region(code,name,kind) VALUES('XTEST','Synthetic territory','country') ON CONFLICT(code) DO UPDATE SET name=excluded.name RETURNING id",
    )
  ).rows[0].id;
  const specs = [
    [
      "births",
      "Synthetic births",
      "demography",
      "persons",
      "M",
      "quantity",
      "ordinary",
      "total",
      "1",
      null,
      "none",
    ],
    [
      "crime",
      "Synthetic theft",
      "social",
      "events",
      "M",
      "quantity",
      "ordinary",
      "total",
      "1",
      null,
      "none",
    ],
    [
      "population",
      "Synthetic population average",
      "demography",
      "persons",
      "M",
      "quantity",
      "population",
      "average",
      "1",
      null,
      "none",
    ],
    [
      "stock",
      "Synthetic pension beneficiaries",
      "social",
      "persons",
      "M",
      "quantity",
      "ordinary",
      "end",
      "1",
      null,
      "none",
    ],
    [
      "spending",
      "Synthetic public spending",
      "economic",
      "thousand EUR",
      "M",
      "currency",
      "ordinary",
      "total",
      "1000",
      "EUR",
      "nominal",
    ],
    [
      "gdp",
      "Synthetic GDP",
      "economic",
      "million EUR",
      "M",
      "currency",
      "gdp",
      "total",
      "1000000",
      "EUR",
      "nominal",
    ],
    [
      "unemployment",
      "Synthetic unemployment rate",
      "economic",
      "percent",
      "M",
      "rate",
      "ordinary",
      "average",
      "1",
      null,
      "none",
    ],
    [
      "annual",
      "Synthetic annual births",
      "demography",
      "persons",
      "Y",
      "quantity",
      "ordinary",
      "total",
      "1",
      null,
      "none",
    ],
    [
      "quarterly",
      "Synthetic quarterly births",
      "demography",
      "persons",
      "Q",
      "quantity",
      "ordinary",
      "total",
      "1",
      null,
      "none",
    ],
    [
      "prices",
      "Synthetic price index",
      "economic",
      "index",
      "M",
      "index",
      "price_index",
      "index",
      "1",
      null,
      "none",
    ],
  ];
  const rows = [];
  for (const [
    key,
    name,
    category,
    unit,
    frequency,
    kind,
    role,
    periodBasis,
    scale,
    currency,
    priceBasis,
  ] of specs) {
    const indicator = (
      await client.query(
        "INSERT INTO indicator(code,name,category,canonical_unit,definition) VALUES($1,$2,$3,$4,$5) RETURNING id",
        [
          "SYNTHETIC_CROSS_" + key,
          name,
          category,
          unit,
          "Synthetic definition for " +
            key +
            "; invented fixture, not official statistics.",
        ],
      )
    ).rows[0].id;
    const id = (
      await client.query(
        "INSERT INTO series(indicator_id,region_id,dataset_id,external_series_code,frequency,unit,base_year) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [
          indicator,
          region,
          dataset,
          key,
          frequency,
          unit,
          key === "prices" ? 2020 : null,
        ],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO series_semantics(series_id,metadata) VALUES($1,$2)",
      [
        id,
        {
          kind,
          role,
          periodBasis,
          scale,
          currency,
          priceBasis,
          citation:
            "Operator-reviewed synthetic fixture for tests only; all denominators refer to XTEST resident population, calendar coverage and nominal EUR as indicated.",
        },
      ],
    );
    const months = frequency === "Y" ? 12 : frequency === "Q" ? 3 : 1;
    for (let i = 0; i < 48; i += months) {
      const start = new Date(Date.UTC(2021 + Math.floor(i / 12), i % 12, 1)),
        end = new Date(
          Date.UTC(2021 + Math.floor((i + months) / 12), (i + months) % 12, 1),
        );
      const value =
        key === "population"
          ? 1000 + i
          : key === "gdp"
            ? 10 + i
            : key === "spending"
              ? 100 + i * 3
              : key === "crime"
                ? 50 + (i % 7) * 4 + i
                : key === "prices"
                  ? 100 + i * 0.5
                  : key === "unemployment"
                    ? 5 + (i % 5) / 10
                    : 100 + i * 2;
      await client.query(
        "INSERT INTO observation(series_id,period_start,period_end,value,data_status,status_reason,revision_no,source_vintage) VALUES($1,$2,$3,$4,$5,$6,1,'synthetic-original')",
        [
          id,
          start.toISOString().slice(0, 10),
          end.toISOString().slice(0, 10),
          key === "crime" && i === 5 ? null : String(value),
          key === "crime" && i === 5 ? "suppressed" : "final",
          key === "crime" && i === 5 ? "Synthetic suppressed cell" : null,
        ],
      );
    }
    rows.push({ id, key });
  }
  return rows;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const url = process.env.TEST_DATABASE_URL;
  if (
    process.env.SEED_FIXTURES !== "1" ||
    !url ||
    !new URL(url).pathname.endsWith("_test")
  )
    throw new Error("Opt-in dedicated _test database required");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("BEGIN");
    await crossAnalysisFixtures(c);
    await c.query("COMMIT");
    console.log("Synthetic cross-domain fixture published; NOT official data");
  } finally {
    await c.end();
  }
}
