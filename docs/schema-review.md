# Issue #4 — reviewed PostgreSQL foundation

Base: merged bootstrap `dbede64b5e3d1462d023fea04dbba4fc6004f69f` on `main`. The original `db/schema.sql` is retained as the historical review reference. **Versioned SQL migration pairs are now authoritative.** No source importer, authentication endpoint, data API or staging deployment is added here.

## Migration and ORM boundaries

| Migration            | Forward behavior                                                                                              | Explicit reverse behavior                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_domain.sql`    | All 18 original business tables, FKs/indexes, reviewed constraints and composite ownership keys; `btree_gist` | Drop business tables in reverse dependency order and timestamp function; data is destroyed; keep shared extension and migration ledger         |
| `0002_integrity.sql` | Observation invariants, query helpers, privacy/publication triggers, FORCE RLS                                | Remove these controls/functions/view/policies; retain tables/data; this reverse step reduces security and is unsuitable for an exposed service |

The runner is the sole migration mechanism: paired up/down checksums, contiguous applied prefix, unique version prefixes, explicit latest-name rollback, transaction-wide advisory lock and atomic forward/reverse execution. Missing/changed files fail closed. The empty issue #3 ledger gains `down_checksum`; a nonempty unverified legacy ledger is not silently backfilled. No reset command or automatic downgrade exists.

Prisma 7.10 maps every column and relation of all 18 business tables, introspected from an actually migrated PostgreSQL database. The bookkeeping model is ignored. Integration tests compare Prisma's generated scalar fields against actual columns and exercise ORM relation reads/writes under a non-superuser RLS role. The stable Prisma 7 line is used instead of the registry's Prisma 8 release candidate. Prisma CLI, adapter and generated client are development/integration tools at this stage; production API/worker keep their existing health-only pg paths. Ordinary resource implementations can use the verified ORM mapping in their own issues.

Checks, expression/exclusion indexes, triggers, views and RLS remain SQL-owned. Prisma introspection explicitly warns about features it cannot fully represent; `db push`/Prisma-generated migration DDL must not replace this schema. PostgreSQL supports the range exclusion used here ([range documentation](https://www.postgresql.org/docs/17/rangetypes.html)); Prisma's unsupported-feature guidance is [here](https://docs.prisma.io/docs/orm/prisma-migrate/workflows/unsupported-database-features).

`btree_gist` must be available on PostgreSQL 15+. Installation is managed by the migration credential (or preinstalled by the DBA); the extension is placed in `public` and retained on rollback because it may be shared. Migration functions use invoker privileges. Application roles must have USAGE on the application schema and the extension's schema, without CREATE privileges.

## Differences from the 18-table draft

| Area                        | Draft                                                                        | Reviewed behavior                                                                                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_user`                  | Password length check only                                                   | Structural Argon2id PHC-format check, positive parameters; real hashing/verification belongs to the future identity service                                          |
| Authentication/share tables | 64-character secrets described as hashes                                     | Hex SHA-256 digest constraints; expiration rules; existing session/token/account cascade retained                                                                    |
| `dataset`                   | No publication flag                                                          | `is_public` defaults false; anonymous catalog/observation RLS selects only published datasets and their sources/series                                               |
| `region_membership`         | Overlapping periods possible                                                 | Half-open `[from,to)` exclusion per aggregate/member; aggregate-kind checks; adjacent intervals allowed                                                              |
| `series`                    | Source code not unique; limited comparability metadata                       | Dataset/source-code uniqueness for non-null IDs, valid time zone, optional base year, configurable weekly start and availability-range checks                        |
| `observation`               | Numeric required; three statuses                                             | Numeric finite values for final/provisional/estimated; null and nonempty reason for missing/suppressed/retracted                                                     |
| Revision identity           | `(series,start,end,revision)` allowed different intervals for the same start | One canonical frequency interval per start; `(series,start,revision)` and `(series,start,source_vintage)` uniqueness                                                 |
| Historical protection       | Immutability described in comments; series deletion cascaded observations    | Reject UPDATE/DELETE/TRUNCATE; refuse deletion of observed series and changes to published measurement definitions; append corrections/retractions                   |
| Nested private resources    | Parent FK only                                                               | Explicit owner columns and composite parent/version FKs on formula versions/inputs, charts/inputs, shares and dashboard snapshots                                    |
| Public sharing              | Private formula could be pinned in public/shared dashboard                   | Reject publishing/sharing/renewing a link with private formula dependencies and privatizing referenced public formulas; owner locks serialize concurrent transitions |
| Query model                 | No executable latest/as-of selection                                         | Invoker-secured latest view and bounded, cursor-based ingestion-time as-of function                                                                                  |

