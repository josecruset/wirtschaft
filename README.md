# Wirtschaft — Economic & Social Data Explorer

A platform for exploring official economic, demographic and social statistics and comparing regions with reproducible charts.

**Current implementation: public statistics/comparison, verified accounts, immutable observation manifests, personal versioned dashboards, safe versioned formulas, explicit cross-domain analysis/scatter/dual axes and CSV/XLSX export.** NestJS API, React/Vite explorer/editor, PostgreSQL, bounded Eurostat HICP importer, generated OpenAPI 3.1/types and CI are runnable. Anonymous public access remains available; persistent resources use independently restricted, owner-scoped capabilities. Read [the formula/export guide](docs/formulas-and-exports.md) for execution rules, immutable replay, permissions, quotas and limitations. The repository is private; a project license has not been selected.

## Requirements and installation

- Node.js 22.13+ within the 22 LTS line; pnpm 10.34.7 (pinned in `packageManager`).
- Docker Engine and Docker Compose **2.24.4+**; staging uses a separate standalone manifest.
- Git; Python 3 for independent CSV/ZIP/XML test validation only (not application/formula execution). No paid services, API keys, SSH access or externally sourced data needed.

```sh
corepack enable
corepack prepare pnpm@10.34.7 --activate
pnpm install --frozen-lockfile
cp .env.example .env
chmod 600 .env
```

Replace the placeholders `POSTGRES_PASSWORD` and the separate `API_DB_PASSWORD`, `AUTH_DB_PASSWORD`, `MANIFEST_DB_PASSWORD`, `DASHBOARD_DB_PASSWORD` `FORMULA_DB_PASSWORD` and independent `WORKER_DB_PASSWORD` in `.env` with a locally generated, URL-safe password (hex works). Do not reuse the public test fixture on staging. Never commit `.env` or print expanded configuration containing real secrets. Changing the password in `.env` does not change an already initialized PostgreSQL volume's password.

```sh
docker compose --env-file .env up -d --build --wait --wait-timeout 180
```

