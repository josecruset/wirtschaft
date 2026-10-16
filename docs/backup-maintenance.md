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
producer; both use its project-specific lock.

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
supplies the parsed result and temporary result file. The module requires a real,
non-interrupted, non-dry-run `Success` with zero warnings/errors, the correct
operation/source/name/target, matching prepared file hashes, and matching run
timestamps before recording receipts. Restore, test and list operations do not
rotate anything. Do not print the environment, result logs or settings: Duplicati
may include credentials there.

When upgrading an installation without receipts, the operator may bootstrap them
with `accept-restore` only after independently restoring **every named archive**
from the dedicated offsite target without local blocks and comparing all bytes.
The protected `/srv/wirtschaft/evidence/independent-offsite-proof.json` records
those names, hashes, sizes, the actual backup finish time and restore time. This
is a root-operated acceptance path, not an application/API permission.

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
must be resumed by the producer's `finally` path.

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
node --test scripts/backup-maintenance.test.mjs
systemd-analyze verify /etc/systemd/system/wirtschaft-backup-storage.service /etc/systemd/system/wirtschaft-backup-storage.timer
```

Tests exercise actual fixture file moves/deletions, missing receipts, last-good
protection, altered bytes, symlinks/hard links, unauthorized jobs/sources, failed
or replayed/dry-run results, concurrent producer locks, capacity thresholds and
alarm retry/throttling. Keep a live UI screenshot with the correct container ID
and absolute next-run times, independently restored real PostgreSQL evidence,
and before/after hashes of all other jobs' definitions/options/sources/filters
and schedules. Do not close #31 on synthetic tests alone.

Rollback disables only the new monitor timer and restores only the Wirtschaft
job's previous own hook paths and required preflight. Retain `local`, `ready`,
receipts, archives and the database volume; do not reverse a database migration,
restart Duplicati or alter another job. Local rollback archives may be returned
to `ready` only under the producer lock with hash verification and no overwrite.
