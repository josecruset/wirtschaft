# Public statistics API — issue #6

Base: main `070bd41dc5fe9073589efebfb5f89524a0ac44a3` (merged importer). This change implements anonymous catalog/history reads only. This guide covers the catalog/history foundation; issue #7 adds [bounded comparison and the anonymous explorer](anonymous-comparison.md). Issue #8 adds [separate account authentication](authentication.md). Saved dashboards, formulas, new sources, scheduling and staging remain deferred.

## Implemented routes and wire contract

All routes use `/api/v1`:

| GET path | Filters / purpose |
| --- | --- |
| `/indicators` | `q` (name/code substring), exact `code`, `category`; published-series indicators only |
| `/regions` | `q` (name/code substring), exact `code`, `kind=country|subnational|aggregate`; published-series regions only |
| `/sources` | `q` (name substring); at least one published dataset |
| `/datasets` | `q` (title/external-code substring), `sourceId` UUID; published datasets only |
| `/series` | `indicatorId`, `regionId`, `datasetId`, `sourceId` UUIDs; `region` code; word `frequency`; exact `unit`, `methodology`, `seasonalAdjustment`; optional paired `from`/`to` available-period overlap |
| `/series/{seriesId}/observations` | UUID; required `from`/`to`; default latest, optional `asOf`, exact `revisionNo`, or exact `sourceVintage` (mutually exclusive) |
| `/health` | Readiness includes live DB privilege validation |
| `/openapi.json` | Complete generated OpenAPI 3.1 for implemented routes |

Catalog responses are `{items,nextCursor}`; UUID order and exclusive keyset cursors, default limit 50, maximum 200. Query names are allowlisted: unknown names, duplicate parameters/arrays, invalid UUIDs/dates/enums/cursors and limits return 400. Text filters are bounded to 200 characters (region code 40); SQL/Prisma parameters are bound, never evaluated. `region` and `regionId` are mutually exclusive. Dates are real Gregorian dates in years 0001–9999; paired bounds span at most 36,600 days. Catalog date bounds intersect first/last available period starts. The upper date bound is exclusive.

Observation responses are `{series,observations,snapshotAt,nextCursor,warnings}`. Default limit 1,000, maximum 10,000; ascending period starts. `value` is **exact decimal text or null**, e.g. `"95.8000000000"`, **not** a JSON number. PostgreSQL `numeric(30,10)` permits twenty integer and ten fractional digits; passing it through JavaScript Number would lose precision. Observation bigint identity is also decimal text. Client types explicitly retain string/null; any plotting conversion must be deliberate and labeled, never alter the canonical values. The original planning number-valued Observation contract was changed for lossless delivery; public sections of the planned document are synchronized from the implementation, preserving future routes as specifications.

Series include indicator/region IDs and definitions, source/dataset IDs, external series code, word frequency (`daily|weekly|monthly|quarterly|annual`), unit, base year, adjustment, methodology, time zone, weekly anchor, period availability and warnings. Source license/name/URL, dataset DOI/source URL, methodology URL and attribution accompany datasets and nested series. The current importer supplies **HICP index levels, basis 2025=100, ECOICOP version 2**, not annual inflation percent or national CPI. No derived inflation rate is introduced. Public catalog geography is driven by published data; no fixed country list/aggregation is imposed.

Observation metadata includes revision number, source vintage, explicit status/reason, canonical `[periodStart,periodEnd)` calendar interval, `publishedAt`, `importedAt`, source update marker, retrieval timestamp, source flags, payload SHA-256, source URL and per-retrieval attribution where stored lineage exists. Missing/suppressed/retracted measurements retain null and a reason; zero stays zero. Publication can be null, as for Eurostat: source update/retrieval times are distinct and never substituted. Ingestion/cutoff/source timestamps are UTC text with preserved microseconds. Historical/manual legacy observations without payload lineage return null for unavailable provenance fields and retain dataset/source attribution.

## Revision and pagination semantics

Latest selects the greatest retained revision per period. `asOf` selects the greatest revision whose **DB-recorded ingestion timestamp** is at or before the inclusive cutoff, independently for each period. Timestamps require UTC or an explicit offset and at most six fractional digits; unknown/future/invalid timestamps fail. This is the system's knowledge history, not an official publication archive or exact commit timestamp. Eurostat does not provide complete earlier revision history: [verified importer/source review](eurostat-hicp-import.md). Retraction tombstones stay selected; no old value is resurrected by filtering nulls.

