import type { Client } from "pg";
import { defaultTransport, retrieve, type Transport } from "./http";
import {
  attribution,
  check,
  DATASET,
  digest,
  DOI,
  ImportError,
  LICENSE_URL,
  METADATA_URL,
  months,
  nextMonth,
  parsePayload,
  type Region,
  SOURCE_REVIEW,
  sourceUrl,
  type StagedObservation,
} from "./source";
export interface ImportOptions {
  from: string;
  to: string;
  sourceReview: string;
  history: string;
  publish?: boolean;
}
export interface Metrics {
  requests: number;
  payloads: number;
  expected: number;
  inserted: number;
  unchanged: number;
  missing: number;
  suppressed: number;
}
interface Batch {
  payloadId: string;
  updated: string;
  rows: StagedObservation[];
}
const LOCK = 74130605;
export async function importHicp(
  client: Client,
  options: ImportOptions,
  transport: Transport = defaultTransport,
  log: (event: object) => void = (event) => console.log(JSON.stringify(event)),
) {
  check(options.sourceReview === SOURCE_REVIEW, "source_review_required");
  check(
    options.history === "retained-snapshots",
    "official_revision_history_unavailable",
  );
  const range = months(options.from, options.to);
  check(
    (await client.query("SELECT is_import_operator() AS allowed")).rows[0]
      .allowed,
    "import_role_required",
  );
  const metrics: Metrics = {
    requests: 0,
    payloads: 0,
    expected: range.length * 2,
    inserted: 0,
    unchanged: 0,
    missing: 0,
    suppressed: 0,
  };
  const jobId: string = (
    await client.query(
      `INSERT INTO import_job (source_code,dataset_code,from_month,to_month,source_review,history_scope,publish_requested)
    VALUES ('ESTAT',$1,$2,$3,$4,$5,$6) RETURNING id`,
      [
        DATASET,
        options.from + "-01",
        options.to + "-01",
        SOURCE_REVIEW,
        options.history,
        options.publish ?? false,
      ],
    )
  ).rows[0].id;
  let locked = false,
    transaction = false;
  log({
    event: "import_started",
    jobId,
    dataset: DATASET,
    from: options.from,
    to: options.to,
  });
  try {
    locked = (
      await client.query("SELECT pg_try_advisory_lock($1) AS locked", [LOCK])
    ).rows[0].locked;
    check(locked, "import_busy");
    const batches: Batch[] = [];
    for (let start = 0; start < range.length; start += 12) {
      const slice = range.slice(start, start + 12);
      for (const region of ["DE", "ES"] as const) {
        check(slice[0] && slice[slice.length - 1], "invalid_range");
        const url = sourceUrl(region, slice[0], slice[slice.length - 1]!);
        const raw = await retrieve(url, transport, (status) => {
          metrics.requests++;
          log({
            event: "import_http",
            jobId,
            region,
            attempt: metrics.requests,
            status,
          });
        });
        // Keep successful raw retrievals even when subsequent records/batches fail validation.
        let parsed: ReturnType<typeof parsePayload> | undefined;
        let validationError: unknown;
        try {
          parsed = parsePayload(raw, region, slice);
        } catch (error) {
          validationError = error;
        }
        const payloadId: string = (
          await client.query(
            `INSERT INTO import_payload (job_id,request_url,region_code,sha256,raw_body,http_status,attribution,license_url,metadata_url,source_updated_at)
          VALUES ($1,$2,$3,$4,$5,200,$6,$7,$8,$9) RETURNING id`,
            [
              jobId,
              url,
              region,
              digest(raw),
              raw,
              attribution(new Date().toISOString().slice(0, 10)),
              LICENSE_URL,
              METADATA_URL,
              parsed?.updated ?? null,
            ],
          )
        ).rows[0].id;
        metrics.payloads++;
        if (validationError) throw validationError;
        check(parsed, "invalid_structure");
        batches.push({ payloadId, ...parsed });
      }
    }
    // A refresh part-way through the batch is not a coherent snapshot. Retry the entire range later.
    check(batches[0], "batch_reconciliation");
    const updated = batches[0].updated;
    check(
      batches.every((batch) => batch.updated === updated),
      "inconsistent_source_snapshot",
    );
    check(
      batches.reduce((count, batch) => count + batch.rows.length, 0) ===
        metrics.expected,
      "batch_reconciliation",
    );
    const latest = (
      await client.query(
        "SELECT max(source_updated_at) AS updated FROM import_job WHERE dataset_code=$1 AND state='succeeded'",
        [DATASET],
      )
    ).rows[0].updated as Date | null;
    check(
      !latest || Date.parse(updated) >= latest.getTime(),
      "stale_source_snapshot",
    );
    await client.query(
      "UPDATE import_job SET state='validated',source_updated_at=$2,metrics=$3 WHERE id=$1",
      [jobId, updated, metrics],
    );
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    transaction = true;
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='30s'");
    const datasetId = await catalog(client);
    for (const region of ["DE", "ES"] as const) {
      const seriesId = await series(client, datasetId, region);
      // Share the foundation's serialization with other reviewed append writers/as-of readers.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,4))",
        [seriesId],
      );
      const rows = batches.flatMap((batch) =>
        batch.rows
          .filter((row) => row.region === region)
          .map((row) => ({ ...row, payloadId: batch.payloadId })),
      );
      for (const row of rows) {
        if (row.status === "missing") metrics.missing++;
        if (row.status === "suppressed") metrics.suppressed++;
        const old = (
          await client.query(
            `SELECT o.revision_no,o.source_vintage,o.value::text,o.data_status,o.status_reason,l.content_sha256
          FROM observation o LEFT JOIN observation_lineage l ON l.observation_id=o.id
          WHERE o.series_id=$1 AND o.period_start=$2 ORDER BY o.revision_no DESC LIMIT 1`,
            [seriesId, row.month + "-01"],
          )
        ).rows[0];
        // Source update/retrieval timestamps and whole response changes do not manufacture measurement revisions.
        if (old?.content_sha256 === row.contentHash) {
          metrics.unchanged++;
          continue;
        }
        check(!old || old.content_sha256, "untracked_existing_history");
        const vintage =
          "eurostat-content:" +
          digest(
            JSON.stringify([
              DATASET,
              region,
              row.month,
              old?.source_vintage ?? "initial",
              row.contentHash,
            ]),
          );
        const inserted = await client.query(
          `INSERT INTO observation (series_id,period_start,period_end,revision_no,source_vintage,value,data_status,status_reason,source_published_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL) RETURNING id`,
          [
            seriesId,
            row.month + "-01",
            nextMonth(row.month) + "-01",
            (old?.revision_no ?? 0) + 1,
            vintage,
            row.value,
            row.status,
            row.reason,
          ],
        );
        check(inserted.rowCount === 1, "revision_reconciliation");
        await client.query(
          "INSERT INTO observation_lineage (observation_id,payload_id,source_flags,content_sha256) VALUES ($1,$2,$3,$4)",
          [inserted.rows[0].id, row.payloadId, row.flags, row.contentHash],
        );
        metrics.inserted++;
      }
      await client.query(
        `UPDATE series SET first_available=(SELECT min(period_start) FROM observation WHERE series_id=$1),
        last_available=(SELECT max(period_start) FROM observation WHERE series_id=$1) WHERE id=$1`,
        [seriesId],
      );
    }
    check(
      metrics.inserted + metrics.unchanged === metrics.expected,
      "batch_reconciliation",
    );
    await client.query(
      "UPDATE dataset SET last_imported_at=clock_timestamp(),is_public=is_public OR $2 WHERE id=$1",
      [datasetId, options.publish ?? false],
    );
    await client.query(
      "UPDATE import_job SET state='succeeded',finished_at=clock_timestamp(),metrics=$2 WHERE id=$1",
      [jobId, metrics],
    );
    await client.query("COMMIT");
    transaction = false;
    log({
      event: "import_succeeded",
      jobId,
      datasetId,
      sourceUpdatedAt: updated,
      sourcePublishedAt: null,
      history: options.history,
      metrics,
    });
    return { jobId, datasetId, metrics };
  } catch (error) {
    if (transaction) await client.query("ROLLBACK");
    // No database error messages, bodies or connection strings in structured operational logs.
    const code = error instanceof ImportError ? error.code : "database_failure";
    metrics.inserted = 0;
    metrics.unchanged = 0;
    await client.query(
      "UPDATE import_job SET state='failed',finished_at=clock_timestamp(),error_code=$2,metrics=$3 WHERE id=$1",
      [jobId, code, metrics],
    );
    log({ event: "import_failed", jobId, code, metrics });
    throw new ImportError(code);
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock($1)", [LOCK]);
  }
}
async function catalog(client: Client): Promise<string> {
  await client.query(
    `INSERT INTO data_source (name,homepage_url,license_name,license_url)
    VALUES ('Eurostat','https://ec.europa.eu/eurostat','Eurostat statistical data reuse with source acknowledgement (Decision 2011/833/EU)',$1) ON CONFLICT (name) DO NOTHING`,
    [LICENSE_URL],
  );
  const source = (
    await client.query("SELECT * FROM data_source WHERE name='Eurostat'")
  ).rows[0];
  check(source.license_url === LICENSE_URL, "catalog_definition_conflict");
  await client.query(
    `INSERT INTO dataset (data_source_id,external_code,title,description,source_url,methodology_url)
    VALUES ($1,$2,'HICP total — ECOICOP version 2, index 2025=100','Monthly DE/ES household final monetary consumption expenditure index; unadjusted. Current source snapshots retained from first ingestion, not complete past release history.',$3,$4)
    ON CONFLICT (data_source_id,external_code) DO NOTHING`,
    [source.id, DATASET, DOI, METADATA_URL],
  );
  const dataset = (
    await client.query(
      "SELECT * FROM dataset WHERE data_source_id=$1 AND external_code=$2",
      [source.id, DATASET],
    )
  ).rows[0];
  check(
    dataset.source_url === DOI && dataset.methodology_url === METADATA_URL,
    "catalog_definition_conflict",
  );
  await client.query(`INSERT INTO indicator (code,name,category,definition,canonical_unit)
    VALUES ('HICP_TOTAL','Harmonised index of consumer prices — total','prices','Official HICP household final monetary consumption expenditure; ECOICOP version 2. National baskets differ; HICP is not identical to national CPI.','index') ON CONFLICT (code) DO NOTHING`);
  return dataset.id;
}
async function series(
  client: Client,
  datasetId: string,
  region: Region,
): Promise<string> {
  await client.query(
    "INSERT INTO region (code,name,kind) VALUES ($1,$2,'country') ON CONFLICT (code) DO NOTHING",
    [region, region === "DE" ? "Germany" : "Spain"],
  );
  const area = (
    await client.query("SELECT id,kind FROM region WHERE code=$1", [region])
  ).rows[0];
  check(area.kind === "country", "catalog_definition_conflict");
  const indicator = (
    await client.query(
      "SELECT id,canonical_unit FROM indicator WHERE code='HICP_TOTAL'",
    )
  ).rows[0];
  check(indicator.canonical_unit === "index", "catalog_definition_conflict");
  const code = `M.I25.TOTAL.${region}`;
  await client.query(
    `INSERT INTO series (indicator_id,region_id,dataset_id,external_series_code,frequency,unit,seasonal_adjustment,methodology_variant,time_zone,base_year)
    VALUES ($1,$2,$3,$4,'M','index','unadjusted','ECOICOP version 2; TOTAL','UTC',2025) ON CONFLICT DO NOTHING`,
    [indicator.id, area.id, datasetId, code],
  );
  const found = (
    await client.query(
      "SELECT * FROM series WHERE dataset_id=$1 AND external_series_code=$2",
      [datasetId, code],
    )
  ).rows[0];
  check(
    found &&
      found.indicator_id === indicator.id &&
      found.region_id === area.id &&
      found.frequency === "M" &&
      found.unit === "index" &&
      found.seasonal_adjustment === "unadjusted" &&
      found.methodology_variant === "ECOICOP version 2; TOTAL" &&
      found.time_zone === "UTC" &&
      found.base_year === 2025,
    "catalog_definition_conflict",
  );
  return found.id;
}
