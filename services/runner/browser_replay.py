"""Interactive replay of reviewed, public, single-origin GET fixtures.

Run a dedicated sync Playwright browser in a VM with networking disabled.
Routing and offline mode are defense in depth, not an egress boundary. Keep
the browser/page handles on the trusted side. Never supply profiles, secrets,
private bodies or raw captures. The caller must review fixture contents and
obtain opt-in. Only the HTTP responses are deterministic, not JS time/randomness.
Replay cannot establish current site behavior or satisfy a live visit.
"""

import re
from concurrent.futures import CancelledError
from contextlib import contextmanager
from dataclasses import dataclass
from types import MappingProxyType


class ReplayError(ValueError):
    """Invalid bundle or unrecorded traffic. Do not log request details."""


_LABEL = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
_ORIGIN = re.compile(rf'https://(?:{_LABEL}\.)+[a-z]{{2,63}}')
# Deliberately narrow public slugs and search/pagination parameters.
_SLUG = r'[a-zA-Z0-9_~-][a-zA-Z0-9_.~-]*'
_PATH = re.compile(rf'/(?:{_SLUG}/)*(?:{_SLUG})?')
_TYPES = ('text/html', 'text/plain', 'text/css', 'text/javascript',
          'application/javascript', 'application/json')
_PUBLIC_HEADERS = frozenset({
    'accept', 'accept-encoding', 'accept-language', 'cache-control', 'connection',
    'dnt', 'host', 'origin', 'pragma', 'priority', 'referer', 'sec-gpc',
    'upgrade-insecure-requests', 'user-agent',
})
_CSP = ("default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
        "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; "
        "worker-src 'none'")


def _public_url(origin, url):
    if len(url) > 2048 or not url.startswith(origin + '/'):
        return False
    path, separator, query = url[len(origin):].partition('?')
    if not _PATH.fullmatch(path):
        return False
    if not separator:
        return True
    fields = query.split('&')
    return (len({item.partition('=')[0] for item in fields}) == len(fields)
            and all(re.fullmatch(r'q=(?:[a-zA-Z0-9._~+-]|%20)+|page=[0-9]+', field)
                    for field in fields))


@dataclass(frozen=True, repr=False)
class PublicReplay:
    """Rows are (method, absolute URL, MIME type, UTF-8 text), always HTTP 200."""
    _responses: MappingProxyType

    def __init__(self, origin, rows, *, opt_in=False):
        if opt_in is not True:
            raise ReplayError('Public replay authorization required')
        if (type(origin) is not str or len(origin) > 261 or not _ORIGIN.fullmatch(origin)
                or type(rows) not in (list, tuple) or not 1 <= len(rows) <= 256):
            raise ReplayError('Invalid public replay bundle')
        responses = {}
        size = 0
        for row in rows:
            if (type(row) not in (list, tuple) or len(row) != 4
                    or any(type(value) is not str for value in row)):
                raise ReplayError('Invalid replay row')
            method, url, mime, body = row
            if (method != 'GET' or not _public_url(origin, url) or mime not in _TYPES
                    or (method, url) in responses):
                raise ReplayError('Unsupported or duplicate replay row')
            try:
                size += len(body.encode('utf-8'))
            except UnicodeEncodeError:
                raise ReplayError('Invalid replay text') from None
            if size > 4 << 20:
                raise ReplayError('Replay bundle too large')
            responses[method, url] = (mime, body)
        object.__setattr__(self, '_responses', MappingProxyType(responses))

    @contextmanager
    def trial(self, browser):
        """Yield an initially blank page. Any rejected route invalidates the trial."""
        blocked = False

        def reject_socket(socket):
            nonlocal blocked
            blocked = True
            socket.close(code=1008)

        def respond(route):
            nonlocal blocked
            try:
                request = route.request
                mime, body = self._responses[request.method, request.url]
                headers = {name.lower() for name in request.all_headers()}
                if (request.redirected_from is not None or request.post_data_buffer is not None
                        or any(not name.startswith(('sec-ch-', 'sec-fetch-'))
                               for name in headers - _PUBLIC_HEADERS)):
                    raise ReplayError('Unsupported replay request')
                route.fulfill(status=200, body=body, headers={
                    'content-type': mime + '; charset=utf-8', 'cache-control': 'no-store',
                    'content-security-policy': _CSP, 'x-content-type-options': 'nosniff',
                    'referrer-policy': 'no-referrer',
                })
            except Exception:
                blocked = True
                route.abort('blockedbyclient')

        context = browser.new_context(offline=True, service_workers='block',
                                      accept_downloads=False, storage_state=None)
        interruption = None
        try:
            context.route('**/*', respond)
            context.route_web_socket('**/*', reject_socket)
            yield context.new_page()
        except BaseException as error:
            # Preserve cancellation and process control even if a route failed.
            if not isinstance(error, Exception) or isinstance(error, CancelledError):
                interruption = error
            raise
        finally:
            try:
                context.close()
            except Exception:
                if interruption is None:
                    raise ReplayError('Replay cleanup unverified') from None
                if hasattr(interruption, 'add_note'):
                    interruption.add_note('Replay cleanup unverified')
            if blocked and interruption is None:
                raise ReplayError('Replay request blocked') from None
