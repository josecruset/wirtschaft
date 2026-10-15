# Operator sequence for issue #11

Status: **Phase A preparation only**. No staging connection or deployment has
been performed. Read [authorization boundaries and private staging requirements](deployment-staging.md)
first. These steps are future manual operations after separate B/C approval.
Never use a remote Docker context from these tools; run them in the authorized
host session against its local Unix socket. Never source unreviewed env text.

## Build and release review

1. Review/merge the PR, select one full commit, target architecture and registry.
   Build API, worker and migrate from `Dockerfile.services` targets and web from
   `apps/web/Dockerfile`, passing `--build-arg RELEASE_SHA=<full-sha>`. Push only
   after registry authorization. Resolve and retain each immutable registry digest
   and build/base-image evidence. Preserve previous release images.
2. After authorized inventory, copy only reviewed manifests, deployment utilities
   and protected operator inputs to the selected host directory. Never transfer
   a developer `.env` or local fixture. Set a unique `wirtschaft-*` project name.
3. Resolve every `.env.staging.example` field, generate external protected secret
   files, check non-root readability, capacities, volume names, backup destination,
   TLS/renewal and the all-route private proxy gate. Protect the upstream loopback
   port from other untrusted local users/services using the approved host policy.
4. Locally render/check without deployment:

```sh
node deployment/plan.mjs verify /absolute/protected/release.env
node deployment/plan.mjs deploy /absolute/protected/release.env
```

Both commands validate protected files and `docker compose config --quiet`, then
emit **plans only**. They reject `--execute`. For subsequent Compose commands pass the same protected file with
`--env-file`; do not use shell `source`, print expanded secret values or dump
Docker environments.
Use only `-f compose.staging.yaml` and the explicit reviewed project/env. The
secret files contain no Compose interpolation and no secret is a command argument.

## Approved migration and start (Phase C only)

The following is an ordered checklist, not an automatic deployment script:

1. Obtain explicit owner approval for the exact commit/digests/window and retain
   backup/rollback references. Confirm private HTTPS gate before application
   startup. Do not replace another application's proxy, network or volume.
2. Pull approved pinned images. Stop API, worker and any one-off importer. Reserve an administrator-controlled DDL/role/password/GRANT/migration-free
   window; stopped services alone do not establish this condition.
   Preserve the gate/maintenance response while writers are stopped.
3. Start/check only DB. For an existing installation take an encrypted backup and
   complete the isolated restore drill **before migration**. On a proven first
   empty database, record that no prior state exists; take/test the first backup
   immediately after bootstrap before enabling access.
4. Run `docker compose ... up --no-deps --exit-code-from migrate migrate` once with the reviewed
   migration image. Check exit code and ledger checksums through 0010. Fail closed
   on drift/unsafe principals; never modify an applied migration or use force/reset.
5. Start API, idle worker and web using `up -d --no-deps --wait` with the selected
   manifest after DB/migration success. `--no-deps` prevents implicit re-running
   a migration during restart or rollback. Check internal health first.
6. Validate actual public certificate/chain/expiry, HTTP redirect, every unauthenticated
   HTTPS route denied, authenticated health, no direct DB/API exposure, Secure
   cookies, Origin/CSRF denials and owner isolation. Verify mail remains disabled,
   no source data was auto-published, and no secrets enter proxy/application logs.
7. `node deployment/plan.mjs record <protected-env> <external-record.json>` verifies
   actual container image IDs against approved digests and OCI commit labels,
   including the retained exited one-shot migrate container, then writes private technical evidence (commit, digests, ledger, timestamp).
   Attach owner approval, proxy/TLS/health, backup and drill references separately;
   the record does not claim deployment approval. Retain failed release evidence.

The `...` above expands to the following explicit arguments (replace both
operator-selected placeholders; no shell sourcing is needed):

```sh
docker compose --project-name <reviewed-project> --env-file <absolute-protected-release.env> -f compose.staging.yaml <reviewed-action>
```

The planner and backup tools pass the validated env map directly to Compose and
use `/dev/null` as its env file, avoiding accidental checkout `.env` inheritance. Do not run `down -v`, prune, destructive SQL,
seed fixtures or automatic real imports on staging. Default importer is offline;
source egress and publication require review and explicit operator selection.

