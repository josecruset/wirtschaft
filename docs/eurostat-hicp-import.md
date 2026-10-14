# Eurostat HICP import — issue #5

Source review: **2026-10-14**, identifier `eurostat-hicp-2026-10-14`. Implementation base: main `6c87a70ceddd30dcaea09d1c8c348f633266a618`. Only the DE/ES monthly total HICP index is approved in this source adapter. No catalog HTTP API, UI, authentication, staging access or deployment is included.

## Official source and reuse review

Primary sources checked:

- [Eurostat copyright and free reuse notice](https://ec.europa.eu/eurostat/help/copyright-notice), especially General principles 2 and exceptions. Statistical data/metadata may be reused commercially or noncommercially with source acknowledgement, under [Commission Decision 2011/833/EU](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32011D0833). Do not label all statistical data as CC BY 4.0: that heading specifically describes EU-owned editorial content. Germany and Spain are EU members; the third-party/non-EU and Austrian/Swiss trade exceptions do not apply to this selected HICP subset. The response identifies ESTAT/Eurostat and contains no additional restrictive rights notice. This review does not approve other territories or datasets.
- [HICP reference metadata](https://ec.europa.eu/eurostat/cache/metadata/en/prc_hicp_esms.htm): household final monetary consumption expenditure, monthly indices, unadjusted national series with harmonized methodology but different national baskets. HICP is not national CPI. Classification changed to ECOICOP version 2 in 2026; reference basis is 2025=100. Historical reference months in the new dataset are recalculated back series, not historical publication vintages.
- [Official 2026 database change note](https://ec.europa.eu/eurostat/databrowser-backend/api/public/explanatory-notes/get/Info_note_HICP_COICOP18_20260128.pdf) and [dataset DOI](https://doi.org/10.2908/PRC_HICP_MINR).
- [Statistics API guide](https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-getting-started/api): JSON-stat 2.0 dimensional indexing, inclusive `sinceTimePeriod`/`untilTimePeriod` filters. [Flag definitions](https://ec.europa.eu/eurostat/data/database): provisional, estimated, missing, quality and confidentiality codes.
- [API introduction](https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-introduction) and [SDMX observation-history limitation](https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-detailed-guidelines/sdmx2-1/data-query): the API supplies the latest observation version, replacing earlier values.

Verified request template (fixed origin/path; no caller-supplied URL or dataset):

```text
https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr?lang=EN&freq=M&unit=I25&coicop18=TOTAL&geo=DE&sinceTimePeriod=2024-01&untilTimePeriod=2024-03
```

ES replaces DE. Actual dimension order: `freq,unit,coicop18,geo,time`; filtered sizes: `1,1,1,1,3`. Source IDs `M.I25.TOTAL.DE` and `M.I25.TOTAL.ES`. The old `prc_hicp_midx`/`coicop=CP00`/`I15` is discontinued, ending 2025; it must not silently be joined to the new classification/basis. Calendar months use `[first day,next month's first day)` dates, a UTC calendar convention, frequency `M`, unit `index`, base year 2025, unadjusted, methodology `ECOICOP version 2; TOTAL`. No scaling/normalization is performed.

Attribution stored on every raw response: Eurostat, dataset DOI, access date, explanation of local missing/status mapping, and Eurostat non-responsibility for that mapping. Original numerical measurements are preserved. Future exports/translations/derived results must repeat attribution and identify modifications; no logos are reused.

## Honest history semantics

`--history retained-snapshots` is mandatory. Every observed measurement/status change is appended immutably, including corrections to historical reference months and A → B → A changes. **Complete official revision history before first ingestion is unavailable from this endpoint.** Requests such as `--history complete-official` fail before creating a job or fetching anything. Backfill means latest available measurements for old reference months, never all past releases.

The separate [first released dataset](https://doi.org/10.2908/PRC_HICP_FPD) was also checked live. Its `release` dimension contains `FIN` (final) and `FLS` (flash), not every intermediate corrected release. The metadata also notes a March 2026 correction to its January 2026 first-release data. It cannot close the complete-history gap and is not silently merged into these series. An independently validated archive importer would require another review.

`source_published_at` remains **NULL**: `updated` describes a dataset update, not the publication date of each measurement/revision. It is retained separately as `source_updated_at`. Never use retrieval time, the DOI's issue date or a dataset update as an official observation release timestamp. `imported_at` is assigned by the existing DB trigger; `retrieved_at` records raw-response persistence with the DB clock. Saved analyses must pin actual observation IDs/vintages.

A normalized per-month SHA-256 covers month, exact decimal text, status, reason and canonical source flags. If this equals the current revision's content hash, the observation is unchanged even when other months or response metadata changed. A new vintage is `eurostat-content:` plus SHA-256 of dataset, geography, month, preceding vintage (or `initial`) and content hash. This deterministic chain handles returning to an earlier value without colliding with an old vintage. Unknown existing history without a lineage hash is rejected. Global successful source-update high-water marks reject older snapshots; equal update markers permit a content correction. No missing revisions are invented between retrieved snapshots.

## Execution and publication

After migration and operator-only role provisioning, set `DATABASE_URL` in a protected local environment for a dedicated importer login. Do not print the URL. Example:

```sh
pnpm import:hicp --from 2024-01 --to 2024-03 \
  --source-review eurostat-hicp-2026-10-14 --history retained-snapshots
# Only after reviewing the source/records and choosing to expose this dataset:
pnpm import:hicp --from 2024-01 --to 2024-03 \
  --source-review eurostat-hicp-2026-10-14 --history retained-snapshots --publish
```

The worker image contains `dist/import/cli.js`; normal worker startup remains idle. The bootstrap Compose worker has an internal-only network, so its regular instance cannot reach Eurostat. Run the CLI on an authorized host with outbound HTTPS and DB access (the live proof used an isolated local PostgreSQL container with a loopback-only port). Containerized scheduled execution needs explicitly provisioned outbound networking and importer credentials; it is not automatically enabled by this change. No SSH/staging host is needed.

Bounds: January 1996 or later; valid inclusive monthly range up to 120 months; no future month; twelve-month request chunks for each of DE and ES (at most twenty successful responses). At least one second between requests, including retries; three attempts total for network/429/5xx failures; exponential delay or Retry-After, at most sixty seconds. Larger Retry-After stops the job so a scheduler can retry later without violating the requested delay. Thirty-second HTTP deadlines, two MiB per decoded UTF-8 response, JSON depth/node limits; redirects and non-JSON/asynchronous replies rejected. This conservative throttle is an application policy, not a claimed Eurostat quota. Reconciliation inserts at most 240 measurements per run. Multiple bounded backfills are separate atomic jobs.

A dedicated connection holds a session advisory lock across retrieval and publication. A competing invocation records `import_busy` without fetching; retry later. JSON duplicate keys/ambiguous time positions are rejected. Dimensions/geography/base/frequency, bounded periods, exact finite nonnegative values, update timestamps and allowlisted flags are checked. Sparse/null source values become missing; omitted requested months have an explicit reason. Confidentiality C/N/P (or legacy c) is suppressed only with no numeric value; numeric confidential or incompatible missing/provisional flags fail closed. Estimated/provisional and quality flags are retained. Forecasts/unknown codes fail pending adapter review. Missing values never become zero or disappear from history; disappearance appends a missing revision, not an inferred official retraction.

All successful HTTP raw bodies/checksums, fixed request URLs, attribution and metadata/license links are retained privately even if later validation fails. All chunks must share the same dataset update marker. Catalog creation, all observation appends, lineage links, coverage bounds, optional `dataset.is_public` approval and the success job state commit in one READ COMMITTED transaction. A late HTTP/validation/SQL failure leaves previous public observations unchanged. New datasets stay private by default; a failed run cannot expose them. Structured logs report job IDs, attempt statuses, expected/inserted/unchanged/missing/suppressed metrics and sanitized failure codes; never DB error messages, credentials or bodies.

Jobs follow retrieving → validated → succeeded, or failed. Terminal audit rows, raw responses and lineage cannot be edited/deleted/truncated. A process/connection crash can leave a retrieving/validated job; the connection's lock is released, and a fresh invocation is safe. Operators must inspect such abandoned records and logs; no automatic success, destructive cleanup or retention deletion is implemented. Storage/backup/retention planning remains a prerequisite for scheduled production ingestion.

## Migration and authorization review

`0003_import_lineage.sql` and its exact reverse add `import_job`, `import_payload`, `observation_lineage`, indexes, immutable audit triggers and import capability RLS. The original eighteen tables and observation invariants are preserved; no existing migration or draft schema is rewritten. Prisma maps all twenty-one domain tables and is integration-tested against their columns.

Provisioning is deliberately separate: an operator runs `db/provision-import-role.sql` in the intended schema. It creates an inert **NOLOGIN, NOSUPERUSER, NOBYPASSRLS** group `wirtschaft_ingest`, grants only selected catalog/import operations, then the operator grants that group to their separate protected importer login. The script creates no login/password and is never part of startup/migrations. API/runtime roles must not join the group. Membership, not a browser-supplied owner/admin header or configurable user GUC, controls the capability. It grants no account/session/dashboard/formula access. Raw lineage/job tables remain invisible to generic/anonymous roles, even when given broad table grants in negative tests. Trusted importer SQL access is an administrative capability, including explicit dataset publication.

Scoped implementation trade-off for review: the import path uses existing `pg` and parameterized SQL for catalog/job records as well as revision batches, retaining one connection for the session lock and atomic RLS/trigger-enforced transaction. Prisma remains the approved ordinary-record ORM mapping for future API work; no replacement ORM or extra dependency is introduced. Migrating import metadata calls to Prisma would need to preserve connection/lock ownership and identical transaction semantics.

Down migration removes the new audit tables and policies; **it destroys import lineage** and must not run on retained real observations. Restore from backup instead. The external provisioned role survives rollback, but dropped object grants disappear. Test-only full down/up is covered with a fresh schema; an application rollback should retain the migration/data. The new indexes support job high-water lookups and payload/observation lineage joins.

## Verification evidence

Fixtures in `apps/worker/test/hicp-fixture.cjs` are clearly synthetic; CI uses no Eurostat network or credentials. Tests include two vintages, unchanged reruns, A → B → A, metadata-only changes, null/suppressed/zero/omitted months, flags, old snapshots, duplicate entries, torn snapshots, malformed values/dimensions, bounded retries, partial HTTP failure, multi-chunk real local HTTP transport, concurrent invocations, failure during DB publication, source checksums, terminal/lineage immutability and negative authorization. Existing account/ownership/calendar/as-of/concurrency/index/Prisma/migration tests remain required.

Live proof on 2026-10-14: the implemented CLI fetched January–March 2024 for both countries into separate schema `issue5_live` in a disposable **local** PostgreSQL 17 database. Initial run: two HTTP 200 responses, six inserted observations, zero missing/suppressed. Dataset update marker was `2026-10-02T11:00:00+0200`; official publication timestamps remained null. Measurements: DE `95.8,96.42,97.04`; ES `95.4,95.77,97.06` (index 2025=100). Raw SHA-256: DE `55f6864beb317994291c1bc9da21cd0e43b227f472d40b5793527484e771d522`; ES `5ec463b8033639ef4e74c57efcc884e0e75a0bcb67ad9fafd089e6fc09e7f3e7`. Raw responses are retained only in the local database, not committed to Git. This proves real source ingestion, not a public/staging deployment or a past revision archive. A second real CLI run retrieved both responses again and inserted **zero** observations (six unchanged); SQL reconciliation confirmed six rows and six lineage links, with the dataset still private. Complete test/CI outcomes are reported in the PR.
