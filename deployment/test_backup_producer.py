import importlib.util
import json
import os
import pathlib
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch, Mock

from backup_maintenance import atomic_json, read_json, ActiveSessionError

IDS = {'api': 'a' * 64, 'worker': 'b' * 64}

HERE = pathlib.Path(__file__).parent.resolve()
spec = importlib.util.spec_from_file_location('producer', HERE / 'produce-backup.py')
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


class ProducerFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='wirtschaft-p1-')
        self.addCleanup(self.temp.cleanup)
        self.base = pathlib.Path(self.temp.name).resolve()
        self.root, self.backups = self.base / 'project', self.base / 'backups'
        for directory in [self.root, self.backups, self.root / 'run', self.root / 'config',
                          self.root / 'evidence', self.root / 'bin', self.backups / 'pending',
                          self.backups / 'ready', self.backups / 'local']:
            directory.mkdir(mode=0o700)
        config = self.root / 'config/release.env'
        config.write_text('COMPOSE_PROJECT_NAME=wirtschaft-staging\nRELEASE_SHA=' + 'a' * 40 + '\nBACKUP_DIR=/var/backups/wirtschaft/ready\n')
        config.chmod(0o600)
        self.producer = p.Producer(self.root, self.backups)


class ProducerTests(ProducerFixture):
    def fixture_call(self, running='api\nworker\n', fail=None):
        calls = []
        def call(command, *args, **kwargs):
            calls.append(command)
            if 'ps' in command:
                return IDS[command[-1]] if '--quiet' in command else running
            if 'inspect' in command:
                service = next(k for k, v in IDS.items() if v == command[-1])
                return json.dumps({'id': IDS[service], 'project': 'wirtschaft-staging',
                                   'service': service, 'running': True, 'health': 'healthy'})
            if fail and fail(command): raise subprocess.CalledProcessError(1, command)
            if 'backup' in command:
                pathlib.Path(command[-1]).write_bytes(b'synthetic fixture')
                pathlib.Path(command[-1]).chmod(0o600)
        return calls, patch.object(self.producer, 'call', side_effect=call)

    def test_backup_failure_resumes_only_own_previously_running_writers(self):
        for running, expected in [('api\nworker\nforeign\n', ['api', 'worker']), ('api\n', ['api']), ('', [])]:
            with self.subTest(running=running):
                calls, mock = self.fixture_call(running, lambda c: 'backup' in c)
                with mock, self.assertRaises(subprocess.CalledProcessError): self.producer.run(acceptance=True)
                starts = [c[c.index('start'):] for c in calls if 'start' in c]
                self.assertEqual(starts, [['start'] + [IDS[x] for x in expected]] if expected else [])
                self.assertFalse(self.producer.state.exists())
                self.assertFalse((self.root / 'evidence/latest-backup.json').exists())

    def test_active_importer_refuses_without_stopping(self):
        calls, mock = self.fixture_call('api\nworker\nimporter\n')
        with mock, self.assertRaisesRegex(ValueError, 'active importer'): self.producer.run(acceptance=True)
        self.assertFalse(any('stop' in c for c in calls))

    def test_capacity_failure_precedes_inspection_stop_and_state(self):
        calls, mock = self.fixture_call(fail=lambda c: 'capacity' in c)
        with mock, self.assertRaises(subprocess.CalledProcessError): self.producer.run(acceptance=True)
        self.assertEqual(len(calls), 1)
        self.assertFalse(self.producer.state.exists())

    def test_durable_transfer_guard_precedes_capacity_and_stop(self):
        atomic_json(self.root / 'evidence/offsite-active.json', {'id': 'b' * 32})
        with patch.object(self.producer, 'call') as call, self.assertRaises(ActiveSessionError):
            self.producer.run(acceptance=True)
        call.assert_not_called()

    def test_partial_stop_failure_still_resumes_and_persists_before_stop(self):
        seen = []
        def call(command, *args, **kwargs):
            seen.append(command)
            if 'ps' in command: return IDS['api'] if '--quiet' in command else 'api\n'
            if 'inspect' in command:
                return json.dumps({'id': IDS['api'], 'project': 'wirtschaft-staging', 'service': 'api', 'running': True, 'health': 'healthy'})
            if 'stop' in command:
                self.assertEqual(read_json(self.producer.state)['services'], ['api'])
                raise subprocess.TimeoutExpired(command, 45)
        with patch.object(self.producer, 'call', side_effect=call), self.assertRaises(subprocess.TimeoutExpired):
            self.producer.run(acceptance=True)
        self.assertEqual(seen[-2][-1], IDS['api'])
        self.assertIn('start', seen[-2])

    def test_failed_restart_leaves_retryable_state_and_no_publication(self):
        calls, mock = self.fixture_call('api\n', fail=lambda c: 'start' in c)
        with mock, self.assertRaises(subprocess.CalledProcessError): self.producer.run(acceptance=True)
        self.assertTrue(self.producer.state.exists())
        self.assertEqual(sum('start' in c for c in calls), 2)
        self.assertFalse(list((self.backups / 'ready').iterdir()))
        with patch.object(self.producer, 'inspect', return_value={'service': 'api', 'running': True, 'health': 'healthy'}), patch.object(self.producer, 'call') as call:
            self.producer.run(resume_only=True)
            self.producer.run(resume_only=True)
            call.assert_called_once()
        self.assertFalse(self.producer.state.exists())

    def test_recovery_denies_foreign_services_changed_release_and_wrong_invocation(self):
        e, fingerprint, _ = self.producer.config()
        state = {'version': 1, 'id': 'b' * 32, 'services': ['api'], 'release': e['RELEASE_SHA'],
                 'configSHA256': fingerprint, 'owner': 'ownerA', 'containers': [{'service': 'api', 'id': IDS['api']}]}
        for change, env in [({'services': ['db']}, {}), ({'release': 'c' * 40}, {}), ({}, {'INVOCATION_ID': 'ownerB'})]:
            atomic_json(self.producer.state, {**state, **change})
            with patch.dict(os.environ, env), patch.object(self.producer, 'call') as call, self.assertRaises(ValueError):
                self.producer.run(resume_only=True)
            call.assert_not_called()

    def test_recorded_container_with_foreign_project_label_is_never_started(self):
        calls, mock = self.fixture_call('api\n', fail=lambda c: 'start' in c)
        with mock, self.assertRaises(subprocess.CalledProcessError): self.producer.run(acceptance=True)
        value = json.dumps({'id': IDS['api'], 'project': 'foreign', 'service': 'api',
                            'running': False, 'health': 'none'})
        with patch.object(self.producer, 'call', return_value=value) as call, self.assertRaises(ValueError):
            self.producer.run(resume_only=True)
        self.assertEqual(call.call_count, 1)
        self.assertEqual(call.call_args.args[0][1], 'inspect')

    def test_repeated_SIGTERM_during_recovery_is_deferred_including_state_validation(self):
        calls, mock = self.fixture_call('api\n')
        original = self.producer.config
        count = 0
        def config():
            nonlocal count
            count += 1
            if count == 2:
                self.producer.on_signal(signal.SIGTERM, None)
                self.producer.on_signal(signal.SIGTERM, None)
            return original()
        with mock, patch.object(self.producer, 'config', side_effect=config), self.assertRaises(p.Interrupted):
            self.producer.run(acceptance=True)
        self.assertTrue(any('start' in c for c in calls))
        self.assertFalse(self.producer.state.exists())
        self.assertFalse(list((self.backups / 'ready').iterdir()))

    def test_SIGTERM_during_spawn_reaps_child_before_recovery(self):
        child = Mock(pid=12345)
        def spawn(*args, **kwargs):
            self.producer.on_signal(signal.SIGTERM, None)
            return child
        with patch.object(p.subprocess, 'Popen', side_effect=spawn), patch.object(p.os, 'killpg') as kill, self.assertRaises(p.Interrupted):
            self.producer.call(['private-fixture-only'], {}, 10)
        kill.assert_called_once_with(child.pid, signal.SIGTERM)
        child.wait.assert_called_once_with(timeout=5)
        child.communicate.assert_not_called()

    def test_success_publishes_only_after_confirmed_resume(self):
        calls, mock = self.fixture_call('api\n')
        observed = []
        def hint(*args, **kwargs):
            with self.producer.lock():
                observed.append(args[0])
            return subprocess.CompletedProcess(args[0], 0)
        with mock, patch.object(p.subprocess, 'run', side_effect=hint):
            self.producer.run(acceptance=True)
        self.assertEqual(read_json(self.root / 'evidence/latest-backup.json')['resumedServices'], ['api'])
        self.assertFalse(self.producer.state.exists())
        self.assertEqual(len(list((self.backups / 'ready').iterdir())), 1)
        self.assertEqual(observed, [['systemctl', 'start', '--no-block',
                                     'wirtschaft-offsite-dispatch.service']])

    def test_successful_fallback_backup_dispatches_after_publication(self):
        calls, mock = self.fixture_call('worker\n')
        with mock, patch.object(self.producer, 'in_window', return_value=True), \
             patch.object(p.subprocess, 'run') as dispatch_hint:
            self.producer.run(fallback=True)
        self.assertTrue(read_json(self.root / 'evidence/latest-backup.json')['verified'])
        self.assertEqual(len(list((self.backups / 'ready').iterdir())), 1)
        dispatch_hint.assert_called_once()
        self.assertIn('wirtschaft-offsite-dispatch.service', dispatch_hint.call_args.args[0])


