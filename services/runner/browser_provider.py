"""Single-display, single-worker broker on the trusted runner.

factory() runs on the Playwright thread. It must launch the headed, private
owner desktop and a separate worker browser, enforce site and account policies,
and tear both down on exit. Only the authenticated host supplies owner, job and
site. A job gets an action transport, never this module or a Python binding.
"""
import secrets
from concurrent.futures import Future
from contextlib import ExitStack
from dataclasses import dataclass
from queue import Empty, Queue
from threading import Lock, Thread
from time import monotonic
from typing import Callable

from browser_session import BrowserSessions, LoginRequired
from browser_vault import MAX_PROFILE_SECONDS, VaultError, _origin, _owner, _ttl
from browser_window import open_window


@dataclass(frozen=True, repr=False)
class BrowserHost:
    sign_in: BrowserSessions
    runs: BrowserSessions
    permit: Callable  # (page) -> True
    record: Callable  # (job_id, receipt) -> True

    def __post_init__(self):
        a, b = self.sign_in, self.runs
        if (a._browser is b._browser or a._vault is not b._vault or a._allowed != b._allowed
                or not callable(self.permit) or not callable(self.record)):
            raise VaultError('Invalid browser host')


@dataclass(repr=False)
class _Active:
    scope: tuple
    key: object
    deadline: float
    stack: ExitStack
    value: object
    profile: str = None


class _Broker:
    """All live sessions and the private vault stay on the browser thread."""
    def __init__(self, host, login_seconds, job_seconds, profile_seconds):
        self.host = host
        self.login_seconds, self.job_seconds = login_seconds, job_seconds
        self.profile_seconds = profile_seconds
        self.vault = host.runs._vault
        self.login = self.job = None
        self.next_check = 0

    def _scope(self, owner, origin):
        _owner(owner)
        if _origin(origin) not in self.host.runs._allowed:
            raise VaultError('Browser origin not authorized')
        return owner, origin

    def _end(self, name):
        active = getattr(self, name)
        if active:
            setattr(self, name, None)
            active.stack.close()

    def connect(self, owner, origin, opt_in):
        scope = self._scope(owner, origin)
        if self.login:
            raise VaultError('Sign-in in progress')
        with ExitStack() as stack:
            login = stack.enter_context(self.host.sign_in.connect(
                owner, origin, opt_in=opt_in, ttl_seconds=self.profile_seconds))
            login.page.bring_to_front()
            key = secrets.token_urlsafe(32)
            self.login = _Active(scope, key, monotonic() + self.login_seconds, stack.pop_all(), login)
            return key

    def _pending(self, owner, key):
        _owner(owner)
        if (not self.login or owner != self.login.scope[0] or type(key) is not str
                or not secrets.compare_digest(key, self.login.key)):
            raise LoginRequired()
        return self.login

    def abort(self, owner, key):
        self._pending(owner, key)
        self._end('login')
        return True

    def save(self, owner, key, consent):
        login = self._pending(owner, key)
        profile = None
        try:
            try:
                if consent is not True:
                    raise VaultError('Explicit consent required')
                profile = login.value.save()
            finally:
                self._end('login')
            if monotonic() >= login.deadline:
                raise LoginRequired()
            if self.job and self.job.scope == login.scope:
                self._end('job')
            return self.vault.activate(*login.scope, profile)
        except Exception:
            if profile:
                self.vault.revoke(owner, profile)
            raise

    def status(self, owner, origin):
        scope = self._scope(owner, origin)
        profile = self.vault.current(*scope)
        if profile:
            info = self.host.runs.status(owner, profile)
            if info and info['origin'] == origin:
                return dict(origin=origin, expires_at=info['expires_at'])

    def revoke(self, owner, origin):
        scope = self._scope(owner, origin)
        with ExitStack() as cleanup:
            if self.login and self.login.scope == scope:
                cleanup.callback(self._end, 'login')
            if self.job and self.job.scope == scope:
                cleanup.callback(self._end, 'job')
            return self.vault.revoke_current(*scope)

    def bind(self, owner, job_id, origin, key):
        if self.job or type(job_id) is not str or not job_id.strip():
            raise VaultError('Browser job unavailable')
        scope = self._scope(owner, origin)
        profile = self.vault.current(*scope)
        if not profile:
            raise LoginRequired()
        with ExitStack() as stack:
            dispatch = stack.enter_context(open_window(
                self.host.runs, owner, profile, origin, permit=self.host.permit,
                record=lambda receipt: self.host.record(job_id, receipt)))
            self.job = _Active(scope, key, monotonic() + self.job_seconds, stack.pop_all(), dispatch, profile)

    def active(self, key):
        if not self.job or self.job.key is not key:
            return False
        if monotonic() < self.job.deadline and self.vault.current(*self.job.scope) == self.job.profile:
            return True
        self._end('job')
        return False

    def action(self, key, command):
        if not self.job or self.job.key is not key:
            raise LoginRequired()
        try:
            frame = self.job.value(command)
            if not self.active(key):
                raise LoginRequired()
            return frame
        except Exception:
            self._end('job')
            raise

    def release(self, key):
        if self.job and self.job.key is key:
            self._end('job')

    def tick(self):
        now = monotonic()
        # Retry interrupted teardown before allowing another login or job.
        if not self.login and self.host.sign_in._contexts:
            self.host.sign_in.close()
        if not self.job and self.host.runs._contexts:
            self.host.runs.close()
        if self.login and (now >= self.login.deadline or self.login.value.page.is_closed()):
            self._end('login')
        if self.job and now >= self.job.deadline:
            self._end('job')
        if now >= self.next_check:
            self.next_check = now + 1
            self.host.sign_in.cleanup()
            self.host.runs.cleanup()
            if self.job:
                self.active(self.job.key)

    def close(self):
        with ExitStack() as stack:
            stack.callback(self._end, 'job')
            stack.callback(self._end, 'login')


