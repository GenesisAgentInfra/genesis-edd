"""Optional browser integration on an offline disposable VM. No human account."""
import os
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(os.getenv('EDD_REPLAY_OFFLINE_VM') == '1', 'requires a network-disabled VM')
class BrowserSessionTest(unittest.TestCase):
    def test_context_isolation_and_revocation(self):
        from playwright.sync_api import sync_playwright
        from browser_session import BrowserSessions, LoginRequired
        from browser_vault import BrowserVault

        origin = 'https://account.example.test'

        def prepare(context, site):
            context.set_offline(True)
            def serve(route):
                if route.request.url != site + '/' or route.request.method != 'GET':
                    route.abort()
                    return
                route.fulfill(content_type='text/html', body='<title>Isolated browser fixture</title>')
            context.route('**/*', serve)
            return True

        def verify(page, owner, site):
            return site == origin and page.evaluate('localStorage.getItem("fixture")') == owner

        with sync_playwright() as driver, tempfile.TemporaryDirectory() as root:
            browser = driver.chromium.launch(executable_path=os.getenv('EDD_CHROMIUM') or None)
            try:
                key = os.urandom(32)
                def service():
                    return BrowserSessions(BrowserVault(Path(root), key), browser, allowed_origins=[origin],
                                           prepare=prepare, verify=verify)
                sessions = service()
                with sessions.connect('a', origin, opt_in=True) as login:
                    login.page.evaluate('localStorage.setItem("fixture", "a")')
                    profile = login.save()
                self.assertEqual(browser.contexts, [])
                sessions = service()
                with self.assertRaises(LoginRequired), sessions.open('b', profile, origin):
                    self.fail('different owner acquired the session')
                with sessions.open('a', profile, origin) as first:
                    first.evaluate('localStorage.setItem("run", "first")')
                    with sessions.open('a', profile, origin) as second:
                        self.assertIsNone(second.evaluate('localStorage.getItem("run")'))
                        self.assertEqual(len(browser.contexts), 2)
                        self.assertTrue(sessions.revoke('a', profile))
                        self.assertTrue(first.is_closed() and second.is_closed())
                with self.assertRaises(LoginRequired), sessions.open('a', profile, origin):
                    self.fail('revoked profile reopened')
                self.assertEqual(browser.contexts, [])
            finally:
                browser.close()
