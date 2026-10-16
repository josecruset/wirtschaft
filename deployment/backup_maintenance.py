#!/usr/bin/env python3
"""Wirtschaft-only artifact receipts, rotation and capacity checks (stdlib only)."""
import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
import pathlib
import re
import stat
import subprocess
import sys
import uuid
import urllib.parse

UTC = dt.timezone.utc
NAME = re.compile(r"\d{8}T\d{6}Z-[0-9a-f]{8}\.wbackup\Z")
GIB = 1024**3


def now():
    return dt.datetime.now(UTC)


def timestamp(value):
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timezone required")
    return parsed


def secure(path, directory=False):
    s = path.lstat()
    if path.resolve() != path.absolute() or s.st_uid != os.geteuid():
        raise ValueError("unsafe ownership or symlink")
    if stat.S_IMODE(s.st_mode) != (0o700 if directory else 0o600):
        raise ValueError("unsafe permissions")
    if directory:
        if not stat.S_ISDIR(s.st_mode):
            raise ValueError("directory required")
    elif not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
        raise ValueError("single regular file required")
    return s


def read_json(path):
    secure(path)
    if path.stat().st_size > 4 * 1024 * 1024:
        raise ValueError("metadata too large")
    return json.loads(path.read_text())


class ActiveSessionError(RuntimeError):
    """Fail closed until the exact transfer has completed or is reconciled offline."""


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_json(path, data):
    secure(path.parent, True)
    temp = path.with_name("." + uuid.uuid4().hex + ".tmp")
    with temp.open("x") as f:
        os.chmod(temp, 0o600)
        json.dump(data, f, sort_keys=True)
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())
    os.replace(temp, path)
    sync_dir(path.parent)


def exclusive_json(path, data):
    """Publish complete immutable metadata without replacing an existing record."""
    secure(path.parent, True)
    temp = path.with_name("." + uuid.uuid4().hex + ".tmp")
    try:
        with temp.open("x") as f:
            os.chmod(temp, 0o600)
            json.dump(data, f, sort_keys=True)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.link(temp, path)  # atomic create-if-absent, never overwrite
        temp.unlink()
        sync_dir(path.parent)
    finally:
        if temp.exists():
            temp.unlink()


