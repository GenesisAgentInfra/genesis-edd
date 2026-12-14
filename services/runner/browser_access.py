"""Owner controls and one job's screen. Never import browser libraries on a sealed runner."""
import base64
import hashlib
import hmac
import math
import re
import secrets
import threading

MAX_MOVIE = 96 << 20
MAX_FRAME = 6 << 20


class BrowserAccess:
    """Operator-supplied, single-owner private desktop. All origins are host policy.

    start_recording(job_id) starts the worker display recorder and returns a
    stop function returning (finalized MP4 bytes, desktop recorder metadata).
    The private sign-in desktop must never share that display.
    """
    def __init__(self, provider, owner, origins, start_recording):
        if (type(owner) is not bytes or len(owner) != 32 or not callable(start_recording)
                or not isinstance(origins, (tuple, list, frozenset, set)) or not origins):
            raise ValueError('Missing private browser policy')
        self._owner = owner
        self._origins = frozenset(origins)
        self._provider = provider
        self._start = start_recording
        self._pending = None
        self._lock = threading.Lock()

    def allows(self, owner):
        return type(owner) is bytes and hmac.compare_digest(owner, self._owner)

    def _scope(self, owner, origin):
        if not self.allows(owner) or type(origin) is not str or origin not in self._origins:
            raise ValueError('Browser unavailable')

    def control(self, owner, operation, body):
        if type(body) is not dict:
            raise ValueError('Invalid control')
        origin = body.get('origin')
        self._scope(owner, origin)
        expected = {'origin'}
        if operation in ('save', 'connect', 'revoke'):
            expected.add('consent')
            if body.get('consent') is not True:
                raise ValueError('Owner consent required')
        if operation in ('save', 'abort'):
            expected.add('request')
            if type(body.get('request')) is not str or not re.fullmatch('[a-f0-9]{32}', body['request']):
                raise ValueError('Missing sign-in request')
        if set(body) != expected:
            raise ValueError('Unexpected control data')
        with self._lock:
            if operation == 'connect':
                login = self._provider.connect(owner, origin, opt_in=True)
                # The opaque provider handle never crosses the HTTP boundary.
                reference = secrets.token_hex(16)
                self._pending = (origin, reference, login)
                return dict(status='awaiting_owner', request=reference, origin=origin)
            if operation in ('save', 'abort'):
                if not self._pending or self._pending[:2] != (origin, body['request']):
                    raise ValueError('Sign-in request expired')
                login = self._pending[2]
                self._pending = None
                if operation == 'abort':
                    self._provider.abort(owner, login)
                    return dict(status='aborted', origin=origin)
                info = self._provider.save(owner, login, consent=True)
                return dict(status='saved', origin=origin, expires_at=info['expires_at'])
            if operation == 'revoke':
                self._provider.revoke(owner, origin)
                if self._pending and self._pending[0] == origin:
                    self._pending = None
                return dict(status='revoked', origin=origin)
            if operation == 'status':
                info = self._provider.status(owner, origin)
                if info:
                    return dict(status='saved', expires_at=info['expires_at'], origin=origin)
                return dict(status='login_required', origin=origin)
        raise ValueError('Invalid control')

    def bind(self, owner, job_id, origin):
        self._scope(owner, origin)
        if not self._provider.status(owner, origin):
            raise ValueError('Sign-in required')
        return BrowserTrial(self._provider, owner, job_id, origin, self._start)


class BrowserTrial:
    def __init__(self, provider, owner, job_id, origin, start):
        self._binding = None
        self._stop = start(job_id)
        self.steps = []
        try:
            self._binding = provider.bind(owner, job_id, origin)
        except BaseException:
            self._stop()
            raise

    def check(self):
        if not self._binding or self._binding.active() is not True:
            raise ValueError('Browser unavailable')

    def dispatch(self, message):
        self.check()
        if set(message) != {'op', 'action'}:
            raise ValueError('Invalid screen operation')
        action = message['action']
        frame = self._binding.action(action)
        if not frame.startswith(b'\x89PNG\r\n\x1a\n') or len(frame) > MAX_FRAME:
            raise ValueError('Invalid browser frame')
        digest = hashlib.sha256(frame).hexdigest()
        self.steps.append(dict(step=len(self.steps)+1, action=action['action'], frame_sha256=digest))
        return dict(png=base64.b64encode(frame).decode('ascii'), sha256=digest)

    def finish(self):
        binding, self._binding = self._binding, None
        if binding is None:
            raise ValueError('Screen already closed')
        try:
            binding.close()
        finally:
            movie, capture = self._stop()
        if type(movie) is not bytes or len(movie) > MAX_MOVIE or movie[4:8] != b'ftyp':
            raise ValueError('Invalid display recording')
        digest = hashlib.sha256(movie).hexdigest()
        if (type(capture) is not dict or capture.keys() != {'sha256','bytes','width','height','frames',
                                                          'duration_seconds','capture_seconds','black_display'}
                or capture['sha256'] != digest or capture['bytes'] != len(movie)
                or any(type(capture[k]) is not int or capture[k] <= 0 for k in ('width','height','frames'))
                or any(type(capture[k]) not in (int,float) or not math.isfinite(capture[k]) or capture[k] <= 0
                       for k in ('duration_seconds','capture_seconds'))
                or capture['black_display'] is not False
                or capture['duration_seconds'] + .25 < capture['capture_seconds']):
            raise ValueError('Screen measurements unverified')
        return movie, dict(**capture, steps=self.steps)
