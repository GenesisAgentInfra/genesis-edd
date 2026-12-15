"""Offline operator factory tests. Mock only X11, Chromium and the recorder process."""
import hashlib
import json
import os
import secrets
import stat
import subprocess
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import browser_desktop
from test_browser_provider import Display
from test_browser_session import ORIGIN, sample

MOVIE = b'\x00\x00\x00\x18ftypfixture'
RECORDER = Path(__file__).resolve().with_name('desktop_recorder.py')
if not RECORDER.exists():
    RECORDER = Path(__file__).resolve().parents[2]/'src'/'harbor'/'desktop_recorder.py'


class DesktopTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        state = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.dict(os.environ, RUNNER_SIGNING_KEY='private', XAUTHORITY='private',
                                       HTTP_PROXY='private', DISPLAY=':1'))
        lstat = Path.lstat
        self.sockets = {'X93': 93, 'X94': 94}

        def inspect(path):
            if path.parent == Path('/tmp/.X11-unix'):
                if path.name not in self.sockets:
                    raise FileNotFoundError()
                return SimpleNamespace(st_mode=stat.S_IFSOCK, st_dev=1, st_ino=self.sockets[path.name])
            return lstat(path)

        stack.enter_context(patch.object(Path, 'lstat', new=inspect))
        self.owner = secrets.token_bytes(32)
        self.login, self.worker = Display(True), Display(False)
        self.login.close, self.worker.close = Mock(), Mock()
        playwright = stack.enter_context(patch.object(browser_desktop, '_playwright'))
        self.launch = playwright.return_value.__enter__.return_value.chromium.launch
        self.launch.side_effect = [self.login, self.worker]
        self.run = stack.enter_context(patch.object(subprocess, 'run', side_effect=self.recorder))
        self.captures, self.events = [], []
        self.fail = None
        self.measured = dict(bytes=len(MOVIE), sha256=hashlib.sha256(MOVIE).hexdigest(), width=120,
                             height=80, frames=30, capture_seconds=2, duration_seconds=2, black_display=False)

        def prepare(ctx, site):
            ctx.prepared = site
            self.events.append('sign-in' if ctx in self.login.created else 'worker')
            if ctx in self.worker.created:
                ctx.pages[0].screenshot.return_value = b'\x89PNG\r\n\x1a\nfixture'
            return True

        self.options = dict(owner=self.owner, state_dir=state, key=secrets.token_bytes(32), origins=[ORIGIN],
                            owner_display=':93', worker_display=':94', executable_path='/usr/bin/chromium',
                            prepare_login=Mock(side_effect=prepare), prepare_run=Mock(side_effect=prepare),
                            verify=lambda page, owner, site: owner == self.owner and page.context.state == sample(),
                            permit=lambda page: page.context in self.worker.created, record=Mock(return_value=True),
                            recorder=SimpleNamespace(__file__=RECORDER))

    def recorder(self, argv, **opts):
        _, isolated, no_cache, script, action, root = argv
        root = Path(root)
        self.assertEqual((isolated, no_cache, script), ('-I', '-B', str(RECORDER)))
        self.assertEqual(opts['cwd'], root.parent)
        self.assertEqual(root.parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(opts['env']['DISPLAY'], ':94')
        self.assertEqual(opts['env']['HOME'], str(root.parent))
        self.assertEqual(set(opts['env']), {'DISPLAY', 'PATH', 'HOME', 'TMPDIR', 'LANG'})
        self.events.append(action)
        if action == 'prepare':
            self.captures.append(root.parent)
            root.mkdir(mode=0o700)
        if action == 'start':
            (root/'capture.json').write_text('{}')
        if action == 'stop':
            (root/'desktop.mp4').write_bytes(MOVIE)
        if action == self.fail:
            raise subprocess.CalledProcessError(1, 'private command')
        return SimpleNamespace(stdout=json.dumps(self.measured).encode())

    def save(self, access):
        pending = access.control(self.owner, 'connect', dict(origin=ORIGIN, consent=True))
        access.control(self.owner, 'save', dict(origin=ORIGIN, consent=True, request=pending['request']))
        self.assertTrue(self.login.created[0].closed)
        self.run.assert_not_called()

    def test_separate_headed_environments_and_worker_only_capture(self):
        with browser_desktop.private_access(**self.options) as access:
            self.assertEqual(self.launch.call_count, 2)
            homes = set()
            for call, display in zip(self.launch.call_args_list, (':93', ':94')):
                self.assertIs(call.kwargs['headless'], False)
                self.assertEqual(call.kwargs['executable_path'], self.options['executable_path'])
                env = call.kwargs['env']
                self.assertEqual(set(env), {'DISPLAY', 'HOME', 'TMPDIR', 'PATH', 'LANG'})
                self.assertEqual(env['DISPLAY'], display)
                homes.add(Path(env['HOME']))
            self.assertEqual(len(homes), 2)
            self.assertEqual(os.environ['DISPLAY'], ':1')
            self.assertFalse(self.events)
            self.save(access)
            trial = access.bind(self.owner, 'first', ORIGIN)
            with self.assertRaises(ValueError):
                access.bind(self.owner, 'concurrent', ORIGIN)
            trial.dispatch(dict(op='screen', action={'action': 'observe'}))
            movie, receipt = trial.finish()
            self.assertEqual(movie, MOVIE)
            self.assertEqual(receipt.pop('steps'), [self.options['record'].call_args.args[1]])
            self.assertEqual(receipt, self.measured)
            self.assertEqual(self.events, ['sign-in', 'prepare', 'start', 'worker', 'stop'])
            self.assertTrue(self.worker.created[0].closed)
            self.assertFalse(self.captures[0].exists())
            self.options['prepare_login'].assert_called_once()
            self.options['prepare_run'].assert_called_once()
            access.bind(self.owner, 'second', ORIGIN)
        self.assertTrue(self.worker.created[-1].closed)
        self.assertEqual(self.events.count('stop'), 2)
        self.assertEqual(len(set(self.captures)), 2)
        self.assertFalse(any(path.exists() for path in [*homes, *self.captures]))
        self.login.close.assert_called_once()
        self.worker.close.assert_called_once()

    def test_unsafe_or_missing_displays_and_missing_policy_rejected(self):
        for change in [dict(owner_display=':94.0'), dict(worker_display='localhost:94'),
                       dict(worker_display=':094'), dict(worker_display=':95'), dict(verify=None),
                       dict(permit=None), dict(record=None), dict(prepare_run=None), dict(prepare_login=None)]:
            with self.assertRaises(ValueError), browser_desktop.private_access(**{**self.options, **change}):
                self.fail()
        self.sockets['X94'] = 93
        with self.assertRaises(ValueError), browser_desktop.private_access(**self.options):
            self.fail()
        self.launch.assert_not_called()
        self.run.assert_not_called()

    def test_display_replaced_before_capture(self):
        with browser_desktop.private_access(**self.options) as access:
            self.save(access)
            self.sockets['X94'] = 93
            with self.assertRaises(ValueError):
                access.bind(self.owner, 'first', ORIGIN)
            self.run.assert_not_called()
            self.assertFalse(self.worker.created)

    def test_partial_browser_startup_closes_owner(self):
        self.launch.side_effect = [self.login, RuntimeError('private details')]
        with self.assertRaisesRegex(ValueError, '^Browser host unavailable$'), \
                browser_desktop.private_access(**self.options):
            self.fail()
        self.login.close.assert_called_once()
        self.run.assert_not_called()

    def test_failed_verification_still_finalizes_capture(self):
        self.options['verify'] = lambda page, owner, origin: page.context in self.login.created
        with browser_desktop.private_access(**self.options) as access:
            self.save(access)
            with self.assertRaises(ValueError):
                access.bind(self.owner, 'first', ORIGIN)
        self.assertEqual(self.events, ['sign-in', 'prepare', 'start', 'worker', 'stop'])
        self.assertFalse(self.captures[0].exists())
        self.assertTrue(self.worker.created[0].closed)

    def test_partial_recorder_start_and_stop_failure_remove_temporary_files(self):
        with browser_desktop.private_access(**self.options) as access:
            self.save(access)
            self.fail = 'start'
            with self.assertRaisesRegex(ValueError, '^Private display recording failed$'):
                access.bind(self.owner, 'first', ORIGIN)
            self.assertEqual(self.events[-1], 'stop')
            self.assertFalse(self.worker.created)
            self.fail = 'stop'
            trial = access.bind(self.owner, 'second', ORIGIN)
            with self.assertRaisesRegex(ValueError, '^Private display recording failed$'):
                trial.finish()
            self.assertTrue(self.worker.created[0].closed)
            self.assertFalse(any(path.exists() for path in self.captures))


if __name__ == '__main__':
    unittest.main()
