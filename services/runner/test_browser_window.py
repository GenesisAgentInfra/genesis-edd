"""Screen control tests, including an opt-in offline Chromium trial."""
import os
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock

from browser_session import BrowserSessions, LoginRequired
from browser_vault import BrowserVault
from browser_window import ScreenError, open_window

ORIGIN = 'https://screen.example.test'


class WindowTests(unittest.TestCase):
    def setUp(self):
        self.service, self.page = Mock(), Mock()
        self.page.url = ORIGIN + '/'
        self.page.context.pages = [self.page]
        self.page.is_closed.return_value = False
        self.page.viewport_size = {'width': 64, 'height': 80}
        self.page.screenshot.return_value = b'frame'
        self.receipts = []

        @contextmanager
        def pages(*args):
            yield self.page

        self.service.open = pages

    def window(self, **options):
        settings = {'permit': lambda page: True, 'record': lambda item: self.receipts.append(item) is None}
        return open_window(self.service, 'owner', 'profile', ORIGIN, **(settings | options))

    def test_actions_and_cancellation(self):
        with self.window(limit=2) as screen:
            for op in [{'action': 'goto', 'url': ORIGIN}, {'action': 'click', 'x': True, 'y': 5},
                       {'action': 'scroll', 'dy': -1201}, {'action': 'observe', 'profile': 'id'}]:
                with self.assertRaises(ScreenError):
                    screen(op)
            self.assertEqual(screen({'action': 'observe'}), b'frame')
            screen({'action': 'scroll', 'dy': -90})
            self.page.mouse.wheel.assert_called_once_with(0, -90)
            with self.assertRaises(ScreenError):
                screen({'action': 'observe'})
        with self.assertRaises(ScreenError):
            screen({'action': 'observe'})
        self.assertEqual([v['step'] for v in self.receipts], [1, 2])
        self.assertEqual(set(self.receipts[0]), {'step', 'action', 'frame_sha256'})

    def test_navigation_discards_old_frame_without_duplicate_click(self):
        def capture(**kwargs):
            if self.page.url == ORIGIN + '/':
                self.page.url = ORIGIN + '/item'
                return b'old page'
            return b'new page'
        self.page.screenshot.side_effect = capture
        with self.window() as screen:
            self.assertEqual(screen({'action': 'click', 'x': 1, 'y': 1}), b'new page')
        self.page.mouse.click.assert_called_once_with(1, 1)
        self.assertEqual(len(self.receipts), 1)

    def test_out_of_bounds_or_receipt_failure_stops_dispatch(self):
        with self.window() as screen, self.assertRaises(ScreenError):
            screen({'action': 'click', 'x': 64, 'y': 0})
        self.page.mouse.click.assert_not_called()
        with self.window(record=lambda _: False) as screen, self.assertRaises(ScreenError):
            screen({'action': 'observe'})

    def test_revocation_navigation_and_unapproved_login_pages(self):
        with self.window(permit=lambda _: None) as screen, self.assertRaises(LoginRequired):
            screen({'action': 'observe'})
        self.page.mouse.click.side_effect = lambda *args: setattr(self.page, 'url', 'https://other.example.test/')
        with self.window() as screen, self.assertRaises(LoginRequired):
            screen({'action': 'click', 'x': 20, 'y': 10})
        self.page.screenshot.assert_not_called()
        self.page.url = ORIGIN + '/'
        self.service.status.side_effect = [True, True, None]
        with self.window() as screen, self.assertRaises(LoginRequired):
            screen({'action': 'observe'})
        self.assertEqual(self.receipts, [])


@unittest.skipUnless(os.getenv('EDD_REPLAY_OFFLINE_VM') == '1', 'requires a network-disabled VM')
class BrowserTests(unittest.TestCase):
    def test_click_in_isolated_authorized_context(self):
        from playwright.sync_api import sync_playwright

        def prepare(context, origin):
            context.set_offline(True)

            def serve(route):
                pages = {origin + '/': '<a style="display:block;height:100px" href="/item">Details</a>',
                         origin + '/item': '<h1>Item details</h1>'}
                if route.request.url in pages and route.request.method == 'GET':
                    route.fulfill(content_type='text/html', body=pages[route.request.url])
                else:
                    route.abort()
            context.route('**/*', serve)
            return True

        def allowed(page):
            return page.url in (ORIGIN + '/', ORIGIN + '/item')

        def verified(page, owner, site):
            return site == ORIGIN and page.evaluate('localStorage.getItem("person")') == owner

        with sync_playwright() as driver, tempfile.TemporaryDirectory() as root:
            browser = driver.chromium.launch(executable_path=os.getenv('EDD_CHROMIUM') or None)
            try:
                sessions = BrowserSessions(BrowserVault(Path(root), os.urandom(32)), browser,
                                           allowed_origins=[ORIGIN], prepare=prepare, verify=verified)
                with sessions.connect('alice', ORIGIN, opt_in=True) as login:
                    login.page.evaluate('localStorage.setItem("person", "alice")')
                    profile = login.save()
                log = []
                with open_window(sessions, 'alice', profile, ORIGIN,
                                 permit=allowed, record=lambda row: log.append(row) is None) as screen:
                    before = screen({'action': 'observe'})
                    after = screen({'action': 'click', 'x': 22, 'y': 14})
                    self.assertEqual(browser.contexts[0].pages[0].url, ORIGIN + '/item')
                    self.assertTrue(before.startswith(b'\x89PNG'))
                    self.assertNotEqual(before, after)
                    self.assertNotEqual(log[0]['frame_sha256'], log[1]['frame_sha256'])
                    sessions.revoke('alice', profile)
                    with self.assertRaises(LoginRequired):
                        screen({'action': 'observe'})
                self.assertEqual(browser.contexts, [])
            finally:
                browser.close()
