# Implementation plan (proposed)

No production code has been implemented or validated yet.

## Phase 0 — bootstrap
- Stack approved 2026-10-14: NestJS + React/Vite + PostgreSQL, container-based staging reached using SSH alias `staging` (see `docs/deployment-staging.md`).
- Verify staging host prerequisites separately before any actual deployment; staging deployment is NOT yet authorized or performed.
- Add formatter, linter, test runner, environment template (without secrets), CI, Dockerfiles, local/staging Compose templates and branch protection proposal.
- Convert `db/schema.sql` into reviewed, reversible migrations and run on a fresh PostgreSQL database.

## Phase 1 — vertical slice
- Import two inflation time series from a properly licensed official source with provenance and revision handling.
- Expose public catalog, filtering and observations via REST and OpenAPI docs.
- Public frontend compares Germany and Spain; warnings for non-identical methods.
- Add integration tests and ingest repeatability tests.

## Phase 2 — user dashboards
- Register, login, logout, email verification, password reset, sessions, brute-force protection.
- Anonymous exploration; owners can save, edit, delete and version dashboards.
- Test horizontal authorization, ownership of nested charts and token-based shares.

## Phase 3 — analytical capabilities
- Multiple region selection, temporal alignment, normalization, formulas and lagged correlations.
- CSV, Excel and image export, documented rate-limited APIs.
- Expand sources, geographic coverage, account controls and performance testing.

## Pull-request acceptance checklist
- Meets documented functional requirements.
- API contract updated and exercised.
- Database migrations and rollback path checked.
- Tests include security/authorization failures, data revisions and missing-data scenarios.
- No credentials/private data committed.
- Limitations and known technical debt documented.
