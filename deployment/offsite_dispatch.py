#!/usr/bin/env python3
"""Durable, bounded event dispatch to the dedicated Duplicati job 3."""
import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys

from backup_maintenance import Maintenance, atomic_json, read_json, secure

ROOT = pathlib.Path('/srv/wirtschaft')
BACKUPS = pathlib.Path('/var/backups/wirtschaft')
CONTAINER = 'duplicati'
SERVER_UTIL = '/app/duplicati/duplicati-server-util'
HOST_URL = 'http://localhost:8200/'
JOB_ID = '3'
JOB_NAME = 'Wirtschaft-Staging'
RETRY_SECONDS = [60, 300, 900, 1800, 3600]
COMMAND_TIMEOUT = 45


def utcnow():
    return dt.datetime.now(dt.timezone.utc)


def iso(value):
    return value.isoformat(timespec='seconds')


class Dispatcher:
    def __init__(self, root=ROOT, backups=BACKUPS, command=None, clock=utcnow):
        self.root, self.backups = pathlib.Path(root), pathlib.Path(backups)
        self.maintenance = Maintenance(self.root, self.backups)
        self.evidence = self.root / 'evidence'
        self.command = command or self.call
        self.clock = clock
        self.state_path = self.evidence / 'offsite-dispatch.json'
        self.log_path = self.evidence / 'offsite-dispatch.log'

    @contextlib.contextmanager
    def lock(self):
        path = self.root / 'run/offsite-dispatch.lock'
        fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            secure(path)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield
        finally:
            os.close(fd)

    @staticmethod
    def call(args):
        return subprocess.run(args, capture_output=True, text=True,
                              timeout=COMMAND_TIMEOUT, check=False)

    @staticmethod
    def argv(*args):
        return ['docker', 'exec', CONTAINER, SERVER_UTIL, *args,
                '--hosturl=' + HOST_URL]

    def append_log(self, event, state):
        record = {'at': iso(self.clock()), 'event': event,
                  'artifact': state.get('file'), 'attempts': state.get('attempts', 0),
                  'state': state.get('status'), 'reason': state.get('lastError')}
        fd = os.open(self.log_path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            secure(self.log_path)
            os.fchmod(fd, 0o600)
            os.write(fd, (json.dumps(record, sort_keys=True) + '\n').encode())
            os.fsync(fd)
        finally:
            os.close(fd)

    def event(self):
        name, marker = self.maintenance.latest()
        signature = self.maintenance.inventory(self.maintenance.ready).get(name)
        if (signature is None or signature['sha256'] != marker.get('sha256')
                or marker.get('verified') is not True
                or not re.fullmatch('[0-9a-f]{40}', marker.get('commit', ''))):
            raise ValueError('latest verified artifact does not match ready inventory')
        token = hashlib.sha256((name + '\0' + signature['sha256'] + '\0'
                                + marker['commit']).encode()).hexdigest()
        return token, {'file': name, 'sha256': signature['sha256'],
                       'bytes': signature['bytes'], 'commit': marker['commit'],
                       'createdAt': marker.get('createdAt')}

    def receipt_matches(self, artifact):
        receipts = self.maintenance.receipts()
        return receipts.get('files', {}).get(artifact['file']) == {
            'sha256': artifact['sha256'], 'bytes': artifact['bytes']}

    def state(self, token, artifact):
        if self.state_path.exists() or self.state_path.is_symlink():
            previous = read_json(self.state_path)
            if previous.get('eventId') == token:
                return previous
        return {'version': 1, 'eventId': token, **artifact, 'status': 'pending',
                'attempts': 0, 'createdAt': iso(self.clock()), 'lastError': None}

    def save(self, state, event):
        state['updatedAt'] = iso(self.clock())
        atomic_json(self.state_path, state)
        self.append_log(event, state)

    def server_status(self):
        result = self.command(self.argv('status', '--json'))
        if result.returncode:
            raise RuntimeError('duplicati-status-unavailable')
        try:
            data = json.loads(result.stdout)
        except (TypeError, json.JSONDecodeError) as error:
            raise RuntimeError('duplicati-status-invalid') from error
        if data.get('Success') is not True or data.get('ServerState') != 'Running':
            raise RuntimeError('duplicati-server-not-running')
        active = data.get('ActiveTask')
        queued = data.get('SchedulerTasks')
        return bool(active) or bool(queued)

    def verify_job(self):
        result = self.command(self.argv('list-backups'))
        if result.returncode:
            raise RuntimeError('duplicati-backup-list-unavailable')
        expected = re.compile(r'^' + re.escape(JOB_ID) + r':\s*'
                              + re.escape(JOB_NAME) + r'(?:\s|$)', re.M)
        if not expected.search(result.stdout):
            raise RuntimeError('dedicated-duplicati-job-identity-mismatch')

    def defer(self, state, reason):
        if state.get('status') == 'pending' and state.get('lastError') == reason:
            return
        state['status'] = 'pending'
        state['lastError'] = reason
        self.save(state, 'deferred')

    def fail_attempt(self, state, reason):
        state['status'] = 'pending'
        state['lastError'] = reason
        seconds = RETRY_SECONDS[min(state['attempts'] - 1, len(RETRY_SECONDS) - 1)]
        state['retryAfter'] = iso(self.clock() + dt.timedelta(seconds=seconds))
        if state['attempts'] >= len(RETRY_SECONDS) + 1:
            state['status'] = 'exhausted'
            state['retryAfter'] = None
        self.save(state, 'failed' if state['status'] == 'exhausted' else 'retry-scheduled')

    def run(self):
        with self.lock():
            token, artifact = self.event()
            state = self.state(token, artifact)
            if self.receipt_matches(artifact):
                if state.get('status') != 'confirmed':
                    state['status'] = 'confirmed'
                    state['lastError'] = None
                    self.save(state, 'receipt-confirmed')
                return state
            if state.get('status') == 'exhausted':
                return state
            retry_after = state.get('retryAfter')
            if retry_after and self.clock() < dt.datetime.fromisoformat(retry_after):
                return state
            try:
                if self.server_status():
                    self.defer(state, 'duplicati-busy')
                    return state
                self.verify_job()
            except (OSError, subprocess.SubprocessError, RuntimeError, ValueError) as error:
                state['attempts'] += 1
                self.fail_attempt(state, type(error).__name__ + ':' + str(error))
                return state

            state['attempts'] += 1
            state['status'] = 'dispatching'
            state['lastAttemptAt'] = iso(self.clock())
            state['lastError'] = None
            self.save(state, 'dispatch-started')
            try:
                result = self.command(self.argv('run', JOB_ID))
            except (OSError, subprocess.SubprocessError) as error:
                # A timeout is ambiguous: ServerUtil may have queued the run.
                # Back off and check global activity before another submission.
                self.fail_attempt(state, 'serverutil:' + type(error).__name__)
                return state
            if result.returncode:
                self.fail_attempt(state, 'serverutil-exit:' + str(result.returncode))
                return state
            state['status'] = 'submitted'
            seconds = RETRY_SECONDS[min(state['attempts'] - 1, len(RETRY_SECONDS) - 1)]
            state['retryAfter'] = iso(self.clock() + dt.timedelta(seconds=seconds))
            state['lastError'] = None
            self.save(state, 'submitted')
            return state


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=pathlib.Path, default=ROOT)
    parser.add_argument('--backups', type=pathlib.Path, default=BACKUPS)
    args = parser.parse_args()
    try:
        state = Dispatcher(args.root, args.backups).run()
        print(json.dumps({'status': state['status'], 'attempts': state['attempts'],
                          'artifact': state['file']}))
    except BlockingIOError:
        print('offsite dispatch already running')
    except Exception as error:
        print('offsite dispatch deferred: ' + type(error).__name__, file=sys.stderr)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
