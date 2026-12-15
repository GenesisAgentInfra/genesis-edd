"""Synthetic fixtures only. The opt-in Chromium test requires an offline VM."""
import asyncio
import os
import unittest
from concurrent.futures import CancelledError
from unittest.mock import Mock

from browser_replay import PublicReplay, ReplayError

SITE = 'https://docs.example.test'
HOME = SITE + '/'
RESULT = SITE + '/find?q=red+fox'
ROWS = [
    ('GET', HOME, 'text/html', '<a href="/search">Search</a>'),
    ('GET', SITE + '/search', 'text/html',
     '<form action="/find"><input name="q"><button>Find</button></form>'),
    ('GET', RESULT, 'text/html', """<output></output><script>
        fetch('/data?q=red+fox').then(r => r.json()).then(json => {
            document.querySelector('output').textContent = json.title
        })
    </script>"""),
    ('GET', SITE + '/data?q=red+fox', 'application/json', '{"title":"Foxes"}'),
]


def request(headers=None, **changes):
    route = Mock()
    route.request.configure_mock(method='GET', url=HOME, redirected_from=None,
                                 post_data_buffer=None)
    route.request.all_headers.return_value = headers or {}
    route.request.configure_mock(**changes)
    return route


class ReplayTests(unittest.TestCase):
    def setUp(self):
        self.site = PublicReplay(SITE, ROWS, opt_in=True)
        self.browser = Mock()
        self.context = self.browser.new_context.return_value

    def test_requires_explicit_authorization_and_exact_public_rows(self):
        for choice in (False, 1, 'yes', None):
            with self.assertRaises(ReplayError):
                PublicReplay(SITE, ROWS, opt_in=choice)
        for origin in ('http://docs.example.test', 'https://user:pass@docs.example.test',
                       'https://docs.example.test:443', SITE + '/path'):
            with self.assertRaises(ReplayError):
                PublicReplay(origin, [('GET', origin + '/', 'text/html', '')], opt_in=True)
        for suffix in ('.other.test/', '@other.test/', '/..', '/a/../b', '/#fragment',
                       '/?token=private', '/?q=fox&q=cat', '/?q=fox&key=private', '/?q=%26'):
            with self.assertRaises(ReplayError):
                PublicReplay(SITE, [('GET', SITE + suffix, 'text/html', '')], opt_in=True)
        for rows in ([], ROWS + ROWS, [('POST', HOME, 'text/html', '')],
                     [('GET', HOME, 'text/html', '', {'location': '/elsewhere'})],
                     [('GET', HOME, 'text/html', 302)], [('GET', HOME, 'text/plain', 'a' * 4194305)],
                     [('GET', HOME, 'text/html\r\nset-cookie: x=y', '')]):
            with self.assertRaises(ReplayError):
                PublicReplay(SITE, rows, opt_in=True)

    def test_immutable_responses_and_disposal(self):
        rows = [list(row) for row in ROWS]
        site = PublicReplay(SITE, rows, opt_in=True)
        rows[0][3] = 'changed'
        for _ in range(2):
            with site.trial(self.browser) as page:
                self.browser.new_context.assert_called_with(
                    offline=True, service_workers='block', accept_downloads=False, storage_state=None)
                self.assertIs(page, self.context.new_page.return_value)
                pattern, handler = self.context.route.call_args.args
                self.assertEqual(pattern, '**/*')
                for _, url, mime, body in ROWS:
                    route = request(url=url, headers={'accept': '*/*', 'sec-fetch-site': 'none'})
                    handler(route)
                    response = route.fulfill.call_args.kwargs
                    self.assertEqual((response['status'], response['body']), (200, body))
                    self.assertEqual(response['headers']['content-type'], mime + '; charset=utf-8')
                    route.continue_.assert_not_called()
        self.assertEqual(self.browser.new_context.call_count, 2)
        self.assertEqual(self.context.close.call_count, 2)

    def test_denials_abort_and_invalidate_even_if_page_ignores_errors(self):
        for route in (request(url='https://other.test/'), request(url=RESULT + '&page=1'),
                      request(method='POST'), request(redirected_from=object()),
                      request(post_data_buffer=b'data'), request({'Authorization': 'x'}),
                      request({'Proxy-Authorization': 'x'}), request({'cookie': 'x'}),
                      request({'x-api-key': 'x'}), request({'token': 'x'})):
            with self.assertRaisesRegex(ReplayError, '^Replay request blocked$'):
                with self.site.trial(self.browser):
                    self.context.route.call_args.args[1](route)
            route.abort.assert_called_once_with('blockedbyclient')
            route.fulfill.assert_not_called()
            route.continue_.assert_not_called()
            route.fallback.assert_not_called()
        socket = Mock()
        with self.assertRaises(ReplayError), self.site.trial(self.browser):
            self.context.route_web_socket.call_args.args[1](socket)
        socket.close.assert_called_once_with(code=1008)
        socket.connect_to_server.assert_not_called()

    def test_blocked_route_does_not_mask_cancellation(self):
        for signal in (asyncio.CancelledError, CancelledError, KeyboardInterrupt, GeneratorExit):
            with self.subTest(signal=signal):
                self.context.close.reset_mock()
                with self.assertRaises(signal), self.site.trial(self.browser):
                    self.context.route.call_args.args[1](request(method='POST'))
                    raise signal()
                self.context.close.assert_called_once()

    def test_close_failure_preserves_cancellation_and_redacts_diagnostics(self):
        self.context.close.side_effect = RuntimeError('sensitive diagnostics')
        with self.assertRaises(asyncio.CancelledError), self.site.trial(self.browser):
            raise asyncio.CancelledError()
        self.context.close.assert_called_once()
        with self.assertRaisesRegex(ReplayError, '^Replay cleanup unverified$'), self.site.trial(self.browser):
            pass

    def test_missing_socket_support_fails_before_page_creation(self):
        self.context.route_web_socket.side_effect = RuntimeError('unsupported')
        with self.assertRaises(RuntimeError), self.site.trial(self.browser):
            self.fail()
        self.context.new_page.assert_not_called()
        self.context.close.assert_called_once()


@unittest.skipUnless(os.environ.get('EDD_REPLAY_OFFLINE_VM') == '1',
                     'requires Chromium in a network-disabled VM')
class BrowserTests(unittest.TestCase):
    def test_interactive_dom_and_fresh_storage(self):
        from playwright.sync_api import sync_playwright
        site = PublicReplay(SITE, ROWS, opt_in=True)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv('EDD_CHROMIUM') or None)
            try:
                for _ in range(2):
                    with site.trial(browser) as page:
                        page.set_default_timeout(5000)
                        page.goto(HOME)
                        self.assertIsNone(page.evaluate("localStorage.getItem('prior')"))
                        page.evaluate("localStorage.setItem('prior', 'yes')")
                        page.get_by_text('Search').click()
                        page.get_by_role('textbox').fill('red fox')
                        page.get_by_role('button', name='Find').click()
                        page.get_by_text('Foxes').wait_for()
                        self.assertEqual(page.url, RESULT)
                with self.assertRaises(ReplayError), site.trial(browser) as page:
                    page.goto(HOME)
                    page.evaluate("fetch('/missing').catch(() => null)")
                self.assertEqual(browser.contexts, [])
            finally:
                browser.close()


if __name__ == '__main__':
    unittest.main()
