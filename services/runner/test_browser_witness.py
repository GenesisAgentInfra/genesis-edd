"""Only simulated DevTools frames. No browser, account or site needed."""
import json
import base64
import socket
import unittest
from unittest.mock import patch

import browser_witness as witness


SITE = 'https://news.example.test'
OTHER = 'https://outside.example.test'
PAGE = SITE + '/article'


def ax(node_id, role, *, children=(), text='', **properties):
    return dict(nodeId=node_id, role=dict(value=role), childIds=list(children),
                name=dict(value=text), properties=[dict(name=k, value=dict(value=v))
                                                  for k, v in properties.items()])


class WitnessTest(unittest.TestCase):
    def setUp(self):
        self.observer = witness.BrowserWitness(9222, [SITE])
        self.observer._sock = None
        self.commands = []
        send = patch.object(witness, '_send', lambda sock, data: self.commands.append(json.loads(data)))
        send.start()
        self.addCleanup(send.stop)

    def event(self, method, sid='s', **params):
        self.observer._handle(dict(method=method, sessionId=sid, params=params))

    def attach(self, sid='s', kind='page'):
        self.event('Target.attachedToTarget', None, sessionId=sid,
                   targetInfo=dict(type=kind, targetId='tab-' + sid))

    def navigate(self, url=SITE, sid='s'):
        self.event('Page.frameNavigated', sid, frame=dict(id='main', url=url))

    def reply(self, request, **result):
        self.observer._handle(dict(id=request['id'], result=result))

    def test_attach_is_flat_passive_and_only_pages(self):
        def ack(*args):
            self.reply(self.commands[0])
            self.attach('worker', 'service_worker')
            self.attach('embedded', 'iframe')
            self.attach()
            self.observer._stop.set()
            return [], [], []

        with socket.socket() as sock, patch.object(witness.select, 'select', ack):
            self.observer._sock = sock
            self.observer._run()
        self.assertIsNone(self.observer.error)
        self.assertEqual(self.commands[0]['params'], dict(autoAttach=True, flatten=True,
                          waitForDebuggerOnStart=False, filter=[dict(type='page')]))
        self.assertEqual([c['method'] for c in self.commands],
                         ['Target.setAutoAttach', 'Page.enable', 'Page.getFrameTree', 'Network.enable'])
        self.assertEqual([c['sessionId'] for c in self.commands[1:]], ['s'] * 3)

    def test_anchor_gesture_and_commit_are_separate(self):
        self.attach()
        self.navigate(SITE + '/search?q=secret')
        self.event('Page.frameRequestedNavigation', reason='scriptInitiated', url=PAGE, frameId='main')
        self.event('Page.frameRequestedNavigation', reason='anchorClick', url=PAGE, frameId='child')
        self.event('Page.frameRequestedNavigation', reason='anchorClick', url=PAGE + '?secret', frameId='main')
        self.event('Network.requestWillBeSent', frameId='main', type='XHR', request=dict(url=PAGE))
        self.event('Network.requestWillBeSent', frameId='main', type='Document', hasUserGesture=True,
                   request=dict(url=PAGE, headers=dict(Cookie='secret')))
        self.event('Network.responseReceived', frameId='main', type='Document',
                   response=dict(url=PAGE + '#secret', status=200))
        self.navigate(PAGE)
        self.event('Page.navigatedWithinDocument', frameId='main', url=SITE + '/next')
        events = self.observer.events
        self.assertEqual([e['kind'] for e in events],
                         ['navigation', 'activation', 'request', 'response', 'navigation', 'navigation'])
        self.assertEqual(events[1]['destination'], PAGE)
        self.assertTrue(events[2]['userGesture'])
        self.assertEqual(events[3]['status'], 200)
        self.assertEqual(events[-1]['mode'], 'sameDocument')
        self.assertNotIn('secret', json.dumps(events))
        self.assertNotIn('Cookie', json.dumps(events))

    def test_tabs_frames_and_stale_snapshot_replies(self):
        self.attach()
        self.attach('t')
        self.navigate()
        self.reply(self.commands[1], frameTree=dict(frame=dict(id='stale', url=PAGE)))
        self.event('Page.frameNavigated', frame=dict(parentId='main', id='child', url=PAGE))
        self.observer._issue('Accessibility.getFullAXTree', 's')
        request = self.commands[-1]
        self.navigate(OTHER)
        self.reply(request, nodes=[ax('r', 'RootWebArea', children=['a'], url=SITE),
                                   ax('a', 'StaticText', text='stale')])
        self.event('Page.frameRequestedNavigation', frameId='main', reason='anchorClick', url=PAGE)
        self.event('Target.detachedFromTarget', None, sessionId='s')
        self.navigate()
        self.navigate(PAGE, 't')
        self.assertEqual([(e['tab'], e['url']) for e in self.observer.events],
                         [('tab-s', SITE + '/'), ('tab-t', PAGE)])

    def test_dom_ready_requests_a_tree_without_waiting_for_the_poll(self):
        self.attach()
        self.navigate(OTHER)
        self.event('Page.domContentEventFired')
        self.assertEqual(len(self.commands), 3)
        self.navigate()
        self.event('Page.domContentEventFired')
        first = self.commands[-1]
        self.assertEqual(first['method'], 'Accessibility.getFullAXTree')
        self.assertEqual(first['params'], dict(frameId='main'))
        self.navigate(PAGE)
        self.event('Page.domContentEventFired')
        second = self.commands[-1]
        self.assertNotEqual(first['id'], second['id'])
        self.reply(first, nodes=[])
        self.assertTrue(self.observer._pages['s'].pending)
        self.reply(second, nodes=[])
        self.assertFalse(self.observer._pages['s'].pending)

    def test_dom_ready_during_a_poll_refreshes_once(self):
        self.attach()
        self.navigate()
        self.observer._request_snapshot('s', self.observer._pages['s'])
        first = self.commands[-1]
        self.event('Page.domContentEventFired')
        self.assertEqual(self.commands[-1], first)
        self.reply(first, nodes=[])
        self.assertEqual(self.commands[-1]['method'], 'Accessibility.getFullAXTree')
        self.assertEqual(self.commands[-1]['id'], first['id'] + 1)
        self.reply(self.commands[-1], nodes=[])
        self.assertEqual(self.commands[-1]['id'], first['id'] + 1)

    def test_public_snapshots_ignore_input_values_and_other_origins(self):
        self.attach()
        self.navigate()
        nodes = [
            ax('root', 'RootWebArea', children='abcdef', url=SITE + '/?secret'),
            ax('a', 'StaticText', text='A public story'),
            ax('b', 'link', url=PAGE + '?secret'),
            ax('c', 'link', url=OTHER + '/secret'),
            ax('d', 'textbox', children='g', value='secret'),
            ax('e', 'StaticText', text='hello secret@example.test https://somewhere.test/?secret'),
            ax('f', 'StaticText', text='secret', hidden=True),
            ax('g', 'StaticText', text='secret'),
        ]
        for _ in range(2):
            self.observer._issue('Accessibility.getFullAXTree', 's')
            self.reply(self.commands[-1], nodes=nodes)
        self.assertEqual(len(self.observer.events), 2)
        sample = self.observer.events[-1]
        self.assertEqual(sample['anchors'], [PAGE])
        self.assertIn('A public story', sample['text'])
        self.assertNotIn('secret', json.dumps(sample))
        sample['anchors'].clear()
        self.assertEqual(self.observer.events[-1]['anchors'], [PAGE])

    def test_canonical_origins_and_private_paths(self):
        for origins in [[], ['http://example.com'], ['https://8.8.8.8'], [SITE + '/path']]:
            with self.assertRaises(ValueError):
                witness.BrowserWitness(9000, origins)
        for url in [OTHER, SITE + '.evil.test', SITE + '@evil.test', SITE + ':99',
                    SITE + '/account', SITE + '/%74oken/secret', SITE + '/' + 'c' * 40]:
            self.assertEqual(self.observer._url(url), '')

    def test_explicit_isolated_service_origins(self):
        for origin in ('http://service:8080', 'http://127.0.0.1:8888', 'http://service.test'):
            observer = witness.BrowserWitness(9222, [origin])
            self.assertEqual(observer._url(origin + '/page?key=secret'), origin + '/page')
            self.assertEqual(observer._url('http://other:8080/page'), '')
            self.assertEqual(observer._url('http://service:9000/page'), '')

    def test_event_limit(self):
        self.attach()
        with patch.object(witness, '_MAX_EVENTS', 2):
            for _ in range(3):
                self.navigate()
        self.assertEqual(len(self.observer.events), 2)
        self.assertTrue(self.observer.truncated)


