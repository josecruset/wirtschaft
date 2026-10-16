import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


class ProducerTests(unittest.TestCase):
    def execute(self, code):
        namespace = {'__name__': '__main__'}
        try:
            exec(code, namespace)
        finally:
            if 'lock' in namespace: namespace['lock'].close()

    def run_fixture(self, running, action):
        with tempfile.TemporaryDirectory(prefix='wirtschaft-producer-boundaries-') as temp:
            root = pathlib.Path(temp)
            for name in ['run', 'config', 'evidence']:
                (root / name).mkdir()
            (root / 'config/release.env').write_text('COMPOSE_PROJECT_NAME=wirtschaft-staging\nRELEASE_SHA=' + 'a' * 40 + '\nBACKUP_DIR=/var/backups/wirtschaft/ready\n')
            source = pathlib.Path(__file__).with_name('produce-backup.py').read_text()
            source = source.replace("pathlib.Path('/srv/wirtschaft')", 'pathlib.Path(' + repr(temp) + ')')
            code = compile(source, '<own-producer-test>', 'exec')
            calls = []
            def run(command, **kwargs):
                calls.append(command)
                return action(command)
            with patch.object(sys, 'argv', ['produce-backup.py', '--initial-acceptance']), patch('subprocess.check_output', return_value=running) as statuses, patch('subprocess.run', side_effect=run):
                yield code, calls, root, statuses

    def test_backup_failure_resumes_only_own_previously_running_writers(self):
        def run(command):
            if 'backup' in command:
                raise subprocess.CalledProcessError(1, command)
            return subprocess.CompletedProcess(command, 0)
        for code, calls, root, statuses in self.run_fixture('api\nworker\n', run):
            with self.assertRaises(subprocess.CalledProcessError): self.execute(code)
            self.assertEqual(len(calls), 4)
            self.assertEqual(calls[0][-1], 'capacity')
            self.assertEqual(calls[1][-4:], ['--timeout', '30', 'api', 'worker'])
            self.assertEqual(calls[-1][-2:], ['api', 'worker'])
            self.assertIn('--no-deps', calls[-1])
            self.assertFalse((root / 'evidence/latest-backup.json').exists())

    def test_active_importer_refuses_capture_without_stopping_any_service(self):
        for code, calls, root, statuses in self.run_fixture('api\nworker\nimporter\n', lambda c: subprocess.CompletedProcess(c, 0)):
            with self.assertRaisesRegex(AssertionError, 'active importer'): self.execute(code)
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][-1], 'capacity')

    def test_capacity_failure_occurs_before_service_inspection_or_stop(self):
        def run(command):
            raise subprocess.CalledProcessError(5, command)
        for code, calls, root, statuses in self.run_fixture('api\nworker\n', run):
            with self.assertRaises(subprocess.CalledProcessError): self.execute(code)
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][-1], 'capacity')
            statuses.assert_not_called()
            self.assertFalse((root / 'evidence/latest-backup.json').exists())