The chart-to-formula-version FK is checked at transaction commit: isolated deletion of a referenced version still fails, while the complete account cascade can delete formulas and dashboards together without depending on trigger ordering. Prisma operations must commit their transaction before reporting success.

No table is dropped from the domain design. Required original FK/unique rules and case-insensitive username/email indexes remain. SQL constraints do not implement formula AST validation/evaluation, authentication, CSRF, token resolution or API authorization; those remain responsibilities of their later services.

Ownership policy deliberately allows charts to pin only **the same owner's** formula versions, including public versions. Reusing another owner's public formula will require a separately reviewed snapshot/resolution strategy; this preserves private dependency safety without silently claiming full formula collaboration. Source code uniqueness describes original measured series within one dataset; derived variants belong to formulas, not duplicate imported observations.

## Observation and as-of semantics

1. A period is a finite half-open calendar range. Daily is one day; weekly is seven days starting on `series.week_starts_on` (ISO 1–7); monthly starts on day 1, quarterly on Jan/Apr/Jul/Oct 1, annual on Jan 1. The exclusive end is the next matching boundary. Time zone is source metadata, not an implicit conversion of date-only periods.
2. `revision_no` starts at 1 and appends without gaps per series/start. `source_vintage` is a nonempty stable publisher release ID, or a documented payload-derived identifier when the source provides none. An exact retry (including status, value, reason, revision and source publication time) is a no-op. The same vintage with a different payload is rejected, even when the caller requests conflict handling; create a new vintage/revision instead.
3. Source publication time remains nullable. A known publication cannot be in the future relative to ingestion, or older than an already recorded known release for that period. Equal publication timestamps can hold multiple explicitly ordered corrections. Unknown publication is not fabricated from retrieval time. Importers must classify unknown or stale source releases explicitly rather than silently regressing measurements.
4. `imported_at` is assigned with the database clock at insertion and cannot be backdated through input. It is **recorded ingestion time**, not exact transaction-commit time or a claim of publisher availability. `asOf` means the highest revision recorded at or before the inclusive cutoff per period; it does not pretend to reconstruct official source history before this system ingested it.
5. `observation_latest` keeps the greatest revision for each canonical period. `observations_as_of(series,cutoff,from,to,limit,after)` uses an exclusive upper date bound, ascending period order, a strictly exclusive period cursor and a limit of 1–10,000. Null/invalid bounds/limits fail. Both include explicit retraction rows (null/reason), avoiding resurrection of an older value by filtering tombstones prematurely.
6. Appends and as-of selection serialize on the same per-series transaction advisory lock. As-of selection uses a fresh snapshot after any in-flight append commits; READ COMMITTED is required for these operations. Publication transitions also require READ COMMITTED for their owner-lock semantics. The migration runner explicitly starts READ COMMITTED transactions. Callers must keep transactions short and retry genuine conflicts/deadlocks.
7. Saved analyses should pin exact series/period/revision/vintage IDs, not depend only on wall-clock cutoffs. Clock synchronization and source-release classification remain operational/importer responsibilities. No universal source-specific calendar or vintage parsing is assumed.

Original numeric precision (`numeric(30,10)`) is retained; pg returns exact decimal text and Prisma exposes Decimal. Missing is never converted to zero. The imported source, dataset, indicator, region, units, methodology, adjustment, time zone and base-year metadata remain linked through the series.

## Authorization and privileges

