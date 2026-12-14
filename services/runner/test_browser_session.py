"""Offline policy tests with fake browser contexts and synthetic test state."""
import copy
import json
import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from browser_session import BrowserSessions, LoginRequired
from browser_vault import BrowserVault, VaultError

ORIGIN = 'https://app.example.test'
OTHER = 'https://app.example.test:8443'
OWNER = 'test-owner'
EMPTY = dict(cookies=[], origins=[])


def sample():
    return dict(cookies=[dict(name='example', value='synthetic', domain='app.example.test',
                              path='/', secure=True, httpOnly=True, sameSite='Lax', expires=-1)],
                origins=[dict(origin=ORIGIN, localStorage=[dict(name='color', value='blue')])])


class Page:
    def __init__(self, context):
        self.context = context

    def goto(self, origin, *, wait_until):
        if self.context.prepared != origin:
            raise RuntimeError('Policy missing')
        self.url = origin + '/home'


class Context:
    def __init__(self, state):
        self.state = state if state is not None else copy.deepcopy(EMPTY)
        self.closed = self.fail_close = False
        self.prepared = None

    def new_page(self):
        return Page(self)

    def storage_state(self):
        return copy.deepcopy(self.state)

    def close(self):
        if self.fail_close:
            raise RuntimeError('sensitive diagnostics')
        if self.closed:
            raise RuntimeError('Closed twice')
        self.closed = True


class Browser:
    def __init__(self):
        self.created = []

    def new_context(self, *, service_workers, accept_downloads, storage_state):
        if service_workers != 'block' or accept_downloads is not False:
            raise RuntimeError('Unsafe defaults')
        context = Context(storage_state)
        self.created.append(context)
        return context


class SessionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = 1000
        self.directory, self.key = Path(tmp.name), secrets.token_bytes(32)
        self.vault = BrowserVault(self.directory, self.key, clock=lambda: self.now)
        self.browser = Browser()
        self.checks = []
        self.confirmed = True

        def verify(page, owner, origin):
            self.checks.append((owner, origin))
            return self.confirmed

        def prepare(context, origin):
            context.prepared = origin
            return True

        self.sessions = BrowserSessions(self.vault, self.browser, allowed_origins=[ORIGIN, OTHER],
                                        prepare=prepare, verify=verify)
        self.addCleanup(self.sessions.close)

    def save(self, ttl=60):
        with self.sessions.connect(OWNER, ORIGIN, opt_in=True, ttl_seconds=ttl) as login:
            self.assertEqual(login.page.context.state, EMPTY)
            login.page.context.state = sample()
            return login.save()

    def test_save_requires_opt_in_and_fresh_explicit_sign_in(self):
        for value in (False, 1, None, 'yes'):
            with self.assertRaises(VaultError), self.sessions.connect(OWNER, ORIGIN, opt_in=value):
                self.fail()
        with self.assertRaises(VaultError), self.sessions.connect(OWNER, 'https://other.test', opt_in=True):
            self.fail()
        self.assertFalse(self.browser.created)
        with self.sessions.connect(OWNER, ORIGIN, opt_in=True) as login:
            login.page.context.state = sample()
        self.assertTrue(login.page.context.closed)
        self.assertFalse(self.checks)
        with self.assertRaises(VaultError):
            login.save()
        with self.sessions.connect(OWNER, ORIGIN, opt_in=True) as login:
            with self.assertRaises(LoginRequired):
                login.save()
            login.page.context.state = sample()
            login.save()
            with self.assertRaises(VaultError):
                login.save()

    def test_each_use_rechecks_account_and_discards_changes(self):
        profile = self.save()
        with self.sessions.open(OWNER, profile, ORIGIN) as first:
            first.context.state['origins'][0]['localStorage'][0]['value'] = 'red'
            with self.sessions.open(OWNER, profile, ORIGIN) as second:
                self.assertIsNot(first.context, second.context)
                self.assertEqual(second.context.state, sample())
            self.assertTrue(second.context.closed)
            self.assertFalse(first.context.closed)
        self.assertTrue(all(context.closed for context in self.browser.created))
        self.assertEqual(self.checks, [(OWNER, ORIGIN)] * 3)
        self.assertEqual(self.sessions.status(OWNER, profile), dict(origin=ORIGIN, expires_at=1060,
                                                                    active_leases=0))

    def test_cross_site_plain_and_unsupported_state_blocked(self):
        with self.sessions.connect(OWNER, ORIGIN, opt_in=True) as login:
            context = login.page.context
            for change in (dict(domain='.example.test'), dict(domain='.app.example.test'),
                           dict(domain='other.test'), dict(secure=False), dict(httpOnly=False),
                           dict(sameSite='None'), dict(partitionKey='https://other.test')):
                context.state = sample()
                context.state['cookies'][0].update(change)
                with self.assertRaises(VaultError):
                    login.save()
            for site in ('http://app.example.test', OTHER, 'https://other.test'):
                context.state = sample()
                context.state['origins'][0]['origin'] = site
                with self.assertRaises(VaultError):
                    login.save()
            context.state = sample()
            context.state['origins'][0]['indexedDB'] = []
            with self.assertRaises(VaultError):
                login.save()
            context.state = sample()
            login.page.url = 'https://sso.example.test/'
            with self.assertRaises(LoginRequired):
                login.save()
        self.assertTrue(context.closed)

    def test_recheck_rejects_even_with_saved_state(self):
        profile = self.save()
        self.confirmed = 1
        with self.assertRaises(LoginRequired), self.sessions.open(OWNER, profile, ORIGIN):
            self.fail()
        self.assertIsNone(self.sessions.status(OWNER, profile))
        self.assertTrue(self.browser.created[-1].closed)
        with self.sessions.connect(OWNER, ORIGIN, opt_in=True) as login:
            login.page.context.state = sample()
            with self.assertRaises(LoginRequired):
                login.save()

    def test_state_and_origin_revalidated_after_account_check(self):
        profile = self.save()

        def unsupported_cookie(page, owner, origin):
            page.context.state['cookies'][0]['domain'] = '.example.test'
            return True

        def redirect(page, owner, origin):
            page.url = 'https://other.test/'
            return True

        for verify in (unsupported_cookie, redirect):
            self.sessions._verify = verify
            with self.assertRaises(VaultError), self.sessions.open(OWNER, profile, ORIGIN):
                self.fail()
            self.assertTrue(self.browser.created[-1].closed)

    def test_local_storage_only_and_cookie_only_sessions(self):
        for omitted in ('cookies', 'origins'):
            state = sample()
            state[omitted] = []
            with self.sessions.connect(OWNER, ORIGIN, opt_in=True) as login:
                login.page.context.state = state
                profile = login.save()
            with self.sessions.open(OWNER, profile, ORIGIN) as page:
                self.assertEqual(page.context.state, state)

    def test_scope_expiry_and_untrusted_state_rejected_before_startup(self):
        profile = self.save(ttl=1)
        for owner, site in (('another', ORIGIN), (OWNER, OTHER)):
            with self.assertRaises(LoginRequired), self.sessions.open(owner, profile, site):
                self.fail()
        self.now += 1
        with self.assertRaises(LoginRequired), self.sessions.open(OWNER, profile, ORIGIN):
            self.fail()
        invalid = sample()
        invalid['cookies'][0]['domain'] = 'other.test'
        for raw in (b'bad data', json.dumps(invalid).encode()):
            profile = self.vault.put(OWNER, ORIGIN, raw)
            with self.assertRaises(VaultError), self.sessions.open(OWNER, profile, ORIGIN):
                self.fail()
        self.assertEqual(len(self.browser.created), 1)

    def test_revoke_and_expiry_close_active_contexts(self):
        first, second = self.save(), self.save(ttl=5)
        with self.sessions.open(OWNER, first, ORIGIN) as a, self.sessions.open(OWNER, second, ORIGIN) as b:
            self.assertFalse(self.sessions.revoke('another', first))
            self.assertFalse(a.context.closed)
            self.assertTrue(self.sessions.revoke(OWNER, first))
            self.assertTrue(a.context.closed)
            self.assertFalse(b.context.closed)
            self.now += 5
            self.assertEqual(self.sessions.cleanup(), 1)
            self.assertTrue(b.context.closed)

    def test_remote_revocation_closes_active_page_on_local_cleanup(self):
        profile = self.save()
        other = BrowserSessions(BrowserVault(self.directory, self.key, clock=lambda: self.now),
                                Browser(), allowed_origins=[ORIGIN],
                                prepare=self.sessions._prepare, verify=self.sessions._verify)
        self.addCleanup(other.close)
        with self.sessions.open(OWNER, profile, ORIGIN) as page:
            self.assertTrue(other.revoke(OWNER, profile))
            with self.assertRaises(LoginRequired), self.sessions.open(OWNER, profile, ORIGIN):
                self.fail()
            self.assertFalse(page.context.closed)
            self.assertEqual(self.sessions.cleanup(), 0)
            self.assertTrue(page.context.closed)

    def test_vault_failure_still_closes_affected_pages(self):
        first, second = self.save(), self.save()
        with self.sessions.open(OWNER, first, ORIGIN) as a, self.sessions.open(OWNER, second, ORIGIN) as b:
            with patch.object(self.vault, 'revoke', side_effect=VaultError('unavailable')), \
                    self.assertRaises(VaultError):
                self.sessions.revoke(OWNER, first)
            self.assertTrue(a.context.closed)
            self.assertFalse(b.context.closed)
            with patch.object(self.vault, 'cleanup', side_effect=VaultError('unavailable')), \
                    self.assertRaises(VaultError):
                self.sessions.cleanup()
            self.assertTrue(b.context.closed)

    def test_status_failure_closes_unverified_and_continues_cleanup(self):
        first, second, third = self.save(), self.save(ttl=1), self.save()
        status = self.vault.status

        def check(owner, profile):
            if profile == first:
                raise VaultError('unavailable')
            return status(owner, profile)

        with self.sessions.open(OWNER, first, ORIGIN) as a, self.sessions.open(OWNER, second, ORIGIN) as b, \
                self.sessions.open(OWNER, third, ORIGIN) as c:
            self.now += 1
            with patch.object(self.vault, 'status', side_effect=check), self.assertRaises(VaultError):
                self.sessions.cleanup()
            self.assertTrue(a.context.closed)
            self.assertTrue(b.context.closed)
            self.assertFalse(c.context.closed)

    def test_prepare_requires_explicit_true_before_page_creation(self):
        async def asynchronous(context, origin):
            return True

        for value in (None, 1, False, 'yes', asynchronous):
            with self.subTest(value=value), patch.object(Context, 'new_page') as new_page:
                self.sessions._prepare = asynchronous if value is asynchronous else lambda *_: value
                with self.assertRaises(VaultError), self.sessions.connect(OWNER, ORIGIN, opt_in=True):
                    self.fail()
                new_page.assert_not_called()
                self.assertTrue(self.browser.created[-1].closed)

    def test_policy_or_account_check_errors_redacted_and_contexts_closed(self):
        profile = self.save()

        def fail(*args):
            raise RuntimeError('sensitive diagnostics')

        self.sessions._verify = fail
        with self.assertRaisesRegex(VaultError, '^Browser account check unavailable$'), \
                self.sessions.open(OWNER, profile, ORIGIN):
            self.fail()
        self.assertTrue(self.browser.created[-1].closed)
        self.sessions._prepare = fail
        with self.assertRaisesRegex(VaultError, '^Browser navigation unavailable$'), \
                self.sessions.open(OWNER, profile, ORIGIN):
            self.fail()
        self.assertTrue(self.browser.created[-1].closed)

    def test_consumer_failure_closes_context_and_close_failures_can_retry(self):
        profile = self.save()
        with self.assertRaisesRegex(RuntimeError, 'aborted'), self.sessions.open(OWNER, profile, ORIGIN):
            raise RuntimeError('aborted')
        self.assertTrue(self.browser.created[-1].closed)
        with self.assertRaisesRegex(VaultError, '^Browser cleanup unverified$'), \
                self.sessions.open(OWNER, profile, ORIGIN) as page:
            page.context.fail_close = True
        self.assertFalse(page.context.closed)
        page.context.fail_close = False
        self.sessions.close()
        self.assertTrue(page.context.closed)


if __name__ == '__main__':
    unittest.main()