## Encrypted backup and isolated recovery drill

Backup tooling is manual, refuses remote Docker and refuses running application
services. Independent DML clients remain safe for the MVCC table snapshot; global
role/DDL changes still require an operator-controlled maintenance window. It streams a custom PostgreSQL dump plus role definitions (including
credential hashes), schema owners, function ACLs, RLS/policies, migration checksums
and table counts into an AES-256-GCM authenticated archive. Neither plaintext dump
nor role SQL is written to disk. Treat archives as sensitive account/data records.
Metadata, counts, content fingerprints and pg_dump use one exported read-only
REPEATABLE READ snapshot. Before/after role and metadata validation rejects detected
administrative drift; it cannot prove absence of transient changes.
A completed file is mode 0600, fsynced and atomically published without overwrite;
failed partial files are removed and unpublished crash partials are refused. Archive limit is 16 GiB, metadata limit 2 MiB, subprocess limit five
minutes: review limits against real data size before use, do not silently truncate.

Default CLI calls are plans. For an authorized local drill or C backup only:

```sh
node deployment/backup.mjs backup <protected-env> <unique-external-file.wbackup> --execute
node deployment/backup.mjs verify <protected-env> <external-file.wbackup> --execute
node deployment/backup.mjs restore-drill <protected-env> <external-file.wbackup> --execute
```

Keep encryption key in a separate protected store with tested recovery access;
copy encrypted archives off-host after verifying them and record the key version,
checksum, timestamp, commit and drill result. Owner must approve RPO/RTO, backup
frequency, retention, access and deletion policy (issue #23). No cron, offsite
credentials, automatic pruning or legal retention assumption is installed here.

The drill authenticates the **entire** archive before creating any target. It
always creates a new random PostgreSQL cluster/volume on `--network none`, without
published ports, retains the source bootstrap role identity (including PostgreSQL 17 grantor
semantics), skips only that already initialized role's exact CREATE statement,
restores all role attributes/memberships then the database including owners and ACLs, and
compares role attributes/memberships/grantors, ledger, definitions, grants,
RLS/policies and all table counts. It removes
only its newly created drill resources. PostgreSQL dumps are executable SQL: use
only trusted backups/keys. **Do not use `--no-owner` or `--no-acl`**: capability
functions rely on separate NOLOGIN owners and restricted EXECUTE grants. Successful
listing alone is not a restore test. Live replacement of a database is intentionally
not implemented and requires separate recovery approval and a preservation plan.

## Rollback

`node deployment/plan.mjs rollback <current-record> <previous-record> <compatibility.json>`
requires protected external records, distinct full commits, four pinned previous
application images and a matching retained-ledger SHA256. Compatibility JSON has
`from`, `to`, `schemaChecksum`, `compatible: true`, `ownerApprovalReference`.
A reviewer must establish actual application/schema compatibility; a boolean is
not proof. The planner refuses missing/mismatched evidence and **never executes**.

After separate approval and verified backup/drill, retain the current PostgreSQL
volume/schema and private gate, stop writers, select only previous API/worker/web
digests and restart with `--no-deps`. Do **not** run the previous migrate image.
Verify health/access/ownership and retain the failed-release record. If the previous
application cannot read the retained schema, stop and prepare a reviewed forward
fix or separately authorized recovery. Existing down migrations are development
rollback tools, not an automatic staging rollback: they may delete capabilities
or immutable history. Never downgrade PostgreSQL over an existing data volume.

PostgreSQL references: [pg_dumpall role backups](https://www.postgresql.org/docs/17/app-pg-dumpall.html),
[PG17 membership grantors](https://www.postgresql.org/docs/17/sql-grant.html).
The drill preserves the original bootstrap identity because grants attributed to
that identity have special authorization semantics; it does not rewrite grants
or grant additional privileges to application roles.

Read [the exact review safeguards and limitations](review-28-safeguards.md) before
claiming consistency: transactional table state is synchronized, while sequences
and global role exports are not an atomic whole-cluster snapshot. Phase C requires
review of the administrator-controlled maintenance window and target filesystem.
