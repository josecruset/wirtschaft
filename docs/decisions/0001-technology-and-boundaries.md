# ADR 0001 — Technology stack and service boundaries

Date: 2026-10-14
Status: PROPOSED FOR OWNER APPROVAL (do not assume product-owner approval by merging this PR)

## Context
Wirtschaft is a statistics-focused, web-based, self-service analysis tool for professional users. It needs publicly available charts, user-scoped dashboards, ingest pipelines and large historized series. The owner's previous work includes TypeScript, NestJS, Prisma, PostgreSQL and web frontends.

## Proposed decisions
- Repository: single pnpm TypeScript monorepo.
- Frontend: React + Vite + TypeScript; React chart interface with Apache ECharts, TanStack Query and accessible standard HTML controls. Responsive, desktop-first analytical UX. No server-side rendering for MVP.
- API: NestJS + TypeScript; OpenAPI 3.1; DTO validation; one modular monolith initially.
- Data: PostgreSQL 15+ (prefer modern supported production release). Prisma for ordinary records and transaction boundaries; reviewed SQL for time-series bulk operations, materialized views and custom DB constraints. Schema source of truth becomes versioned migrations, not ad hoc schema pushes.
- Ingestion: independently runnable TypeScript worker/CLI within the same codebase; scheduled externally or via bounded application jobs, advisory locking and idempotent upsert/import; no Redis dependency in MVP.
- Local development: Docker Compose for PostgreSQL and services, reproducible seed fixtures. CI: GitHub Actions for typecheck, lint, migration, tests and build.
- Authentication: cookie-based server-side session backed by persisted hashed opaque secrets. No JWT requirement for browser MVP.
- Deployment: containerized and portable. Hosting, domain, runtime and email provider are deliberately NOT selected by this decision.
- Data access: generic API contract independent of web frontend; clients never receive database credentials.

## Repository layout (target; not yet implemented)
- apps/api — REST routes, domain services, auth and validation.
- apps/web — user interface and chart dashboard builder.
- apps/worker — imports, transformation jobs, reconciliation.
- packages/contracts — API clients/types generated from OpenAPI.
- db — migration files, schema notes, seeds and validation.
- docs — architecture, data/source policies and operating guides.
- openapi — initial contract and later generated snapshots.

## Constraints
- Initial geography: Germany, Spain, USA, EU and euro area. Country/territory model must remain extendable.
- Do not use arbitrary eval in formula execution.
- Keep measured series separate from derived series; preserve publication vintages.
- Do not assume EUR/US-dollar units or CPI/HICP methodologies match.
- No paid API or service is required without separate approval.
- No permanent user records, production secrets, or sourced datasets committed to Git.

## Alternatives considered
- Next.js full-stack: useful SSR but heavier than necessary for a professional dashboard MVP.
- Python FastAPI: appropriate for scientific workloads but introduces a second primary language; may be revisited if analytic workload requires it.
- TimescaleDB: potentially useful at high data volumes, but avoid new dependencies until query benchmarks justify it.
- JWT for browser session: adds token lifecycle and revocation complexity; not required initially.
- Redis/BullMQ: postpone until import concurrency and orchestration require it.

## Consequences
The Codex bootstrap issue should create a modular monolith and document remaining unapproved choices. The owner can change this ADR before code is implemented. No real infrastructure has been provisioned.
