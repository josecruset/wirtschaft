"""P1 transfer interleavings: these invariants fail on PR's reviewed 84e4949."""
import datetime as dt
import json
import pathlib
import unittest
from unittest.mock import patch
import test_backup_maintenance as fixtures

m = fixtures.m


class TransferRegressionTests(unittest.TestCase):
    setUp = fixtures.RotationTests.setUp
    result = fixtures.RotationTests.result

    def confirm(self, result, session):
        # Allows running the regression unchanged against the reviewed version.
        kwargs = {'session_id': session['id']} if 'id' in session else {}
        return self.service.confirm(result, 'Success', **kwargs)

    def test_A_transfer_excludes_B_preparation_even_after_hook_process_exits(self):
        a = self.service.prepare()
        original = self.service.inventory(self.service.ready)
        with self.assertRaises(RuntimeError):
            # New object models a new hook process: kernel hook lock is gone.
            m.Maintenance(self.root, self.backups).prepare()
        self.assertEqual(self.service.inventory(self.service.ready), original)
        self.confirm(self.result(), a)

    def test_overlapping_A_success_never_receipts_new_B_only_file(self):
        a = self.service.prepare()
        original = self.service.inventory(self.service.ready)
        # Reproduce the review's t=0 A / t=10 B / t=20 A-success schedule.
        t = m.now()
        new = '20261016T003500Z-aaaaaaaa.wbackup'
        try:
            with self.service.lock():
                getattr(self.service, 'assert_idle', lambda: None)()
                p = self.service.ready / new
                p.write_bytes(b'B ONLY, never transferred by A'); p.chmod(0o600)
                signature = self.service.inventory(self.service.ready)[new]
                m.atomic_json(self.root / 'evidence/latest-backup.json', {
                    'file': '/var/backups/wirtschaft/ready/' + new, 'verified': True,
                    'sha256': signature['sha256'], 'commit': 'a' * 40,
                    'createdAt': t.isoformat()})
        except RuntimeError:
            self.assertEqual(self.service.inventory(self.service.ready), original)
            return  # fixed producer refuses publication throughout A's transfer
        with patch.object(m, 'now', return_value=t + dt.timedelta(seconds=10)):
            self.service.prepare()
        with patch.object(m, 'now', return_value=t + dt.timedelta(seconds=21)):
            result_a = self.result(BeginTime=t.isoformat(), EndTime=(t + dt.timedelta(seconds=20)).isoformat())
            with self.assertRaises(ValueError): self.confirm(result_a, a)
        self.assertNotIn(new, self.service.receipts()['files'])

    def test_success_cannot_be_consumed_twice_even_when_fresh(self):
        for name in self.files:
            if name != self.latest: (self.service.ready / name).unlink()
        a = self.service.prepare()
        result = self.result()
        self.confirm(result, a)
        previous = (self.root / 'evidence/offsite-receipts.json').read_bytes()
        with self.assertRaises((ValueError, FileNotFoundError)):
            self.confirm(result, a)
        self.assertEqual((self.root / 'evidence/offsite-receipts.json').read_bytes(), previous)

    def test_A_success_cannot_acknowledge_B_inventory_in_same_600s_window(self):
        a = self.service.prepare()
        result_a = self.result()
        self.confirm(result_a, a)
        new = '20261016T003500Z-aaaaaaaa.wbackup'
        p = self.service.ready / new
        p.write_bytes(b'B ONLY, never included in A')
        p.chmod(0o600)
        with patch.object(self.service, 'latest', return_value=(new, {'sha256': self.service.inventory(self.service.ready)[new]['sha256']})):
            b = self.service.prepare()
            with self.assertRaises((ValueError, FileNotFoundError)):
                self.confirm(result_a, a)
            # Even a misrouted old payload under B's token is consumed already.
            with self.assertRaises(ValueError):
                self.confirm(result_a, b)
            self.assertNotIn(new, self.service.receipts()['files'])
            self.confirm(self.result(), b)
            self.assertIn(new, self.service.receipts()['files'])

    def test_reservation_blocks_rotation_bootstrap_and_producer_guard(self):
        a = self.service.prepare()
        proof = {'offsiteRestoreVerified': True, 'restoredAt': m.now().isoformat(),
                 'backupFinishedAt': (m.now() - dt.timedelta(seconds=1)).isoformat(), 'files': self.files}
        before = self.service.inventory(self.service.ready)
        with self.assertRaises(RuntimeError):
            self.service.rotate({'files': self.files})
        with self.assertRaises(RuntimeError):
            self.service.accept_restore(proof)
        with self.service.lock(), self.assertRaises(RuntimeError):
            self.service.assert_idle()
        self.assertEqual(self.service.inventory(self.service.ready), before)
        self.confirm(self.result(), a)

    def test_orphan_has_no_time_based_unlock_and_manifest_is_immutable(self):
        a = self.service.prepare()
        manifest = self.service.session_path(a['id']).read_bytes()
        with patch.object(m, 'now', return_value=m.now() + dt.timedelta(days=30)):
            with self.assertRaises(RuntimeError): self.service.prepare()
        self.assertEqual(self.service.session_path(a['id']).read_bytes(), manifest)

    def test_equal_bytes_replaced_inode_cannot_be_confirmed(self):
        a = self.service.prepare()
        p = self.service.ready / self.latest
        temp = p.with_suffix('.replacement')
        temp.write_bytes(p.read_bytes()); temp.chmod(0o600); temp.replace(p)
        with self.assertRaises(ValueError): self.confirm(self.result(), a)
        self.assertFalse(self.service.receipts()['files'])

    def test_receipt_commit_crash_cannot_replay_or_start_new_session(self):
        a = self.service.prepare()
        original = pathlib.Path.unlink
        def crash(path, *args, **kwargs):
            if path.name == 'offsite-active.json': raise OSError('simulated crash after atomic ledger')
            return original(path, *args, **kwargs)
        result = self.result()
        with patch.object(pathlib.Path, 'unlink', crash):
            with self.assertRaises(OSError): self.confirm(result, a)
        self.assertIn(a['id'], self.service.receipts()['sessions'])
        with self.assertRaises(ValueError): self.confirm(result, a)
        with self.assertRaises(RuntimeError): self.service.prepare()

    def test_restore_bootstrap_is_once_only(self):
        proof = {'offsiteRestoreVerified': True, 'restoredAt': m.now().isoformat(),
                 'backupFinishedAt': (m.now() - dt.timedelta(seconds=1)).isoformat(), 'files': self.files}
        self.service.accept_restore(proof)
        with self.assertRaises(ValueError): self.service.accept_restore(proof)

    def test_after_hook_without_bound_session_is_rejected(self):
        self.service.prepare()
        with self.assertRaises(ValueError): self.service.confirm(self.result(), 'Success')
        self.assertFalse(self.service.receipts()['files'])
