# PR #28 independent review corrections

Scope: [review 5533670346](https://github.com/josecruset/wirtschaft/pull/28#pullrequestreview-5533670346),
Issue #11 Phase A. No SQL migration, SSH, target inventory, DNS/TLS change, merge
or deployment is introduced. Existing private access, capabilities and immutable
history are retained. PR remains draft for another independent review.

## Operation principal policy

`db/operation-privileges.mjs` defines the allowlist; `provision-operations.mjs`
checks it transactionally before bootstrap succeeds. Checks use effective
`has_*_privilege` predicates, including PUBLIC and inherited grants, ownership,
column grants, grant options and altered default privileges. All persistent
non-system schemas of the configured database are inspected, not just objects in
the application schema. Other databases and system-object privileges are not
a whole-cluster sandbox assurance.

| Object | Idle worker | Importer / wirtschaft_ingest |
| --- | --- | --- |
| Application tables | None | SELECT/INSERT on data_source, dataset, indicator, region, series, observation, import_job, import_payload, observation_lineage; UPDATE only dataset, series, import_job |
| Views | None | SELECT only observation_latest in the configured application schema |
| Sequences | None | USAGE only observation_id_seq in that schema; no SELECT/UPDATE/grant option |
| Schemas | Existing PUBLIC USAGE on public | USAGE on public/application schema; never CREATE, ownership or grant options |
| Routines | Reviewed PUBLIC invoker baseline only | Same; no direct routine grants, SECURITY DEFINER capability or procedures |
| Membership | None | Only wirtschaft_ingest with INHERIT and without ADMIN OPTION; group has no parent memberships |
| Database | Existing PUBLIC CONNECT/TEMP baseline | Same; no CREATE, ownership or grant options |

The routine exceptions preserve existing migration-defined invoker helpers and
triggers without revoking PUBLIC rights used by legitimate capabilities. Exact
body/type/language/execution-attribute hashes are committed for the 14 existing
application routines. Only the packaged btree_gist 1.7 C routines with default
ACLs and bootstrap ownership are additionally allowed. SECURITY DEFINER,
operation-principal ownership, direct EXECUTE grants and grant options fail.
Do not regenerate fingerprints from a possibly drifted database to make a check
pass: review the versioned migration change and update the policy deliberately.

Worker/importer logins cannot be superusers, BYPASSRLS, CREATEDB, CREATEROLE or
REPLICATION roles. Neither may own inspected tables/views/sequences/routines or
schemas. Additional privileges on an otherwise allowed importer table (e.g.
TRUNCATE) also fail. Narrow column grants on private account tables are detected.
No blanket REVOKE or alteration of existing application capabilities occurs.

Limits: this is a provisioning-time drift guard, not a PostgreSQL sandbox or a
continuous monitor. System schemas/built-in routines, ordinary catalog visibility,
type USAGE and the existing CONNECT/TEMP PUBLIC baseline remain available.
Privileged administrators, image/extension supply chains and later deliberate
superuser changes are trusted boundaries. Unknown future application routines,
extension versions or expanded import privileges require a reviewed policy
update. Test-schema fixtures do not establish actual staging-host permissions.

## Backup consistency model

The backup opens a dedicated **REPEATABLE READ READ ONLY** transaction, exports
its snapshot with `pg_export_snapshot()` and holds it until pg_dump completes.
All row counts, bounded-memory row-content fingerprints, schema/column metadata,
constraints, indexes, triggers, policy/ACL definitions and the migration ledger
are read in that transaction. `pg_dump --snapshot=<id>` uses the same view.
Independent ordinary DML clients can commit without being stopped or enlisted
in an advisory protocol; their post-snapshot inserts/updates do not enter the
archived table data or its counts/fingerprints. A regression test commits both a
same-count update and an insert through an independent connection after export,
then restores the archive and compares the captured state.

This uses normal PostgreSQL read/pg_dump ACCESS SHARE locks, not new global
writer locks. No connection is cancelled or terminated. Lock waits are bounded
to one second, statements to 30 seconds, and snapshot/dump processes to five
minutes; contention or timeout aborts publication. Long snapshots retain old row
versions and can delay conflicting DDL through ordinary read locks; review data
size, vacuum pressure and maintenance timing before Phase C.

**Scope of the guarantee:** transactional table data and its captured MVCC state
share one snapshot. This is not an atomic whole-cluster point-in-time backup.
PostgreSQL sequence values are nontransactional and pg_dump records their later
high-water state; gaps are expected, and precise historical sequence replay is
not claimed. Global roles/passwords/memberships are exported by pg_dumpall,
which has no matching snapshot option. Role SQL and schema/permission/ledger
fingerprints are compared before and after capture; steady concurrent changes
abort the backup. Changes followed by a reversal between checks (ABA), privileged
catalog changes and every possible DDL race cannot be excluded by this guard.
An administrator-controlled **DDL/role/password/GRANT/migration-free window is
still required**. Phase A does not enforce that window by locking a cluster or
terminating clients. No full cross-catalog consistency guarantee is claimed.
This limitation remains a Phase C acceptance gate and must be reviewed with the
operator rather than inferred from stopped Compose services.

Backups currently support the dedicated public application schema only; extra
user schemas fail validation. Schema, column ACLs/default privileges, enum/domain
types, extensions and sequence definitions are included in comparison. The
row-content fingerprints use order-independent MD5-derived sums/XORs in constant
aggregate memory to detect accidental differences without collecting private
rows in logs; they are **not** an adversarial integrity proof. AES-256-GCM
provides archive authentication. Source superusers, backup producer and key
holders remain trusted, and dumps are executable SQL.

## Archive publication and restore

Encryption streams only to a random 0600 `.partial-*` path outside Git. The GCM
tag is finalized only after dump completion and metadata/role checks. File data
is fsynced, then a same-directory hard link atomically publishes the final name
without overwriting an existing archive; directory metadata is fsynced as well.
Errors remove only this operation's partial/new publication. A crash can leave
an explicitly unpublished partial, which verification refuses. Existing backups
are preserved on name collisions. Use a protected local filesystem supporting
hard links and fsync; review filesystem semantics in Phase B/C.

Restore authenticates the entire published archive first and uses a new random
cluster/volume with network none. It preserves bootstrap identity, all roles,
owners, ACLs and RLS, and compares schema/ledger/counts **and content fingerprints**.
Older authenticated archives remain comparable against their recorded metadata
profile; absence of the new consistency marker does not establish an MVCC guarantee.
It never replaces a running database. Wrong keys, corrupted archives, metadata
drift, concurrent role-password rotation, stream failure and name collisions have explicit regression tests.

## Linux secret-file boundary

Staging secret files remain 0600 and owned by APP_UID/APP_GID; app/migrate run as
that non-root identity. Official PostgreSQL 17 starts its entrypoint as root,
reads POSTGRES_PASSWORD_FILE once, unsets the `_FILE` variable and exports the
password for the re-exec as postgres. The database daemon does not require the
original APP_UID-owned file to become world/group readable. Do not force a
non-root entrypoint or weaken file modes to make a custom image start.

The local staging smoke verifies mounted password-file numeric UID/GID/mode (root or the approved
APP_UID, mode 0600), validates host ownership separately, and proves correct/incorrect
password acceptance/denial over the private DB service address (not localhost trust),, non-root postgres identity, non-root
application processes, and absence of plaintext URL/password Docker Env fields.
Linux GitHub Actions exercises this with real bind mounts and the reference
PostgreSQL 17 image. Actual target-host mount permissions, rootless/userns mappings,
image architecture and entrypoint semantics still need Phase B inventory and a
separately approved Phase C restore on that host. No target-host claim follows
from macOS/Colima or GitHub runner success.

References: [shared snapshots](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-SNAPSHOT-SYNCHRONIZATION),
[pg_dump --snapshot](https://www.postgresql.org/docs/17/app-pgdump.html),
[sequence isolation exception](https://www.postgresql.org/docs/17/transaction-iso.html),
[privilege predicates](https://www.postgresql.org/docs/17/functions-info.html),
[official PostgreSQL entrypoint](https://github.com/docker-library/postgres/blob/master/docker-entrypoint.sh).

## Verification and changed files

All requested commands ran successfully locally: `pnpm format:check`, `pnpm lint`,
`pnpm typecheck`, `pnpm test` (115 tests), `pnpm db:validate`, `pnpm test:db`
(78 PG17/HTTP tests), `pnpm test:compose` (78 PG17/HTTP plus 14 browser tests),
`pnpm test:staging` and `pnpm openapi:check`. Generated contracts have no diff.
The first parallel Compose run had two time-sensitive failures (share expiry and
finished_at >= started_at); the standalone DB suite and sequential full Compose
rerun passed. No application assertion or security check was weakened to pass.
GitHub Actions evidence for the correction commit is recorded in PR #28 after CI.

The added PG17 regression covers 21 privilege-drift scenarios. Archive tests
cover stream/validation failure and no-overwrite publication. The staging smoke
adds independent concurrent DML, permission drift, password-only role drift,
content-preserving isolated restore, private TCP password acceptance/denial,
secret mount permissions and process UID/GID checks.

Correction files relative to reviewed commit 9fe2bdc:

- `db/operation-privileges.mjs` (new), `db/provision-operations.mjs`, `db/test/operations.test.mjs`
- `deployment/snapshot-session.mjs` (new), `deployment/backup.mjs`
- `scripts/deployment.test.mjs`, `scripts/smoke-staging.mjs`
- `docs/review-28-safeguards.md` (new), `docs/bootstrap-operations.md`, `docs/deployment-staging.md`, `README.md`