Database RLS is a backstop for a **trusted backend** connection. The backend sets `wirtschaft.user_id` with `set_config(...,true)` inside the same transaction as queries, after authenticating the request. User-supplied headers/IDs do not establish that context. Never give browser users SQL access: custom settings are not authentication. ORM tests verify transaction-local context does not leak into subsequent anonymous/other-user operations.

| Resource                          | Non-superuser policy                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Public catalog/observations       | SELECT published dataset lineage only; no generic import/admin writes                                                   |
| Formula/dashboard roots           | Owner CRUD; explicitly public read                                                                                      |
| Versions/inputs/charts            | Owner writes; reads resolve visibility through RLS-filtered parents; composite FKs enforce matching owner               |
| Share digests/dashboard revisions | Owner only, even for a public dashboard                                                                                 |
| Accounts/session/one-time tokens  | Default-deny; no general application policies; future authentication needs a narrowly privileged dedicated service path |

All 18 business tables have FORCE RLS. No global runtime role, login, password or privilege grant is created by migration. Runtime provisioning must use NOSUPERUSER/NOBYPASSRLS roles with only needed table/column/sequence/function grants; migration/seed credentials are separate. Superusers bypass RLS, as documented by PostgreSQL ([row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)); the current bootstrap health-only stack still uses its isolated initialization credential and is not an accepted configuration for future authenticated APIs. Test roles are disposable NOLOGIN roles, not deployed accounts.

Share-token access is not implemented; an unprivileged anonymous query cannot read a private dashboard merely because a live share digest exists. A future token-scoped service must resolve exactly one dashboard without exposing digests/credentials or arbitrary owner scope. The database publication graph currently ensures only public formulas can occur in token-shared configurations.

## Fixtures and query/index strategy

`db/seed.sql` contains marked synthetic DE/ES monthly fixtures and one aggregate region, with a synthetic source/license. No accounts, secrets or actual official measurements are seeded. `db:seed` requires an explicit flag and a dedicated `_dev`/`_test` database; repeated seed produces no extra vintages. Startup never seeds.

The period B-tree `(series_id,period_start,revision_no DESC) INCLUDE(imported_at)` supports ordered bounded retrieval, exact revisions and latest-per-period selection. A separate `(series_id,imported_at,period_start)` index supports knowledge-time filtering. Unique source-vintage/revision indexes prevent duplicates; source/dataset and parent FK indexes preserve catalog/nested lookup paths. An integration fixture inserts 10,000 observations, runs ANALYZE and proves that a narrow period query uses an observation index without forcing planner flags. This is an executable query-shape check, not a production throughput benchmark. Large deployments still need workload-specific EXPLAIN/performance/partitioning review; no extension beyond bundled `btree_gist` is introduced.

## Contract review and future issues

The draft `openapi/openapi.json` is updated in this Draft PR for human review: weekly is added; `publishedAt` is explicitly nullable; observation revision/source-vintage/ingestion-time and missing-value reason/status fields are specified. `openapi/generated.json` remains the implemented health-only contract. No planned route is exposed here. These definitions are to be carried into the separate data API implementation; API contract decisions are recorded here rather than silently inferred from SQL.

Issue #5 must implement source-specific vintage IDs, lineage/retries and safe publication using this foundation. Formula validation/version lifecycle and authenticated/share-token APIs remain in their corresponding later issues. No work on those services or staging/domain configuration is included in issue #4.

## Issue #6 follow-up

`0004_public_api.sql` now narrows indicator/region metadata reads to published-series reachability and supplies a reviewed safe provenance projection. A separate restricted API login and startup privilege guard replace bootstrap credentials for public queries. See [the public API role/view and wire-history review](public-api.md); the original foundation notes above describe the earlier #4 baseline.

## Issue #18 follow-up

Migration 0006 adds private immutable observation-selection manifests, separate session-bound SQL capabilities/login and evidence-preserving rollback refusal. [The manifest guide](observation-manifests.md) defines exact canonical replay, concurrent-import timestamp limitations, owner isolation, current licensing/publication/retraction checks, quota and retention trade-offs. It does not implement saved dashboards.
