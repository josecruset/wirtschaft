"""Run the actual deployed Duplicati release with isolated synthetic file backend."""
import hashlib
import json
import os
import pathlib
import subprocess
import tempfile
import unittest

IMAGE = 'lscr.io/linuxserver/duplicati@sha256:b156cdfa9f5dd3dc93f279018faf2df9af595528d941059eece32e058a760c43'
HERE = pathlib.Path(__file__).parent.resolve()


class DuplicatiSessionIntegration(unittest.TestCase):
    def test_required_hook_option_is_returned_to_exact_after_operation(self):
        with tempfile.TemporaryDirectory(prefix='wirtschaft-duplicati-session-') as temp:
            root = pathlib.Path(temp).resolve()
            for name in ['project', 'project/run', 'project/evidence', 'backups', 'backups/ready', 'backups/local', 'offsite', 'catalog', 'tmp']:
                (root / name).mkdir(mode=0o700)
            name = '20261016T003500Z-aaaaaaaa.wbackup'
            p = root / 'backups/ready' / name
            p.write_bytes(b'synthetic transfer identity regression'); p.chmod(0o600)
            marker = {'file': '/var/backups/wirtschaft/ready/' + name, 'verified': True,
                      'sha256': hashlib.sha256(p.read_bytes()).hexdigest(), 'commit': 'a' * 40}
            (root / 'project/evidence/latest-backup.json').write_text(json.dumps(marker))
            (root / 'project/evidence/latest-backup.json').chmod(0o600)
            common = '''#!/usr/bin/python3
import sys,os,json,pathlib
sys.path.insert(0,'/code')
import backup_maintenance as m
os.umask(0o077)
s=m.Maintenance('/fixture/project','/fixture/backups')
'''
            before = root / 'before'
            before.write_text(common + "session=s.prepare()\nprint('--backup-name=Wirtschaft-Staging:'+session['id'])\n")
            after = root / 'after'
            after.write_text(common + "job=os.environ['DUPLICATI__backup_name']\nassert job.startswith('Wirtschaft-Staging:')\nr=json.loads(pathlib.Path(os.environ['DUPLICATI__RESULTFILE']).read_text())\ns.confirm(r,os.environ['DUPLICATI__PARSED_RESULT'],job.split(':')[1])\n")
            before.chmod(0o700); after.chmod(0o700)
            command = ['docker', 'run', '--rm', '--platform', 'linux/amd64', '--network', 'none',
                       '-e', 'TMPDIR=/fixture/tmp', '-e', 'HOME=/fixture',
                       '--user', str(os.getuid()) + ':' + str(os.getgid()),
                       '-v', str(root) + ':/fixture', '-v', str(HERE) + ':/code:ro',
                       '--entrypoint', '/app/duplicati/duplicati-cli', IMAGE,
                       'backup', 'file:///fixture/offsite', '/fixture/backups/ready',
                       '--dbpath=/fixture/catalog/test.sqlite', '--no-encryption=true',
                       '--backup-name=Wirtschaft-Staging', '--run-script-before-required=/fixture/before',
                       '--run-script-after=/fixture/after', '--run-script-result-output-format=Json',
                       '--run-script-timeout=60s', '--disable-module=console-password-input']
            run = subprocess.run(command, text=True, capture_output=True, timeout=180)
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            ledger = json.loads((root / 'project/evidence/offsite-receipts.json').read_text())
            self.assertIn(name, ledger['files'])
            self.assertEqual(len(ledger['sessions']), 1)
            self.assertFalse((root / 'project/evidence/offsite-active.json').exists())
            # A second real operation with no changes returns CLI code 1,
            # while its JSON result remains Success. Both must consume new IDs.
            run = subprocess.run(command, text=True, capture_output=True, timeout=180)
            self.assertIn(run.returncode, [0, 1], run.stdout + run.stderr)
            ledger = json.loads((root / 'project/evidence/offsite-receipts.json').read_text())
            self.assertEqual(len(ledger['sessions']), 2)
            self.assertEqual(len(list((root / 'project/evidence').glob('offsite-session-*.json'))), 2)
