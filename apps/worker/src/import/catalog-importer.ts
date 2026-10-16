import type { Client } from "pg";
import { defaultTransport, retrieve, type Transport } from "./http";
import { check, digest, ImportError } from "./source";
import {
  AREAS,
  PROVIDERS,
  EXPANDED_REVIEW,
  bounds,
  catalogCode,
  indicatorCode,
  metadataLink,
  parseExpanded,
  periodEnd,
  retrievals,
  sourceLink,
  verifyWorldBankMetadata,
  verifyWorldBankRights,
  rightsLink,
  type CatalogEntry,
  type CatalogRow,
} from "./expanded";

export async function importCatalog(
  client: Client,
  a: CatalogEntry,
  options: {
    from: string;
    to: string;
    sourceReview: string;
    publish?: boolean;
  },
  transport: Transport = defaultTransport,
) {
  check(!options.publish, "separate_publication_required");
  check(options.sourceReview === EXPANDED_REVIEW, "source_review_required");
  const periods = bounds(a, options.from, options.to);
  check(
    (await client.query("SELECT is_import_operator() allowed")).rows[0].allowed,
    "import_role_required",
  );
  const date = (p: string) => p + (a.frequency === "Y" ? "-01-01" : "-01");
  const job = (
    await client.query(
      `INSERT INTO import_job(source_code,dataset_code,from_month,to_month,source_review,history_scope,publish_requested) VALUES($1,$2,$3,$4,$5,'retained-snapshots',false) RETURNING id`,
      [
        a.provider,
        catalogCode(a),
        date(options.from),
        date(options.to),
        EXPANDED_REVIEW,
      ],
    )
  ).rows[0].id;
  const metrics = {
    requests: 0,
    payloads: 0,
    expected: periods.length * a.regions.length,
    inserted: 0,
    unchanged: 0,
    missing: 0,
  };
  let locked = false,
    transaction = false;
  const provider = PROVIDERS[a.provider];
  const attribution = `Source: ${provider.name}; ${sourceLink(a)}; accessed ${new Date().toISOString().slice(0, 10)}. German labels/mapping by Wirtschaft, not an official translation. ${a.method}`;
  try {
    locked = (
      await client.query("SELECT pg_try_advisory_lock(74130605) locked")
    ).rows[0].locked;
    check(locked, "import_busy");
    const batches: {
      payloadId: string;
      rows: CatalogRow[];
      updated: string | null;
    }[] = [];
    async function payload(
      url: string,
      region: string,
      parse: (raw: string) => { updated: string | null; rows: CatalogRow[] },
    ) {
      check(
        new URL(url).protocol === "https:" &&
          [
            "api.worldbank.org",
            "data-api.ecb.europa.eu",
            "ec.europa.eu",
          ].includes(new URL(url).hostname),
        "source_identity",
      );
      const raw = await retrieve(url, transport, () => metrics.requests++);
      let parsed: ReturnType<typeof parse> | undefined, error: unknown;
      try {
        parsed = parse(raw);
      } catch (e) {
        error = e;
      }
      const id = (
        await client.query(
          `INSERT INTO import_payload(job_id,request_url,region_code,sha256,raw_body,http_status,attribution,license_url,metadata_url,source_updated_at) VALUES($1,$2,$3,$4,$5,200,$6,$7,$8,$9) RETURNING id`,
          [
            job,
            url,
            region,
            digest(raw),
            raw,
            attribution,
            provider.license,
            metadataLink(a),
            parsed?.updated ?? null,
          ],
        )
      ).rows[0].id;
      metrics.payloads++;
      if (error) throw error;
      check(parsed, "invalid_structure");
      return { payloadId: id, ...parsed };
    }
    if (a.provider === "WB") {
      await payload(metadataLink(a), a.regions[0]!, (raw) => {
        verifyWorldBankMetadata(raw, a);
        return { updated: null, rows: [] };
      });
      await payload(rightsLink(a), a.regions[0]!, (raw) => {
        verifyWorldBankRights(raw, a);
        return { updated: null, rows: [] };
      });
    }
    for (const { url, region } of retrievals(a, periods))
      batches.push(
        await payload(url, region, (raw) =>
          parseExpanded(raw, a, periods, region),
        ),
      );
    const rows = batches.flatMap((b) =>
      b.rows.map((row) => ({ ...row, payloadId: b.payloadId })),
    );
    check(
      rows.length === metrics.expected &&
        new Set(rows.map((r) => r.region + ":" + r.period)).size ===
          metrics.expected,
      "batch_reconciliation",
    );
    check(
      batches.every((b) => b.updated === batches[0]!.updated),
      "inconsistent_source_snapshot",
    );
    const updated = batches[0]!.updated;
    const latest = (
      await client.query(
        "SELECT max(source_updated_at) updated FROM import_job WHERE dataset_code=$1 AND state='succeeded'",
        [catalogCode(a)],
      )
    ).rows[0].updated as Date | null;
    check(
      !latest || (updated !== null && Date.parse(updated) >= latest.getTime()),
      "stale_source_snapshot",
    );
    await client.query(
      "UPDATE import_job SET state='validated',source_updated_at=$2,metrics=$3 WHERE id=$1",
      [job, updated, metrics],
    );
    await client.query("BEGIN");
    transaction = true;
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='30s'");
    const ds = await ensureCatalog(client, a);
    for (const region of a.regions) {
      const area = AREAS[region]!;
      await client.query(
        "INSERT INTO region(code,name,kind) VALUES($1,$2,$3) ON CONFLICT(code) DO NOTHING",
        [region, area.name, area.kind],
      );
      const r = (
        await client.query("SELECT id,kind FROM region WHERE code=$1", [region])
      ).rows[0];
      check(r.kind === area.kind, "catalog_definition_conflict");
      const indicator = (
        await client.query("SELECT id FROM indicator WHERE code=$1", [
          indicatorCode(a),
        ])
      ).rows[0].id;
      const external = `${a.id}.${region}`;
      await client.query(
        `INSERT INTO series(indicator_id,region_id,dataset_id,external_series_code,frequency,unit,seasonal_adjustment,methodology_variant,time_zone,base_year) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'UTC',$9) ON CONFLICT DO NOTHING`,
        [
          indicator,
          r.id,
          ds,
          external,
          a.frequency,
          a.unit,
          a.adjustment,
          a.method,
          a.baseYear,
        ],
      );
      const s = (
        await client.query(
          "SELECT * FROM series WHERE dataset_id=$1 AND external_series_code=$2",
          [ds, external],
        )
      ).rows[0];
      check(
        s &&
          s.indicator_id === indicator &&
          s.region_id === r.id &&
          s.frequency === a.frequency &&
          s.unit === a.unit &&
          s.seasonal_adjustment === a.adjustment &&
          s.methodology_variant === a.method &&
          s.base_year === a.baseYear &&
          s.time_zone === "UTC",
        "catalog_definition_conflict",
      );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,4))",
        [s.id],
      );
      for (const v of rows.filter((v) => v.region === region)) {
        if (v.value === null) metrics.missing++;
        const old = (
          await client.query(
            `SELECT o.revision_no,o.source_vintage,l.content_sha256 FROM observation o LEFT JOIN observation_lineage l ON l.observation_id=o.id WHERE o.series_id=$1 AND o.period_start=$2 ORDER BY o.revision_no DESC LIMIT 1`,
            [s.id, v.period],
          )
        ).rows[0];
        if (old?.content_sha256 === v.hash) {
          metrics.unchanged++;
          continue;
        }
        check(!old || old.content_sha256, "untracked_existing_history");
        const vintage =
          `${a.provider.toLowerCase()}-content:` +
          digest(
            JSON.stringify([
              a.id,
              region,
              v.period,
              old?.source_vintage ?? "initial",
              v.hash,
            ]),
          );
        const o = (
          await client.query(
            `INSERT INTO observation(series_id,period_start,period_end,revision_no,source_vintage,value,data_status,status_reason,source_published_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL) RETURNING id`,
            [
              s.id,
              v.period,
              periodEnd(a, v.period),
              (old?.revision_no ?? 0) + 1,
              vintage,
              v.value,
              v.status,
              v.reason,
            ],
          )
        ).rows[0];
        await client.query(
          "INSERT INTO observation_lineage(observation_id,payload_id,source_flags,content_sha256) VALUES($1,$2,$3,$4)",
          [o.id, v.payloadId, v.flags, v.hash],
        );
        metrics.inserted++;
      }
      // Availability means actual nonmissing measurements, not synthetic trailing calendar gaps.
      await client.query(
        `UPDATE series SET first_available=(SELECT min(period_start) FROM observation_latest WHERE series_id=$1 AND value IS NOT NULL),last_available=(SELECT max(period_start) FROM observation_latest WHERE series_id=$1 AND value IS NOT NULL) WHERE id=$1`,
        [s.id],
      );
    }
    check(
      metrics.inserted + metrics.unchanged === metrics.expected,
      "batch_reconciliation",
    );
    await client.query(
      "UPDATE dataset SET last_imported_at=clock_timestamp() WHERE id=$1",
      [ds],
    );
    await client.query(
      "UPDATE import_job SET state='succeeded',finished_at=clock_timestamp(),metrics=$2 WHERE id=$1",
      [job, metrics],
    );
    await client.query("COMMIT");
    transaction = false;
    return { jobId: job, datasetId: ds, metrics };
  } catch (error) {
    if (transaction) await client.query("ROLLBACK");
    const code = error instanceof ImportError ? error.code : "database_failure";
    await client.query(
      "UPDATE import_job SET state='failed',finished_at=clock_timestamp(),error_code=$2,metrics=$3 WHERE id=$1",
      [job, code, { ...metrics, inserted: 0, unchanged: 0 }],
    );
    throw new ImportError(code);
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(74130605)");
  }
}
async function ensureCatalog(c: Client, a: CatalogEntry) {
  const p = PROVIDERS[a.provider];
  await c.query(
    "INSERT INTO data_source(name,homepage_url,license_name,license_url) VALUES($1,$2,$3,$4) ON CONFLICT(name) DO NOTHING",
    [p.name, p.homepage, p.licenseName, p.license],
  );
  const s = (await c.query("SELECT * FROM data_source WHERE name=$1", [p.name]))
    .rows[0];
  check(
    s.homepage_url === p.homepage &&
      s.license_name === p.licenseName &&
      s.license_url === p.license,
    "catalog_definition_conflict",
  );
  await c.query(
    "INSERT INTO dataset(data_source_id,external_code,title,description,source_url,methodology_url) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(data_source_id,external_code) DO NOTHING",
    [
      s.id,
      catalogCode(a),
      a.name,
      a.definition,
      sourceLink(a),
      metadataLink(a),
    ],
  );
  const d = (
    await c.query(
      "SELECT * FROM dataset WHERE data_source_id=$1 AND external_code=$2",
      [s.id, catalogCode(a)],
    )
  ).rows[0];
  check(
    d.title === a.name &&
      d.description === a.definition &&
      d.source_url === sourceLink(a) &&
      d.methodology_url === metadataLink(a),
    "catalog_definition_conflict",
  );
  await c.query(
    "INSERT INTO indicator(code,name,category,definition,canonical_unit) VALUES($1,$2,$3,$4,$5) ON CONFLICT(code) DO NOTHING",
    [indicatorCode(a), a.name, a.category, a.definition, a.unit],
  );
  const i = (
    await c.query("SELECT * FROM indicator WHERE code=$1", [indicatorCode(a)])
  ).rows[0];
  check(
    i.name === a.name &&
      i.category === a.category &&
      i.definition === a.definition &&
      i.canonical_unit === a.unit,
    "catalog_definition_conflict",
  );
  return d.id as string;
}

