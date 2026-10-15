# Architecture and data model

**State:** proposed data architecture; application stack and containerized staging target approved 2026-10-14. Stack: NestJS/TypeScript API, React/Vite/TypeScript frontend, TypeScript worker, PostgreSQL 15+ and REST API v1. For host/container boundary, see `docs/deployment-staging.md`.

## Layers
1. **Sources & ingestion:** scheduled data extract, validation, mapping, lineage, retry, and quality checks. Store raw metadata and original observations; preserve source-specific identifiers.
2. **PostgreSQL catalog & observations:** `data_source`, `dataset`, `indicator`, `region`, `region_membership`, `series`, `observation`. Historical revisions are immutable through explicit revision numbers.
3. **Analysis engine:** alignment by period, frequency, unit transformations, normalization, derived formulas, optional correlations. Use bounded/validated ASTs for formulas, never arbitrary code.
4. **REST API:** `/api/v1`, OpenAPI 3.1, pagination, stable errors, owner checks, rate limits and audit points.
5. **Client application:** responsive self-service chart builder, exploratory anonymous session, user accounts and saved dashboards.
6. **Identity & collaboration:** `app_user`, `auth_session`, `auth_one_time_token`, `formula`, `formula_version`, `formula_input`, `dashboard`, `dashboard_chart`, `dashboard_chart_input`, `dashboard_share_link`, `dashboard_revision`.

## Database artifact
`db/schema.sql` captures an initial 18-table draft schema. It is **not tested as a production migration**; use as a starting point for reviewed migrations. In particular, validate:
- Every foreign key and uniqueness rule.
- Protection against double-counting equivalent data periods and duplicate imports.
- Immutable observation revision behavior enforced in the application or database.
- Formula ownership and privacy when referenced by a chart or shared dashboard.
- Session revocation and refresh semantics consistent with selected auth scheme.
- SQL constraints and high-volume indexes for observations.
- Data-source license obligations for redistribution and exports.

## Series identity and aggregation
A series = indicator + region + dataset + frequency + unit + seasonal adjustment + methodology variant, with source-specific IDs. Import frequency and release frequency differ from observation frequency. Region aggregates (EU/euro area) should come from official published aggregate series, not the arithmetic mean of country inflation rates.

## Development approach
Stage 1: verify schema and implement migrations, minimal API, and a two-region public data import.
Stage 2: build public chart builder and authentication.
Stage 3: user dashboard CRUD, privacy and share links.
Stage 4: formulas, transforms, exports and advanced comparisons.

Framework and container deployment **approach** are approved, but no containers, CI, DNS, reverse proxy configuration or server deployment exist yet. Target is the SSH alias `staging`; hosting/domain beyond that, email provider and license remain open decisions.

## Implemented formula extension (issue #10)

A separate formula capability LOGIN/pool and NOLOGIN executor own bounded version operations. The pure Decimal.js AST engine uses exact owned dependency versions and reviewed unit semantics. Manifest format 2 pins observations, definitions and execution profile; format 1 replay remains supported. Dashboard saves atomically retain evidence/version references. Sharing explicitly approves redacted results, while definitions remain private. Exports read authorized pinned revisions and emit bounded quoted CSV or text-only XLSX. See [the formula architecture and operational limits](formulas-and-exports.md) and migration 0008; the draft schema alone does not describe these runtime guarantees. No issue #17 alignment/scatter or deployment is included.

## Implemented cross-domain extension (issue #17)

A separate bounded analysis engine and `/analysis/explore` route preserve the original conservative comparison/correlation contracts. Explicit alignment, axes, normalization, signed lag and exact formula-v1 dependencies are frozen with original observations in format-3 manifests. Migration 0009 extends existing owner capabilities and a public-only reviewed-semantics projection; no observation history is rewritten. See [cross-domain analysis](cross-domain-analysis.md) for statistical policy, replay, security and limits.