`revisionNo` selects an exact ordinal for each period where present; `sourceVintage` selects the exact stored identifier. A content-derived vintage can be specific to one period, rather than a whole release. The observation ID/revision/vintage fields enable exact reproducibility; saved analyses should pin these rather than rely solely on clocks.

For an initial observation page, one READ COMMITTED Prisma transaction acquires the foundation's per-series advisory lock, waits for in-flight imports, reads public series metadata, fixes an inclusive cutoff and the greatest committed observation identity, then executes reviewed parameterized selection SQL. Catalog metadata uses Prisma; temporal selection and bounded public-provenance lookup share the **same connection/transaction**. Later cursors retain cutoff, identity watermark and exclusive last period. New historical corrections/new months cannot enter that continuation, including late commits or clock drift. Publication is checked again before returning; withdrawn datasets return the same 404 as absent ones. UUID catalog pagination remains live metadata, with no offset scanning and no promise of an eternal catalog snapshot.

Keep the same endpoint/series ID, date bounds and selection filters when using a cursor; changing them gives 400. Page size may change. Cursors are bounded validated base64url encodings bound to these inputs, not authentication credentials; every page performs fresh public authorization. Client edits cannot unlock unpublished data. Default-latest observation pagination still pins an ingestion snapshot internally and reports its `snapshotAt`.

HTTP example (use an actual ID from `/series`):

```sh
curl --fail 'http://127.0.0.1:8080/api/v1/series?region=DE&frequency=monthly&unit=index'
curl --fail 'http://127.0.0.1:8080/api/v1/series/ACTUAL-UUID/observations?from=2024-01-01&to=2024-04-01&limit=100'
# Repeat the same bounds/filters and add the returned cursor for the next page.
```

Successful reads and public-route errors use `Cache-Control: no-store` so publication changes are not concealed by application caching. Errors use sanitized `application/problem+json` `{type,title,status}`: 400 invalid requests, 404 missing/unpublished series, 429 resource/rate limits with Retry-After, 503 unavailable/unsafe DB access; unexpected internal errors remain sanitized 500. Normal API logging never prints DB URLs/query errors/credentials/raw payloads.

Public statistics use an explicitly **global capacity policy**, shared across all catalog/observation/comparison routes and callers in each API process: **1,200 admitted requests per monotonic 60-second window**, plus a separate **eight-request concurrency cap**. Both return sanitized 429 with `Retry-After` (remaining whole seconds for capacity, one second for concurrency). Completed or aborted requests release their concurrency slot exactly once. Invalid public requests consume capacity too; path casing cannot bypass it. Health and OpenAPI stay outside both limits. Memory use is constant; there is no IP-keyed map.

This is a service load-shed boundary, **not a per-client quota or fairness guarantee**. The initial global budget permits ten callers using the former 120/min allowance (20 admitted requests/second averaged over a minute); the separate concurrency cap, four DB connections and bounded waits still constrain actual work. It is a conservative starting policy, not measured production throughput. Operators must benchmark before selecting public production capacity; multiple processes have separate budgets.

