"""Trusted screen controls for a single authorized test browser.

A host passes validated JSON actions across the job boundary and returns only
the requested screen. Keep this object, the Playwright handles, sign-in UI,
policy and receipt sink in the trusted provider. Network and read-only policy
must be installed by BrowserSessions.prepare before the first page load.
"""
import hashlib
from contextlib import contextmanager
from urllib.parse import urlsplit

from browser_session import LoginRequired


class ScreenError(ValueError):
    """The public error does not contain a URL, page text or account details."""


def _action(data):
    if type(data) is not dict:
        raise ScreenError('Expected a screen action')
    op = data.get('action')
    if op == 'observe' and len(data) == 1:
        return op
    if op == 'scroll' and len(data) == 2 and type(data.get('dy')) is int and 0 < abs(data['dy']) <= 1200:
        return op
    if op == 'click' and len(data) == 3 and all(type(data.get(k)) is int and data[k] >= 0 for k in ('x', 'y')):
        return op
    raise ScreenError('Unsupported screen action')


@contextmanager
def open_window(sessions, owner, profile, origin, *, permit, record, limit=200):
    """Yield a bounded dispatcher. Only the frame bytes cross back to the job.

    The host determines the owner and profile from the job. permit(page)
    explicitly approves a shareable page, including its contents. record()
    receives the action and frame digest for correlation with the independent
    desktop recording. A click is never a claim of a successful business action.
    """
    if not callable(permit) or not callable(record) or type(limit) is not int or not 1 <= limit <= 1000:
        raise ScreenError('Missing screen policy')
    active = True
    count = 0
    with sessions.open(owner, profile, origin) as page:
        def require_access():
            sessions.cleanup()
            if not active or page.is_closed() or not sessions.status(owner, profile):
                raise LoginRequired()
            address = urlsplit(page.url)
            if (address.scheme + '://' + address.netloc != origin or page.context.pages != [page]
                    or permit(page) is not True):
                raise LoginRequired()

        def dispatch(data):
            nonlocal active, count
            if not active or count >= limit:
                raise ScreenError('Screen session closed')
            op = _action(data)
            count += 1
            try:
                require_access()
                if op == 'click':
                    size = page.viewport_size
                    if not size or data['x'] >= size['width'] or data['y'] >= size['height']:
                        raise ScreenError('Click outside the viewport')
                    page.mouse.click(data['x'], data['y'])
                elif op == 'scroll':
                    page.mouse.wheel(0, data['dy'])
                # A click can commit a navigation during capture. Discard a
                # stale frame and re-check the new page. Never replay the input.
                for _ in range(3):
                    require_access()
                    current = page.url
                    try:
                        frame = page.screenshot(type='png', full_page=False, timeout=5000)
                    except Exception:
                        if page.url == current:
                            raise
                        continue
                    require_access()
                    if current == page.url and frame:
                        break
                else:
                    raise ScreenError('Unstable browser frame')
                receipt = {'step': count, 'action': op, 'frame_sha256': hashlib.sha256(frame).hexdigest()}
                if record(receipt) is not True:
                    raise ScreenError('Screen receipt unavailable')
                return frame
            except LoginRequired:
                active = False
                raise
            except Exception:
                active = False
                raise ScreenError('Screen action unavailable') from None
        try:
            yield dispatch
        finally:
            active = False
