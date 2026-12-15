"""Trusted, synchronous browser service for explicitly authorized test accounts.

Keep the browser, sign-in UI, callbacks, page and vault entirely outside the
candidate. prepare(context, origin) must enforce the transport policy and
return True before navigation. verify(page, owner, origin) must confirm the
expected account. Run cleanup on each browser thread while jobs are live
to apply expiry and revocations made by other service instances.
"""
import json
from contextlib import contextmanager
from inspect import iscoroutine
from urllib.parse import urlsplit

from browser_vault import MAX_PROFILE_SECONDS, VaultError, _origin, _owner, _ttl


class LoginRequired(VaultError):
    def __init__(self):
        super().__init__('Browser sign-in required')


def _pair(item):
    return (isinstance(item, dict) and isinstance(item.get('name'), str)
            and bool(item['name']) and isinstance(item.get('value'), str))


def _on_site(page, origin):
    url = urlsplit(page.url)
    return url.scheme + '://' + url.netloc == origin


def _validate(state, origin):
    """Allow only the supported subset of Playwright's storage_state format."""
    if not isinstance(state, dict) or set(state) != {'cookies', 'origins'}:
        raise VaultError('Unsupported browser state')
    cookies, origins = state['cookies'], state['origins']
    if not isinstance(cookies, list) or not isinstance(origins, list) or len(origins) > 1:
        raise VaultError('Unsupported browser state')
    host = urlsplit(origin).hostname
    for item in cookies:
        if (not _pair(item) or set(item) != {'name', 'value', 'domain', 'path', 'expires',
                                             'secure', 'httpOnly', 'sameSite'}
                or item['domain'] != host or item['secure'] is not True or item['httpOnly'] is not True
                or item['sameSite'] not in ('Strict', 'Lax') or not isinstance(item['path'], str)
                or not item['path'].startswith('/') or type(item['expires']) not in (int, float)
                or not (item['expires'] == -1 or 0 < item['expires'] < float('inf'))):
            raise VaultError('Unsupported browser cookie scope')
    storage = []
    if origins:
        site = origins[0]
        if (not isinstance(site, dict) or set(site) != {'origin', 'localStorage'}
                or site['origin'] != origin or not isinstance(site['localStorage'], list)):
            raise VaultError('Unsupported browser storage scope')
        storage = site['localStorage']
        if not all(_pair(item) and set(item) == {'name', 'value'} for item in storage):
            raise VaultError('Unsupported browser storage')
    if not cookies and not storage:
        raise LoginRequired()


class _SignIn:
    def __init__(self, page, save):
        self.page = page
        self._save = save

    def save(self):
        if self._save is None:
            raise VaultError('Sign-in is closed')
        profile_id = self._save()
        self._save = None
        return profile_id


class BrowserSessions:
    def __init__(self, vault, browser, *, allowed_origins, prepare, verify):
        self._vault, self._browser = vault, browser
        self._allowed = frozenset(_origin(site) for site in allowed_origins)
        if not self._allowed or not callable(prepare) or not callable(verify):
            raise VaultError('Missing browser policy')
        self._prepare, self._verify = prepare, verify
        self._contexts = {}

    def _authorize(self, owner, origin):
        _owner(owner)
        if _origin(origin) not in self._allowed:
            raise VaultError('Browser origin not authorized')

    def _close(self, context):
        if context in self._contexts:
            try:
                context.close()
            except Exception:
                raise VaultError('Browser cleanup unverified') from None
            del self._contexts[context]

    @contextmanager
    def _context(self, origin, state=None):
        try:
            context = self._browser.new_context(service_workers='block', accept_downloads=False,
                                                storage_state=state)
        except Exception:
            raise VaultError('Browser startup failed') from None
        self._contexts[context] = None
        try:
            try:
                prepared = self._prepare(context, origin)
                if prepared is not True:
                    if iscoroutine(prepared):
                        prepared.close()
                    raise ValueError()
                page = context.new_page()
                page.goto(origin, wait_until='domcontentloaded')
            except Exception:
                raise VaultError('Browser navigation unavailable') from None
            yield context, page
        finally:
            self._close(context)

    def _checked_state(self, context, page, owner, origin):
        if context not in self._contexts:
            raise VaultError('Browser context closed')
        try:
            authorized = (_on_site(page, origin) and self._verify(page, owner, origin) is True
                          and _on_site(page, origin))
        except Exception:
            raise VaultError('Browser account check unavailable') from None
        if not authorized:
            raise LoginRequired()
        try:
            state = context.storage_state()
        except Exception:
            raise VaultError('Browser state unavailable') from None
        _validate(state, origin)
        return state

    @contextmanager
    def connect(self, owner, origin, *, opt_in=False, ttl_seconds=3600):
        """Open an empty, dedicated owner-only sign-in. Saving is explicit."""
        if opt_in is not True:
            raise VaultError('Explicit test account authorization required')
        self._authorize(owner, origin)
        _ttl(ttl_seconds, MAX_PROFILE_SECONDS)
        with self._context(origin) as (context, page):
            if not _on_site(page, origin):
                raise LoginRequired()

            def save():
                state = self._checked_state(context, page, owner, origin)
                raw = json.dumps(state, allow_nan=False, separators=(',', ':')).encode()
                profile_id = self._vault.put(owner, origin, raw, ttl_seconds)
                self._contexts[context] = (owner, profile_id)
                return profile_id

            login = _SignIn(page, save)
            try:
                yield login
            finally:
                login._save = None

    def status(self, owner, profile_id):
        return self._vault.status(owner, profile_id)

    def _require(self, owner, profile_id, origin):
        status = self.status(owner, profile_id)
        if not status or status['origin'] != origin:
            raise LoginRequired()

    @contextmanager
    def open(self, owner, profile_id, origin):
        """Redeem once, validate in a fresh context, discard all run-time changes."""
        self._authorize(owner, origin)
        self._require(owner, profile_id, origin)
        lease = self._vault.acquire(owner, profile_id, origin)
        raw = self._vault.consume(owner, lease, origin)
        try:
            state = json.loads(raw)
        except (ValueError, RecursionError):
            raise VaultError('Unsupported browser state') from None
        _validate(state, origin)
        with self._context(origin, state) as (context, page):
            self._contexts[context] = (owner, profile_id)
            try:
                self._checked_state(context, page, owner, origin)
            except LoginRequired:
                self.revoke(owner, profile_id)
                raise
            self._require(owner, profile_id, origin)
            yield page

    def _close_matching(self, matches):
        failed = False
        for context, binding in list(self._contexts.items()):
            try:
                close = matches(binding)
            except VaultError:
                # An unverified profile cannot stay live. Check the others too.
                close = failed = True
            if close:
                try:
                    self._close(context)
                except VaultError:
                    failed = True
        if failed:
            raise VaultError('Browser cleanup unverified')

    def revoke(self, owner, profile_id):
        try:
            return self._vault.revoke(owner, profile_id)
        finally:
            self._close_matching(lambda binding: binding == (owner, profile_id))

    def cleanup(self):
        try:
            removed = self._vault.cleanup()
        except VaultError:
            self._close_matching(lambda binding: binding is not None)
            raise
        self._close_matching(lambda binding: binding and self.status(*binding) is None)
        return removed

    def close(self):
        """Close all local contexts, leaving the provider-owned browser intact."""
        self._close_matching(lambda binding: True)
