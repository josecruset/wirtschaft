#!/usr/bin/env python3
"""Bounded own-writer capture with durable, signal-safe recovery."""
import argparse
import contextlib
import datetime
import fcntl
import hashlib
import json
import os
import pathlib
import re
import signal
import subprocess
import sys
import time
import uuid
from zoneinfo import ZoneInfo

from backup_maintenance import (Maintenance, atomic_json, read_json, secure,
                                sync_dir)

ROOT = pathlib.Path('/srv/wirtschaft')
BACKUPS = pathlib.Path('/var/backups/wirtschaft')
WORK_SECONDS = 540
RESUME_SECONDS = 150


class Interrupted(BaseException):
    pass


class Producer:
    def __init__(self, root=ROOT, backups=BACKUPS):
        self.root, self.backups = root, backups
        self.maintenance = Maintenance(root, backups)
        self.state = root / 'run/producer-resume.json'
        self.interrupted = False
        self.recovering = False
        self.spawning = False
        self.owner = os.environ.get('INVOCATION_ID') or uuid.uuid4().hex
        self.published = False

    def on_signal(self, number, frame):
        self.interrupted = True
        if not self.recovering and not self.spawning:
            raise Interrupted('capture interrupted')

    @contextlib.contextmanager
    def signals(self):
        previous = {s: signal.signal(s, self.on_signal) for s in [signal.SIGTERM, signal.SIGINT]}
        try:
            yield
        finally:
            for s, handler in previous.items():
                signal.signal(s, handler)

    @contextlib.contextmanager
    def lock(self):
        # Same lock as all transfer/rotation/restore paths. No stale-file unlink.
        p = self.root / 'run/producer.lock'
        fd = os.open(p, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            secure(p)
            deadline = time.monotonic() + 10
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise
                    time.sleep(.2)
            yield
        finally:
            os.close(fd)

    def config(self):
        p = self.root / 'config/release.env'
        secure(p)
        data = p.read_bytes()
        e = dict(line.split('=', 1) for line in data.decode().splitlines()
                 if line.strip() and not line.startswith('#'))
        if (e.get('COMPOSE_PROJECT_NAME') != 'wirtschaft-staging'
                or not re.fullmatch('[0-9a-f]{40}', e.get('RELEASE_SHA', ''))
                or e.get('BACKUP_DIR') != '/var/backups/wirtschaft/ready'):
            raise ValueError('unexpected own release configuration')
        release = self.root / 'releases' / e['RELEASE_SHA']
        dc = ['docker', 'compose', '--project-name', 'wirtschaft-staging', '--env-file', '/dev/null',
              '-f', str(release / 'compose.staging.yaml'), '-f', str(release / 'compose.staging.traefik.yaml')]
        return e, hashlib.sha256(data).hexdigest(), dc

    def call(self, command, env, timeout, out=None, capture=False):
        # Every child has its own process group. On timeout or signal, reap the
        # entire child group before recovery; no abandoned writer/snapshot child.
        p = None
        try:
            # Defer a signal during Popen until its process handle is assigned.
            # Otherwise a TERM between spawn and the try block can orphan a
            # still-running stop command that races the writer restart.
            self.spawning = True
            try:
                p = subprocess.Popen(command, env=env, stdout=subprocess.PIPE if capture else out,
                                     stderr=subprocess.STDOUT, text=capture, start_new_session=True)
            finally:
                self.spawning = False
            if self.interrupted and not self.recovering:
                raise Interrupted('capture interrupted during spawn')
            value, _ = p.communicate(timeout=timeout)
            if p.returncode:
                raise subprocess.CalledProcessError(p.returncode, command)
            return value
        except BaseException:
            if p is None:
                raise
            try:
                os.killpg(p.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                p.wait(timeout=5)
            raise

    def inspect(self, container, env, timeout=10):
        if not re.fullmatch('[0-9a-f]{64}', container):
            raise ValueError('invalid recorded container ID')
        template = ('{"id":{{json .Id}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},'
                    '"service":{{json (index .Config.Labels "com.docker.compose.service")}},'
                    '"running":{{json .State.Running}},"health":'
                    '{{if .State.Health}}{{json .State.Health.Status}}{{else}}"none"{{end}}}')
        value = json.loads(self.call(['docker', 'inspect', '--format', template, container], env, timeout, capture=True))
        if value.get('id') != container or value.get('project') != 'wirtschaft-staging' or value.get('service') not in ['api', 'worker']:
            raise ValueError('container is not the recorded own writer')
        return value

    def resume(self):
        # Signal deferral includes reading and validating the durable record,
        # not just Docker calls; a repeated TERM cannot escape cleanup early.
        self.recovering = True
        try:
            return self._resume()
        finally:
            self.recovering = False

    def _resume(self):
        if not self.state.exists():
            return
        state = read_json(self.state)
        e, fingerprint, dc = self.config()
        services = state.get('services')
        containers = state.get('containers', [])
        if (state.get('version') != 1 or not isinstance(services, list)
                or any(s not in ['api', 'worker'] for s in services)
                or len(set(services)) != len(services)
                or not isinstance(containers, list) or len(containers) != len(services)
                or [c.get('service') for c in containers] != services
                or any(not re.fullmatch('[0-9a-f]{64}', c.get('id', '')) for c in containers)
                or len({c['id'] for c in containers}) != len(containers)
                or state.get('release') != e['RELEASE_SHA']
                or state.get('configSHA256') != fingerprint
                or not re.fullmatch('[0-9a-f]{32}', state.get('id', ''))):
            raise ValueError('unsafe recovery state; operator intervention required')
        # ExecStopPost for A must never recover a concurrent invocation B.
        invocation = os.environ.get('INVOCATION_ID')
        if invocation and state.get('owner') != invocation:
            raise ValueError('recovery belongs to a different systemd invocation')
        deadline = time.monotonic() + RESUME_SECONDS
        for attempt in range(2):
            try:
                env = {**os.environ, **e}
                attempt_deadline = min(deadline, time.monotonic() + 70)
                def remaining(limit):
                    return min(limit, max(.01, attempt_deadline - time.monotonic()))
                for c in containers:
                    value = self.inspect(c['id'], env, remaining(10))
                    if value['service'] != c['service']:
                        raise ValueError('recorded service label changed')
                if containers:
                    self.call(['docker', 'start'] + [c['id'] for c in containers], env, remaining(20))
                while containers:
                    values = [self.inspect(c['id'], env, remaining(10)) for c in containers]
                    if all(v['running'] and v['health'] in ['healthy', 'none'] for v in values):
                        break
                    if time.monotonic() >= attempt_deadline:
                        raise subprocess.TimeoutExpired('own writer recovery', 70)
                    time.sleep(.2)
                break
            except (subprocess.SubprocessError, OSError):
                if attempt == 1:
                    raise  # keep the durable state for ExecStopPost/operator retry
        state['resumedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        atomic_json(self.root / 'evidence' / ('producer-resume-' + state['id'] + '.json'), state)
        self.state.unlink()
        sync_dir(self.state.parent)

    def produce(self, acceptance=False, fallback=False):
        clock = datetime.datetime.now(ZoneInfo('Europe/Madrid'))
        if not acceptance and not self.in_window(clock):
            raise ValueError('outside confirmed administrative window')
        if self.state.exists() or self.state.is_symlink():
            raise ValueError('unresolved writer recovery; do not start another capture')
        self.maintenance.assert_idle()  # under common lock, before writer inspection/stop
        e, fingerprint, dc = self.config()
        env = {**os.environ, **e}
        if fallback:
            try:
                marker = read_json(self.root / 'evidence/latest-backup.json')
                age = (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(marker['createdAt'])).total_seconds()
                if (marker['verified'] is True and marker['commit'] == e['RELEASE_SHA']
                        and 0 <= age <= 2700 and pathlib.Path(marker['file']).is_file()):
                    return
            except (FileNotFoundError, KeyError, ValueError):
                pass
        self.call(['python3', str(self.root / 'bin/backup_maintenance.py'), 'capacity'], env, 30)
        running = set(self.call(dc + ['ps', '--status', 'running', '--services'], env, 20, capture=True).split())
        if 'importer' in running:
            raise ValueError('active importer requires operator intervention')
        resume = [s for s in ['api', 'worker'] if s in running]
        containers = []
        for service in resume:
            container = self.call(dc + ['ps', '--all', '--quiet', service], env, 10, capture=True).strip()
            value = self.inspect(container, env)
            if value['service'] != service or value['running'] is not True:
                raise ValueError('writer changed before capture')
            containers.append({'id': container, 'service': service})
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:8]
        pending, ready = self.backups / 'pending' / (stamp + '.wbackup'), self.backups / 'ready' / (stamp + '.wbackup')
        secure(pending.parent, True)
        deadline = time.monotonic() + WORK_SECONDS
        state = {'version': 1, 'id': uuid.uuid4().hex, 'owner': self.owner,
                 'services': resume, 'containers': containers, 'release': e['RELEASE_SHA'], 'configSHA256': fingerprint,
                 'armedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
        # Persist BEFORE stop; even a partially completed stop must be recovered.
        log = self.root / 'evidence' / ('producer-' + stamp + '.log')
        try:
            atomic_json(self.state, state)
            with log.open('x') as out:
                os.chmod(log, 0o600)
                def call(args, limit):
                    self.call(args, env, min(limit, max(.01, deadline - time.monotonic())), out)
                if resume:
                    call(['docker', 'stop', '--time', '30'] + [c['id'] for c in containers], 45)
                call(['python3', str(self.root / 'bin/wirtschaft-operator.py'), 'backup', str(pending)], 300)
                call(['python3', str(self.root / 'bin/wirtschaft-operator.py'), 'verify-backup', str(pending)], 120)
        finally:
            self.resume()
        if self.interrupted:
            raise Interrupted('no publication after interrupt')
        if not acceptance and not self.in_window(datetime.datetime.now(ZoneInfo('Europe/Madrid'))):
            raise ValueError('confirmed window elapsed; do not publish')
        secure(pending)
        with pending.open('rb') as archive:
            digest = hashlib.file_digest(archive, 'sha256').hexdigest()
        self.maintenance.assert_idle()
        os.link(pending, ready)
        sync_dir(ready.parent)
        pending.unlink()
        sync_dir(pending.parent)
        meta = {'file': '/var/backups/wirtschaft/ready/' + ready.name, 'sha256': digest,
                'commit': e['RELEASE_SHA'], 'createdAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                'verified': True, 'mode': 'stopped-own-writers-exported-mvcc', 'resumedServices': resume}
        atomic_json(self.root / 'evidence/latest-backup.json', meta)
        self.published = True
        print(json.dumps({'produced': ready.name, 'sha256': digest, 'resumedServices': resume}))

    @staticmethod
    def in_window(clock):
        return datetime.time(2, 30) <= clock.time().replace(tzinfo=None) < datetime.time(3, 15)

    def run(self, acceptance=False, fallback=False, resume_only=False):
        with self.signals(), self.lock():
            if resume_only:
                self.resume()
            else:
                self.produce(acceptance, fallback)
        # Start the event consumer only after releasing the producer lock, so
        # Duplicati's required hook can reserve the verified artifact.
        if self.published:
            try:
                subprocess.run(['systemctl', 'start', '--no-block',
                                'wirtschaft-offsite-dispatch.service'],
                               check=True, timeout=10, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL)
            except (OSError, subprocess.SubprocessError):
                # The persistent timer reconciles latest-backup.json after a
                # transient systemd failure or host restart.
                print('Offsite dispatch hint unavailable; persistent retry remains queued',
                      file=sys.stderr)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--initial-acceptance', action='store_true')
    modes.add_argument('--fallback', action='store_true')
    modes.add_argument('--resume-only', action='store_true')
    args = parser.parse_args()
    Producer().run(args.initial_acceptance, args.fallback, args.resume_only)


if __name__ == '__main__':
    try:
        main()
    except (Exception, Interrupted) as error:
        print('Wirtschaft producer refused: ' + type(error).__name__, file=sys.stderr)
        raise SystemExit(5)
