# Anonymous comparison — issue #7

Based on merged main `b09ae683a9f330dbb2103fb475e402ac72d816a3`. The public explorer is one reusable, typed chart/configuration component; anonymous selections live only in React memory. No accounts, saved dashboards, user formulas, scheduling, SSH or deployment are implemented.

## Local use

Follow README installation with separate protected `POSTGRES_PASSWORD`, `API_DB_PASSWORD` and `AUTH_DB_PASSWORD` (independent account pool; see [authentication](authentication.md)). Open the local web entrypoint, search indicators/regions, filter frequency/unit, and select 2–8 public series. Catalog selectors and results use cursor pagination, including explicit “load more” controls; regions are data-driven, not restricted to DE/ES. Change dates (inclusive period starts / exclusive upper boundary), choose original levels or a common index baseline, and submit. Line chart, legend, pointer tooltips, exact-value table, original statuses/revisions, source/license/definition/methodology and warnings accompany results. Keyboard controls and a scrollable paginated table support mobile and desktop; a table-only view is available. Chart coordinates deliberately use floating-point display numbers; the canonical table and API preserve decimal strings.

An empty catalog is expected until a reviewed dataset is explicitly published. Startup never seeds/imports data. For **synthetic demonstration only** in a disposable database ending in `_test`, after migrations and building the worker:

```sh
# TEST_DATABASE_URL is a protected admin URL for the disposable test database only.
SEED_FIXTURES=1 node db/fixtures/comparison.mjs
```

This opt-in helper imports synthetic JSON-stat shapes through the existing importer and publishes a clearly labeled test dataset with DE/ES, January–May 2024 and a suppressed value. It is not official measurement data and must not be used on staging/production. The full `pnpm test:compose` performs this after its empty-catalog/outage tests, runs browser tests against real Docker/Nginx/API/PostgreSQL, then removes containers/networks and retains test volumes. `pnpm exec playwright install chromium` installs the local test browser once. Browser screenshots/traces are written to ignored `test-results/`; CI installs Chromium and uploads these as seven-day test artifacts.

For official historical HICP use the separately authorized importer described in [the source/license guide](eurostat-hicp-import.md), and publish only after source/record review. The explorer displays available published history without shipping invented official measurements or contacting Eurostat in CI.

## Public endpoint and bounds

`POST /api/v1/analysis/compare`, `Content-Type: application/json`:

```json
{
  "series": [{"seriesId":"UUID-from-catalog"}, {"seriesId":"another-UUID"}],
  "from": "2024-01-01",
  "to": "2024-06-01",
  "mode": "index",
  "basePeriod": "2024-01-01"
}
```

`mode` defaults to `level`. `basePeriod` is required only for index mode and must be an exact period start inside the requested window. Optional global `asOf` uses DB-ingestion knowledge time with UTC/explicit offset and up to microseconds, not source publication time. Each selection may instead pin `revisionNo` or `sourceVintage`; those are mutually exclusive, and neither is allowed with global `asOf`. Stored source-vintage identifiers can identify one observation rather than an entire official release. The UI exposes these advanced selectors; no future official archive is implied.

Strict JSON objects, no extra fields/query parameters, distinct 2–8 canonical UUIDs, real Gregorian dates, a maximum 3,660-day window, 2,000 aligned periods, at most 2,000 fetched observations per series and 8,000 total. The result has at most 16,000 aligned cells, including missing cells. Bodies are limited to 16 KiB; compressed input is rejected without decompression. Bounds/excess computations give 400 without partial/truncated data; oversized bodies 413, unsupported media/encoding 415. Sanitized 422 `code`/`detail` explains incompatibility. Any absent/private/withdrawn series gives the same 404, with no offending ID. Database/role failures give sanitized 503; internal errors 500.

Comparison and catalog/observation requests share the existing **global 1,200/minute per-process capacity and eight-request concurrency** budgets, including invalid requests. Forwarded identity/admin/IP headers confer neither quota nor permissions; 429 retains Retry-After/no-store. Health/OpenAPI stay outside these limits. TanStack Query retries and focus refetches are disabled, queries pass cancellation signals and use no-store, and changing the computation configuration clears old results. Client caches are ephemeral, with no local storage or server writes.

## Comparison policy

