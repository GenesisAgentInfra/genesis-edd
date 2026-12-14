"""Offline only. Synthetic witness and movie bytes, no browser or encoder."""
from contextlib import redirect_stderr, redirect_stdout
import hashlib
from io import StringIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import browser_chapters as chapters


SITE = 'https://news.example.test'
LIST = SITE + '/list'
DETAIL = SITE + '/story'
MOVIE = b'\x00\x00\x00\x18ftypisom'


def event(kind, at, url=LIST, tab='a', **fields):
    return dict(kind=kind, at=at, tab=tab, url=url, **fields)


class ChaptersTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / 'desktop.mp4').write_bytes(MOVIE)
        self.capture = dict(bytes=len(MOVIE), sha256=hashlib.sha256(MOVIE).hexdigest(), frames=78,
                            width=640, height=480, black_display=False, start_ns=10_000_000_000,
                            end_ns=14_800_000_000, duration_seconds=5.2, capture_seconds=5)
        self.meta = dict(origins=[SITE], error=None, truncated=False)
        self.events = [event('request', 10, userGesture=False), event('response', 10.1, status=403),
                       event('navigation', 10.25, mode='document'),
                       event('snapshot', 10.3, text='SECRET login text', anchors=[DETAIL]),
                       event('activation', 11, reason='anchorClick', destination=DETAIL),
                       event('request', 11.1, DETAIL, userGesture=True),
                       event('response', 11.2, DETAIL, status=200),
                       event('navigation', 11.3, DETAIL, mode='document'),
                       event('navigation', 14.8, DETAIL, mode='sameDocument')]

    def read(self, events=None, **changes):
        for name, data in [('browser', self.events if events is None else events),
                           ('desktop', {**self.capture, **changes}), ('browser-meta', self.meta)]:
            (self.root / (name + '.json')).write_text(json.dumps(data))
        return chapters.index(self.root)

    def test_movie_time_and_only_observed_network_facts(self):
        result = self.read()
        first, activation, detail, history = result['chapters']
        self.assertEqual([x['seconds'] for x in result['chapters']], [.45, 1.2, 1.5, 5.0])
        self.assertEqual((first['status'], first['userGesture']), (403, False))
        self.assertEqual(activation['destination'], DETAIL)
        self.assertEqual((detail['status'], detail['userGesture']), (200, True))
        for chapter in (activation, history):
            self.assertNotIn('userGesture', chapter)
            self.assertNotIn('status', chapter)
        self.assertNotIn('SECRET', json.dumps(result))
        self.assertEqual((self.root / 'desktop.mp4').read_bytes(), MOVIE)

    def test_unmatched_requests_do_not_supply_gestures_or_status(self):
        for other in [dict(tab='b'), dict(url=DETAIL + '?other')]:
            events = self.events[:5] + [{**row, **other} for row in self.events[5:7]] + self.events[7:]
            chapter = self.read(events)['chapters'][2]
            self.assertNotIn('status', chapter)
            self.assertNotIn('userGesture', chapter)
        del self.events[5]['userGesture']
        chapter = self.read()['chapters'][2]
        self.assertEqual(chapter['status'], 200)
        self.assertNotIn('userGesture', chapter)

    def test_filter_both_ends_and_strip_query_fragment(self):
        urls = [SITE + '/login/SECRET', SITE + '/%74oken/SECRET', SITE + '/%2574oken/SECRET',
                SITE + '/account/SECRET', SITE + '.other.test/SECRET', 'https://SECRET@news.example.test/',
                'file:///SECRET', SITE + '/%0ASECRET', SITE + '/<SECRET>', SITE + '/sign-in/SECRET']
        events = [event('navigation', 10, url, mode='document') for url in urls]
        events += [event('activation', 10, reason='anchorClick', destination=url) for url in urls]
        events += [event('activation', 10, LIST + '?q=SECRET', reason='anchorClick',
                         destination=DETAIL + '#SECRET', tab='SECRET')]
        result = self.read(events)
        self.assertEqual(len(result['chapters']), 1)
        self.assertNotIn('SECRET', json.dumps(result) + chapters.webvtt(result))

    def test_only_literal_terminal_decimal_urns(self):
        urn = SITE + '/resources/urn:example:entry:1234567890123456789/'
        events = [event('activation', 10, reason='anchorClick', destination=urn),
                  event('navigation', 10.1, urn, mode='document')]
        for bad in [urn + 'extra', urn + '?key=SECRET', urn + '#SECRET', urn.replace(':', '%3A'),
                    urn.replace('entry', 'token'), urn.replace('entry', 'user@host'),
                    urn.replace('123', 'abc'), SITE + '/user:password', SITE + '/urn:account:page:4']:
            events.append(event('navigation', 11, bad, mode='document'))
            events.append(event('activation', 11, reason='anchorClick', destination=bad))
        activation, page = self.read(events)['chapters']
        self.assertEqual(activation['destination'], urn)
        self.assertEqual(page['url'], urn)

    def test_rapid_actions_share_one_nonoverlapping_host_caption(self):
        events = [event('response', 10, status=403), event('navigation', 10.05, mode='document'),
                  event('activation', 10.1, reason='anchorClick', destination=DETAIL),
                  event('navigation', 10.8, DETAIL, mode='document')]
        vtt = chapters.webvtt(self.read(events))
        self.assertIn('news.example.test | Navigation HTTP 403 · Link activation', vtt)
        self.assertEqual([row for row in vtt.splitlines() if ' --> ' in row],
                         ['00:00:00.300 --> 00:00:01.000', '00:00:01.000 --> 00:00:03.500'])
        self.assertNotIn('https://', vtt)

    def test_reject_corrupt_movie_or_invalid_receipt(self):
        for changes in [dict(sha256='a' * 64), dict(bytes=1), dict(frames=False), dict(black_display=True),
                        dict(end_ns=1), dict(capture_seconds=10), dict(duration_seconds=float('nan'))]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.read(**changes)
        (self.root / 'desktop.mp4').write_bytes(MOVIE[:-1] + b'x')
        with self.assertRaises(ValueError):
            self.read()

    def test_reject_clock_disorder_or_malformed_events(self):
        for i, changes in [(0, dict(at=9)), (1, dict(at=12)), (2, dict(at=float('nan'))),
                           (8, dict(at=15)), (0, dict(userGesture=1)), (1, dict(status=600)),
                           (4, dict(reason='other')), (6, dict(kind='bad')), (7, dict(mode='other'))]:
            bad = self.events.copy()
            bad[i] = {**bad[i], **changes}
            with self.subTest(i=i, changes=changes), self.assertRaises(ValueError):
                self.read(bad)

    def test_reject_incomplete_witness(self):
        for changes in [dict(truncated=True), dict(error='timeout'), dict(origins=['http://public.example'])]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                with patch.dict(self.meta, changes):
                    self.read()

    def test_cli_json_vtt_and_private_error(self):
        report = self.read()
        for flags, expected in [([], json.dumps(report, indent=2)), (['--vtt'], chapters.webvtt(report))]:
            with patch('sys.argv', ['browser_chapters.py', str(self.root), *flags]), redirect_stdout(StringIO()) as out:
                chapters.main()
                self.assertEqual(out.getvalue().strip(), expected.strip())
        vtt = chapters.webvtt(report)
        self.assertTrue(vtt.startswith('WEBVTT\n\nNOTE Approximate'))
        self.assertIn('00:00:05.000 --> 00:00:05.200', vtt)
        self.assertIn('HTTP 403', vtt)
        self.assertIn('news.example.test | Link activation', vtt)
        self.assertNotIn(DETAIL, vtt)
        (self.root / 'browser.json').write_text('["SECRET"')
        with patch('sys.argv', ['browser_chapters.py', str(self.root)]), redirect_stderr(StringIO()) as err:
            with self.assertRaises(SystemExit):
                chapters.main()
            self.assertNotIn('SECRET', err.getvalue())
            self.assertNotIn(str(self.root), err.getvalue())


if __name__ == '__main__':
    unittest.main()
