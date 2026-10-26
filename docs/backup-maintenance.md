# Wirtschaft backup rotation and storage alarms

These explicitly operated host tools supplement the reviewed encrypted backup
producer. They do not migrate the database, import data, restart the shared proxy,
or configure other Duplicati jobs. Python 3.11+ and the existing OpenSSH SFTP client
are sufficient; no additional Python packages are needed.

## Protected layout and retention

The operator installs `deployment/backup_maintenance.py` as
`/srv/wirtschaft/bin/backup_maintenance.py`, and creates
`/var/backups/wirtschaft/local` alongside `ready` and `pending`. All directories
are owned by the operator, mode 0700; files are 0600. Symbolic links, hard links,
unexpected names, changed hashes, missing latest markers and unsafe permissions
stop maintenance. Production CLI roots are fixed; `/source` is the sole supported
prefix for execution inside the existing Duplicati container.

Only `ready` is a Duplicati source. After a proven successful offsite backup,
older confirmed archives move atomically to `local`, outside that source. At
steady state `ready` contains the current archive and `local` retains six previous
confirmed snapshots: seven captures total (normally seven nights). Older local
files may be removed only with a matching filename, size and SHA256 receipt. The
current verified archive is never removed. Unconfirmed or changed files are
retained and capacity alarms take precedence over destructive cleanup. Failed
backups do not authorize rotation or deletion. Rotation cannot overlap the
producer; both use its project-specific lock and check a durable active-transfer reservation. See [the P1 correction and staging containment report](pr34-p1-review.md) before installing this revision.

Before a backup, already confirmed old files are removed from the source, so
daily Duplicati versions stop accumulating all historical source archives.
Existing offsite retention remains `1W:1D,4W:1W,12M:1M`. It applies to backup
versions; at most an extra capture can still occur in a version when an older
unconfirmed archive must first be transferred. This is an infrastructure backup
policy, not an implementation of account erasure or legal retention under #23.

## Duplicati integration: only the Wirtschaft job

Keep the existing required preflight, including freshness, release, SHA256 and
full authenticated archive verification. Append the maintenance `before` action
to that same required hook. This ensures a preparation/rotation failure also
prevents the transfer. Keep the ordinary before hook as the own no-op; never
inherit general scripts that stop other services.

Set **only this job's** `run-script-after` to its own shell wrapper invoking:

```sh
python3 /source/srv/wirtschaft/bin/backup_maintenance.py after --host-prefix /source
```

