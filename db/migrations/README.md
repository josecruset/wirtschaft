# Reviewed SQL migrations

`0001_domain.sql` retains all 18 draft tables and adds reviewed constraints/ownership keys. `0002_integrity.sql` enforces row policies, publication safety, append-only vintages and bounded temporal queries. `0003_import_lineage.sql` adds immutable import audits and `0004_public_api.sql` adds publication-scoped metadata policies, a safe provenance view and catalog index. Matching reverse migrations are in `down/`. See [the review and mapping](../../docs/schema-review.md). The original `db/schema.sql` remains an unexecuted historical draft.

Run `pnpm db:migrate` with protected `DATABASE_URL`. The runner validates up/down SHA-256 checksums, migration ordering, paired filenames and SQL transaction-control tokens; a database transaction plus advisory lock serializes operations. All pending files commit atomically. It upgrades the empty merged bootstrap ledger by adding rollback checksums; a populated legacy ledger without verifiable reverse checksums fails closed.

Rollback requires `node db/migrate.mjs down <latest-file.sql>` and refuses an unspecified or non-latest target. Checksums on both directions are verified, and failed reverse DDL rolls back with the ledger unchanged. Security removal/data loss makes reverse migrations an explicit backed-up operation, never startup behavior. Shared `btree_gist` infrastructure is retained when application tables are removed.

Use immutable four-digit version prefixes and PostgreSQL dollar-quoted function bodies. The lexical guard handles nested comments, doubled quotes, E-strings and tagged dollar bodies; it blocks top-level BEGIN/COMMIT/END/ROLLBACK/ABORT/START TRANSACTION, savepoints, prepared transactions and transaction-mode changes. It is a guard for trusted repository SQL, not a general SQL evaluator or security sandbox.

Migration 0005 supplies separate auth capabilities. Migration 0006 supplies immutable owner-bound observation manifests and private capabilities; its rollback refuses any nonempty evidence table. See [the manifest operation/retention guide](../../docs/observation-manifests.md). No existing migration is edited.

Migration 0007 adds the separate dashboard capability role, soft deletion, bounded optimistic versions, immutable revision/manifest composite references and revocable reviewed-revision shares. Its rollback refuses any owned dashboard/share/evidence. See [saved dashboards](../../docs/saved-dashboards.md).

Migration 0008 adds restricted formula capabilities, immutable version/dependency/manifest references, operator-reviewed source semantics with review fingerprints, formula-execution manifest format 2 and reviewed redacted result sharing. Version-1 comparison save/load stays isolated. Rollback refuses retained formula evidence or semantic reviews. See [formulas and exports](../../docs/formulas-and-exports.md); the draft schema remains unchanged.

Migration 0009 adds cross-analysis-v1/manifest format 3, the public-only current-reviewed-semantics view and a private formula-owner validation helper. Existing capabilities preserve older formats; no business table or observation rewrite is introduced. Down refuses retained format-3 evidence, then restores prior functions/format constraints. See [cross-domain statistical and operational policy](../../docs/cross-domain-analysis.md).

Migration0010 broadens the fixed source/review/geography allowlist for official families and prevents the importer principal from making those datasets public. No observation rewrite, table or runtime grant. Down refuses all retained non-HICP audit jobs. See [source expansion runbook](../../docs/sources/official-import-runbook.md).
