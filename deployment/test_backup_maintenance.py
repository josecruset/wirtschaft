import importlib.util
import datetime as dt
import json
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("maintenance", pathlib.Path(__file__).with_name("backup_maintenance.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class RotationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = pathlib.Path(self.temp.name).resolve()
        self.root, self.backups = self.base / "project", self.base / "backups"
        for p in [self.root, self.backups, self.root / "run", self.root / "evidence",
                  self.backups / "ready", self.backups / "local"]:
            p.mkdir(mode=0o700)
        self.service = m.Maintenance(self.root, self.backups)
        self.files = {}
        for i in range(1, 11):
            name = f"202610{i:02d}T003500Z-0000000a.wbackup"
            p = self.service.ready / name
            p.write_bytes(f"synthetic encrypted fixture {i}".encode())
            p.chmod(0o600)
        self.files = self.service.inventory(self.service.ready)
        self.latest = sorted(self.files)[-1]
        m.atomic_json(self.root / "evidence/latest-backup.json", {
            "file": "/var/backups/wirtschaft/ready/" + self.latest, "verified": True,
            "sha256": self.files[self.latest]["sha256"], "commit": "a" * 40,
            "createdAt": m.now().isoformat()})

    def prepare(self):
        session = self.service.prepare()
        self.sid = session["id"]
        return session

    def test_confirmed_receipts_never_move_or_delete_archives(self):
        result = self.service.rotate({"files": dict(self.files)})
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)
        self.assertEqual(list(self.service.local.iterdir()), [])
        self.assertEqual(result["moved"] + result["deleted"], [])
        self.assertTrue(result["rotationDisabled"])

    def test_no_receipt_no_move_or_delete_even_over_limit(self):
        result = self.service.rotate({"files": {}})
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)
        self.assertEqual(result["moved"] + result["deleted"], [])

    def test_changed_bytes_are_not_authorized_by_old_receipt(self):
        old = sorted(self.files)[0]
        (self.service.ready / old).write_bytes(b"changed")
        self.service.rotate({"files": dict(self.files)})
        self.assertTrue((self.service.ready / old).is_file())

    def test_latest_missing_or_changed_refuses_all_rotation(self):
        (self.service.ready / self.latest).write_bytes(b"changed")
        with self.assertRaises(ValueError):
            self.service.rotate({"files": dict(self.files)})
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)

    def test_symlink_hardlink_and_unexpected_files_refuse_without_deletion(self):
        foreign = self.base / "foreign"
        foreign.write_bytes(b"must remain")
        foreign.chmod(0o600)
        for kind in ["symlink", "hardlink", "partial"]:
            with self.subTest(kind=kind):
                p = self.service.ready / ("bad.partial" if kind == "partial" else "20260101T000000Z-aaaaaaaa.wbackup")
                if kind == "symlink": p.symlink_to(foreign)
                elif kind == "hardlink": os.link(foreign, p)
                else: p.write_bytes(b"incomplete"); p.chmod(0o600)
                with self.assertRaises(ValueError): self.service.rotate({"files": dict(self.files)})
                p.unlink()
                self.assertEqual(foreign.read_bytes(), b"must remain")
                self.assertEqual(len(list(self.service.ready.iterdir())), 10)

    def test_untrusted_metadata_permissions_rejected(self):
        p = self.root / "evidence/latest-backup.json"
        p.chmod(0o644)
        with self.assertRaises(ValueError): self.prepare()

    def result(self, **changes):
        d = {"MainOperation": "Backup", "ParsedResult": "Success", "Dryrun": False,
             "Interrupted": False, "ErrorsActualLength": 0, "WarningsActualLength": 0,
             "BeginTime": (m.now() - dt.timedelta(seconds=2)).isoformat(), "EndTime": m.now().isoformat()}
        d.update(changes)
        return {"Data": d, "Exception": None}

    def test_real_success_receipt_preserves_all_archives(self):
        self.prepare()
        self.service.confirm(self.result(), "Success", self.sid)
        self.assertEqual(len(list(self.service.local.iterdir())), 0)
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)
        result = self.prepare()
        self.assertEqual(len(result["files"]), 10)
        self.assertEqual(len(self.service.receipts()["files"]), 10)

    def test_dry_run_warning_interrupted_and_replayed_result_do_not_authorize_deletion(self):
        self.prepare()
        for changes in [{"Dryrun": True}, {"WarningsActualLength": 1}, {"Interrupted": True},
                        {"ParsedResult": "Warning"}, {"MainOperation": "Restore"},
                        {"BeginTime": (m.now() - dt.timedelta(days=1)).isoformat()}]:
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError): self.service.confirm(self.result(**changes), "Success", self.sid)
                self.assertEqual(len(list(self.service.ready.iterdir())), 10)
                self.assertFalse(self.service.receipts()["files"])

    def test_source_modified_after_preparation_refuses_receipt(self):
        self.prepare()
        (self.service.ready / sorted(self.files)[0]).write_bytes(b"changed")
        with self.assertRaises(ValueError): self.service.confirm(self.result(), "Success", self.sid)
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)

    def test_concurrent_producer_lock_blocks_rotation(self):
        with self.service.lock():
            with self.assertRaises(BlockingIOError): self.prepare()

    def test_foreign_job_and_foreign_source_are_rejected(self):
        for environ in [{"DUPLICATI__OPERATIONNAME": "Backup", "DUPLICATI__backup_name": "Foreign"},
                        {"DUPLICATI__OPERATIONNAME": "Backup", "DUPLICATI__backup_name": "Wirtschaft-Staging", "DUPLICATI__LOCALPATH": "/foreign"}]:
            with patch.dict(os.environ, environ, clear=True), patch.object(m.sys, "argv", ["tool", "before"]), patch.object(m, "Maintenance", return_value=self.service):
                with self.assertRaises(ValueError): m.main()
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)

    def test_independently_restored_receipts_require_matching_bytes(self):
        proof = {"offsiteRestoreVerified": True, "restoredAt": m.now().isoformat(),
                 "backupFinishedAt": m.now().isoformat(), "files": dict(self.files)}
        proof["files"][self.latest] = {"sha256": "0" * 64, "bytes": 1}
        with self.assertRaises(ValueError): self.service.accept_restore(proof)
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)

    def test_alarm_delivery_throttling_and_retry_after_failed_transport(self):
        metrics = {"totalBytes": 100 * m.GIB, "freeBytes": m.GIB, "freeInodes": 1, "totalInodes": 100}
        with patch.object(m, "filesystem", return_value=metrics), patch.object(m, "alert") as mail:
            first = m.monitor(self.service)
            self.assertEqual(first["severity"], "critical")
            m.monitor(self.service)
            self.assertEqual(mail.call_count, 1)
        with patch.object(m, "filesystem", return_value=metrics), patch.object(m, "alert", side_effect=RuntimeError("transport")):
            with self.assertRaises(RuntimeError): m.monitor(self.service, test_alert=True)
        self.assertFalse((self.root / "evidence/storage-monitor-test.json").exists())

    def test_remote_probe_failure_is_an_alarm_and_does_not_modify_artifacts(self):
        with patch.object(m, "sftp_space", side_effect=RuntimeError("probe")), patch.object(m, "alert") as mail:
            result = m.monitor(self.service, {"configured": True})
            self.assertIn("critical_remote_probe", result["issues"])
            mail.assert_called_once()
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)

    def test_monitor_defers_while_producer_is_active_without_sending_alarm(self):
        with self.service.lock(), patch.object(m, "alert") as mail:
            self.assertEqual(m.monitor(self.service), {"deferred": "own backup workflow active"})
            mail.assert_not_called()

    def test_capacity_refuses_before_any_writer_action(self):
        with patch.object(m.sys, "argv", ["tool", "capacity"]), patch.object(m, "Maintenance", return_value=self.service), patch.object(m, "pressure", return_value=["critical_capacity"]), patch.object(m.subprocess, "run") as process:
            with self.assertRaises(ValueError): m.main()
            process.assert_not_called()

    def test_stale_and_future_restore_proofs_are_refused(self):
        for hours in [-2, 2]:
            proof = {"offsiteRestoreVerified": True, "restoredAt": (m.now() + dt.timedelta(hours=hours)).isoformat(), "backupFinishedAt": (m.now() - dt.timedelta(hours=3)).isoformat(), "files": self.files}
            with self.assertRaises(ValueError): self.service.accept_restore(proof)
        self.assertEqual(len(list(self.service.ready.iterdir())), 10)

    def test_age_alarm_thresholds_allow_dst_day_but_detect_missed_backup(self):
        healthy = {"totalBytes": 100 * m.GIB, "freeBytes": 50 * m.GIB, "freeInodes": 100, "totalInodes": 100}
        for hours, expected in [(25, "ok"), (27, "warning"), (29, "critical")]:
            marker = {"createdAt": (m.now() - dt.timedelta(hours=hours)).isoformat()}
            with patch.object(self.service, "latest", return_value=(self.latest, marker)), patch.object(self.service, "receipts", return_value={"lastBackupAt": marker["createdAt"]}), patch.object(m, "filesystem", return_value=healthy), patch.object(m, "alert"):
                self.assertEqual(m.monitor(self.service)["severity"], expected)


