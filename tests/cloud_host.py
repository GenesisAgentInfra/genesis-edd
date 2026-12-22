"""Offline host contracts. Exercise the real OS and a simulated GitHub exchange."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hosted_job_synthetic import client, RUNNER, options, PAYLOAD


def hold_lock(path):
    with client.files.job_lock(path):
        print('ready', flush=True)
        sys.stdin.read()


class Host(unittest.TestCase):
    def test_vm_failure_projection(self):
        status = dict(error='vm_execution_failed', audit=dict(vm_failure=dict(step='seal_evidence',
                      category='RuntimeError', harbor_exit=2, secret='private', record_count=True)))
        self.assertEqual(client.vm_diagnostic(status), {'vm_failure': {'step': 'seal_evidence',
                         'category': 'RuntimeError', 'harbor_exit': 2}})
        status['audit']['vm_failure'] = dict(step='cli_input', category='CliInputError',
            code='cli_input_slack_parent_missing', input_record=3, expected_input_record=2,
            input_record_count=4, instruction='private')
        self.assertEqual(client.vm_diagnostic(status), {'vm_failure': {
            'step': 'cli_input', 'category': 'CliInputError', 'code': 'cli_input_slack_parent_missing',
            'input_record': 3, 'expected_input_record': 2, 'input_record_count': 4,
        }})
        status['audit']['vm_failure'] = dict(step='private', category='private', harbor_exit=-1)
        self.assertEqual(client.vm_diagnostic(status), {})

    def setUp(self):
        home = tempfile.TemporaryDirectory(prefix='EDD 项目 ')
        self.addCleanup(home.cleanup)
        self.root = Path(home.name)
        env = patch.dict(os.environ, HOME=home.name, USERPROFILE=home.name)
        env.start()
        self.addCleanup(env.stop)
        for key in ('GENESIS_EDD_RUNNER_URL', 'GENESIS_EDD_RUNNER_TOKEN'):
            os.environ.pop(key, None)
        self.assertEqual(Path.home(), self.root)

    def test_login_saved_status_expiry_and_logout(self):
        expires = int(time.time()) + 600
        ticket = f'{expires}.1.' + 'a'*32 + '.' + 'b'*64
        config = dict(status='available', github_client_id='syntheticclient')
        code = dict(device_code='never-store', user_code='test', verification_uri='https://github.com/login/device', expires_in=60)
        token = dict(access_token='never-store-this', scope='read:user')
        session = dict(ticket=ticket, expires_at=expires, login='synthetic')
        self.assertEqual(client.cloud_status()['status'], 'not_authenticated')
        with patch.object(client, 'request', side_effect=[config, session]), \
                patch.object(client, 'http_json', side_effect=[code, token]), \
                patch.object(client.time, 'sleep'), patch.object(sys, 'stderr', io.StringIO()):
            self.assertEqual(client.cloud_login(RUNNER[0])['status'], 'authenticated')
        raw = client.profile_path().read_bytes()
        self.assertNotIn(b'never-store', raw)
        if os.name == 'nt':
            self.assertNotIn(ticket.encode(), raw)
            self.assertFalse(client.profile_path().with_name('runner.json').exists())
        else:
            self.assertEqual(client.profile_path().stat().st_mode & 0o777, 0o600)
        self.assertEqual(client.access(), (RUNNER[0], ticket))
        self.assertEqual(client.cloud_status()['login'], 'synthetic')
        self.assertNotIn(ticket, json.dumps(client.cloud_status()))
        with patch.object(client.time, 'time', return_value=expires):
            self.assertEqual(client.cloud_status()['status'], 'expired')
        with patch.dict(os.environ, GENESIS_EDD_RUNNER_URL=RUNNER[0], GENESIS_EDD_RUNNER_TOKEN=RUNNER[1]):
            self.assertEqual(client.access(), RUNNER)
            with self.assertRaises(ValueError):
                client.cloud_logout()
        client.save_runner_profile(*RUNNER, 'replacement')
        self.assertEqual(client.cloud_status()['login'], 'replacement')
        self.assertEqual(client.cloud_logout()['status'], 'logged_out')
        self.assertFalse(client.profile_path().exists())
        self.assertEqual(client.cloud_status()['status'], 'not_authenticated')

    def test_unprotected_or_corrupt_profile_not_used(self):
        client.save_runner_profile(*RUNNER, 'synthetic')
        file = client.profile_path()
        if os.name == 'nt':
            sealed = file.read_bytes()
            file.write_bytes(b'corrupt')
            self.assertEqual(client.cloud_status()['status'], 'not_authenticated')
            file.unlink()
            file.write_bytes(sealed)  # inherited ACL instead of the protected DACL
        else:
            file.chmod(0o644)
        self.assertEqual(client.cloud_status()['status'], 'not_authenticated')

    def test_failed_replace_leaves_complete_previous_state(self):
        path = self.root/'job.json'
        original = dict(format='genesis.cloud-job/1', state='submitting')
        client.save_cloud_state(path, original)
        with patch.object(os, 'replace', side_effect=PermissionError()), self.assertRaises(PermissionError):
            client.save_cloud_state(path, dict(original, state='complete'))
        self.assertEqual(client.read_cloud_state(path), original)
        self.assertEqual(list(self.root.glob('.cloud-*')), [])

    def test_process_death_releases_lock_without_touching_ledger(self):
        file = self.root/'job.lock'
        with subprocess.Popen([sys.executable, '-X', 'utf8', '-I', '-B', __file__, '--hold', str(file)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
            try:
                self.assertEqual(child.stdout.readline().strip(), b'ready')
                with self.assertRaisesRegex(client.CloudJobBlocked, 'job_busy'):
                    client.cloud_job(PAYLOAD, options(), self.root, runner=RUNNER,
                                     send=lambda *a, **k: self.fail('busy job must not send'))
            finally:
                child.kill()
                child.wait(timeout=10)
        with client.files.job_lock(file):
            self.assertFalse((self.root/'job.json').exists())

    def test_vm_paths_preserve_posix_boundaries(self):
        self.assertEqual(client.archive_parts('harbor/任务 1/result.json'), ('harbor', '任务 1', 'result.json'))
        for name in ('../escape', 'harbor/../escape', '/abs', 'harbor/C:/file', 'a\\b', 'aux.txt', 'CON .log', 'logs/Lpt².txt', 'foo:bar', 'x./y'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                client.archive_parts(name)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--hold']:
        hold_lock(Path(sys.argv[2]))
    else:
        unittest.main()
