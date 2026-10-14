# Foundation review and deferred engineering checks

Reviewed: 2026-10-14. Scope: documentation-only PR #1; approval of the platform stack and the containerized `staging` deployment target already recorded in ADR 0001.

## Structural checks performed
- Read `db/schema.sql` as a **draft**, not a verified migration.
- Parsed `openapi/openapi.json` as JSON; counted 20 paths and 25 operations.
- Checked OpenAPI operations have success responses and that internal schema `$ref` targets resolve.
- Examined original stack, account security, ingestion and staging specification for consistency with owner decisions.
- No actual PostgreSQL server, real API, Docker image or staging host was used in this documentation review. Automated OpenAPI linter / PostgreSQL integration tests remain Codex work items.

## Known gaps to address in implementation (not blockers to merge *specifications*)
1. Missing/suppressed values: API observation `value` permits null, while SQL draft `observation.value` is NOT NULL. Define a consistent strategy: explicit missing status/reason or absent data points without masquerading as zero. Document the decision and test it in #4/#5/#6.
2. Observation release semantics: SQL `source_published_at` is nullable, API `publishedAt` is required. Source publication timestamps can be unknown; distinguish retrieval time from actual source release time. Resolve by the first implemented API contract in #6.
3. Frequency representation: SQL uses codes D/W/M/Q/Y; draft API uses words daily/monthly/quarterly/annual and omits weekly. Document/implement an explicit mapping and keep both types aligned.
4. Vintage semantics: database revision numbers and source publication times are not enough by themselves to guarantee reproducible as-of queries. Define order, idempotency, tombstones and historical corrections (including multiple revisions released together). Validate in #4 and #5.
5. Source identity: `series.external_series_code` uniqueness and potential multiple transformations from the same source must be resolved in #4/#5.
6. `region_membership` ranges permit overlapping memberships; define/restrict if needed before usage.
7. Formula AST and chart access: publishing a dashboard must not expose another user's private formula; validate nested owner scopes in #9/#10.
8. README on `main` refers to public visibility; repository was switched to private. Correct this as part of bootstrap housekeeping after merge.

## Explicitly deferred decisions
- Public domain, reverse proxy, container registry, remote directories, credentials, backup location and permissions on SSH alias `staging`. Prepare deploy templates, but do not connect/deploy without authorization.
- Production license and email provider; not needed for local skeleton. Review prior to public deployment.
- Exact third-party source endpoints, data use licenses and redistribution terms, prior to live ingestion.

## Merge approval policy
This review clears the **documentation package** to enter `main` once owner confirms, while the SQL and API artifacts remain provisional. It does not assert correctness for production, a successful real-data import or working staging deployment.

Codex must resolve the known issues via tests in their named implementation issues; do not erase warning notes or silently guess statistical definitions.
