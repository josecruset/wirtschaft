# Codex development workflow and review checklist

## Branches
- Default branch: main; PR-only changes recommended with branch protection.
- The existing planning branch is docs/project-foundation (PR #1).
- Implement tasks only after the planning PR has been reviewed and merged, or explicitly branch from the approved specification branch and target it. Do not start from stale main with missing specs.
- Naming: feat/<issue-number>-short-slug, fix/<issue-number>-short-slug, chore/<issue-number>-short-slug, docs/<issue-number>-short-slug.
- One GitHub issue and one focused pull request per vertical slice, with a link to issue number.
- Do not make automatic edits to AGENTS.md without an issue specifically authorizing it.

## Proposed sequence
1. Review/merge planning PR #1.
2. ADR 0001 accepted on 2026-10-14; review other documents and complete issue #2 before code is started.
3. Bootstrap workspace, CI, Docker Compose (including staging override for host alias `staging`), local database and migrations. See `docs/deployment-staging.md`.
4. Data source import for two official, harmonized series.
5. Public catalog/time-series API and first comparison UI.
6. Identity and secure dashboards.
7. Advanced transformations and exports.

## Codex task template
- Context: read product requirements, ADR, security/data policy, source ingestion guide and issue dependencies.
- Scope: implement only the issue; do not add adjacent feature work.
- Deliverables: code + tests + docs/API contract + migration when relevant.
- Validation: exact commands executed, outcomes, screenshots for UI, any skipped checks and blockers.
- Security: list auth/data/privacy impacts and negative tests.
- PR: linked issue, notable design choices, definition of done, backward compatibility and residual risks.

## Review gates
- Architecture: adheres to approved decisions and no undocumented dependency.
- Code: static analysis, typecheck, lint, build and integration tests; no unreviewed generated migration.
- Data: lineage, measurement units, revision behavior, missing data and licensing.
- Security: IDOR/ownership tests, request limits, auth negative cases and no secrets.
- UI: anonymous path works; charts distinguish series definitions; accessibility basics.
- CI: all required checks actually passed and are associated with the PR head SHA.
- DB: rollback/backfill plan and query/index consequences recorded.
- Merge: human review after CI and acceptance checks; no automatic merge from Codex.

## Failure handling
When PR checks fail: collect failing test/error and smallest reproduction, classify underlying cause, request scoped fix on same branch, re-run relevant tests and verify result before merge. Unrelated design change requires a new issue.
