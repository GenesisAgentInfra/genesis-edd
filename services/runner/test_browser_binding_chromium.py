"""Opt-in Linux integration on a network-disabled disposable VM.

Chromium, the fixture HTTP server and the observer use loopback only. The marker
is synthetic and has no access rights. No account or saved user data is needed.
"""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest


class _Site(BaseHTTPRequestHandler):
    pages = {
        '/marker': '<h1>Storage fixture</h1>',
        '/list': '<h1>Reports</h1><a href="/other">Other report</a> '
                 '<a href="/chosen">Selected report</a>',
        '/chosen': '<h1>Selected report</h1><p>Local observation confirmed.</p>'
                   '<a href="/author">View author</a>',
        '/other': '<h1>Other report</h1><a href="/other-author">Other author</a>',
        '/author': '<h1>Report author</h1>',
        '/other-author': '<h1>Other author</h1>',
    }

    def do_GET(self):
        if self.path not in self.pages:
            self.send_error(404)
            return
        body = ('<!doctype html><meta charset="utf-8">' + self.pages[self.path]).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


@contextmanager
def _fixture():
    with ThreadingHTTPServer(('127.0.0.1', 0), _Site) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}'
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def _chromium():
    from playwright.sync_api import sync_playwright

    with tempfile.TemporaryDirectory() as profile, sync_playwright() as driver:
        args = [os.getenv('EDD_CHROMIUM') or '/usr/bin/chromium',
                '--headless=new', '--disable-background-networking', '--no-first-run',
                '--no-proxy-server', '--disable-dev-shm-usage', '--remote-debugging-port=0',
                '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile]
        if os.geteuid() == 0:
            args.append('--no-sandbox')  # Root in the disposable, offline test VM only.
        process = subprocess.Popen([*args, 'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            port_file = Path(profile, 'DevToolsActivePort')
            deadline = time.monotonic() + 15
            while not port_file.exists() or not port_file.stat().st_size:
                if process.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError('Local Chromium did not start')
                time.sleep(.05)
            port = int(port_file.read_text().splitlines()[0])
            browser = driver.chromium.connect_over_cdp(f'http://127.0.0.1:{port}', timeout=10000)
            try:
                yield browser, port
            finally:
                browser.close()
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


@unittest.skipUnless(os.getenv('EDD_REPLAY_OFFLINE_VM') == '1', 'requires a network-disabled VM')
class BindingChromiumTest(unittest.TestCase):
    def test_fresh_context_does_not_inherit_marker(self):
        with _fixture() as site, _chromium() as (browser, _):
            primary = browser.contexts[0]
            page = primary.new_page()
            page.goto(site + '/marker')
            marker = 'localStorage.getItem("synthetic-marker")'
            page.evaluate('localStorage.setItem("synthetic-marker", "signed in")')
            self.assertEqual(page.evaluate(marker), 'signed in')
            state = primary.storage_state()
            with browser.new_context() as fresh:
                blank = fresh.new_page()
                blank.goto(site + '/marker')
                self.assertIsNone(blank.evaluate(marker))
                with browser.new_context(storage_state=state) as restored:
                    dedicated = restored.new_page()
                    dedicated.goto(site + '/marker')
                    self.assertEqual(dedicated.evaluate(marker), 'signed in')
                self.assertIsNone(blank.evaluate(marker))

    def test_independent_observation_of_real_link_choice(self):
        from browser_selection import select_link
        from browser_witness import BrowserWitness

        with _fixture() as site, _chromium() as (browser, port):
            listing, detail, other = site + '/list', site + '/chosen', site + '/other'
            observer = BrowserWitness(port, [site]).start()

            def wait_for_snapshot(url, anchor):
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline and not observer.error:
                    if any(e['kind'] == 'snapshot' and e['url'] == url and anchor in e['anchors']
                           for e in observer.events):
                        return
                    time.sleep(.025)
                self.fail(f'Missing fixture snapshot for {url}: {observer.error}, {observer.events}')

            try:
                with browser.new_context() as fresh:
                    page = fresh.new_page()
                    page.set_default_timeout(5000)
                    page.goto(listing)
                    wait_for_snapshot(listing, detail)
                    page.get_by_role('link', name='Selected report', exact=True).click()
                    page.wait_for_url(detail)
                    self.assertIn('Local observation confirmed.', page.locator('body').inner_text())
                    wait_for_snapshot(detail, site + '/author')
            finally:
                events = observer.stop()
            self.assertIsNone(observer.error)
            self.assertFalse(observer.truncated)
            choice = select_link(events, listing=listing, detail=detail, anchor=site + '/author')
            self.assertIn(other, choice['listing']['anchors'])
            self.assertIn('Local observation confirmed.', choice['detail']['text'])
            self.assertEqual(choice['activation']['destination'], detail)
            with self.assertRaises(ValueError):
                select_link(events, listing=listing, detail=other, anchor=site + '/other-author')
