# PR #34: P1 review corrections and staging containment

Status: proposed source correction; **not installed on staging**. No merge is
requested. The application, backup schedules, job configuration and running
services on staging remain unchanged pending separate approval.

## Findings and corrections

The [independent review](https://github.com/josecruset/wirtschaft/pull/34#pullrequestreview-5545045584)
identified two blockers in reviewed commit `84e49491c78beedb15e6192f4e951ca5c9c8ee72`:

1. The required hook released its kernel lock before the transfer and overwrote
   a shared pending inventory. A second preparation could move files still being
   transferred; A's success could acknowledge B's never-transferred file.
2. Default SIGTERM skipped Python's `finally`. The installed 15-minute unit
   deadline could expire during two individually allowed 650-second operations,
   leaving previously running own writers stopped. OnFailure only sent mail.

The source correction reserves the whole ready inventory with a durable active
session under the common producer lock. Each session has a random 128-bit ID,
create-once immutable manifest, file hashes/sizes and filesystem identities.
Prepare, rotation, restore-bootstrap and producer publication all observe the
same reservation; it survives hook exit, reboot and timeout. Sessions never
expire automatically. The after hook requires the ID passed by that exact
Duplicati operation through the supported `backup-name` option update. It never
uses the newest pending inventory. The job's saved name/schedule is unchanged;
only the operation name receives a session suffix. Receipts and consumption of
the session/result SHA256 are committed atomically in one ledger update. Missing,
mismatched, replayed or altered results cannot authorize deletion. A malformed or
failed result retains the reservation and eventually raises an unresolved-session
alarm. File access remains root/operator-only; this is not a defence against an
administrator deliberately forging protected files or invoking Docker directly.

Before stopping any writer the producer durably stores the exact subset of
running `api`/`worker` container IDs, release/configuration fingerprint and systemd invocation
identity. Importer activity blocks capture. SIGTERM/SIGINT cancel and reap child
process groups and run recovery; repeated signals during recovery cannot bypass
it. Recovery validates the recorded project/service labels and starts only those exact existing container IDs, retries boundedly
and leaves the record intact on failure. It never recreates containers or starts
services that were originally stopped. New captures refuse unresolved recovery.
Both versioned producer units invoke the same idempotent `--resume-only` command
through `ExecStopPost`, including failed startup, timeout and cgroup-kill paths.
An older unit invocation cannot recover a different invocation's state.

Backup and verification are bounded to 300 and 120 seconds, stop to 45 seconds,
capacity/status to 30/20 seconds (plus bounded 10-second identity probes), lock acquisition to 10 seconds and recovery to
150 seconds. The unit's 15-minute start budget and independent 180-second stop
budget leave time for child termination and recovery. SIGKILL cannot be caught;
the separate systemd cleanup owns that path. Docker/host failure may prevent
recovery; durable evidence remains and OnFailure alarms, rather than pretending
the writers resumed. No archive is published after a failed or interrupted
capture or unsuccessful recovery. No database migration or application/API
permission changes are involved.

## Regressions and verification

The same regression assertions were executed against an isolated export of the
reviewed commit and the corrected source. Four assertions fail on the reviewed
code: second preparation admitted during A, A success acknowledging B-only data,
fresh success consumed twice, and SIGTERM leaving the recorded writer stopped.
Fixtures use only synthetic files and substitute all Docker/operator operations.
The corrected tests additionally cover immutable manifests, changed inodes,
bootstrap exclusion/replay, result swaps, ledger-commit crash, orphan reservations,
partial stop, failed restart retry, configuration/owner tampering, child timeout,
SIGKILL cleanup and initially stopped/foreign services.

CI also executes actual transient systemd units on the isolated Linux runner:
SIGTERM timeout and SIGKILL timeout with the proposed ExecStopPost command, fake
Docker and synthetic files. This tests the real manager/cgroup path. A separate
integration uses the exact immutable deployed Duplicati image, an isolated local
file backend and two real operations to verify that required-hook option changes
reach the corresponding after hook. No production keys, source data, offsite
repository or SMTP credentials are involved. Full workspace, database, Compose,
browser, TLS and backup/restore tests remain in the required CI workflow.

## Read-only staging assessment: 16 October 2026, Europe/Madrid

The installed producer/maintenance hashes still match reviewed `84e4949`; both
producer units have `TimeoutStartSec=15min`, default `TimeoutStopSec=90s`,
`KillMode=control-group` and no ExecStopPost. They are inactive between captures.
The own producer timer is next scheduled for **17 October 02:35**, fallback and
Duplicati for **03:00 Europe/Madrid**. The own Duplicati job uses required/after
hooks, JSON results and a 10-minute script timeout. Those timeout settings do not
repair the two blockers. Installed files, units, jobs and schedules were only
read. Other job definitions and container state were captured as hashes/metadata
for comparison; no secrets were exported. During the follow-up inspection an unrelated portal container was externally replaced. This is recorded as an observed difference, not claimed as unchanged or investigated beyond container metadata. No action in this task changed that service.

### Recommended temporary containment — approval required, not executed

Before the next 02:35 window, pause **only** the Wirtschaft producer/fallback
timers and its own 03:00 Duplicati schedule. Do not stop a running capture without
checking and recovering exactly its previously running writers. Preserve all
ready/local/pending archives, existing receipts, independent keys and offsite
versions; do not rotate, bootstrap, invoke extra CLI backups or prune anything.
Keep storage/age monitoring and alarm delivery active. Pausing new captures
increases backup age and can trigger the intended age alarms; the verified
historical restore is not a guarantee of continued fresh backups.

At the read-only inspection the own producer units were inactive. This is not a
claim that pausing is safe at some later time: recheck own active operations
before applying containment. No change to another backup job, shared Duplicati
container, proxy or application/database service is needed for containment.

Installation of the fix requires separate approval and a coordinated upgrade of
maintenance, producer, hooks and **both** units. Quiesce the own scheduler and
ensure no own transfer/producer/restore is running; reject unresolved old pending
operations. Preserve old evidence and independently verify any receipt imported
from the vulnerable implementation. Never discard an active reservation merely
because its PID is absent or a deadline passed. Resolve an orphan only after
proving all associated operations/continuing hooks have stopped, checking every
reserved file and recording an explicit operator decision; interrupted sessions
receive no success receipt. Clear the reservation only in that offline controlled
procedure. A crash after ledger commit also needs that reconciliation, and the
consumed result must remain consumed.

After coordinated installation, verify unit syntax, repeat isolated drills and
own live acceptance under the approved administrative window, then re-enable
only the own schedules. Existing independent recovery copies remain untouched.
Independent review of this PR is required before any merge.

Implementation references: [Duplicati 2.2 hook option propagation](https://github.com/duplicati/duplicati/blob/v2.2.0.3_stable_2026-01-06/Duplicati/Library/Modules/Builtin/RunScript.cs),
[official hook timeout semantics](https://docs.duplicati.com/automation-and-integration/scripts),
[systemd ExecStopPost and failed-start cleanup](https://github.com/systemd/systemd/blob/v252/man/systemd.service.xml).
