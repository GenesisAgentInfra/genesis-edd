"""Offline broker tests. Use real session, vault and screen code with fake pages."""
import secrets
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from threading import Event, get_ident
from unittest.mock import Mock, patch

from browser_provider import BrowserHost, BrowserProvider
from browser_session import BrowserSessions, LoginRequired
from browser_vault import BrowserVault, VaultError
from test_browser_session import Browser, EMPTY, ORIGIN, OTHER, Page, sample

OWNER = b'authorized-owner'
OBSERVE = {'action': 'observe'}


class Display(Browser):
    def __init__(self, sign_in):
        super().__init__()
        self.sign_in = sign_in

    def new_context(self, **options):
        ctx = super().new_context(**options)
        ctx.done = Event()
        ctx.close = Mock(wraps=lambda close=ctx.close: (close(), ctx.done.set()))
        page = Page(ctx)
        ctx.new_page = lambda: page
        ctx.pages = [page]
        page.is_closed = lambda: ctx.closed
        page.wait_for_timeout = Mock()
        if self.sign_in:
            if ctx.state != EMPTY:
                raise AssertionError('Sign-in must start empty')
            page.bring_to_front = Mock(side_effect=lambda: setattr(ctx, 'state', sample()))
        else:
            page.mouse = Mock()
            page.viewport_size = dict(width=120, height=80)
            page.screenshot = Mock(return_value=b'approved frame')
        return ctx


class ProviderTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = 1000
        self.clock = patch('browser_provider.monotonic', lambda: self.now)
        self.clock.start()
        self.addCleanup(self.clock.stop)
        self.directory, self.key = Path(tmp.name), secrets.token_bytes(32)
        self.vault = self.reopen()
        self.sign_in, self.runs = Display(True), Display(False)
        self.threads, self.checks, self.receipts = [], [], []
        self.allowed = self.confirmed = True
        self.provider = BrowserProvider(self.factory, login_seconds=10, job_seconds=30, profile_seconds=60)
        self.addCleanup(self.provider.close)

    def reopen(self):
        return BrowserVault(self.directory, self.key, clock=lambda: self.now)

    @contextmanager
    def factory(self):
        self.threads.append(get_ident())

        def verify(page, owner, site):
            self.threads.append(get_ident())
            self.checks.append((owner, site))
            return self.confirmed and page.context.state == sample()

        def prepare(context, site):
            self.threads.append(get_ident())
            context.prepared = site
            return True

        def record(job, receipt):
            self.threads.append(get_ident())
            self.receipts.append((job, receipt))
            return True

        def service(browser):
            return BrowserSessions(self.vault, browser, allowed_origins=[ORIGIN, OTHER],
                                   prepare=prepare, verify=verify)

        try:
            yield BrowserHost(service(self.sign_in), service(self.runs), lambda page: self.allowed, record)
        finally:
            self.threads.append(get_ident())

    def connect(self):
        return self.provider.connect(OWNER, ORIGIN, opt_in=True)

    def save(self):
        return self.provider.save(OWNER, self.connect(), consent=True)

    def bind(self):
        return self.provider.bind(OWNER, 'run-1', ORIGIN)

    def test_consent_exclusive_login_and_abort(self):
        p = self.provider
        for consent in [1, 'true', None, False]:
            with self.assertRaises(VaultError):
                p.connect(OWNER, ORIGIN, opt_in=consent)
        for site in ['https://other.test', ORIGIN + '/path', 'http://app.example.test']:
            with self.assertRaises(VaultError):
                p.connect(OWNER, site, opt_in=True)
        self.assertEqual(self.sign_in.created, [])
        pending = self.connect()
        for owner in [OWNER, 'another']:
            with self.assertRaises(VaultError):
                p.connect(owner, OTHER, opt_in=True)
        with self.assertRaises(LoginRequired):
            p.save('another', pending, consent=True)
        with self.assertRaises(LoginRequired):
            p.abort('another', pending)
        with self.assertRaises(LoginRequired):
            p.abort(OWNER, 'wrong')
        self.assertTrue(p.abort(OWNER, pending))
        self.assertTrue(self.sign_in.created[0].closed)
        with self.assertRaises(LoginRequired):
            p.save(OWNER, pending, consent=True)
        with self.assertRaises(VaultError):
            p.save(OWNER, self.connect(), consent=1)
        self.assertTrue(self.sign_in.created[1].closed)
        self.assertIsNone(p.status(OWNER, ORIGIN))
        self.assertFalse(self.checks)

    def test_scoped_worker_actions_and_stale_binding(self):
        p = self.provider
        self.assertEqual(self.save(), dict(origin=ORIGIN, expires_at=1060))
        self.assertTrue(self.sign_in.created[0].closed)
        for owner, site in [('another', ORIGIN), (OWNER, OTHER)]:
            self.assertIsNone(p.status(owner, site))
            with self.assertRaises(LoginRequired):
                p.bind(owner, 'run-1', site)
            self.assertFalse(p.revoke(owner, site))
        self.assertEqual(self.runs.created, [])
        first = self.bind()
        with self.assertRaises(VaultError):
            self.bind()
        self.assertEqual(first.action(OBSERVE), b'approved frame')
        first.action(dict(action='click', x=10, y=22))
        first.action(dict(action='scroll', dy=10))
        page = self.runs.created[0].pages[0]
        page.mouse.click.assert_called_once_with(10, 22)
        page.mouse.wheel.assert_called_once_with(0, 10)
        self.assertEqual([r['action'] for _, r in self.receipts], ['observe', 'click', 'scroll'])
        for job, receipt in self.receipts:
            self.assertEqual(job, 'run-1')
            self.assertEqual(set(receipt), {'step', 'action', 'frame_sha256'})
        first.close()
        self.assertTrue(page.is_closed())
        second = self.bind()
        self.assertFalse(first.active())
        self.assertTrue(second.active())
        first.close()
        with self.assertRaises(LoginRequired):
            first.action(OBSERVE)
        self.assertEqual(second.action(OBSERVE), b'approved frame')
        self.assertEqual(self.checks, [(OWNER, ORIGIN)] * 3)
        self.assertTrue(p.revoke(OWNER, ORIGIN))
        self.assertTrue(self.runs.created[-1].closed)
        self.assertFalse(second.active())
        with self.assertRaises(LoginRequired):
            second.action(OBSERVE)
        second.close()
        p.close()
        self.assertNotIn(get_ident(), self.threads)
        self.assertEqual(len(set(self.threads)), 1)

    def test_failed_account_verification_and_unapproved_frames(self):
        self.confirmed = False
        with self.assertRaises(LoginRequired):
            self.save()
        self.assertTrue(self.sign_in.created[-1].closed)
        self.confirmed = True
        self.save()
        self.confirmed = False
        with self.assertRaises(LoginRequired):
            self.bind()
        self.assertIsNone(self.provider.status(OWNER, ORIGIN))
        self.confirmed = True
        self.save()
        self.allowed = False
        with self.assertRaises(LoginRequired):
            self.bind().action(OBSERVE)
        self.assertTrue(self.runs.created[-1].closed)
        self.runs.created[-1].pages[0].screenshot.assert_not_called()
        self.assertFalse(self.receipts)

    def test_invalid_command_terminates_job_without_leaking_input(self):
        self.save()
        for command in [dict(action='observe', cdp='private'), dict(action='goto', url='private')]:
            binding = self.bind()
            with self.assertRaisesRegex(VaultError, '^Browser operation unavailable$'):
                binding.action(command)
            with self.assertRaises(LoginRequired):
                binding.action(OBSERVE)
            self.assertTrue(self.runs.created[-1].closed)
        self.assertFalse(self.receipts)

    def test_login_job_and_profile_expire_without_incoming_traffic(self):
        pending = self.connect()
        self.now += 10
        self.assertTrue(self.sign_in.created[-1].done.wait(2))
        with self.assertRaises(LoginRequired):
            self.provider.save(OWNER, pending, consent=True)
        self.save()
        self.bind()
        self.now += 30
        self.assertTrue(self.runs.created[-1].done.wait(2))
        self.now += 1
        binding = self.bind()
        self.now += 29
        self.assertTrue(self.runs.created[-1].done.wait(2))
        self.assertIsNone(self.provider.status(OWNER, ORIGIN))
        with self.assertRaises(LoginRequired):
            binding.action(OBSERVE)

    def test_replacement_and_shutdown_close_both_displays(self):
        self.save()
        stale = self.bind()
        self.save()
        self.assertTrue(self.runs.created[0].closed)
        with self.assertRaises(LoginRequired):
            stale.action(OBSERVE)
        self.bind()
        self.connect()
        self.provider.close()
        self.assertTrue(all(ctx.closed for ctx in self.sign_in.created + self.runs.created))
        with self.assertRaises(VaultError):
            self.bind()

    def test_restart_and_remote_revocation_before_cached_reply(self):
        expected = self.save()
        self.provider.close()
        self.vault = self.reopen()
        self.provider = BrowserProvider(self.factory)
        self.addCleanup(self.provider.close)
        self.assertEqual(self.provider.status(OWNER, ORIGIN), expected)
        active = self.bind()
        self.assertTrue(active.active())
        self.assertEqual(active.action(OBSERVE), b'approved frame')
        self.assertTrue(self.reopen().revoke_current(OWNER, ORIGIN))
        self.assertFalse(active.active())
        self.assertTrue(self.runs.created[0].closed)
        self.assertEqual(self.runs.created[0].pages[0].screenshot.call_count, 1)
        with self.assertRaises(LoginRequired):
            self.bind()

    def test_failed_owner_teardown_never_activates_profile(self):
        pending = self.connect()
        ctx = self.sign_in.created[0]
        ctx.fail_close = True
        with self.assertRaises(VaultError):
            self.provider.save(OWNER, pending, consent=True)
        ctx.fail_close = False
        self.assertIsNone(self.reopen().current(OWNER, ORIGIN))
        with self.assertRaises(LoginRequired):
            self.bind()
        self.assertTrue(ctx.closed)

    def test_reject_shared_browser_and_hide_startup_failure(self):
        with self.factory() as host:
            with self.assertRaises(VaultError):
                BrowserHost(host.runs, host.runs, host.permit, host.record)
        with self.assertRaisesRegex(VaultError, '^Browser host unavailable$'):
            BrowserProvider(Mock(side_effect=RuntimeError('private details')))


if __name__ == '__main__':
    unittest.main()
