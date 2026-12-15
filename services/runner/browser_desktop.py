"""Operator entry point for two already-provisioned private Linux X11 displays.

Supply a dedicated, owner-only sign-in desktop and an isolated worker desktop.
Both must allow this local OS user to connect without inherited environment
settings. The operator supplies network restrictions and explicit account and
visible-content checks. Only attach the yielded BrowserAccess to the runner.
"""
import json
import re
import stat
import subprocess
import sys
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from browser_access import BrowserAccess, MAX_MOVIE
from browser_provider import BrowserHost, BrowserProvider
from browser_session import BrowserSessions
from browser_vault import BrowserVault, _origin


def _display(display):
    # Two screens on one X server are not isolated desktops.
    match = type(display) is str and re.fullmatch(r':(0|[1-9][0-9]{0,4})(?:\.0)?', display)
    if not match:
        raise ValueError('Expected a local X11 display')
    try:
        info = (Path('/tmp/.X11-unix') / ('X' + match[1])).lstat()
    except OSError:
        raise ValueError('Private display unavailable') from None
    if not stat.S_ISSOCK(info.st_mode):
        raise ValueError('Private display unavailable')
    return info.st_dev, info.st_ino


def _env(home, display):
    return dict(DISPLAY=display, HOME=str(home), TMPDIR=str(home),
                PATH='/usr/local/bin:/usr/bin:/bin', LANG='C.UTF-8')


def _playwright():
    from playwright.sync_api import sync_playwright
    return sync_playwright()


class _Capture:
    """One worker recorder at a time. Never mutate the runner's process environment."""
    def __init__(self, recorder, display, socket):
        self.script = Path(recorder.__file__).resolve(strict=True)
        self.display, self.socket = display, socket
        self.lock, self.active, self.closed = Lock(), None, False

    def _run(self, action, root):
        # Use the existing desktop_recorder CLI so ffmpeg and ffprobe cannot
        # inherit the control plane's credentials, even in concurrent requests.
        try:
            result = subprocess.run(
                [sys.executable, '-I', '-B', str(self.script), action, str(root)],
                env=_env(root.parent, self.display), cwd=root.parent, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=30)
            if action == 'stop':
                return json.loads(result.stdout)
        except (OSError, subprocess.SubprocessError, ValueError):
            raise ValueError('Private display recording failed') from None

    def start(self, job_id):
        with self.lock:
            if self.closed or self.active or _display(self.display) != self.socket:
                raise ValueError('Worker recorder unavailable')
            directory = TemporaryDirectory(prefix='edd-capture-')
            root = Path(directory.name)/'capture'
            try:
                self._run('prepare', root)
                self._run('start', root)
            except BaseException:
                try:
                    if (root/'capture.json').is_file():
                        self._run('stop', root)
                finally:
                    directory.cleanup()
                raise
            self.active = directory
            return lambda: self.stop(directory)

    def stop(self, directory):
        with self.lock:
            if self.active is not directory:
                raise ValueError('Recorder already closed')
            return self._finish()

    def _finish(self):
        directory, self.active = self.active, None
        with directory:
            root = Path(directory.name)/'capture'
            metadata = self._run('stop', root)
            movie = root/'desktop.mp4'
            try:
                info = movie.lstat()
                if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_MOVIE:
                    raise ValueError('Invalid worker recording')
                return movie.read_bytes(), metadata
            except OSError:
                raise ValueError('Worker recording unavailable') from None

    def close(self):
        with self.lock:
            self.closed = True
            if self.active:
                self._finish()


@contextmanager
def private_access(owner, state_dir, key, origins, owner_display, worker_display, executable_path, *,
                   prepare_login, prepare_run, verify, permit, record, recorder):
    """Yield a private browser endpoint. recorder is the desktop_recorder module.

    prepare_login(context, origin) and prepare_run(context, origin) install the
    two policies before navigation. verify(page, owner, origin), permit(page)
    and record(job_id, receipt) must explicitly return True on success.
    """
    login_socket, worker_socket = _display(owner_display), _display(worker_display)
    sites = frozenset(_origin(site) for site in origins)
    if (login_socket == worker_socket or type(owner) is not bytes or len(owner) != 32
            or not sites or not Path(executable_path).is_absolute()
            or not all(map(callable, (prepare_login, prepare_run, verify, permit, record)))):
        raise ValueError('Invalid private desktop configuration')

    @contextmanager
    def factory():
        vault = BrowserVault(state_dir, key)
        with _playwright() as driver, ExitStack() as stack:
            def service(display, prepare):
                home = stack.enter_context(TemporaryDirectory(prefix='edd-browser-'))
                browser = driver.chromium.launch(executable_path=str(executable_path), headless=False,
                                                 env=_env(home, display))
                stack.callback(browser.close)
                return BrowserSessions(vault, browser, allowed_origins=sites, prepare=prepare, verify=verify)

            yield BrowserHost(service(owner_display, prepare_login), service(worker_display, prepare_run),
                              permit, record)

    with ExitStack() as stack:
        capture = _Capture(recorder, worker_display, worker_socket)
        stack.callback(capture.close)
        provider = BrowserProvider(factory)
        stack.callback(provider.close)
        yield BrowserAccess(provider, owner, sites, capture.start)
