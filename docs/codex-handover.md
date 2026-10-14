# Codex handover — project initialization

Repository: josecruset/wirtschaft
Planning PR: https://github.com/josecruset/wirtschaft/pull/1
Status: specification and schema draft, not yet a functioning application.

## What to build
A web-based economic, demographic and social time-series explorer for professional users. Visitors compare public indicators anonymously. Registered users persist personal dashboards and formulas, optionally publish/read-share approved dashboard views. Include countries Germany, Spain, USA, EU and euro area, while keeping the region model expandable.

## Starting material (review in this order)
1. docs/product-requirements.md — vision and user workflows.
2. docs/decisions/0001-technology-and-boundaries.md — stack and containerized staging architecture **approved 2026-10-14**.
3. docs/architecture.md and db/schema.sql — architecture and draft 18-table relational model.
4. docs/security-and-data-policy.md — identity, authorization, public/private and license safeguards.
5. docs/source-ingestion.md — provenance-aware import process.
6. docs/api-outline.md and openapi/openapi.json — route categories and initial machine-readable API skeleton.
7. docs/development-workflow.md and docs/implementation-plan.md — sequencing and acceptance tests.
8. docs/deployment-staging.md — Docker Compose target via SSH alias `staging`; not yet deployed.
9. AGENTS.md — recurring Codex operating instructions.

## Non-negotiable engineering rules
- Do not equate differing indicators merely because the names match (e.g. US CPI versus EU HICP; EU M3 versus US M2).
- Store and expose source, unit, frequency, geography, adjustment and vintage for every returned observation.
- Keep private user dashboards/formulas behind server-side permission checks. Public catalog and anonymous comparisons require no account.
- Use safe formula AST evaluation, never arbitrary database or program execution.
- Preserve original source data and observation revisions; latest views must be derived rather than overwriting history.
- No unapproved paid service or third-party dataset usage; no actual secrets.

## Next command to Codex (after planning PR review/merge and issue #2 completion)
Implement the first open, unblocked GitHub issue only, on a new feature branch. Start with CI and local development workspace. Create a draft PR with a detailed testing report and wait for review. No feature implementation beyond the selected issue.

## Product-owner decisions still required
- Stack and container-on-staging target were approved by owner; no need to re-approve unless changing architecture.
- Review/merge planning PR #1 and close issue #2 only after validating schema and OpenAPI.
- Verify actual `staging` host environment and choose domain, proxy, email service and license before launch; do not assume SSH access or deploy automatically.
- Approve datasets and redistribution rights before ingesting external source data.