The included Nginx proxy needs no client-identity headers for this policy. Socket addresses, `X-Forwarded-For`, `X-Real-IP`, `Forwarded` and user identity claims never select/reset a budget. Two clients behind Nginx therefore do not accidentally inherit a 120/min quota keyed to its container address. At full global capacity all callers may receive 429, including those changing claimed IPs or connecting directly. Express proxy trust remains disabled: [official Express guidance](https://expressjs.com/en/guide/behind-proxies/) requires an exact verified proxy arrangement and sanitized headers before trusting them. No staging topology, hop count or private-network trust allowlist is assumed. A per-client/edge quota requires host inspection and a verified sanitized trust chain in issue #11; it is not enabled here.

## Database capability and provisioning

The API never uses the initialization/migration credential. Its dedicated login must be NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE and NOREPLICATION, own no application tables/views, hold no import membership or write rights, and have no SELECT rights on private/account/audit tables. At startup, readiness and before public reads, the service checks actual role attributes, membership, table/column privileges and enabled/forced catalog RLS. Unsafe credentials fail startup/readiness or return sanitized 503 rather than executing public queries. Authentication cookies/user/admin headers do not set database ownership context.

`0004_public_api.sql` narrows indicator/region public RLS to those reachable from published series, adds a `(dataset_id,id)` catalog index, and provides `public_observation_provenance`. This is an explicitly reviewed **owner-executed security-barrier view**: the migration owner's rights allow reading raw lineage internally, but the view always joins to `dataset.is_public=true` and projects only the listed safe source metadata. It never exposes raw bodies, job/payload IDs, states, error logs, account data or secrets. No raw import table grant is given to the API. The owner must be a trusted migration administrator able to read the underlying lineage; the bootstrap migration owner is separate from the restricted API login. [PostgreSQL row-security documentation](https://www.postgresql.org/docs/17/ddl-rowsecurity.html) explains why superuser/BYPASSRLS and view-owner privileges must be handled explicitly.

Provisioning is separate from immutable SQL migrations. `db/provision-api.mjs` creates a selected restricted login only if absent, grants schema USAGE and SELECT on the eight public catalog/observation/view objects, and sets default read-only transactions. Existing passwords are **not rotated** and unsafe existing attributes are refused. Extra preexisting grants are not silently revoked: the runtime guard refuses that role until an operator audits/removes them. No credential is generated or committed. No accounts/session/formula/dashboard/raw-import privileges or sequences are granted.

For local Compose, replace both password placeholders in a protected `.env`; keep `API_DB_PASSWORD` distinct from `POSTGRES_PASSWORD`, URL-safe (16–128 characters), and use a separate `API_DB_USER` (default `wirtschaft_api`). The one-shot migrate image runs `db/bootstrap.mjs`, applies reviewed SQL with the initializer/admin URL, then provisions the separate API role. API gets only its own URL; worker gets no API password. Existing initialized volume passwords require explicit operator management, not an env-file edit. Normal worker startup remains idle; imports require the separate import capability and credentials described in the importer guide.

For a standalone operator-managed local database:

```sh
# Protected migration/admin DATABASE_URL; API_DB_USER/API_DB_PASSWORD supplied locally, never printed.
pnpm db:migrate
pnpm db:provision:api
# Start API with DATABASE_URL switched to the dedicated restricted login.
pnpm --filter @wirtschaft/api start
```

Build/typecheck generates the approved Prisma 7.10 client; Docker deploy explicitly retains that generated client in the production API bundle. Prisma/adapter are runtime dependencies; Ajv 2020/formats are development-only response-contract validators. No alternative ORM/paid service is introduced.

Rollback removes the view/index and restores previous metadata policies. It preserves observations and import lineage; it widens metadata visibility back to the prior foundation and is therefore not an automatic deployment action. Provisioned logins survive; view grants disappear with the view. Keep the migration on an application rollback, or use a reviewed backup/compatibility plan. All four migration pairs are executed through a complete test-only down/up cycle. No original migration/draft SQL/AGENTS is edited.

## Executable verification

Tests import only synthetic JSON-stat fixtures through the existing importer and explicitly opt into publication. They serve the actual Nest API over HTTP under real restricted login credentials and validate every response with the generated OpenAPI JSON Schema (including missing-value conditions and forbidden extra properties). Cases include no publication, partial publication, private IDs and filters, denied direct SQL access to credentials/raw audit/user resources, forged context, bootstrap/BYPASSRLS/extra table or column grant/disabled-RLS startup refusal, retained password provisioning, bounds/enums/cursor validation, source attribution, large exact decimals, null/suppressed/zero/retraction, inclusive as-of and exact vintage/revision selection, publication withdrawal, revision-stable pagination, rate limits, four parallel readers and 10,000 published synthetic daily records. EXPLAIN demonstrates the actual bounded API selection uses the observation period index without forcing planner flags; lateral lineage lookup is bounded per selected row.

DB test files run serially because importer fixtures share a source-wide advisory lock across schemas; explicit concurrency tests within files still run concurrently. Existing ingestion/owner/calendar/revision/Prisma/index/migration tests remain. Workspace/frontend/build checks verify health contract compatibility. Compose builds five images, verifies restricted-role public queries through the real proxy, repeats all DB HTTP tests, and exercises DB outage/recovery. Proxy security tests reset the API budget, send 80 real catalog reads from each of two different container network clients (160 total), exhaust the remaining global budget with bounded invalid queries, then prove changing forged forwarded-IP headers and route casing still returns 429 while health/OpenAPI remain available. HTTP tests also cover direct spoofing; deterministic clock/lifecycle tests cover minute rollover and the independent concurrency cap, including abort/double-release behavior. CI checks generated implementation, synchronized public planning contract and shared-type drift. The PR reports commands/counts and final CI evidence; no live source import, staging DNS/SSH/deployment or issue #7 work is performed.
