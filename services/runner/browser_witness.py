"""Read-only Chromium evidence for an isolated, credential-free public browsing trial.

Start before the workload and stop before terminating Chromium. A dedicated local
browser, public-only content and network policy are the supervisor's responsibility.
An activation is a renderer-reported anchor navigation request. It may be cancelled
and does not establish DOM isTrusted or prove the input device. A separate document
request may carry Chromium's user gesture flag. Snapshots contain accessible static
text and links, including off-screen content, not proof that a person read a page.
"""
import base64
from contextlib import closing
from copy import deepcopy
from dataclasses import dataclass
import hashlib
from http.client import HTTPConnection, HTTPResponse
from ipaddress import IPv4Address
import json
import re
import secrets
import select
import socket
import struct
import threading
import time
from urllib.parse import unquote, urlsplit


_MAX_MESSAGE = 16 << 20
_MAX_EVENTS = 256
_MAX_TEXT = 6000
_MAX_LINKS = 64
_ORIGIN = re.compile(r'https?://([a-z0-9.-]{1,253})(?::[1-9][0-9]{0,4})?')
_PRIVATE = re.compile(r'(?i)(?:^|/)(?:account|settings|inbox|messages|private|login|signin|'
                      r'session|oauth2?|auth|reset|token|password|callback)(?:/|$)|'
                      r'[@?&#;=\\\x00-\x1f]|[a-z0-9]{32,}')
_REDACT = re.compile(r'(?i)\b(?:https?://|www\.)\S+|(?<!\S)\S*[?@#=]\S+|'
                     r'\b(?:bearer|password|token|secret|api[_-]?key)\s*:?\s+\S+|'
                     r'\b[a-z0-9_-]{32,}\b')


def _approved_origin(origin):
    """Cleartext is limited to explicitly named local services on the isolated network."""
    match = isinstance(origin, str) and _ORIGIN.fullmatch(origin)
    if not match:
        return False
    host = match[1]
    try:
        urlsplit(origin).port  # Reject ports outside 1..65535.
    except ValueError:
        return False
    if not host.split('.')[-1][0:1].isalpha():
        try:
            address = IPv4Address(host)
        except ValueError:
            return False
        return address.is_private and not address.is_unspecified and not address.is_reserved
    if not all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in host.split('.')):
        return False
    return (origin.startswith('https://') or '.' not in host
            or host.endswith(('.test', '.localhost', '.internal')))