// Explicit separate schema-operator action. Import, startup and scheduling never call this.
export async function reviewCatalog(
  c: Client,
  a: CatalogEntry,
  review: string,
  publish: boolean,
) {
  check(review === EXPANDED_REVIEW, "source_review_required");
  const role = (
    await c.query(
      "SELECT is_import_operator() ingest,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) superuser",
    )
  ).rows[0];
  check(!role.ingest || role.superuser, "separate_publication_required");
  await c.query("BEGIN");
  try {
    const d = (
      await c.query(
        "SELECT d.*,s.name,s.homepage_url,s.license_name,s.license_url FROM dataset d JOIN data_source s ON s.id=d.data_source_id WHERE d.external_code=$1 FOR UPDATE OF d,s",
        [catalogCode(a)],
      )
    ).rows[0];
    check(d, "catalog_missing");
    if (publish) {
      const p = PROVIDERS[a.provider];
      check(
        d.name === p.name &&
          d.homepage_url === p.homepage &&
          d.license_name === p.licenseName &&
          d.license_url === p.license &&
          d.source_url === sourceLink(a) &&
          d.methodology_url === metadataLink(a) &&
          d.description === a.definition &&
          d.last_imported_at,
        "source_metadata_changed",
      );
      const rows = (
        await c.query(
          `SELECT s.*,i.code,i.definition,r.code region_code FROM series s JOIN indicator i ON i.id=s.indicator_id JOIN region r ON r.id=s.region_id WHERE dataset_id=$1 FOR UPDATE OF s`,
          [d.id],
        )
      ).rows;
      check(
        rows.length === a.regions.length &&
          new Set(rows.map((r) => r.region_code)).size === a.regions.length &&
          rows.every(
            (s) =>
              a.regions.includes(s.region_code) &&
              s.code === indicatorCode(a) &&
              s.definition === a.definition &&
              s.frequency === a.frequency &&
              s.unit === a.unit &&
              s.seasonal_adjustment === a.adjustment &&
              s.methodology_variant === a.method &&
              s.base_year === a.baseYear &&
              s.time_zone === "UTC" &&
              s.first_available &&
              s.last_available,
          ),
        "incomplete_catalog_review",
      );
      // Do not invent stock/flow/denominator semantics. Unreviewed levels remain usable for exact-frequency charts.
      for (const s of rows.filter(() => a.semantics !== "unreviewed"))
        await c.query(
          "INSERT INTO series_semantics(series_id,metadata) VALUES($1,$2) ON CONFLICT(series_id) DO UPDATE SET metadata=EXCLUDED.metadata",
          [
            s.id,
            {
              kind: a.semantics,
              role: "ordinary",
              currency: null,
              scale: "1",
              priceBasis: "none",
              periodBasis: a.semantics === "index" ? "index" : "average",
              citation: `Reviewed ${review}; ${metadataLink(a)}. ${a.method} No automatic aggregation or denominator role approved.`,
            },
          ],
        );
    }
    await c.query("UPDATE dataset SET is_public=$2 WHERE id=$1", [
      d.id,
      publish,
    ]);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  }
}
