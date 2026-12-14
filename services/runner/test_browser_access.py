"""Loopback runner with synthetic tickets, fake browser displays and a fake VM."""
import base64
import collections
import gzip
import hashlib
import hmac
import io
import json
import os
import secrets
import tarfile
import tempfile
import threading
import time
import unittest
from contextlib import ExitStack, closing, contextmanager
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import Mock, patch

import server
from browser_access import BrowserAccess
from browser_provider import BrowserHost, BrowserProvider
from browser_session import BrowserSessions
from browser_vault import BrowserVault
from test_browser_provider import Display
from test_browser_session import ORIGIN, sample

CONTROL = '/v1/browser/'
SCREEN = {'X-Genesis-Browser-Origin': ORIGIN, 'X-Genesis-Screen-Consent': 'yes'}
ARCHIVE = gzip.compress(b'fixture')
CLICK = dict(sequence=1, op='screen', action=dict(action='click', x=3, y=7))
FRAME = b'\x89PNG\r\n\x1a\nfixture'
MOVIE = b'\x00\x00\x00\x18ftypfixture'


def ticket(key):
    stamp = str(int(time.time()) + 300) + '.' + secrets.token_hex(16)
    return stamp + '.' + hmac.new(key.encode(), stamp.encode(), 'sha256').hexdigest()


class AccessTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        key = secrets.token_hex(32)
        self.ticket, self.other = ticket(key), ticket(key)
        self.owner = hashlib.sha256(self.ticket.encode()).digest()
        self.private = [self.ticket.encode(), self.owner.hex().encode(), b'private diagnostic', b'synthetic']
        stack.enter_context(patch.dict(os.environ, clear=True, RUNNER_SIGNING_KEY=key,
                                      RUNNER_ORIGIN='https://runner.invalid'))
        stack.enter_context(patch.multiple(server, JOBS={}, STARTS=collections.deque(), ib=self.fake_vm))
        self.logs = stack.enter_context(patch('server.print'))
        self.ready, self.release = threading.Event(), threading.Event()
        self.worker = None
        self.exit_code = 0
        self.login, self.runs = Display(True), Display(False)
        self.vault = BrowserVault(Path(stack.enter_context(tempfile.TemporaryDirectory())), secrets.token_bytes(32))
        self.capture = dict(sha256=hashlib.sha256(MOVIE).hexdigest(), bytes=len(MOVIE), frames=30,
                            width=640, height=480, capture_seconds=2, duration_seconds=2, black_display=False)
        self.stop = Mock(return_value=(MOVIE, self.capture))
        self.record = Mock(return_value=self.stop)
        provider = BrowserProvider(self.factory)
        stack.callback(provider.close)
        self.httpd = stack.enter_context(server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler))
        self.httpd.browser_access = BrowserAccess(provider, self.owner, [ORIGIN], self.record)
        thread = threading.Thread(target=self.httpd.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        stack.callback(thread.join, 2)
        stack.callback(self.httpd.shutdown)
        stack.callback(self.check_logs)
        stack.callback(self.finish)

    @contextmanager
    def factory(self):
        def prepare(ctx, origin):
            ctx.prepared = origin
            if hasattr(ctx.pages[0], 'screenshot'):
                ctx.pages[0].screenshot.return_value = FRAME
            return True

        def service(display):
            return BrowserSessions(self.vault, display, allowed_origins=[ORIGIN], prepare=prepare,
                                   verify=lambda page, owner, site: owner == self.owner and page.context.state == sample())

        yield BrowserHost(service(self.login), service(self.runs), lambda page: True, lambda job, receipt: True)

    def fake_vm(self, operation, *args, payload=None, timeout=None):
        if operation == 'create':
            return {'id': 'test-machine'}
        if operation == 'exec':
            self.worker = threading.current_thread()
            with tarfile.open(fileobj=io.BytesIO(payload)) as archive:
                self.control = json.load(archive.extractfile('control.json'))
            self.ready.set()
            if not self.release.wait(10):
                raise TimeoutError()
            return {'exitCode': self.exit_code}
        if operation == 'pull':
            Path(args[-2]).write_bytes(ARCHIVE)
            return {}
        if operation == 'ls':
            return []
        raise AssertionError(operation)

    def finish(self):
        self.release.set()
        if server.JOBS:
            self.assertTrue(self.ready.wait(3))
        if self.worker:
            self.worker.join(3)
            self.assertFalse(self.worker.is_alive())

    def check_logs(self):
        for secret in self.private:
            self.assertNotIn(secret, str(self.logs.call_args_list).encode())

    def request(self, path, body=None, expected=200, *, token=None, headers=None):
        auth = self.ticket if token is None else token
        fields = {'Authorization': 'Bearer ' + auth} if auth else {}
        if body is not None and not isinstance(body, bytes):
            body = json.dumps(body).encode()
            fields['Content-Type'] = 'application/json'
        with closing(HTTPConnection(*self.httpd.server_address, timeout=3)) as conn:
            conn.request('GET' if body is None else 'POST', path, body, {**fields, **(headers or {})})
            response = conn.getresponse()
            raw = response.read()
            self.assertEqual(response.status, expected, path)
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            for secret in self.private:
                self.assertNotIn(secret, raw)
            if response.getheader('Content-Type') == 'application/json':
                return json.loads(raw)
            self.assertEqual(response.getheader('Content-Type'), 'video/mp4')
            return raw

    def connect(self):
        reply = self.request(CONTROL + 'connect', dict(origin=ORIGIN, consent=True))
        self.assertEqual(set(reply), {'origin', 'request', 'status'})
        self.assertEqual(reply['status'], 'awaiting_owner')
        self.assertRegex(reply['request'], '^[a-f0-9]{32}$')
        self.private.append(self.httpd.browser_access._pending[2].encode())
        return reply['request']

    def save(self):
        body = dict(origin=ORIGIN, request=self.connect(), consent=True)
        saved = self.request(CONTROL + 'save', body)
        self.assertEqual(set(saved), {'status', 'origin', 'expires_at'})
        self.assertEqual(saved['status'], 'saved')
        self.private.append(self.vault.current(self.owner, ORIGIN).encode())
        self.assertEqual(self.request(CONTROL + 'status', dict(origin=ORIGIN)), saved)
        self.request(CONTROL + 'save', body, 400)
        self.assertTrue(self.login.created[-1].closed)
        self.record.assert_not_called()

    def submit(self, screen=True):
        route = CONTROL + 'jobs' if screen else '/v1/jobs'
        job_id = self.request(route, ARCHIVE, 202, headers=SCREEN)['job']
        self.assertTrue(self.ready.wait(3))
        self.job = server.JOBS[job_id]
        self.path = '/v1/jobs/' + job_id
        self.vm = self.job.vm
        expected = dict(url='https://runner.invalid' + self.path + '/twins', token=self.vm)
        if screen:
            expected['screen'] = True
        self.assertEqual(self.control, expected)
        self.private.append(self.vm.encode())

    def test_short_recording_blocks_completion(self):
        self.capture.update(duration_seconds=.5)
        self.save()
        self.submit()
        self.request(self.path + '/twins', CLICK, token=self.vm)
        self.request(self.path + '/twins', dict(sequence=2, op='seal_screen'), token=self.vm)
        self.finish()
        self.assertEqual(self.request(self.path)['stage'], 'failed')
        self.request(self.path + '/screen', expected=404)

    def test_disabled_runner_and_ticket_isolation(self):
        body = dict(origin=ORIGIN, consent=True)
        self.request(CONTROL + 'connect', body, 401, token='')
        self.request(CONTROL + 'connect', body, 404, token=self.other)
        self.request(CONTROL + 'jobs', ARCHIVE, 404, token=self.other, headers=SCREEN)
        del self.httpd.browser_access
        self.request(CONTROL + 'connect', body, 404)
        self.request(CONTROL + 'jobs', ARCHIVE, 404, headers=SCREEN)
        self.assertFalse(self.login.created or self.runs.created or server.JOBS)

    def test_explicit_consent_origin_and_abort(self):
        for body in [dict(origin=ORIGIN), dict(origin=ORIGIN, consent=1), dict(origin=ORIGIN, consent=True, cdp='x'),
                     dict(origin='https://other.test', consent=True), dict(origin=ORIGIN, owner='x', consent=True)]:
            self.request(CONTROL + 'connect', body, 400)
        self.request(CONTROL + 'connect', b'{}', 415)
        self.assertFalse(self.login.created)
        handle = dict(origin=ORIGIN, request=self.connect())
        self.request(CONTROL + 'save', handle, 400)
        self.request(CONTROL + 'save', dict(handle, consent=True, request='0' * 32), 400)
        self.request(CONTROL + 'save', dict(handle, consent=True), 404, token=self.other)
        self.assertEqual(self.request(CONTROL + 'abort', handle)['status'], 'aborted')
        self.request(CONTROL + 'save', dict(handle, consent=True), 400)
        self.assertTrue(self.login.created[-1].closed)
        self.assertEqual(self.request(CONTROL + 'status', dict(origin=ORIGIN))['status'], 'login_required')
        self.request(CONTROL + 'jobs', ARCHIVE, 400, headers=SCREEN)
        self.save()
        for headers in [{}, {'X-Genesis-Browser-Origin': ORIGIN}, {**SCREEN, 'X-Genesis-Screen-Consent': 'no'},
                        {**SCREEN, 'x-genesis-screen-consent': 'no'},
                        {**SCREEN, 'x-genesis-browser-origin': ORIGIN},
                        {**SCREEN, 'X-Genesis-Browser-Origin': 'https://other.test'}]:
            self.request(CONTROL + 'jobs', ARCHIVE, 400, headers=headers)
        self.assertFalse(self.runs.created or server.JOBS)
        self.record.assert_not_called()

    def test_ordinary_job_cannot_opt_in_via_headers_or_vm_operation(self):
        self.save()
        self.submit(screen=False)
        self.request(self.path + '/twins', CLICK, 400, token=self.vm)
        self.finish()
        self.assertFalse(self.runs.created)
        self.record.assert_not_called()
        self.request(self.path + '/screen', expected=404)

    def test_vm_retries_and_owner_only_movie(self):
        self.save()
        self.submit()
        path = self.path + '/twins'
        self.request(path, CLICK, 403)
        self.request(CONTROL + 'status', dict(origin=ORIGIN), 401, token=self.vm)
        self.request(self.path + '/screen', expected=404)
        expected = dict(png=base64.b64encode(FRAME).decode(), sha256=hashlib.sha256(FRAME).hexdigest())
        for _ in range(2):
            self.assertEqual(self.request(path, CLICK, token=self.vm), expected)
        self.request(path, dict(CLICK, action={'action': 'observe'}), 400, token=self.vm)
        self.request(path, dict(CLICK, sequence=3), 400, token=self.vm)
        self.request(path, dict(CLICK, sequence=2, action={'action': 'observe'}), token=self.vm)
        self.request(path, CLICK, 400, token=self.vm)
        self.assertEqual(self.request(path, dict(sequence=3, op='seal_screen'), token=self.vm), {'sealed': True})
        self.finish()
        self.runs.created[0].pages[0].mouse.click.assert_called_once_with(3, 7)
        self.assertTrue(self.runs.created[0].closed)
        self.assertIsNone(self.job.last_reply)
        self.assertIsNone(self.job.vm)
        self.record.assert_called_once_with(self.job.id)
        self.stop.assert_called_once_with()
        info = self.request(self.path)
        self.assertEqual(info['stage'], 'complete')
        self.assertIs(info['audit']['screen_sealed'], True)
        self.assertEqual(info['audit']['replayed_responses'], 1)
        self.assertEqual(len(info['audit']['screen']['steps']), 2)
        self.request(path, CLICK, 403, token=self.vm)
        self.request(self.path + '/screen', expected=404, token=self.other)
        self.request(self.path + '/screen', expected=401, token=self.vm)
        self.assertEqual(self.request(self.path + '/screen'), MOVIE)

    def test_unsealed_vm_success_keeps_only_a_diagnostic_movie_for_the_owner(self):
        self.save()
        self.submit()
        self.request(self.path + '/twins', CLICK, token=self.vm)
        self.finish()
        info = self.request(self.path)
        self.assertEqual(info['stage'], 'failed')
        self.assertIs(info['audit']['screen_sealed'], False)
        self.assertEqual(self.request(self.path + '/screen'), MOVIE)
        self.request(self.path + '/screen', expected=404, token=self.other)
        self.request(self.path + '/result', expected=404)
        self.stop.assert_called_once_with()

    def test_screen_seal_retries_cannot_reopen_the_browser_or_replay_frames(self):
        self.save()
        self.submit()
        path = self.path + '/twins'
        self.request(path, CLICK, token=self.vm)
        for _ in range(2):
            self.assertEqual(self.request(path, dict(sequence=2, op='seal_screen'), token=self.vm), {'sealed': True})
        self.request(path, CLICK, 400, token=self.vm)
        self.request(path, dict(CLICK, sequence=3), 400, token=self.vm)
        self.finish()
        self.runs.created[0].pages[0].mouse.click.assert_called_once_with(3, 7)
        self.stop.assert_called_once_with()

    def test_finishing_service_evidence_also_seals_the_screen(self):
        self.save()
        self.submit()
        path = self.path + '/twins'
        # An empty local evidence stream exercises Session.finish without a live service.
        self.job.twins.started = True
        self.request(path, CLICK, token=self.vm)
        evidence = self.request(path, dict(sequence=2, op='finish'), token=self.vm)
        self.assertEqual(evidence, dict(initial={}, final={}, events=[]))
        self.request(path, dict(CLICK, sequence=3), 400, token=self.vm)
        self.finish()
        self.assertIs(self.request(self.path)['audit']['screen_sealed'], True)
        self.runs.created[0].pages[0].mouse.click.assert_called_once_with(3, 7)
        self.stop.assert_called_once_with()

    def test_screen_only_seal_cannot_skip_an_open_service_ledger(self):
        self.save()
        self.submit()
        path = self.path + '/twins'
        self.job.twins.started = True
        self.request(path, CLICK, token=self.vm)
        self.request(path, dict(sequence=2, op='seal_screen'), 400, token=self.vm)
        self.finish()
        info = self.request(self.path)
        self.assertEqual(info['stage'], 'failed')
        self.assertIs(info['audit']['screen_sealed'], False)

    def test_revoke_denies_cached_reply_and_cancels_trial(self):
        self.save()
        self.submit()
        path = self.path + '/twins'
        self.request(path, CLICK, token=self.vm)
        self.request(CONTROL + 'revoke', dict(origin=ORIGIN, consent=True))
        self.request(path, CLICK, 400, token=self.vm)
        self.assertEqual(self.job.sequence, 1)
        self.assertTrue(self.runs.created[0].closed)
        self.finish()
        self.assertEqual(self.request(self.path)['stage'], 'failed')
        self.assertEqual(self.request(self.path + '/screen'), MOVIE)
        self.request(self.path + '/screen', expected=404, token=self.other)
        self.stop.assert_called_once_with()

    def test_incomplete_request_after_success_cannot_pass(self):
        self.save()
        self.submit()
        path = self.path + '/twins'
        self.request(path, CLICK, token=self.vm)
        self.request(path, dict(CLICK, sequence=2, profile='untrusted'), 400, token=self.vm)
        self.request(path, dict(CLICK, sequence=3), 400, token=self.vm)
        self.assertIsNone(self.job.last_reply)
        self.finish()
        self.assertEqual(self.request(self.path)['stage'], 'failed')
        self.runs.created[0].pages[0].mouse.click.assert_called_once_with(3, 7)
        self.assertTrue(self.runs.created[0].closed)

    def test_invalid_screen_command_releases_context_and_returns_no_frame(self):
        self.save()
        self.submit()
        bad = dict(CLICK, action=dict(action='observe', url='https://other.test'))
        self.request(self.path + '/twins', bad, 400, token=self.vm)
        self.runs.created[0].pages[0].screenshot.assert_not_called()
        self.assertTrue(self.runs.created[0].closed)
        self.finish()
        self.assertEqual(self.request(self.path)['stage'], 'failed')

    def test_vm_failure_still_tears_down_browser_and_recorder(self):
        self.save()
        self.exit_code = 1
        self.submit()
        self.finish()
        self.assertTrue(self.runs.created[0].closed)
        self.assertIsNone(self.job.browser)
        self.assertIsNone(self.job.vm)
        self.assertEqual(self.request(self.path)['stage'], 'failed')
        self.stop.assert_called_once_with()

    def test_successful_vm_without_screen_use_cannot_pass(self):
        self.save()
        self.submit()
        self.finish()
        self.assertEqual(self.request(self.path)['stage'], 'failed')
        self.assertTrue(self.runs.created[0].closed)
        self.stop.assert_called_once_with()

    def test_recorder_diagnostics_do_not_reach_logs_or_job_status(self):
        self.save()
        self.stop.side_effect = RuntimeError('private diagnostic')
        self.submit()
        self.request(self.path + '/twins', CLICK, token=self.vm)
        self.request(self.path + '/twins', dict(sequence=2, op='seal_screen'), token=self.vm)
        self.finish()
        self.assertEqual(self.request(self.path)['stage'], 'failed')
        self.assertTrue(self.runs.created[0].closed)
        self.request(self.path + '/screen', expected=404)


if __name__ == '__main__':
    unittest.main()