class Maintenance:
    def __init__(self, root, backups):
        self.root, self.backups = pathlib.Path(root), pathlib.Path(backups)
        self.ready, self.local = self.backups / "ready", self.backups / "local"
        self.evidence = self.root / "evidence"
        for p in [self.root, self.backups, self.ready, self.local,
                  self.evidence, self.root / "run"]:
            secure(p, True)

    @contextlib.contextmanager
    def lock(self):
        p = self.root / "run/producer.lock"
        fd = os.open(p, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            secure(p)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield
        finally:
            os.close(fd)

    def assert_idle(self):
        # Durable reservation, not a PID/lease: process death, reboot and hook
        # timeout must never release files that Duplicati could still be reading.
        p = self.evidence / "offsite-active.json"
        if p.exists() or p.is_symlink():
            read_json(p)
            raise ActiveSessionError("offsite session requires completion or offline reconciliation")

    def session_path(self, session_id):
        if not isinstance(session_id, str) or not re.fullmatch("[0-9a-f]{32}", session_id):
            raise ValueError("explicit session identity required")
        return self.evidence / ("offsite-session-" + session_id + ".json")

    def identities(self):
        return {p.name: {k: getattr(secure(p), k) for k in
                        ["st_dev", "st_ino", "st_size", "st_mtime_ns", "st_ctime_ns"]}
                for p in self.ready.iterdir()}

    def inventory(self, directory):
        result = {}
        for p in directory.iterdir():
            if not NAME.fullmatch(p.name):
                raise ValueError("unrecognized artifact")
            s = secure(p)
            with p.open("rb") as f:
                digest = hashlib.file_digest(f, "sha256").hexdigest()
            result[p.name] = {"sha256": digest, "bytes": s.st_size}
        return result

    def latest(self):
        m = read_json(self.evidence / "latest-backup.json")
        p = pathlib.PurePosixPath(m["file"])
        if (m.get("verified") is not True or p.parent != pathlib.PurePosixPath(
                "/var/backups/wirtschaft/ready") or not NAME.fullmatch(p.name)
                or not re.fullmatch("[0-9a-f]{40}", m["commit"])):
            raise ValueError("invalid latest marker")
        return p.name, m

    def receipts(self):
        p = self.evidence / "offsite-receipts.json"
        return read_json(p) if p.exists() else {"files": {}}

    def rotate(self, receipts):
        with self.lock():
            self.assert_idle()
            return self._rotate(receipts)

    def _rotate(self, receipts):
        """Caller holds the common lock; reservation must also be absent."""
        self.assert_idle()
        latest, marker = self.latest()
        ready, local = self.inventory(self.ready), self.inventory(self.local)
        if latest not in ready or ready[latest]["sha256"] != marker["sha256"]:
            raise ValueError("latest missing or changed")
        if set(ready) & set(local):
            raise ValueError("ambiguous duplicate artifact")
        moved, deleted = [], []
        for name, signature in ready.items():
            if name == latest or receipts["files"].get(name) != signature:
                continue
            # Private, same-filesystem directories and common producer lock;
            # never overwrite any existing destination.
            destination = self.local / name
            if destination.exists() or destination.is_symlink():
                raise ValueError("rotation collision")
            os.rename(self.ready / name, destination)
            sync_dir(self.ready)
            sync_dir(self.local)
            local[name] = signature
            moved.append(name)
        # Current ready archive plus six local snapshots: seven in total.
        # Never delete unconfirmed files, even when the budget is exceeded.
        confirmed = {k for k, v in local.items() if receipts["files"].get(k) == v}
        keep = set(sorted(confirmed, reverse=True)[:6])
        for name, signature in local.items():
            if name not in keep and receipts["files"].get(name) == signature:
                secure(self.local / name)
                (self.local / name).unlink()
                deleted.append(name)
        sync_dir(self.local)
        present = set(self.inventory(self.ready)) | set(self.inventory(self.local))
        receipts["files"] = {k: v for k, v in receipts["files"].items() if k in present}
        atomic_json(self.evidence / "offsite-receipts.json", receipts)
        result = {"at": now().isoformat(), "moved": moved, "deleted": deleted,
                  "protectedLatest": latest}
        atomic_json(self.evidence / "last-rotation.json", result)
        return result

    def prepare(self):
        with self.lock():
            self.assert_idle()
            self._rotate(self.receipts())
            snapshot = {"id": uuid.uuid4().hex, "at": now().isoformat(),
                        "files": self.inventory(self.ready), "identities": self.identities(),
                        "job": "Wirtschaft-Staging"}
            if not snapshot["files"]:
                raise ValueError("empty source")
            exclusive_json(self.session_path(snapshot["id"]), snapshot)
            exclusive_json(self.evidence / "offsite-active.json", {"id": snapshot["id"]})
            return snapshot

    def confirm(self, result, parsed_result, session_id=None):
        # The per-operation backup-name is returned through Duplicati's options
        # dictionary, not looked up from a mutable "latest pending" file.
        path = self.session_path(session_id)
        d = result.get("Data", {})
        if (parsed_result != "Success" or result.get("Exception") is not None
                or d.get("ParsedResult") != "Success" or d.get("MainOperation") != "Backup"
                or d.get("Dryrun") is not False or d.get("Interrupted") is not False
                or d.get("ErrorsActualLength") != 0 or d.get("WarningsActualLength") != 0):
            raise ValueError("offsite success not proven; reservation retained")
        digest = hashlib.sha256(json.dumps(result, sort_keys=True).encode()).hexdigest()
        with self.lock():
            active = read_json(self.evidence / "offsite-active.json")
            snapshot = read_json(path)
            receipts = self.receipts()
            sessions = receipts.setdefault("sessions", {})
            if (active["id"] != session_id or snapshot["id"] != session_id
                    or session_id in sessions
                    or any(v.get("resultSHA256") == digest for v in sessions.values())):
                raise ValueError("wrong or already consumed session/result")
            start, finish = timestamp(d["BeginTime"]), timestamp(d["EndTime"])
            prepared = timestamp(snapshot["at"])
            if not (abs((prepared - start).total_seconds()) < 600
                    and start <= finish and prepared <= finish <= now() + dt.timedelta(minutes=1)
                    and now() - finish < dt.timedelta(hours=1)):
                raise ValueError("stale result or mismatched run")
            if (self.inventory(self.ready) != snapshot["files"]
                    or self.identities() != snapshot["identities"]):
                raise ValueError("source identity changed during offsite operation")
            receipts["files"].update(snapshot["files"])
            receipts["lastBackupAt"] = finish.isoformat()
            receipts["confirmedAt"] = now().isoformat()
            sessions[session_id] = {"status": "confirmed", "resultSHA256": digest,
                                    "finishedAt": finish.isoformat(),
                                    "confirmedAt": receipts["confirmedAt"]}
            # Receipts and once-only consumption are ONE durable transaction.
            # A crash before unlink leaves a blocked reservation; never infer
            # that a missing process, old timestamp or warning permits release.
            atomic_json(self.evidence / "offsite-receipts.json", receipts)
            (self.evidence / "offsite-active.json").unlink()
            sync_dir(self.evidence)
            return self._rotate(receipts)

    def accept_restore(self, proof):
        """Root-only bootstrap, also excluded for the entire active transfer."""
        age = now() - timestamp(proof["restoredAt"])
        if (proof.get("offsiteRestoreVerified") is not True
                or not proof.get("files") or not dt.timedelta(0) <= age <= dt.timedelta(hours=1)
                or timestamp(proof["backupFinishedAt"]) > timestamp(proof["restoredAt"])):
            raise ValueError("independent restore proof required")
        digest = hashlib.sha256(json.dumps(proof, sort_keys=True).encode()).hexdigest()
        with self.lock():
            self.assert_idle()
            available = {**self.inventory(self.local), **self.inventory(self.ready)}
            if any(available.get(k) != v for k, v in proof["files"].items()):
                raise ValueError("restored bytes do not match")
            receipts = self.receipts()
            proofs = receipts.setdefault("restoreProofs", [])
            if digest in proofs:
                raise ValueError("restore proof already consumed")
            proofs.append(digest)
            receipts["files"].update(proof["files"])
            receipts["lastBackupAt"] = timestamp(proof["backupFinishedAt"]).isoformat()
            receipts["confirmedAt"] = now().isoformat()
            atomic_json(self.evidence / "offsite-receipts.json", receipts)
            return self._rotate(receipts)


def filesystem(path):
    s = os.statvfs(path)
    return {"freeBytes": s.f_bavail * s.f_frsize, "totalBytes": s.f_blocks * s.f_frsize,
            "freeInodes": s.f_favail, "totalInodes": s.f_files}


def pressure(metrics, managed_bytes=0, largest=0):
    issues = []
    reserve = max(10 * GIB, 2 * largest)
    free = metrics["freeBytes"]
    fraction = free / max(metrics["totalBytes"], 1)
    inodes = metrics["freeInodes"] / max(metrics["totalInodes"], 1)
    if free < reserve or fraction < .10 or inodes < .05 or managed_bytes >= 20 * GIB:
        issues.append("critical_capacity")
    elif free < max(20 * GIB, 3 * largest) or fraction < .15 or inodes < .10 or managed_bytes >= 16 * GIB:
        issues.append("warning_capacity")
    return issues


def managed_usage(backups):
    total, largest = 0, 0
    for directory, dirs, names in os.walk(backups, followlinks=False):
        for name in dirs:
            p = pathlib.Path(directory) / name
            secure(p, True)
        for name in names:
            p = pathlib.Path(directory) / name
            s = secure(p)
            total += s.st_size
            largest = max(largest, s.st_size)
    return total, largest


def sftp_space(config):
    # SFTP only; never run a command or change anything on the backup server.
    if (not re.fullmatch(r"[a-zA-Z0-9.:-]+", config["host"])
            or not re.fullmatch(r"[a-zA-Z0-9_-]+", config["user"])
            or config["remotePath"] != "/archive/duplicati"):
        raise ValueError("invalid dedicated SFTP configuration")
    for key in ["keyFile", "knownHostsFile"]:
        secure(pathlib.Path(config[key]))
    p = subprocess.run(["sftp", "-F", "/dev/null", "-b", "-", "-P", "22",
                        "-oBatchMode=yes", "-oIdentitiesOnly=yes", "-oIdentityAgent=none",
                        "-oStrictHostKeyChecking=yes", "-oUserKnownHostsFile=" + config["knownHostsFile"],
                        "-i", config["keyFile"], config["user"] + "@" + config["host"]],
                       input="df /archive/duplicati\ndf -i /archive/duplicati\n", capture_output=True, text=True, timeout=25)
    if p.returncode:
        raise RuntimeError("dedicated SFTP space probe failed")
    rows = []
    for line in p.stdout.splitlines():
        # OpenSSH df: Size Used Avail (root) %Capacity; values are KiB.
        values = line.split()
        if len(values) >= 5 and all(v.isdigit() for v in values[:4]):
            rows.append(list(map(int, values[:4])))
    if len(rows) != 2:
        raise RuntimeError("SFTP statvfs unavailable")
    total, used, available, _ = rows[0]
    return {"totalBytes": total * 1024, "freeBytes": available * 1024,
            "freeInodes": rows[1][2], "totalInodes": rows[1][0], "usedBytes": used * 1024}


def alert(test=False):
    subprocess.run(["docker", "exec", "duplicati", "/usr/bin/python3",
                    "/scripts/wirtschaft-notify.py"] + (["--test"] if test else []),
                   check=True, capture_output=True, timeout=65)


def monitor(maintenance, remote=None, test_alert=False):
    try:
        with maintenance.lock():
            total, largest = managed_usage(maintenance.backups)
            metrics = filesystem(maintenance.backups)
            latest_name, marker = maintenance.latest()
            secure(maintenance.ready / latest_name)
            receipts = maintenance.receipts()
    except BlockingIOError:
        # A producer/rotation owns the filesystem; no false alarm for a
        # transient hard link or partially published metadata.
        return {"deferred": "own backup workflow active"}
    issues = pressure(metrics, total, largest)
    if (maintenance.evidence / "offsite-active.json").exists():
        active = read_json(maintenance.evidence / "offsite-active.json")
        session = read_json(maintenance.session_path(active["id"]))
        if now() - timestamp(session["at"]) > dt.timedelta(hours=2):
            issues.append("critical_unresolved_session")
    for name, value in [("snapshot", marker["createdAt"]),
                        ("offsite", receipts.get("lastBackupAt"))]:
        age = (now() - timestamp(value)).total_seconds() if value else float("inf")
        if age < 0 or age > 28 * 3600:
            issues.append("critical_" + name + "_age")
        elif age > 26 * 3600:
            issues.append("warning_" + name + "_age")
    remote_metrics = None
    if remote:
        try:
            remote_metrics = sftp_space(remote)
            issues += ["remote_" + x for x in pressure(remote_metrics)]
        except (ValueError, RuntimeError, OSError, subprocess.SubprocessError):
            issues.append("critical_remote_probe")
    if test_alert:
        issues.append("critical_alarm_self_test")
    filename = "storage-monitor-test.json" if test_alert else "storage-monitor.json"
    path = maintenance.evidence / filename
    old = read_json(path) if path.exists() else {}
    reasons = sorted(set(issues))
    severity = "critical" if any("critical" in x for x in reasons) else "warning" if reasons else "ok"
    changed = reasons != old.get("issues", [])
    due = not old.get("lastSentAt") or now() - timestamp(old["lastSentAt"]) >= dt.timedelta(hours=6)
    result = {"at": now().isoformat(), "severity": severity, "issues": reasons,
              "local": metrics, "remote": remote_metrics, "managedBytes": total,
              "lastSentAt": old.get("lastSentAt")}
    if reasons and (changed or due or test_alert):
        alert(test_alert)  # On transport failure do not mark the alarm as delivered.
        result["lastSentAt"] = now().isoformat()
    atomic_json(path, result)
    return result


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["before", "after", "accept-restore", "monitor", "capacity"])
    parser.add_argument("--host-prefix", choices=["", "/source"], default="")
    parser.add_argument("--test-alert", action="store_true")
    args = parser.parse_args()
    root = pathlib.Path(args.host_prefix + "/srv/wirtschaft")
    m = Maintenance(root, args.host_prefix + "/var/backups/wirtschaft")
    if args.action in ["before", "after"]:
        if os.environ.get("DUPLICATI__OPERATIONNAME", "").lower() != "backup":
            return
        job = os.environ.get("DUPLICATI__backup_name", "")
        if args.action == "before" and job != "Wirtschaft-Staging":
            raise ValueError("wrong backup job")
        if args.action == "after" and not re.fullmatch("Wirtschaft-Staging:[0-9a-f]{32}", job):
            raise ValueError("after hook lacks per-operation session identity")
        if os.environ.get("DUPLICATI__LOCALPATH", "").rstrip("/") != "/source/var/backups/wirtschaft/ready":
            raise ValueError("wrong source")
        storage = read_json(root / "config/backup-storage.json")
        target = urllib.parse.urlparse(os.environ.get("DUPLICATI__REMOTEURL", ""))
        if (target.scheme != "ssh" or target.hostname != storage["host"]
                or target.username != storage["user"] or target.port != 22
                or target.path != storage["remotePath"] or target.password
                or target.query or target.fragment):
            raise ValueError("wrong dedicated offsite target")
        if args.action == "before":
            result = m.prepare()
            # Supported option update, echoed by this required hook only. The
            # cached after-script path cannot be changed by the before hook in
            # Duplicati 2.2, but the options dictionary IS passed to that script.
            print("--backup-name=Wirtschaft-Staging:" + result["id"])
        else:
            # The Duplicati temporary result is not a protected root-owned
            # metadata file. Read only that regular file, bounded in size.
            p = pathlib.Path(os.environ["DUPLICATI__RESULTFILE"])
            s = p.lstat()
            if not stat.S_ISREG(s.st_mode) or s.st_size > 4 * 1024 * 1024:
                raise ValueError("invalid result file")
            result = m.confirm(json.loads(p.read_text()), os.environ.get("DUPLICATI__PARSED_RESULT"), job.split(":")[1])
    elif args.action == "accept-restore":
        result = m.accept_restore(read_json(root / "evidence/independent-offsite-proof.json"))
    elif args.action == "capacity":
        m.assert_idle()
        total, largest = managed_usage(m.backups)
        issues = pressure(filesystem(m.backups), total, largest)
        if "critical_capacity" in issues:
            raise ValueError("insufficient backup capacity; writers remain running")
        result = {"capacityAccepted": True, "issues": issues}
    else:
        if args.host_prefix:
            raise ValueError("monitor must run on the host")
        result = monitor(m, read_json(root / "config/backup-storage.json"), args.test_alert)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Do not echo environment, transport URLs, raw logs or credentials.
        print("Wirtschaft backup maintenance refused: " + type(error).__name__, file=sys.stderr)
        raise SystemExit(5)
