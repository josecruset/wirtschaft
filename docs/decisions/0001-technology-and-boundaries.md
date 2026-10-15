# ADR 0001 — Technology stack and service boundaries

Date: 2026-10-14
Status: ACCEPTED BY PRODUCT OWNER on 2026-10-14 (stack and containerized staging target)

## Context
Wirtschaft is a statistics-focused, web-based, self-service analysis tool for professional users. It needs publicly available charts, user-scoped dashboards, ingest pipelines and large historized series. The owner's previous work includes TypeScript, NestJS, Prisma, PostgreSQL and web frontends.

## Accepted decisions
- Repository: single pnpm TypeScript monorepo.
- Frontend: React + Vite + TypeScript; React chart interface with Apache ECharts, TanStack Query and accessible standard HTML controls. Responsive, desktop-first analytical UX. No server-side rendering for MVP.
- API: NestJS + TypeScript; OpenAPI 3.1; DTO validation; one modular monolith initially.
- Data: PostgreSQL 15+ (prefer modern supported production release). Prisma for ordinary records and transaction boundaries; reviewed SQL for time-series bulk operations, materialized views and custom DB constraints. Schema source of truth becomes versioned migrations, not ad hoc schema pushes.
- Ingestion: independently runnable TypeScript worker/CLI within the same codebase; scheduled externally or via bounded application jobs, advisory locking and idempotent upsert/import; no Redis dependency in MVP.
- Local development: Docker Compose for PostgreSQL and services, reproducible seed fixtures. CI: GitHub Actions for typecheck, lint, migration, tests and build.
- Authentication: cookie-based server-side session backed by persisted hashed opaque secrets. No JWT requirement for browser MVP.
- Deployment: API, web UI, import worker and PostgreSQL run as containers orchestrated with Docker Compose. The designated **staging server** is reachable from the owner's environment via SSH host alias `staging`. Treat `staging` as an SSH alias, not a DNS name or publicly accessible URL. Container runtime and permissions, remote directories, reverse proxy, DNS, certificates and email provider remain to be verified before deployment.
- Staging deployment rules: build versioned images, isolate the database on a private Docker network, persist PostgreSQL data in a managed volume, inject secrets outside Git, use health checks and restart policies, run reviewed migrations safely, back up before risky changes, and document rollback. Do not deploy automatically before the owner explicitly authorizes first deployment.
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
The owner approved the proposed TypeScript/NestJS + React/Vite + PostgreSQL stack and container-based staging deployment on 2026-10-14. Codex bootstrap issue #3 should create the modular monolith and Docker Compose setup, including a staging deployment template, without assuming access to the host. Review of PR #1 and the database schema in issue #2 remains outstanding. No real infrastructure has been provisioned or contacted by this decision.

## Issue #11 Phase A clarification (2026-10-15)

The owner's target origin is `https://wirtschaft.cruset.com`; supplied DNS target
`207.180.215.74` remains unverified. SSH alias `staging` retains its configured user.
The staging manifest is standalone rather than an overlay, avoiding inheritance
of development builds and environment credentials. Mounted secret files, distinct
operation logins, a private all-route HTTPS gate, authenticated encrypted backups
and isolated owner/ACL-preserving restore drills are prepared locally. No host
access, certificate issuance or deployment is authorized by this preparation.
Read-only inventory (B) and deployment (C) each require separate owner authorization.
Public registration remains gated by issues #20/#23. See the current
[staging guide](../deployment-staging.md) and [operator sequence](../bootstrap-operations.md).