Set **only this job's** `run-script-result-output-format=Json`. The official
[Duplicati script interface](https://docs.duplicati.com/automation-and-integration/scripts)
supplies the parsed result and temporary result file. The required hook creates
an immutable `offsite-session-<id>.json` and durable `offsite-active.json`, then
echoes `--backup-name=Wirtschaft-Staging:<id>`. The per-operation options
dictionary passes this identity to the after hook; the saved job name is unchanged.
The old shared `offsite-pending.json` is no longer consulted. Keep the ordinary
before hook as a no-op so it cannot overwrite this binding. Duplicati 2.2 caches
the after-script path before the required hook, so changing that path in hook
output would not bind a session; the supported option dictionary is intentional.

All source files remain reserved between hook processes. New preparation,
producer capture/publication, rotation and restore-bootstrap are refused while
a session is active. The after hook requires the exact active ID, a real,
non-interrupted, non-dry-run `Success` with zero warnings/errors, matching complete
file inventory and filesystem identities, operation/source/target and timestamps.
Receipts and once-only session/result consumption are one atomic ledger write;
then the reservation is removed and rotation may proceed. Missing IDs, fresh
replays and swapped results are refused. Protected manifests remain for audit.
Do not print environments, raw result logs or settings: they may contain secrets.

### Event-driven run of the dedicated job

After the producer has verified the encrypted archive, atomically published its
SHA-256/release marker and recovered its previously running writers, it releases
the common producer lock and asks systemd to start
`wirtschaft-offsite-dispatch.service`. A skipped fallback does not publish a new
artifact and does not send this event. The enabled
`wirtschaft-offsite-dispatch.timer` also reconciles the latest verified marker on
boot and every five minutes, covering a host restart or a failed systemd hint.

`deployment/offsite_dispatch.py` accepts only a marker that matches the protected
`ready` inventory and binds its state to artifact name, SHA-256 and release
commit. It checks the Duplicati server is running, confirms that ID `3` still
names `Wirtschaft-Staging`, and uses the documented `duplicati-server-util
run 3` command inside the existing `duplicati` container. It never reads or
writes Duplicati's SQLite database. The utility call is serialized; a running
or queued Duplicati task defers dispatch. `offsite-dispatch.json` and the
append-only, mode-0600 `offsite-dispatch.log` persist attempts and outcomes.
Failures use at most six submissions, with delays of 1 minute, 5 minutes,
15 minutes, 30 minutes and 1 hour between attempts; exhaustion stops submissions.
A restart reconciles the same artifact and its retry deadline. Repeated events for an
already submitted artifact do not submit again until the retry deadline, and a
matching entry in `offsite-receipts.json` is the only state that marks the
offsite operation confirmed. Local production success is reported separately.

The timer's age alarm remains authoritative: a missing offsite receipt warns
after 26 hours and becomes critical after 28 hours. The local backup is normally
published at 02:35 Europe/Madrid and dispatch starts after the producer releases
its lock, so the existing 45-minute required-hook freshness check remains
sufficient. No freshness check is disabled or widened.

For the approved cutover, install the two new `wirtschaft-offsite-dispatch.*`
units and `offsite_dispatch.py` in the versioned backup directory. In the
Duplicati UI, disable the schedule for **only** `Wirtschaft-Staging` (ID 3),
leaving the job, target, encryption, retention, filters and hooks intact; then
enable only the new dispatch timer. Confirm its first controlled invocation
against Duplicati's status and verify that it references job 3. Verify IDs 1, 2,
4 and 5 retain their previous schedules, options and enabled states. Run one real
end-to-end operation only after separate release approval: verify the producer's
`verified` marker and SHA-256, observe a Duplicati `Success` with no
warnings/errors, then confirm the matching file and timestamp appear in
`offsite-receipts.json` and the age monitor returns to healthy. A local marker or
ServerUtil queue response is not offsite proof.

Rollback after a failed cutover: disable only the new dispatch timer, resolve
any `offsite-active.json` reservation using the existing offline reconciliation
procedure, and restore the previous schedule for ID 3 in the UI. Keep its hooks,
archives, receipts, encryption and retention intact. Do not alter other jobs or
remove an active reservation while Duplicati may still be reading its source.

Failed, timed-out, malformed and orphan sessions remain reserved; no clock/PID
heuristic releases them. The monitor alarms on reservations older than two hours.
Offline reconciliation requires quiescing the own scheduler, proving all related
operations/continuing hooks stopped, verifying every reserved file and recording
an operator decision. An interrupted session never receives a success receipt.
A crash after receipt commit also remains blocked and its result stays consumed.
Do not simply remove an old active marker while Duplicati could still be reading.

The root-only `accept-restore` path requires an independent byte-for-byte offsite
restore proof, refuses an active transfer, and consumes each proof only once.
It cannot be used to unlock a transfer. Preserve historical proofs and receipts
on upgrade; independently revalidate receipts from the vulnerable implementation.
Only an approved coordinated upgrade may replace the old hooks and producers.

## Capacity monitoring and alarms

Install the own `wirtschaft-backup-storage.service` and `.timer`. The timer runs
two minutes after activation and every fifteen minutes thereafter. It measures
local available bytes/inodes, managed artifact bytes, latest capture age, last
confirmed offsite backup age and actual SFTP filesystem capacity/inodes using
read-only `df` and `df -i`. It never executes a shell command on the backup host.

The protected nonsecret `/srv/wirtschaft/config/backup-storage.json` contains
`host`, `user`, `remotePath` (`/archive/duplicati`), `keyFile` and `knownHostsFile`.
Use only the existing dedicated Wirtschaft SFTP account/key. Verify the known
host against the independently established fingerprint; do not accept arbitrary
keys or use the general backup-server SSH account. No OS-level disk quota or
reservation is claimed by this monitor.

| Condition | Warning | Critical / producer start refused |
| --- | --- | --- |
| Filesystem available bytes | below 20 GiB or 3 times largest archive | below 10 GiB or 2 times largest archive |
| Filesystem available capacity | below 15% | below 10% |
| Available inodes | below 10% | below 5% |
| Managed local artifacts | 16 GiB | 20 GiB |
| Snapshot or last offsite success age | over 26 h | over 28 h |

The age thresholds accommodate the 25-hour DST day; they do not guarantee a
24-hour RPO during failures. Unavailable SFTP capacity is an alarm, never evidence
of unlimited space. The measured filesystem capacity is shared capacity, not a
dedicated per-account quota. The monitor does not enforce a write-time filesystem
quota. The versioned `deployment/produce-backup.py` calls `capacity` before stopping any writers to refuse
starting a capture when current local capacity is already critical. A future
capture can exceed its estimate; failed captures remain unpublished and services
are recovered from a protected record persisted before stopping any writer.
The producer records only previously running own `api`/`worker` container IDs,
checks their project/service labels and restarts those exact existing containers.
No dependency or initially stopped service is started. SIGTERM/SIGINT cancel and
reap child groups, then restore the recorded writers. Both versioned producer
units require `ExecStopPost=...produce-backup.py --resume-only`, a separate
180-second cleanup budget and the shared lock/invocation checks. This handles
systemd timeouts and SIGKILL even when Python cannot run `finally`. Recovery is
idempotent; failures retain the record, block new captures and trigger OnFailure.
The bounded backup/verify work fits the 15-minute start budget with recovery
reserve. No publication occurs after a failed capture or failed recovery.

Alerts use the existing **Wirtschaft-only** mail helper and SMTP configuration.
Identical alerts are throttled to once per six hours, changed reasons alert
immediately, and failed mail transport is never marked delivered. The alarm
message must accurately cover backup/rotation/storage failures, without claiming
that the portal is still uninstalled. A separate `monitor --test-alert` proves the
real transport without filling disks, deleting archives or modifying production
thresholds; its status is isolated from the real monitor status. The journal and
protected `storage-monitor.json` carry measured metrics and reason codes. Mail
receipt confirmation is a separate acceptance step.

## Validation, evidence and rollback

```sh
python3 -m unittest discover -s deployment -p 'test_backup_*.py' -v
python3 -m unittest deployment.test_offsite_dispatch -v
node --test scripts/backup-maintenance.test.mjs
systemd-analyze verify deployment/wirtschaft-backup.service deployment/wirtschaft-backup-fallback.service deployment/wirtschaft-backup-storage.service deployment/wirtschaft-backup-storage.timer deployment/wirtschaft-offsite-dispatch.service deployment/wirtschaft-offsite-dispatch.timer
```

Tests exercise actual fixture file moves/deletions, missing receipts, last-good
protection, altered bytes, symlinks/hard links, unauthorized jobs/sources, failed
or replayed/dry-run results, concurrent producer locks, capacity thresholds and
alarm retry/throttling. Keep a live UI screenshot with the correct container ID
and absolute next-run times, independently restored real PostgreSQL evidence,
and before/after hashes of all other jobs' definitions/options/sources/filters
and schedules. Do not close #31 on synthetic tests alone.

Rollback requires quiescing the own workflow and resolving active transfer/recovery records first; do not mix hook/producer versions. It disables only the new monitor timer and restores only the Wirtschaft
job's previous own hook paths and required preflight. Retain `local`, `ready`,
receipts, archives and the database volume; do not reverse a database migration,
restart Duplicati or alter another job. Local rollback archives may be returned
to `ready` only under the producer lock with hash verification and no overwrite.