def _connect(port):
    # Neither redirects nor proxies are followed. Never dial the advertised host.
    with closing(HTTPConnection('127.0.0.1', port, timeout=3)) as conn:
        conn.request('GET', '/json/version')
        with conn.getresponse() as response:
            if response.status != 200:
                raise OSError('Browser unavailable')
            address = urlsplit(json.loads(response.read(65536))['webSocketDebuggerUrl'])
    if (address.scheme != 'ws' or address.netloc != f'127.0.0.1:{port}'
            or not re.fullmatch(r'/devtools/browser/[a-zA-Z0-9-]+', address.path)):
        raise OSError('Invalid local browser endpoint')
    sock = socket.create_connection(('127.0.0.1', port), timeout=3)
    try:
        key = base64.b64encode(secrets.token_bytes(16)).decode()
        sock.sendall((f'GET {address.path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n'
                      'Upgrade: websocket\r\nConnection: Upgrade\r\n'
                      f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
        with HTTPResponse(sock) as response:
            response.begin()
            guid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
            expected = base64.b64encode(hashlib.sha1((key + guid).encode()).digest()).decode()
            if response.status != 101 or response.getheader('Sec-WebSocket-Accept') != expected:
                raise OSError('Local browser handshake failed')
        return sock
    except BaseException:
        sock.close()
        raise


def _send(sock, data, opcode=1):
    mask = secrets.token_bytes(4)
    size = len(data)
    length = bytes([128 + size]) if size < 126 else struct.pack('!BH', 254, size)
    sock.sendall(bytes([128 + opcode]) + length + mask +
                 bytes(byte ^ mask[i % 4] for i, byte in enumerate(data)))


def _receive(sock):
    def read(size):
        buf = bytearray()
        while len(buf) < size:
            part = sock.recv(size - len(buf))
            if not part:
                raise OSError('Browser disconnected')
            buf.extend(part)
        return buf

    body = bytearray()
    while True:
        head, size = read(2)
        opcode = head & 15
        if size & 128 or head & 112 or opcode not in (0, 1, 9, 10):
            raise OSError('Invalid or closed browser stream')
        if size in (126, 127):
            size = int.from_bytes(read(2 if size == 126 else 8), 'big')
        if len(body) + size > _MAX_MESSAGE:
            raise OSError('Browser message too large')
        data = read(size)
        if opcode == 9:
            _send(sock, data, 10)
        elif opcode != 10:
            body.extend(data)
            if head & 128:
                return json.loads(body)


@dataclass
class _Page:
    tab: str
    frame: str = ''
    url: str = ''
    generation: int = 0
    pending: bool = False
    refresh: bool = False
    previous: tuple = ()
    until: float = 0


def _properties(node):
    return {p['name']: p['value'].get('value') for p in node.get('properties', [])}


class BrowserWitness:
    """One-shot passive observer. Treat error or truncated as incomplete evidence."""

    def __init__(self, port, origins):
        self._origins = frozenset(origins)
        if (type(port) is not int or not 1 <= port <= 65535 or not self._origins
                or not all(map(_approved_origin, self._origins))):
            raise ValueError('Expected a local port and explicit HTTPS or isolated service origins')
        self._port = port
        self._events = []
        self._lock = threading.Lock()
        self._pages = {}
        self._pending = {}
        self._seq = 0
        self._ready = threading.Event()
        self._stop = threading.Event()
        self._thread = None
        self.error = None
        self.truncated = False

    @property
    def events(self):
        with self._lock:
            return deepcopy(self._events)

    def start(self):
        if self._thread or self._stop.is_set():
            raise RuntimeError('Observer cannot be reused')
        self._sock = _connect(self._port)
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        if not self._ready.wait(5) or self.error:
            self.stop()
            raise RuntimeError('Browser observation unavailable')
        return self

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(4)
            if self._thread.is_alive():
                self.error = 'observer_timeout'
                self._sock.close()
        return self.events

    def _run(self):
        try:
            with self._sock:
                self._issue('Target.setAutoAttach', autoAttach=True, flatten=True,
                            waitForDebuggerOnStart=False, filter=[{'type': 'page'}])
                due = time.monotonic()
                while not self._stop.is_set() and not self.truncated:
                    now = time.monotonic()
                    if now >= due:
                        for sid, page in self._pages.items():
                            if now < page.until:
                                self._request_snapshot(sid, page)
                        due = now + .3
                    if select.select([self._sock], [], [], .1)[0]:
                        self._handle(_receive(self._sock))
        except Exception as exc:
            self.error = type(exc).__name__
        finally:
            self._ready.set()

    def _issue(self, method, sid=None, **params):
        self._seq += 1
        command = dict(id=self._seq, method=method, params=params)
        if sid:
            command['sessionId'] = sid
        self._pending[self._seq] = method, sid, self._pages[sid].generation if sid else 0
        _send(self._sock, json.dumps(command).encode())

    def _url(self, raw):
        if not isinstance(raw, str) or len(raw) > 8192:
            return ''
        try:
            url = urlsplit(raw)
        except ValueError:
            return ''
        origin = url.scheme + '://' + url.netloc
        if (origin not in self._origins or len(url.path) > 512
                or _PRIVATE.search(unquote(url.path))):
            return ''
        return origin + (url.path or '/')

    def _emit(self, page, kind, url, **fields):
        if url:
            with self._lock:
                if len(self._events) >= _MAX_EVENTS:
                    self.truncated = True
                    return
                self._events.append(dict(kind=kind, tab=page.tab, url=url, at=time.time(), **fields))

    def _request_snapshot(self, sid, page, *, dom_ready=False):
        if not page.url:
            return
        if page.pending:
            # A poll issued during parsing may return an incomplete tree.
            page.refresh |= dom_ready
            return
        self._issue('Accessibility.getFullAXTree', sid, frameId=page.frame)
        page.pending, page.refresh = True, False

    def _snapshot(self, page, nodes):
        if not nodes or self._url(_properties(nodes[0]).get('url', '')) != page.url:
            return
        index = {n['nodeId']: n for n in nodes}
        stack = [nodes[0]['nodeId']]
        parts, links = [], {}
        remaining = _MAX_TEXT
        while stack:
            node = index.pop(stack.pop(), None)
            if not node:
                continue
            role = node.get('role', {}).get('value')
            props = _properties(node)
            if ('editable' in props or props.get('hidden') or role in
                    ('textbox', 'searchbox', 'combobox', 'spinbutton', 'Iframe')):
                continue
            stack.extend(reversed(node.get('childIds', [])))
            if node.get('ignored'):
                continue
            if role == 'link' and len(links) < _MAX_LINKS:
                link = self._url(props.get('url', ''))
                if link:
                    links[link] = None
            if role == 'StaticText' and remaining > 0:
                text = node.get('name', {}).get('value', '')[:_MAX_TEXT + 512]
                text = _REDACT.sub('[redacted]', text).strip()
                if text:
                    parts.append(text[:remaining])
                    remaining -= len(text) + 1
        sample = ('\n'.join(parts), list(links))
        if any(sample) and sample != page.previous:
            page.previous = sample
            self._emit(page, 'snapshot', page.url, text=sample[0], anchors=sample[1])

    def _reply(self, message):
        method, sid, generation = self._pending.pop(message['id'])
        if method == 'Target.setAutoAttach':
            if 'error' in message:
                raise OSError('Cannot observe browser')
            self._ready.set()
            return
        page = self._pages.get(sid)
        if not page:
            return
        result = message.get('result', {})
        if method == 'Accessibility.getFullAXTree':
            if generation == page.generation and page.url:
                page.pending = False
                self._snapshot(page, result.get('nodes', []))
                if page.refresh:
                    self._request_snapshot(sid, page)
        elif method == 'Page.getFrameTree' and generation == page.generation and result:
            self._navigate(page, result['frameTree']['frame'], 'initial')
        elif 'error' in message and method in ('Network.enable', 'Page.enable'):
            self.error = 'page_observation_unavailable'

    def _navigate(self, page, frame, mode):
        page.generation += 1
        page.frame = frame['id']
        page.url = '' if frame.get('unreachableUrl') else self._url(frame['url'])
        page.previous = ()
        page.pending = page.refresh = False
        page.until = time.monotonic() + 15
        self._emit(page, 'navigation', page.url, mode=mode)

    def _handle(self, message):
        if 'id' in message:
            return self._reply(message)
        method, p = message['method'], message.get('params', {})
        sid = message.get('sessionId')
        if method == 'Target.attachedToTarget' and not sid:
            target = p['targetInfo']
            if target['type'] == 'page' and not target.get('subtype'):
                sid = p['sessionId']
                # The frame-tree reply may arrive after the first document request.
                self._pages[sid] = _Page(target['targetId'], frame=target['targetId'])
                self._issue('Page.enable', sid)
                self._issue('Page.getFrameTree', sid)
                self._issue('Network.enable', sid)
        elif method == 'Target.detachedFromTarget':
            self._pages.pop(p['sessionId'], None)
        elif sid in self._pages:
            page = self._pages[sid]
            if method == 'Page.frameNavigated' and 'parentId' not in p['frame']:
                self._navigate(page, p['frame'], 'document')
            elif method == 'Page.domContentEventFired':
                self._request_snapshot(sid, page, dom_ready=True)
            elif page.frame and p.get('frameId') == page.frame:
                if method == 'Page.navigatedWithinDocument':
                    self._navigate(page, dict(id=page.frame, url=p['url']), 'sameDocument')
                elif method == 'Page.frameRequestedNavigation' and p['reason'] == 'anchorClick':
                    destination = self._url(p['url'])
                    if destination:
                        self._emit(page, 'activation', page.url, reason=p['reason'], destination=destination)
                elif method == 'Network.requestWillBeSent' and p.get('type') == 'Document':
                    self._emit(page, 'request', self._url(p['request']['url']),
                               userGesture=p.get('hasUserGesture') is True)
                elif method == 'Network.responseReceived' and p.get('type') == 'Document':
                    self._emit(page, 'response', self._url(p['response']['url']),
                               status=p['response']['status'])
