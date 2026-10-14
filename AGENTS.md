# Codex working instructions

Read `README.md`, `docs/product-requirements.md`, `docs/architecture.md`, and `docs/api-outline.md` before implementing.

## Workflow
- Work on a short-lived feature branch, one scoped task per pull request. Never push directly to `main`.
- Explain intended changes, affected database migrations, security implications and verification steps in each PR.
- Treat `docs/` and `db/schema.sql` as project specifications, **not** evidence that a runnable application already exists.
- Do not edit `AGENTS.md` without an explicit task requesting it. If changes seem necessary, describe them in the PR instead. This avoids automated edits causing recurring Git conflicts.
- Keep scope tight. Do not silently replace a specified stack, add commercial dependencies or make product decisions without recording the trade-off.
- Require executable tests (including negative authorization tests) and run them. Report what was actually run; do not claim success based on unexecuted checks.
- Do not commit secrets, real customer/user data, private datasets, API keys, tokens or generated credentials.

## Database and API
- PostgreSQL 15+; start from `db/schema.sql` and review carefully before treating it as a production migration.
- Expose a versioned REST API (`/api/v1`) and generate OpenAPI 3.1 documentation from implementation.
- Allow anonymous read/analysis of public series; restrict persisted dashboards and formulas to authenticated users; restrict imports and administrative operations.
- Passwords are Argon2id hashes only. Store session/one-time/share secrets as digests, and enforce server-side authorization on every read/write.
- Never evaluate arbitrary formula input as SQL, JS or Python: use a validated allowlisted AST with depth/size limits and unit/frequency validation.
- Handle data provenance, statistical revisions and source timestamps. Do not destructively update published observation history.
- Support international regions and regional aggregates, but do not assume national indicators have identical definitions or that aggregate rates can be naively summed.
- Validate time zone, frequency, base year, units, missing data, revisions and seasonal adjustment before joining series and computing correlations.
- Use migrations, indexes, pagination, rate limits and resource quotas where appropriate; design for large time-series datasets.

## MVP acceptance focus
1. Catalog discovery (indicator, region, dataset, source, series).
2. Time series retrieval with dates, metadata and revision/version selection.
3. Anonymous multi-series charts and analysis.
4. Secure sign-up, sign-in, sign-out and session refresh.
5. Save/load/update/delete a user's dashboards and chart settings.
6. Owner-scoped formulas and public/private sharing.
7. Data import jobs with lineage, retries, validation and observability.

If code and specifications conflict, surface the discrepancy for review rather than silently changing the original requirement.