Open [the local app](http://127.0.0.1:8080); choose `WEB_PORT` in `.env` if occupied. Only the web entrypoint binds to loopback. API, worker and DB have no host ports; web proxies `/api/v1` to API on the internal network. Named PostgreSQL storage survives container restarts. `migrate` completes before API/worker startup; it applies the ten reviewed migrations in `db/migrations`, **not** the draft `db/schema.sql`, then provisions five separate restricted public-statistics, authentication, manifest, dashboard and formula logins plus an idle worker login. Fixtures are never seeded automatically.

```sh
curl --fail http://127.0.0.1:8080/api/v1/health
curl --fail http://127.0.0.1:8080/api/v1/openapi.json
docker compose --env-file .env ps
docker compose --env-file .env logs --tail 100 api worker migrate
docker compose --env-file .env down
```

Do not use `down -v` on persistent data. The worker reports `mode: idle` and imports only through the explicit operator CLI and accepts no HTTP jobs.

## Workspace and contracts

The homepage includes a [daily rotating chart](docs/daily-homepage-chart.md) from
the published catalog, with original values, attribution and expandable revision
details. Selection changes at midnight in Europe/Madrid; no new import or
publication is performed.

| Path                                            | Purpose                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `apps/api`                                      | NestJS public catalog/observations API; restricted DB role, readiness and generated OpenAPI; sanitized errors |
| `apps/web`                                      | React/Vite configurable anonymous comparison; ECharts, exact table and provenance                             |
| `apps/worker`                                   | Idle Node process with private readiness; explicit bounded import CLI                                         |
| `packages/contracts`                            | Generated API types and health-response validator                                                             |
| `db/migrate.mjs`, `db/migrations`               | Transactional paired migrations/rollback, ownership RLS and immutable observation history                     |
| `openapi/generated.json`                        | Generated and validated implemented OpenAPI 3.1 contract                                                      |
| `openapi/openapi.json`, `db/schema.sql`, `docs` | Original future specifications, including known review gaps; not runtime claims                               |

The generated runtime contract documents only implemented routes; public sections of the future planning contract are synchronized. Unimplemented administrative resources return 404, including with forged identity headers/cookies. Authentication is documented in [the account guide](docs/authentication.md), dashboards in [the dashboard guide](docs/saved-dashboards.md), and formula permissions/execution/export in [the formula guide](docs/formulas-and-exports.md). HTTP security headers are enabled and cross-origin access is not enabled. Public statistics have a global capacity of 1,200 requests/minute per API process and a separate eight-request concurrency cap; this is not a per-client quota. Client IP/forwarded headers do not control these budgets; see the public API guide for production trust/capacity boundaries.

API OpenAPI generation uses Nest decorators ([Nest documentation](https://docs.nestjs.com/openapi/introduction)). DTOs, queries and errors generate the OpenAPI contract. Null unions/measurement conditions use explicit 3.1 JSON Schema; Swagger Parser and real HTTP/Ajv response tests validate it, and openapi-typescript generates shared types. Implemented public portions of the planning contract stay synchronized.

## Development and verification

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm openapi:check
pnpm exec playwright install chromium # one-time local browser install
pnpm test:compose
```

`pnpm test` builds all packages, then runs API, worker, web, contract and Compose-policy tests. It needs the Docker Compose CLI, but not a running Docker daemon. `pnpm test:compose` builds all four application images plus the isolated integration-test image, boots a uniquely named isolated stack using `.env.compose-test`, tests real migrations against its dedicated `wirtschaft_test` database, verifies the web proxy/assets, tests two distinct clients through Nginx plus forged-header throttling and database outage/recovery, then removes test containers/networks. Test volumes are deliberately retained; inspect them before any manual cleanup. The public fixture password is intentionally non-secret. The test web port is 18080; choose another by running `WEB_PORT=18081 pnpm test:compose` if needed.

For standalone PostgreSQL integration tests, provision a **dedicated disposable** database with a name ending in `_test` and set the URL locally:

```sh
TEST_DATABASE_URL='postgresql://test-user:test-password@127.0.0.1:your-test-port/wirtschaft_test' pnpm test:db
```

Tests use temporary schemas and never reset a database. CI runs all the commands above plus `test:db` against a disposable PostgreSQL service, verifies regenerated contracts have no diff, and runs the full Compose smoke. No CI deployment, SSH, registry push or secret access is configured.

For host-side iteration, configure separate restricted `DATABASE_URL`, `AUTH_DATABASE_URL`, `MANIFEST_DATABASE_URL` and `DASHBOARD_DATABASE_URL` logins plus `AUTH_MODE`/`AUTH_PUBLIC_ORIGIN` as described in the account guide and run these in separate terminals:

```sh
pnpm --filter @wirtschaft/api build
pnpm --filter @wirtschaft/api start
pnpm --filter @wirtschaft/web dev
pnpm --filter @wirtschaft/worker build
pnpm --filter @wirtschaft/worker start
```

Vite proxies to `http://127.0.0.1:3000` by default; set `API_PROXY_TARGET` for a different local API. Compose intentionally does not publish PostgreSQL. Prefer the complete Compose stack unless you already have a disposable local database.

Regenerate implemented contracts after API changes:

```sh
pnpm --filter @wirtschaft/api build
pnpm openapi:generate
pnpm openapi:check
```

## Troubleshooting and boundaries

- Docker unavailable: verify the selected local context and daemon with `docker version`; no staging host is needed.
- Web port occupied: change `WEB_PORT`; never assume a staging port is available.
- Unhealthy API/worker: inspect DB health and sanitized service logs. A database outage intentionally produces 503. Database connection/query probes have two-second timeouts.
- Failed migration: inspect the reviewed files/configuration; the batch rolls back. Applied files cannot be edited/removed and older migrations cannot be inserted retroactively. No automatic destructive rollback exists.
- Old volumes: retain/backup their contents; changing initialization variables does not migrate existing state.

The 18-table domain foundation, Prisma mapping and schema corrections are documented in [the schema review](docs/schema-review.md). The API uses a separately provisioned NOSUPERUSER/NOBYPASSRLS read-only login and refuses bootstrap credentials. Migration/initialization and opt-in importer credentials remain separate; see [public API provisioning](docs/public-api.md). Account authentication is implemented; [immutable owner-scoped observation manifests](docs/observation-manifests.md) supply backend hooks for future saved dashboards. Official-data import is opt-in; startup never imports.

See [the manual deployment procedure](docs/bootstrap-operations.md) and [the approved staging specification](docs/deployment-staging.md). For operator-only artifact rotation and storage alarms see [backup maintenance](docs/backup-maintenance.md). Actual environment state belongs in the owner’s private operations report; repository configuration alone is not deployment evidence. Existing product/architecture documents remain specifications for subsequent issues.

## Database development

SQL migration pairs are the source of truth. `db/prisma/schema.prisma` maps all 22 business tables; PostgreSQL enforces checks, triggers, exclusion constraints and row policies that Prisma cannot describe fully. Do not run `prisma db push` or replace reviewed SQL with generated DDL.

```sh
pnpm db:validate
pnpm db:generate
# DATABASE_URL must be supplied from a protected local environment.
pnpm db:migrate
# Optional synthetic fixtures: requires a dedicated database ending in _dev or _test.
SEED_FIXTURES=1 pnpm db:seed
```

Fixtures contain no accounts, secrets or official measurements. Use `DB_NAME=wirtschaft_dev` for an optional seeded local Compose environment. Production-like databases do not pass the seed guard. Repeated seeds and migrations are no-ops.

Rollback is explicit, one latest named migration at a time. It can destroy data or remove security controls; use a backed-up disposable database for development. The full down/up cycle is exercised in PostgreSQL integration tests. Neither rollback nor seed is invoked by deployment/startup.

```sh
# Dedicated disposable database only; use these exact names in this order.
node db/migrate.mjs down 0006_observation_manifests.sql # refuses if evidence exists
node db/migrate.mjs down 0005_auth_capabilities.sql
node db/migrate.mjs down 0004_public_api.sql
node db/migrate.mjs down 0003_import_lineage.sql
node db/migrate.mjs down 0002_integrity.sql
node db/migrate.mjs down 0001_domain.sql
pnpm db:migrate
```

`asOf` selects by database-assigned ingestion time, not an invented publication timestamp. Source timestamps may be null; missing/suppressed/retracted measurements have a null value and reason. Query functions and revision writes use READ COMMITTED with transaction locks; exact stored vintage/revision IDs should be pinned for saved analyses. See the schema review for semantics, the draft-contract changes, ownership constraints and least-privilege role provisioning before real resource APIs.

## Official HICP source import

The optional worker CLI imports Eurostat `prc_hicp_minr`, monthly DE/ES total index, basis 2025=100. Read [the verified source, license, history and operator guide](docs/eurostat-hicp-import.md) before role provisioning or publication.

```sh
# Protected DATABASE_URL for a separate provisioned importer login is required.
pnpm import:hicp --from 2024-01 --to 2024-03 \
  --source-review eurostat-hicp-2026-10-14 --history retained-snapshots
```

The dataset stays private until an operator explicitly adds `--publish` after review. All validated records commit atomically; failed partial runs publish nothing. Every retrieved change has immutable raw-payload lineage; unchanged reruns insert no observations. Eurostat's API cannot reconstruct all historical releases before the first import; the CLI rejects requests for complete official revision history. The public API is described below; automatic scheduling and staging deployment remain deferred. Default Compose networks intentionally prevent outbound worker requests; the guide describes the independent CLI requirements.

## Public REST API

Read [the API, exact decimal/history semantics and role guide](docs/public-api.md). Catalog discovery needs no login; only explicitly published datasets and their related metadata appear. Startup never imports or publishes data.

```sh
curl --fail 'http://127.0.0.1:8080/api/v1/indicators'
curl --fail 'http://127.0.0.1:8080/api/v1/regions'
curl --fail 'http://127.0.0.1:8080/api/v1/series?region=DE&frequency=monthly&unit=index'
# Substitute an actual series UUID from the catalog:
curl --fail 'http://127.0.0.1:8080/api/v1/series/ACTUAL-UUID/observations?from=2024-01-01&to=2024-04-01'
```

Observations use exact decimal strings/null, explicit status/reason, source attribution and immutable revision/vintage references. Pagination pins a knowledge-time cutoff and identity watermark; optional as-of/exact revision selectors are bounded. HICP index levels remain index levels (base 2025=100), with comparability/history warnings. The generated OpenAPI JSON documents all implemented catalog, comparison/correlation, account, dashboard/sharing, formula and export routes, filters, limits and errors. See [the anonymous comparison guide](docs/anonymous-comparison.md) for setup, synthetic demo fixtures, comparison rules, index calculation and browser tests. Verified accounts, immutable manifests and saved dashboards/formulas are implemented; see their linked guides for permission and retention limits.

Personal multi-chart dashboards, immutable configuration revisions, owner-bound manifests and reviewed public/token shares are implemented in issue #9. See [saved dashboards, bounds and retention](docs/saved-dashboards.md).

Issue #17 adds freely configured cross-domain analysis, scatterplots, explicit dual axes, normalization, target-calendar lag and conservative reviewed stock/flow frequency alignment. See [the analytical workflow, persistence and statistical limits](docs/cross-domain-analysis.md). Existing same-indicator comparison/correlation rules are unchanged. Synthetic cross-domain fixtures are test-only; no additional live-source coverage or staging deployment is implied.

## Verified official source expansion (#25)

The shared importer supports Eurostat monthly unemployment (SA/NSA), annual Jan-1 population and fertility for DE/ES/published EU/euro-area aggregates, plus direct BLS US CPS unemployment. Imports remain private, with a separate owner-approved operator publication path. See [source/method/license decision table](docs/sources/catalog.md), [exact retrieval and discrepancy inventory](docs/sources/retrieval-inventory.json), [live local acceptance evidence](docs/sources/live-acceptance.json), and [import/publication/withdrawal runbook](docs/sources/official-import-runbook.md). Migration0010 extends the existing audit envelope; no deployment is included.

### Issue #11 Phase A — private staging preparation

Use [the staging guide](docs/deployment-staging.md) and
[operator sequence](docs/bootstrap-operations.md). `compose.staging.yaml` is now
standalone; do not merge it with the development manifest.
For an existing container-Traefik proxy, see the optional
[dedicated-network integration](docs/traefik-staging.md).
`pnpm test:staging` runs local isolated HTTPS/backup/restore checks after the
ordinary Compose images have been built. No SSH or deployment workflow is added.
The target origin is wirtschaft.cruset.com; infrastructure remains unverified.
