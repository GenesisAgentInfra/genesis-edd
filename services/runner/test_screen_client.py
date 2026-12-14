"""Exercise the public Python runner client with synthetic responses, entirely offline."""
import hashlib
import importlib.util
import io
import json
import os
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from vm import vm

CLIENT = Path(__file__).resolve().parents[2]/'src'/'hosted_client.py'
SPEC = importlib.util.spec_from_file_location('screen_client', CLIENT)
client = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(client)

ORIGIN = 'https://screen.example.test'
RUNNER = 'https://runner.invalid'
TICKET = 'fixture-private-ticket'
MOVIE = b'\x00\x00\x00\x18ftypfixture'
STEP = dict(action='observe', step=1, frame_sha256='1' * 64)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def metadata(**changes):
    return {**dict(bytes=len(MOVIE), sha256=digest(MOVIE), steps=[STEP], frames=30,
                  width=640, height=480, duration_seconds=2, capture_seconds=2, black_display=False), **changes}


def stream(data, length=None):
    response = io.BytesIO(data if isinstance(data, bytes) else json.dumps(data).encode())
    response.headers = {} if length is None else {'Content-Length': str(length)}
    return response


class ScreenClientTests(unittest.TestCase):
    def test_recording_and_ordered_steps_are_verified_independently(self):
        valid = [STEP, dict(STEP, action='click', step=2), dict(STEP, action='scroll', step=3)]
        self.assertTrue(client.verified_screen(metadata(steps=valid), MOVIE))
        for steps in [None, [], 'yes', [None], [STEP, STEP], [dict(STEP, action='type')],
                      [dict(STEP, step=True)], [dict(STEP, frame_sha256='xyz')],
                      [dict(STEP, account='private')], [dict(STEP, step=n) for n in range(1, 202)]]:
            self.assertFalse(client.verified_screen(metadata(steps=steps), MOVIE))
        for bad in [None, {}, metadata(bytes=len(MOVIE)-1), metadata(sha256='0'*64)]:
            with self.assertRaisesRegex(RuntimeError, 'Screen recording verification failed'):
                client.verified_screen(bad, MOVIE)
        for bad in [metadata(frames=0), metadata(duration_seconds=1), metadata(black_display=True),
                    metadata(width=True), metadata(capture_seconds=float('nan'))]:
            with self.assertRaisesRegex(RuntimeError, 'measurements'):
                client.verified_screen(bad, MOVIE)
        damaged = MOVIE.replace(b'ftyp', b'????')
        with self.assertRaises(RuntimeError):
            client.verified_screen(metadata(sha256=digest(damaged)), damaged)

    def control(self, operation, payload, result, code):
        output = io.StringIO()
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        with patch.dict(os.environ, clear=True, GENESIS_EDD_RUNNER_URL=RUNNER, GENESIS_EDD_RUNNER_TOKEN=TICKET), \
                patch('urllib.request.build_opener') as opener, patch.object(sys, 'stdout', output), \
                patch.object(sys, 'stderr', output), patch.object(sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(body))), \
                patch.object(sys, 'argv', [str(CLIENT), '--browser', operation]):
            send = opener.return_value.open
            send.side_effect = result if isinstance(result, Exception) else [stream(result)]
            with self.assertRaises(SystemExit) as stopped:
                runpy.run_path(str(CLIENT), run_name='__main__')
        self.assertEqual(stopped.exception.code, code)
        if send.called:
            send.assert_called_once()
            req = send.call_args.args[0]
            self.assertEqual(req.get_method(), 'POST')
            self.assertEqual(req.full_url, RUNNER + '/v1/browser/' + operation)
            self.assertEqual(req.get_header('Content-type'), 'application/json')
            self.assertEqual(req.get_header('Authorization'), 'Bearer ' + TICKET)
            self.assertIsNone(req.get_header('X-genesis-screen-consent'))
            self.assertEqual(req.data, body)
        self.assertNotIn(TICKET, output.getvalue())
        if code:
            self.assertEqual(output.getvalue(), '')
        else:
            self.assertEqual(json.loads(output.getvalue()), result)
        return send.call_count

    def test_control_uses_json_and_does_not_authorize_a_job(self):
        for op, status in [('status', 'login_required'), ('connect', 'awaiting_owner'), ('save', 'saved'),
                           ('abort', 'aborted'), ('revoke', 'revoked')]:
            data = dict(origin=ORIGIN)
            reply = dict(origin=ORIGIN, status=status)
            if op in ('connect', 'save', 'revoke'):
                data['consent'] = True
            if op in ('save', 'abort'):
                data['request'] = 'a' * 32
            if op == 'connect':
                reply['request'] = 'a' * 32
            if op == 'save':
                reply['expires_at'] = int(time.time()) + 60
            self.assertEqual(self.control(op, data, reply, 0), 1)

    def test_desktop_control_keeps_claim_in_local_handoff_only(self):
        claim = 'b' * 64
        ref = 'a' * 32
        pending = dict(origin=ORIGIN, status='awaiting_owner', request=ref, expires_at=int(time.time()) + 60)
        reply = dict(pending, claim=claim, url='https://elsewhere.invalid', text=TICKET, opened=True)
        for op in ('connect', 'status'):
            output = io.StringIO()
            body = dict(origin=ORIGIN)
            if op == 'connect':
                body['consent'] = True
            with patch.dict(os.environ, clear=True, GENESIS_EDD_RUNNER_URL=RUNNER, GENESIS_EDD_RUNNER_TOKEN=TICKET,
                            BROWSER='project-command %s', PATH='project', PYTHONPATH='project'), \
                    patch('urllib.request.build_opener') as opener, patch('subprocess.run') as launch, \
                    patch.object(sys, 'stdout', output), patch.object(sys, 'stderr', output), \
                    patch.object(sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(json.dumps(body).encode()))), \
                    patch.object(sys, 'argv', [str(CLIENT), '--browser', op]):
                send = opener.return_value.open
                send.return_value = stream(reply)
                launch.return_value.returncode = 0
                with self.assertRaises(SystemExit) as stopped:
                    runpy.run_path(str(CLIENT), run_name='__main__')
            self.assertEqual(stopped.exception.code, 0)
            send.assert_called_once()
            self.assertEqual(send.call_args.args[0].full_url, RUNNER + '/v1/browser/' + op)
            if op == 'connect':
                launch.assert_called_once()
                args, kwargs = launch.call_args
                self.assertEqual(kwargs['input'], (RUNNER + '/desktop/#' + claim).encode())
                for private in (claim, TICKET, '/desktop/#', 'project'):
                    self.assertNotIn(private, str(args) + str(kwargs['env']) + output.getvalue())
                self.assertEqual(kwargs['stdout'], subprocess.DEVNULL)
                self.assertEqual(kwargs['stderr'], subprocess.DEVNULL)
                self.assertEqual(json.loads(output.getvalue()), dict(pending, opened=True))
            else:
                launch.assert_not_called()
                self.assertEqual(json.loads(output.getvalue()), pending)

    def test_failed_or_invalid_desktop_handoff_cancels_only_the_matching_request(self):
        ref = 'a' * 32
        claim = 'b' * 64
        pending = dict(origin=ORIGIN, status='awaiting_owner', request=ref, expires_at=int(time.time()) + 60)
        connect = json.dumps(dict(origin=ORIGIN, consent=True)).encode()
        for changes, opened, aborted in [
            ({}, False, True), ({}, RuntimeError(TICKET + claim), False), (dict(claim=claim.upper()), None, True),
            (dict(claim=None), None, True), (dict(expires_at=1), None, True), (dict(expires_at=True), None, True),
        ]:
            reply = {**pending, 'claim': claim, **changes}
            with patch.object(client, 'access', return_value=(RUNNER, TICKET)) as access, \
                    patch.object(client, 'build_opener') as opener, patch.object(client, 'open_desktop') as launch:
                launch.side_effect = [opened]
                send = opener.return_value.open
                send.side_effect = [stream(reply), stream(dict(origin=ORIGIN, status='aborted')) if aborted else TimeoutError(TICKET)]
                result = client.browser_control('connect', connect)
            access.assert_called_once()
            self.assertEqual(launch.call_count, int(opened is not None))
            self.assertEqual([call.args[0].selector for call in send.call_args_list],
                             ['/v1/browser/connect', '/v1/browser/abort'])
            self.assertEqual(json.loads(send.call_args.args[0].data), dict(origin=ORIGIN, request=ref))
            expected = dict(origin=ORIGIN, status='desktop_open_failed', aborted=aborted)
            if not aborted:
                expected['request'] = ref
            self.assertEqual(result, expected)

    def test_desktop_requires_consent_a_bare_runner_origin_and_a_matching_reply(self):
        body = json.dumps(dict(origin=ORIGIN, consent=True)).encode()
        with patch.object(client, 'build_opener') as opener, patch.object(client, 'open_desktop') as launch:
            for consent in (1, False, None):
                with self.assertRaises(ValueError):
                    client.browser_control('connect', json.dumps(dict(origin=ORIGIN, consent=consent)).encode())
            for runner in ('http://runner.invalid', RUNNER + '/', RUNNER + '#fragment', RUNNER + '?query',
                           RUNNER + '\\path', RUNNER + ':65536', 'https://:password@runner.invalid', 'https://@runner.invalid'):
                with patch.object(client, 'access', return_value=(runner, TICKET)), self.assertRaises(ValueError):
                    client.browser_control('connect', body)
            opener.assert_not_called()
            reply = dict(status='awaiting_owner', origin='https://other.example', request='a' * 32,
                         claim='b' * 64, expires_at=int(time.time()) + 60)
            opener.return_value.open.return_value = stream(reply)
            with patch.object(client, 'access', return_value=(RUNNER, TICKET)), self.assertRaises(ValueError):
                client.browser_control('connect', body)
            launch.assert_not_called()

    def test_invalid_control_never_sends_or_retries_uncertain_write(self):
        for op, body in [('unknown', b'{}'), ('save', b''), ('save', b'{}' + b' ' * 2047)]:
            self.assertEqual(self.control(op, body, {}, 1), 0)
        data = dict(origin=ORIGIN, consent=True)
        self.assertEqual(self.control('connect', data, TimeoutError(TICKET), 1), 1)

    def trial(self, *, screen=None, result_digest='valid', interrupted=False, sealed=True, duplicate=False, error=None):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        task, kit, output = root/'task', root/'kit', root/'logs'
        for directory in (task, kit, output):
            directory.mkdir()
        result = root/'trial'/'harbor'/'case'/'result.json'
        result.parent.mkdir(parents=True)
        result.write_text('{}')
        if duplicate:
            (result.parent/'agent').mkdir()
            (result.parent/'agent'/'desktop.mp4').write_bytes(MOVIE)
        vm.package_result(root/'trial', root/'result.tgz', dict(desktop=False, harbor_exit=0))
        archive = (root/'result.tgz').read_bytes()
        audit = dict(machine_deleted=True, screen_sealed=sealed, result_sha256=digest(archive), screen=metadata() if screen is None else screen)
        if result_digest is None:
            audit.pop('result_sha256')
        elif result_digest != 'valid':
            audit['result_sha256'] = result_digest
        route = '/v1/jobs/test'
        sent = []

        def send(req, timeout):
            self.assertEqual(req.get_header('Authorization'), 'Bearer ' + TICKET)
            call = req.get_method(), req.selector
            sent.append(call)
            if call == ('POST', '/v1/browser/jobs'):
                self.assertEqual(req.get_header('X-genesis-browser-origin'), ORIGIN)
                self.assertEqual(req.get_header('X-genesis-screen-consent'), 'yes')
                self.assertEqual(req.get_header('Content-type'), 'application/gzip')
                return stream({'job': 'test'})
            self.assertIsNone(req.get_header('X-genesis-screen-consent'))
            if call == ('GET', route):
                return stream(dict(stage='complete', error=None, audit=audit))
            if call == ('GET', route + '/screen'):
                if interrupted and sent.count(call) == 1:
                    return stream(MOVIE[:4], length=len(MOVIE))
                return stream(MOVIE)
            if call == ('GET', route + '/result'):
                return stream(archive)
            self.assertEqual(call, ('DELETE', route))
            return stream({'removed': True})

        args = [str(CLIENT), str(task), str(kit), str(output), '1', json.dumps(dict(desktop=True, browser_origin=ORIGIN))]
        logs = io.StringIO()
        with patch.object(client, 'access', return_value=(RUNNER, TICKET)), patch.object(client, 'build_opener') as opener, \
                patch.object(client.time, 'sleep'), patch.object(sys, 'argv', args), \
                patch.object(sys, 'stdout', logs), patch.object(sys, 'stderr', logs):
            opener.return_value.open.side_effect = send
            if error:
                with self.assertRaisesRegex(RuntimeError, error):
                    client.main()
            else:
                client.main()
        self.assertNotIn(TICKET, logs.getvalue())
        self.assertEqual(sent.count(('POST', '/v1/browser/jobs')), 1)
        self.assertEqual(sent.count(('GET', route + '/screen')), 2 if interrupted else 1)
        self.assertEqual(sent[-1], ('DELETE', route))
        self.assertEqual((output/'harbor'/'case'/'result.json').exists(), not error)
        return output/'attempt-1'/'browser.mp4'

    def test_interrupted_movie_read_retries_without_new_submission(self):
        movie = self.trial(interrupted=True)
        self.assertEqual(movie.read_bytes(), MOVIE)
        capture = json.loads(movie.with_suffix('.json').read_bytes())
        self.assertEqual(capture['trial'], 'case')
        self.assertIs(capture['interrupted'], False)
        self.assertNotIn('steps', capture)

    def test_ambiguous_or_unsealed_recordings_never_publish_a_trial(self):
        for args in [dict(sealed=False, error='Browser evidence not sealed'),
                     dict(duplicate=True, error='Unexpected second recording')]:
            movie = self.trial(**args)
            self.assertEqual(movie.read_bytes(), MOVIE)
            self.assertEqual(list(movie.parent.rglob('*.mp4')), [movie])
            self.assertIs(json.loads(movie.with_suffix('.json').read_bytes())['interrupted'], True)

    def test_wrong_movie_digest_prevents_save_and_result_publication(self):
        path = self.trial(screen=metadata(sha256='0' * 64), error='Screen recording verification failed')
        self.assertFalse(path.exists())

    def test_diagnostic_movie_kept_when_evidence_rejected(self):
        for bad in (None, '0' * 64):
            self.assertEqual(self.trial(result_digest=bad, error='Downloaded evidence').read_bytes(), MOVIE)
        path = self.trial(screen=metadata(steps=[]), error='Missing independent browser observations')
        self.assertEqual(path.read_bytes(), MOVIE)


if __name__ == '__main__':
    unittest.main()