- Levels require the same indicator ID/definition, methodology, unit, seasonal adjustment, frequency, time zone and weekly anchor where relevant. Index levels also require the same known index base year. Unknown bases or mismatched definitions/units/calendars/bases are rejected, not silently corrected or drawn on an unlabeled second axis. HICP index levels are never labeled annual inflation percentages; no YoY calculation is implemented.
- Common-base mode is intentionally limited to compatible index series. Original base years may differ; other definition/unit/calendar/adjustment constraints still apply. Every baseline must be present, measured and strictly positive. Transformation is `original / originalBaseline * 100`, Decimal.js precision 60, ten decimal places and half-even rounding. Derived values are labeled; full original observations and baseline revision/vintage remain in the response. Missing/suppressed/retracted values stay null. No arbitrary formulas/eval/SQL are accepted.
- Alignment is the full canonical calendar grid of period starts in `[from,to)` at the shared frequency (Gregorian day, ISO weekly anchor, first of month/quarter/year). An upper bound cuts by period start and does not shorten canonical periods. Stored ends must match the grid. Missing records have null `observation` and null `value`; stored missing/suppressed/retracted records retain their status/reason/revision. Absent periods, including those absent from all inputs, remain explicit. No interpolation, zero-fill, resampling, timezone conversion, aggregation, currency conversion or correlation is performed.
- Input ordering is output ordering. National HICP baskets may differ even within harmonized methodology; source comparability/history warnings stay visible. The component is configurable across public indicators/regions, but it does not claim all requested combinations are meaningful.

## Data access and consistency

The existing restricted read-only API login, forced catalog RLS, explicit dataset publication filters and public provenance view protect comparison reads. No grant, migration, table, write capability or raw payload access is added. Retrieval reuses the reviewed parameterized observation SQL, provenance projection and indexes. One Prisma REPEATABLE READ transaction provides a consistent MVCC snapshot for every selected series and revision; a shared ingestion cutoff is applied in addition to that snapshot. No per-series cursor iteration or partial pagination can mix revisions. No importer advisory-lock ordering is introduced. A fresh publication check after the transaction rejects withdrawal during retrieval. Original revision IDs/vintages/source timestamps are returned; knowledge time is not an official publication archive or exact commit time.

ECharts/TanStack Query are the approved ADR libraries; Decimal.js is an MIT arithmetic dependency required to avoid floating-point mutation of computed indices. Modular ECharts imports and SVG rendering avoid shipping unused chart types. Tooltips use rich-text SVG rendering rather than HTML; React escapes source labels and source links allow HTTP(S) only. The accessible table is the exact-data alternative to graphical approximation.

## Executable verification

`pnpm test` covers API/analysis arithmetic/calendar/validation, React selection/configuration/empty/error/table/source behavior, chart gaps/tooltip/disposal/unsafe labels/links, workers/contracts and SQL/configuration guards. `pnpm test:db` serves the real API with a separately provisioned restricted PostgreSQL login: tests private/absent/withdrawn data, spoofed privileges, compatibility, missing/suppressed data, exact decimals/reindex, body/date/UUID/revision/compute limits, malformed/compressed JSON, shared rate budgets, concurrent revision commits and as-of/exact selections. A writer injected between SELECTs proves the running comparison stays in one snapshot while the next request sees the revision; a withdrawal during the transaction produces 404. Existing observation-page revision tests remain unchanged.

`pnpm test:compose` repeats the database suite, real proxy/capacity spoofing and DB outage tests, then runs Playwright desktop/mobile anonymous journeys against synthetic published fixtures. No live source network is used in CI. Generated OpenAPI 3.1 and typed clients are checked for drift. Exact results and final-head CI evidence belong in the PR. No issue #8 or staging operations are included.

## Local official-data proof (2026-10-14)

The existing opt-in CLI retrieved and explicitly published January–March 2024 Eurostat `prc_hicp_minr` into a separate local test schema, preserving all six original observations and raw lineage privately. Source update marker: `2026-10-02T09:00:00Z`; official publication times remain unknown/null. Under a separately provisioned restricted API login the anonymous comparison returned DE index levels `95.8, 96.42, 97.04` and ES `95.4, 95.77, 97.06` (2025=100). Common January 2024 basis returned DE `100, 100.6471816284, 101.2943632568` and ES `100, 100.3878406709, 101.7400419287`. Original values/vintages remained in the response. This is local acceptance evidence, not a historical official revision archive or staging publication; no real source data is used in CI.

## UI review evidence

The screenshots below show **published synthetic fixtures, not official measurement values**. Desktop covers the configuration, visible suppressed-value gap, exact table and source/definition warnings; mobile shows the responsive chart and horizontal-table alternative.

![Desktop comparison using synthetic test fixtures](screenshots/comparison-desktop.png)

![Mobile comparison using synthetic test fixtures](screenshots/comparison-mobile.png)

## Exact replay prerequisite (issue #18)

The public endpoint remains anonymous and does not persist a manifest. `snapshotAt` labels ingestion time under the original MVCC snapshot, not an exact commit-set/replay key. Later `asOf` may include a transaction committed after the original snapshot even with an earlier ingestion timestamp. [Owner-scoped immutable observation manifests](observation-manifests.md) provide internal bounded persistence/replay hooks for future dashboards; no dashboard or manifest REST route is added. Replay retains original IDs/values/gaps/labels and withholds withdrawn or retracted evidence under current publication/license policy.
