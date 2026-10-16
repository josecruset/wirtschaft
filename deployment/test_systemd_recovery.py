"""Real systemd timeout/cgroup regression; CI only, private fake-Docker fixture."""
import os
import pathlib
import subprocess
import sys
import unittest
import uuid
from test_backup_producer import ProducerFixture, SignalRegressionTests, HERE


@unittest.skipUnless(os.environ.get('WIRTSCHAFT_SYSTEMD_TEST') == '1', 'explicit isolated Linux CI test')
class SystemdRecoveryTests(ProducerFixture):
    process_fixture = SignalRegressionTests.process_fixture
    assert_only_original_writer_restarted = SignalRegressionTests.assert_only_original_writer_restarted

    def timeout_fixture(self, kill_signal, unit_file):
        self.assertEqual(os.geteuid(), 0, 'CI fixture must own its protected state')
        self.assertEqual(pathlib.Path('/proc/1/comm').read_text().strip(), 'systemd')
        harness, env = self.process_fixture(running='worker\n')
        # Take recovery and kill policy FROM the proposed production units.
        text = (HERE / unit_file).read_text()
        properties = dict(line.split('=', 1) for line in text.splitlines() if '=' in line)
        self.assertEqual(properties['ExecStopPost'], '/usr/bin/python3 /srv/wirtschaft/bin/produce-backup.py --resume-only')
        self.assertEqual(properties['TimeoutStartSec'], '15min')
        self.assertEqual(properties['KillSignal'], 'SIGTERM')
        command = ['systemd-run', '--quiet', '--wait', '--collect', '--unit', 'wirtschaft-p1-test-' + uuid.uuid4().hex]
        for key in ['Type', 'User', 'UMask', 'KillMode', 'TimeoutStopSec']:
            command += ['--property', key + '=' + properties[key]]
        command += ['--property', 'TimeoutStartSec=2s', '--property', 'KillSignal=' + kill_signal,
                    '--property', 'ExecStopPost=' + sys.executable + ' ' + str(harness) + ' --resume-only']
        for key in ['PATH', 'P1_TEST_ROOT', 'P1_RUNNING']:
            # systemd environment cannot contain newline values; fake ps splits
            # whitespace, so a single service needs no terminal newline.
            command += ['--setenv', key + '=' + env[key].strip()]
        command += [sys.executable, str(harness), '--initial-acceptance']
        result = subprocess.run(command, capture_output=True, text=True, timeout=30)
        self.assertNotEqual(result.returncode, 0, 'unit must actually time out')
        self.assertTrue((self.base / 'entered').exists(), 'timeout must interrupt backup, not startup')
        self.assert_only_original_writer_restarted(['worker'])
        self.assertFalse(self.producer.state.exists(), result.stderr)
        records = list((self.root / 'evidence').glob('producer-resume-*.json'))
        self.assertEqual(len(records), 1)

    def test_actual_systemd_SIGTERM_timeout(self):
        self.timeout_fixture('SIGTERM', 'wirtschaft-backup.service')

    def test_actual_systemd_SIGKILL_timeout_forces_ExecStopPost(self):
        self.timeout_fixture('SIGKILL', 'wirtschaft-backup-fallback.service')
