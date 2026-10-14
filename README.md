# Wirtschaft — Economic & Social Data Explorer

A platform for exploring official economic, demographic and social statistics and comparing regions with reproducible charts.

**Current implementation: bootstrap, database foundation and issue #5 HICP import.** NestJS API readiness, React/Vite placeholder, idle TypeScript worker, PostgreSQL, generated OpenAPI 3.1/types, reviewed migrations/ORM mapping, bounded Eurostat DE/ES HICP import CLI and CI are runnable. Catalog API, authentication, dashboards and formulas are future issues. The repository is private; a project license has not been selected.

## Requirements and installation

- Node.js 22.13+ within the 22 LTS line; pnpm 10.34.7 (pinned in `packageManager`).
- Docker Engine and Docker Compose **2.24.4+** (staging overrides use `!reset`/`!override`).
- Git; no paid services, API keys, SSH access or externally sourced data needed.

```sh
corepack enable
corepack prepare pnpm@10.34.7 --activate
pnpm install --frozen-lockfile
cp .env.example .env
chmod 600 .env
```

Replace the placeholder `POSTGRES_PASSWORD` in `.env` with a locally generated, URL-safe password (hex works). Do not reuse the public test fixture on staging. Never commit `.env` or print expanded configuration containing real secrets. Changing the password in `.env` does not change an already initialized PostgreSQL volume's password.

```sh
docker compose --env-file .env up -d --build --wait --wait-timeout 180
```

Open [the local app](http://127.0.0.1:8080); choose `WEB_PORT` in `.env` if occupied. Only the web entrypoint binds to loopback. API, worker and DB have no host ports; web proxies `/api/v1` to API on the internal network. Named PostgreSQL storage survives container restarts. `migrate` completes before API/worker startup; it applies the three reviewed migrations in `db/migrations`, **not** the draft `db/schema.sql`. Fixtures are never seeded automatically.

```sh
curl --fail http://127.0.0.1:8080/api/v1/health
curl --fail http://127.0.0.1:8080/api/v1/openapi.json
docker compose --env-file .env ps
docker compose --env-file .env logs --tail 100 api worker migrate
docker compose --env-file .env down
```

Do not use `down -v` on persistent data. The worker reports `mode: idle` and imports only through the explicit operator CLI and accepts no HTTP jobs.

## Workspace and contracts

| Path                                            | Purpose                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/api`                                      | NestJS API; anonymous `GET /api/v1/health`; 200 `{ "status": "ok" }` only when PostgreSQL answers; sanitized 503 problem details otherwise |
| `apps/web`                                      | React/Vite German placeholder; actual API status; same-origin proxy                                                                        |
| `apps/worker`                                   | Idle Node process with private readiness; explicit bounded import CLI                                                                      |
| `packages/contracts`                            | Generated API types and health-response validator                                                                                          |
| `db/migrate.mjs`, `db/migrations`               | Transactional paired migrations/rollback, ownership RLS and immutable observation history                                                  |
| `openapi/generated.json`                        | Generated and validated implemented OpenAPI 3.1 contract                                                                                   |
| `openapi/openapi.json`, `db/schema.sql`, `docs` | Original future specifications, including known review gaps; not runtime claims                                                            |

The implemented contract intentionally documents only implemented routes. All planned user/admin resources return 404, including with forged identity headers/cookies. This is not an authentication implementation; owner-scoped authorization tests must accompany future resource implementations. HTTP security headers are enabled and cross-origin access is not enabled.

API OpenAPI generation uses Nest decorators ([Nest documentation](https://docs.nestjs.com/openapi/introduction)). The health DTO uses the schema subset shared by OpenAPI 3.0 and 3.1; the generated 3.1 document is validated with Swagger Parser, and types are generated with openapi-typescript. Later DTOs need equivalent 3.1 compatibility checks.

## Development and verification

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm openapi:check
pnpm test:compose
```

`pnpm test` builds all packages, then runs API, worker, web, contract and Compose-policy tests. It needs the Docker Compose CLI, but not a running Docker daemon. `pnpm test:compose` builds all four application images plus the isolated integration-test image, boots a uniquely named isolated stack using `.env.compose-test`, tests real migrations against its dedicated `wirtschaft_test` database, verifies the web proxy/assets, tests a database outage and recovery, then removes test containers/networks. Test volumes are deliberately retained; inspect them before any manual cleanup. The public fixture password is intentionally non-secret. The test web port is 18080; choose another by running `WEB_PORT=18081 pnpm test:compose` if needed.

For standalone PostgreSQL integration tests, provision a **dedicated disposable** database with a name ending in `_test` and set the URL locally:

```sh
TEST_DATABASE_URL='postgresql://test-user:test-password@127.0.0.1:your-test-port/wirtschaft_test' pnpm test:db
```

Tests use temporary schemas and never reset a database. CI runs all the commands above plus `test:db` against a disposable PostgreSQL service, verifies regenerated contracts have no diff, and runs the full Compose smoke. No CI deployment, SSH, registry push or secret access is configured.

For host-side iteration, point `DATABASE_URL` at your own local PostgreSQL and run these in separate terminals:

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

The 18-table domain foundation, Prisma mapping and schema corrections are documented in [the schema review](docs/schema-review.md). Runtime DB credentials currently use the isolated bootstrap PostgreSQL role; separate least-privilege application and migration roles are a prerequisite before loading sensitive data or exposing authenticated features. Authentication is not implemented. Official-data import is opt-in; startup never imports.

See [the manual deployment procedure](docs/bootstrap-operations.md) and [the approved staging specification](docs/deployment-staging.md). No real staging inspection or deployment has been performed. Existing product/architecture documents remain specifications for subsequent issues.

## Database development

SQL migration pairs are the source of truth. `db/prisma/schema.prisma` maps all 21 business tables; PostgreSQL enforces checks, triggers, exclusion constraints and row policies that Prisma cannot describe fully. Do not run `prisma db push` or replace reviewed SQL with generated DDL.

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

The dataset stays private until an operator explicitly adds `--publish` after review. All validated records commit atomically; failed partial runs publish nothing. Every retrieved change has immutable raw-payload lineage; unchanged reruns insert no observations. Eurostat's API cannot reconstruct all historical releases before the first import; the CLI rejects requests for complete official revision history. No automatic schedule, new public API or staging deployment is added. Default Compose networks intentionally prevent outbound worker requests; the guide describes the independent CLI requirements.