class _Binding:
    def __init__(self, provider, key):
        self._provider, self._key = provider, key

    def action(self, data):
        return self._provider._call(_Broker.action, self._key, data)

    def active(self):
        return self._provider._call(_Broker.active, self._key)

    def close(self):
        self._provider._call(_Broker.release, self._key)


class BrowserProvider:
    """Synchronous host API. No browser objects or vault handles cross the queue."""
    def __init__(self, factory, *, login_seconds=300, job_seconds=600, profile_seconds=3600):
        limits = (_ttl(login_seconds, 600), _ttl(job_seconds, 600),
                  _ttl(profile_seconds, MAX_PROFILE_SECONDS))
        self._queue, self._lock = Queue(), Lock()
        self._closed = self._failed = False
        ready = Future()
        self._thread = Thread(target=self._serve, args=(factory, limits, ready), daemon=True)
        self._thread.start()
        ready.result()

    def _serve(self, factory, limits, ready):
        response = ready
        try:
            with factory() as host, ExitStack() as stack:
                stack.callback(host.sign_in.close)
                stack.callback(host.runs.close)
                broker = _Broker(host, *limits)
                stack.callback(broker.close)
                broker.tick()
                ready.set_result(None)
                while True:
                    try:
                        task = self._queue.get(timeout=0.05 if broker.login else 0.5)
                    except Empty:
                        if broker.login:
                            # Pump sync Playwright route callbacks during human sign-in.
                            try:
                                broker.login.value.page.wait_for_timeout(25)
                            except Exception:
                                broker._end('login')
                        broker.tick()
                        continue
                    if task is None:
                        break
                    response, operation, args = task
                    broker.tick()
                    try:
                        response.set_result(operation(broker, *args))
                    except LoginRequired:
                        response.set_exception(LoginRequired())
                    except Exception:
                        response.set_exception(VaultError('Browser operation unavailable'))
                    del task, args
                    response = ready
        except Exception:
            self._failed = True
        finally:
            with self._lock:
                self._closed = True
                if not response.done():
                    response.set_exception(VaultError('Browser host unavailable'))
                while not self._queue.empty():
                    pending = self._queue.get()
                    if pending:
                        pending[0].set_exception(VaultError('Browser host unavailable'))

    def _call(self, operation, *args):
        response = Future()
        with self._lock:
            if self._closed:
                raise VaultError('Browser host unavailable')
            self._queue.put((response, operation, args))
        return response.result()

    def connect(self, owner, origin, *, opt_in=False):
        return self._call(_Broker.connect, owner, origin, opt_in)

    def save(self, owner, login_id, *, consent=False):
        return self._call(_Broker.save, owner, login_id, consent)

    def abort(self, owner, login_id):
        return self._call(_Broker.abort, owner, login_id)

    def status(self, owner, origin):
        return self._call(_Broker.status, owner, origin)

    def revoke(self, owner, origin):
        return self._call(_Broker.revoke, owner, origin)

    def bind(self, owner, job_id, origin):
        key = object()
        self._call(_Broker.bind, owner, job_id, origin, key)
        return _Binding(self, key)

    def close(self):
        with self._lock:
            if not self._closed:
                self._closed = True
                self._queue.put(None)
        self._thread.join()
        if self._failed:
            raise VaultError('Browser shutdown unverified')