class CapacityTests(unittest.TestCase):
    def metrics(self, free=50, inode_free=50):
        return {"freeBytes": free * m.GIB, "totalBytes": 100 * m.GIB,
                "freeInodes": inode_free, "totalInodes": 100}

    def test_bytes_inodes_percent_budget_and_dump_reserve(self):
        self.assertEqual(m.pressure(self.metrics()), [])
        self.assertEqual(m.pressure(self.metrics(15)), ["warning_capacity"])
        self.assertEqual(m.pressure(self.metrics(9)), ["critical_capacity"])
        self.assertEqual(m.pressure(self.metrics(inode_free=3)), ["critical_capacity"])
        self.assertEqual(m.pressure(self.metrics(), 20 * m.GIB), ["critical_capacity"])
        self.assertEqual(m.pressure(self.metrics(), largest=30 * m.GIB), ["critical_capacity"])

    def test_sftp_failure_is_not_reported_as_free_or_unlimited_space(self):
        with patch.object(m, "secure"), patch.object(m.subprocess, "run") as call:
            call.return_value.returncode = 1
            with self.assertRaises(RuntimeError): m.sftp_space({"host": "backup.example.invalid", "user": "wirtschaft-backup", "remotePath": "/archive/duplicati", "keyFile": "/own/key", "knownHostsFile": "/own/known_hosts"})

    def test_sftp_byte_and_inode_capacity_are_both_measured(self):
        with patch.object(m, "secure"), patch.object(m.subprocess, "run") as call:
            call.return_value.returncode = 0
            call.return_value.stdout = "Size Used Avail (root) %Capacity\n1000 100 900 900 10%\nInodes Used Avail (root) %Capacity\n200 30 170 170 15%\n"
            result = m.sftp_space({"host": "backup.example.invalid", "user": "wirtschaft-backup", "remotePath": "/archive/duplicati", "keyFile": "/own/key", "knownHostsFile": "/own/known_hosts"})
            self.assertEqual(result["freeBytes"], 900 * 1024)
            self.assertEqual(result["freeInodes"], 170)


if __name__ == "__main__":
    unittest.main()
