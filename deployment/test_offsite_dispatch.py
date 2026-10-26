"""Offline event-dispatch tests; all backup bytes and Duplicati results are synthetic."""
import datetime as dt
import importlib.util
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

from backup_maintenance import atomic_json, read_json

HERE = pathlib.Path(__file__).parent.resolve()
spec = importlib.util.spec_from_file_location('dispatcher', HERE / 'offsite_dispatch.py')
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)

spec = importlib.util.spec_from_file_location('maintenance', HERE / 'backup_maintenance.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class DispatchFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='wirtschaft-dispatch-')
        self.addCleanup(self.temp.cleanup)
        self.base = pathlib.Path(self.temp.name).resolve()
        self.root, self.backups = self.base / 'project', self.base / 'backups'
        for path in [self.root, self.root / 'run', self.root / 'evidence', self.backups,
                     self.backups / 'ready', self.backups / 'local']:
            path.mkdir(mode=0o700)
        self.artifact = '20261025T013500Z-aaaaaaaa.wbackup'
        self.path = self.backups / 'ready' / self.artifact
        self.path.write_bytes(b'synthetic verified encrypted archive')
        self.path.chmod(0o600)
        self.clock = [dt.datetime(2026, 10, 26, 1, 40, tzinfo=dt.timezone.utc)]
        self.marker()
        self.calls = []
        self.busy = False
        self.run_code = 0
        self.status_error = False
        self.dispatcher = d.Dispatcher(self.root, self.backups, self.fake_command,
                                       lambda: self.clock[0])

    def marker(self, created_at=None):
        atomic_json(self.root / 'evidence/latest-backup.json', {
            'file': '/var/backups/wirtschaft/ready/' + self.artifact,
            'verified': True, 'sha256': __import__('hashlib').sha256(self.path.read_bytes()).hexdigest(),
            'commit': 'a' * 40,
            'createdAt': (created_at or self.clock[0]).isoformat()})

    def fake_command(self, args):
        self.calls.append(args)
        if 'status' in args:
            if self.status_error:
                return d.subprocess.CompletedProcess(args, 1, '', '')
            result = {'Success': True, 'ServerState': 'Running',
                      'ActiveTask': 'backup' if self.busy else '',
                      'SchedulerTasks': ''}
            return d.subprocess.CompletedProcess(args, 0, json.dumps(result), '')
        if 'list-backups' in args:
            return d.subprocess.CompletedProcess(args, 0,
                '1: Staging26\n2: Staging26-Offsite\n3: Wirtschaft-Staging\n'
                '4: Staging-Ergaenzung-Offsite\n5: Staging-System-und-Restdaten-Offsite\n', '')
        if 'run' in args:
            return d.subprocess.CompletedProcess(args, self.run_code, '', '')
        raise AssertionError('unexpected command')

    def test_daily_verified_artifact_submits_only_dedicated_job(self):
        state = self.dispatcher.run()
        self.assertEqual(state['status'], 'submitted')
        self.assertEqual(state['attempts'], 1)
        self.assertEqual([call[call.index('run') + 1] for call in self.calls if 'run' in call], ['3'])
        self.assertEqual(read_json(self.root / 'evidence/offsite-dispatch.json')['file'], self.artifact)

    def test_spring_and_autumn_dst_changes_use_utc_artifact_identity(self):
        transitions = [dt.datetime(2026, 3, 29, 1, 59, tzinfo=dt.timezone.utc),
                       dt.datetime(2026, 10, 25, 1, 59, tzinfo=dt.timezone.utc)]
        for instant in transitions:
            with self.subTest(instant=instant):
                local = instant.astimezone(ZoneInfo('Europe/Madrid'))
                self.clock[0] = instant
                self.marker(local)
                state = self.dispatcher.run()
                self.assertEqual(state['status'], 'submitted')

    def test_local_backup_failure_has_no_event_or_dispatch(self):
        # The producer publishes the marker only after archive verification and
        # writer recovery. Without a new marker this event consumer has no work.
        (self.root / 'evidence/latest-backup.json').unlink()
        with self.assertRaises(FileNotFoundError):
            self.dispatcher.run()
        self.assertFalse(any('run' in call for call in self.calls))

    def test_fallback_success_creates_a_new_event(self):
        self.artifact = '20261026T014000Z-bbbbbbbb.wbackup'
        self.path = self.backups / 'ready' / self.artifact
        self.path.write_bytes(b'fallback archive')
        self.path.chmod(0o600)
        self.marker()
        self.assertEqual(self.dispatcher.run()['status'], 'submitted')

    def test_fallback_skip_does_not_start_producer_dispatch_hint(self):
        from test_backup_producer import ProducerFixture, p as producer_module
        fixture = ProducerFixture()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        recent = {'file': '/var/backups/wirtschaft/ready/' + self.artifact,
                  'verified': True, 'commit': 'a' * 40,
                  'createdAt': dt.datetime.now(dt.timezone.utc).isoformat()}
        atomic_json(fixture.root / 'evidence/latest-backup.json', recent)
        existing = fixture.backups / 'ready' / self.artifact
        existing.write_bytes(b'already current')
        existing.chmod(0o600)
        with patch.object(fixture.producer, 'config', return_value=(
                {'RELEASE_SHA': 'a' * 40}, 'f' * 64, [])), \
             patch.object(fixture.producer, 'in_window', return_value=True), \
             patch.object(producer_module.pathlib.Path, 'is_file', return_value=True), \
             patch.object(fixture.producer, 'call') as call, \
             patch.object(producer_module.subprocess, 'run') as dispatch_hint:
            fixture.producer.run(fallback=True)
        call.assert_not_called()
        dispatch_hint.assert_not_called()

    def test_duplicati_unreachable_is_persisted_and_retried_with_backoff(self):
        self.status_error = True
        state = self.dispatcher.run()
        self.assertEqual(state['status'], 'pending')
        self.assertEqual(state['attempts'], 1)
        self.assertIn('duplicati-status-unavailable', state['lastError'])
        self.assertTrue((self.root / 'evidence/offsite-dispatch.log').is_file())
        self.assertFalse(any('run' in call for call in self.calls))

    def test_busy_duplicati_defers_without_submission_or_spinning_attempts(self):
        self.busy = True
        state = self.dispatcher.run()
        self.assertEqual(state['lastError'], 'duplicati-busy')
        self.assertEqual(state['attempts'], 0)
        self.assertFalse(any('run' in call for call in self.calls))

    def test_transfer_submission_failure_is_bounded_and_logged(self):
        self.run_code = 3
        state = self.dispatcher.run()
        self.assertEqual(state['status'], 'pending')
        self.assertEqual(state['attempts'], 1)
        self.assertEqual(state['lastError'], 'serverutil-exit:3')
        self.assertFalse(self.dispatcher.receipt_matches(state))

    def test_repeated_trigger_for_same_artifact_does_not_duplicate_transfer(self):
        self.assertEqual(self.dispatcher.run()['status'], 'submitted')
        self.assertEqual(self.dispatcher.run()['status'], 'submitted')
        self.assertEqual(sum('run' in call for call in self.calls), 1)

    def test_restart_reconciles_active_work_before_retrying_submission(self):
        first = self.dispatcher.run()
        self.clock[0] += dt.timedelta(minutes=10)
        restarted = d.Dispatcher(self.root, self.backups, self.fake_command,
                                 lambda: self.clock[0])
        self.busy = True
        self.assertEqual(restarted.run()['status'], 'pending')
        self.assertEqual(sum('run' in call for call in self.calls), 1)
        self.busy = False
        self.assertEqual(restarted.run()['attempts'], first['attempts'] + 1)
        self.assertEqual(sum('run' in call for call in self.calls), 2)

    def test_receipt_confirmation_is_the_only_offsite_success_signal(self):
        state = self.dispatcher.run()
        service = m.Maintenance(self.root, self.backups)
        session = service.prepare()
        prepared = dt.datetime.fromisoformat(session['at'])
        started = prepared + dt.timedelta(seconds=1)
        result = {'Exception': None, 'Data': {
            'ParsedResult': 'Success', 'MainOperation': 'Backup', 'Dryrun': False,
            'Interrupted': False, 'ErrorsActualLength': 0, 'WarningsActualLength': 0,
            'BeginTime': started.isoformat(), 'EndTime': (started + dt.timedelta(seconds=2)).isoformat()}}
        self.clock[0] = m.now() + dt.timedelta(seconds=5)
        service.confirm(result, 'Success', session['id'])
        state = self.dispatcher.run()
        self.assertEqual(state['status'], 'confirmed')
        self.assertEqual(service.receipts()['files'][self.artifact]['sha256'],
                         self.dispatcher.event()[1]['sha256'])

    def test_missing_or_bad_offsite_confirmation_never_marks_event_confirmed(self):
        self.assertEqual(self.dispatcher.run()['status'], 'submitted')
        state = read_json(self.root / 'evidence/offsite-dispatch.json')
        self.assertEqual(state['status'], 'submitted')
        self.assertFalse(self.dispatcher.receipt_matches(state))
        self.assertNotEqual(state['status'], 'confirmed')

    def test_only_job_three_can_be_started_and_other_job_definitions_stay_out_of_scope(self):
        self.dispatcher.run()
        run_calls = [call for call in self.calls if 'run' in call]
        self.assertEqual(len(run_calls), 1)
        self.assertEqual(run_calls[0][run_calls[0].index('run') + 1], '3')
        self.assertEqual((d.JOB_ID, d.JOB_NAME), ('3', 'Wirtschaft-Staging'))
        self.assertEqual([call[call.index('run') + 1] for call in run_calls], ['3'])

    def test_retry_budget_exhausts_after_six_recorded_failures(self):
        self.status_error = True
        state = self.dispatcher.run()
        for _ in range(5):
            self.clock[0] = dt.datetime.fromisoformat(state['retryAfter']) + dt.timedelta(seconds=1)
            state = self.dispatcher.run()
        self.assertEqual(state['attempts'], 6)
        self.assertEqual(state['status'], 'exhausted')
        self.assertIsNone(state['retryAfter'])


if __name__ == '__main__':
    unittest.main()