class SignalRegressionTests(ProducerFixture):
    """Real OS signals and subprocesses; Docker and operator are private fixtures."""
    def process_fixture(self, running='api\n', timeout=False):
        bin_dir = self.base / 'fake-bin'; bin_dir.mkdir(mode=0o700)
        docker = bin_dir / 'docker'
        docker.write_text('''#!/usr/bin/env python3
import json,os,pathlib,sys
r=pathlib.Path(os.environ['P1_TEST_ROOT']);a=sys.argv[1:]
with (r/'calls.jsonl').open('a') as f:f.write(json.dumps(a)+'\\n')
ids={'api':'a'*64,'worker':'b'*64}
if 'ps' in a:print(ids[a[-1]] if '--quiet' in a else os.environ['P1_RUNNING'])
if 'inspect' in a:
 service=next(k for k,v in ids.items() if v==a[-1])
 print(json.dumps({'id':a[-1],'project':'wirtschaft-staging','service':service,'running':True,'health':'healthy'}))
if 'start' in a or 'up' in a:(r/'restarted.json').write_text(json.dumps(a))
'''); docker.chmod(0o700)
        operator = self.root / 'bin/wirtschaft-operator.py'
        operator.write_text('''import os,pathlib,sys,time
r=pathlib.Path(os.environ['P1_TEST_ROOT'])
if sys.argv[1]=='backup':
 pathlib.Path(sys.argv[2]).write_bytes(b'INCOMPLETE FIXTURE')
 pathlib.Path(sys.argv[2]).chmod(0o600)
 (r/'entered').write_text(str(os.getpid()))
 while True:time.sleep(.01)
'''); operator.chmod(0o600)
        (self.root / 'bin/backup_maintenance.py').write_text('# private capacity fixture: successful\n')
        source = (HERE / 'produce-backup.py').read_text()
        source = source.replace("pathlib.Path('/srv/wirtschaft')", 'pathlib.Path(' + repr(str(self.root)) + ')')
        source = source.replace("pathlib.Path('/var/backups/wirtschaft')", 'pathlib.Path(' + repr(str(self.backups)) + ')')
        source = source.replace("pathlib.Path('/var/backups/wirtschaft/pending')", 'pathlib.Path(' + repr(str(self.backups / 'pending')) + ')')
        if timeout: source = source.replace('], 300)', '], .2)').replace('timeout=650', 'timeout=.2')
        script = self.base / 'producer.py'; script.write_text(source)
        harness = self.base / 'harness.py'
        harness.write_text('import sys,runpy\nsys.path.insert(0,' + repr(str(HERE)) + ')\nrunpy.run_path(' + repr(str(script)) + ',run_name="__main__")\n')
        env = {**os.environ, 'PATH': str(bin_dir) + os.pathsep + os.environ['PATH'],
               'P1_TEST_ROOT': str(self.base), 'P1_RUNNING': running}
        return harness, env

    def launch(self, harness, env, mode='--initial-acceptance'):
        log = (self.base / ('process-' + str(time.time_ns()) + '.log')).open('wb')
        child = subprocess.Popen([sys.executable, str(harness), mode], env=env, stdout=log, stderr=log)
        log.close()
        self.addCleanup(lambda: child.poll() is None and child.kill())
        return child

    def await_backup(self, child):
        deadline = time.monotonic() + 10
        while not (self.base / 'entered').exists():
            if child.poll() is not None: self.fail('producer exited before backup; see private process log')
            if time.monotonic() > deadline: self.fail('fixture backup never entered')
            time.sleep(.01)

    def assert_only_original_writer_restarted(self, expected):
        args = json.loads((self.base / 'restarted.json').read_text())
        action = 'start' if 'start' in args else 'up'
        self.assertEqual(args[args.index(action):][-len(expected):], [IDS[x] for x in expected] if action == 'start' else expected)
        self.assertFalse((self.root / 'evidence/latest-backup.json').exists())
        self.assertFalse(list((self.backups / 'ready').iterdir()))

    def test_SIGTERM_during_backup_resumes_only_previously_running_api(self):
        harness, env = self.process_fixture()
        child = self.launch(harness, env); self.await_backup(child)
        child.send_signal(signal.SIGTERM)
        self.assertNotEqual(child.wait(timeout=10), 0)
        self.assert_only_original_writer_restarted(['api'])
        self.assertFalse(self.producer.state.exists())

    def test_child_timeout_resumes_only_previously_running_worker(self):
        harness, env = self.process_fixture(running='worker\n', timeout=True)
        child = self.launch(harness, env); self.await_backup(child)
        self.assertNotEqual(child.wait(timeout=10), 0)
        self.assert_only_original_writer_restarted(['worker'])

    def test_SIGKILL_recovered_by_separate_ExecStopPost_command_once_only(self):
        harness, env = self.process_fixture()
        child = self.launch(harness, env); self.await_backup(child)
        child.kill(); child.wait(timeout=5)
        # Model cgroup cleanup for our own isolated fake child, then execute the
        # EXACT command configured as systemd's ExecStopPost.
        os.kill(int((self.base / 'entered').read_text()), signal.SIGKILL)
        self.assertFalse((self.base / 'restarted.json').exists())
        recovery = self.launch(harness, env, '--resume-only')
        self.assertEqual(recovery.wait(timeout=10), 0)
        self.assert_only_original_writer_restarted(['api'])
        recovery = self.launch(harness, env, '--resume-only')
        self.assertEqual(recovery.wait(timeout=10), 0)
        calls = [json.loads(x) for x in (self.base / 'calls.jsonl').read_text().splitlines()]
        self.assertEqual(sum('start' in x for x in calls), 1)