class FrameTest(unittest.TestCase):
    def test_local_only_and_successful_handshake(self):
        with patch.object(witness, 'HTTPConnection') as http, patch.object(
                witness.socket, 'create_connection') as connect:
            version = http.return_value.getresponse.return_value.__enter__.return_value
            version.status = 200
            version.read.return_value = b'{"webSocketDebuggerUrl":"ws://other:9222/devtools/browser/abc"}'
            with self.assertRaises(OSError):
                witness._connect(9222)
            connect.assert_not_called()

            version.read.return_value = b'{"webSocketDebuggerUrl":"ws://127.0.0.1:9222/devtools/browser/abc"}'
            left, right = socket.socketpair()
            with left, right, patch.object(witness.secrets, 'token_bytes', return_value=b'the sample nonce'):
                left.settimeout(1)
                connect.return_value = left
                right.sendall(b'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n'
                              b'Upgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n')
                self.assertIs(witness._connect(9222), left)
                connect.assert_called_once_with(('127.0.0.1', 9222), timeout=3)
                self.assertIn(base64.b64encode(b'the sample nonce'), right.recv(512))

    def test_start_waits_for_browser_ack(self):
        left, right = socket.socketpair()
        with left, right, patch.object(witness, '_connect', return_value=left):
            right.sendall(b'\x81\x14{"id":1,"result":{}}')
            observer = witness.BrowserWitness(9222, [SITE]).start()
            self.assertEqual(observer.stop(), [])
            self.assertIsNone(observer.error)
            self.assertTrue(left.fileno() < 0)

    def test_fragment_and_ping(self):
        left, right = socket.socketpair()
        with left, right:
            left.settimeout(1)
            right.sendall(b'\x01\x04{"id\x89\x00\x80\x04":2}')
            self.assertEqual(witness._receive(left), dict(id=2))
            self.assertEqual(right.recv(6)[:2], b'\x8a\x80')


if __name__ == '__main__':
    unittest.main()
