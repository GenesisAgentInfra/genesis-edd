"""Credential-separated client for the Genesis runner. Standard library only."""
import errno
import io
import gzip
import hashlib
import importlib.util
import json
import os
import re
import stat
import math
import subprocess
import sys
import tempfile
import tarfile
import time
from http.client import IncompleteRead
from ssl import SSLEOFError
from pathlib import Path, PurePosixPath
from socket import EAI_AGAIN, gaierror, timeout as SocketTimeout
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlsplit, urlencode
from urllib.error import HTTPError, URLError

MAX = 32 << 20
MAX_RESULT = 128 << 20
RECOVERY = '/v1/jobs/recovery'
GUARDED = '/v1/jobs/guarded'
GUARD = re.compile(r'g1\.[0-9]{1,12}\.[a-f0-9]{32}\.[a-f0-9]{64}')
CLOUD_SESSION_TTL = 7 * 24 * 3600
CLOUD_CLOCK_SKEW = 100
DEFAULT_CLOUD_ORIGIN = 'https://genesis-runner-production.up.railway.app'
GITHUB_DEVICE_URL = 'https://github.com/login/device/code'
GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token'
HERE = Path(__file__).resolve().parent

# Resolve siblings from the installed client, never from the project or PYTHONPATH.
_file_spec = importlib.util.spec_from_file_location('cloud_files', HERE/'cloud_files.py')
files = importlib.util.module_from_spec(_file_spec)
_file_spec.loader.exec_module(files)
INTERRUPTED = (ConnectionError,TimeoutError,SocketTimeout,IncompleteRead,SSLEOFError)


class RunnerTransportError(RuntimeError):
    """Only the status code or error type is safe to include in diagnostics."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def profile_path():
    name = 'runner.dpapi' if files.WINDOWS else 'runner.json'
    return Path.home()/'.config/genesis-edd'/name


def runner_profile():
    if os.getenv('GENESIS_EDD_RUNNER_URL') or os.getenv('GENESIS_EDD_RUNNER_TOKEN'):
        return dict(url=os.environ['GENESIS_EDD_RUNNER_URL'], ticket=os.environ['GENESIS_EDD_RUNNER_TOKEN'])
    with files.read_file(profile_path(), private=True) as stream:
        payload = stream.read(65537)
    if len(payload) > 65536:
        raise ValueError('Invalid Cloud profile')
    if files.WINDOWS:
        payload = files.native.profile_bytes(payload, decrypt=True)
    return json.loads(payload)


def access():
    cfg = runner_profile()
    return cfg['url'], cfg['ticket']


def valid_origin(origin):
    if (not isinstance(origin, str)
            or not re.fullmatch(r'https://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?', origin)):
        raise ValueError('Expected a trusted HTTPS origin')
    parsed = urlsplit(origin)
    if not parsed.hostname or parsed.port == 0:
        raise ValueError('Expected a trusted HTTPS origin')
    return origin


def cloud_origin(value=None):
    origin = value or os.getenv('GENESIS_EDD_CLOUD_URL') or DEFAULT_CLOUD_ORIGIN
    return valid_origin(origin.rstrip('/'))


def http_json(url, *, data=None, headers=None, timeout=15):
    request_headers = {'Accept': 'application/json', 'User-Agent': 'Genesis-EDD'}
    request_headers.update(headers or {})
    raw = urlencode(data).encode() if data is not None else None
    if raw is not None:
        request_headers['Content-Type'] = 'application/x-www-form-urlencoded'
    req = Request(url, data=raw, headers=request_headers, method='POST' if raw is not None else 'GET')
    try:
        with build_opener(NoRedirect).open(req, timeout=timeout) as response:
            if response.status != 200:
                raise ValueError('Remote authentication request failed')
            body = response.read(16385)
    except (HTTPError, URLError, TimeoutError, SocketTimeout):
        raise ValueError('Remote authentication request failed') from None
    if len(body) > 16384:
        raise ValueError('Remote authentication response too large')
    try:
        value = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ValueError('Remote authentication response invalid') from None
    if not isinstance(value, dict):
        raise ValueError('Remote authentication response invalid')
    return value


def save_runner_profile(origin, ticket, login):
    target = profile_path()
    directory = target.parent
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    files.check_directory(directory)
    if not files.WINDOWS:
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
            raise ValueError('Cloud config directory is not owner-controlled')
        os.chmod(directory, 0o700)
    payload = (json.dumps({'url': origin, 'ticket': ticket, 'login': login}, sort_keys=True) + '\n').encode()
    if files.WINDOWS:
        payload = files.native.profile_bytes(payload)
    files.atomic_write(target, payload)


def cloud_login(origin):
    if os.getenv('GENESIS_EDD_RUNNER_URL') or os.getenv('GENESIS_EDD_RUNNER_TOKEN'):
        raise ValueError('Unset GENESIS_EDD_RUNNER_URL and GENESIS_EDD_RUNNER_TOKEN before signing in')
    origin = cloud_origin(origin)
    config = request('GET', '/v1/auth/config', runner=(origin, 'public'))
    client_id = config.get('github_client_id') if isinstance(config, dict) else None
    if (not isinstance(config, dict) or config.get('status') != 'available'
            or not isinstance(client_id, str)
            or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.]{6,62}[A-Za-z0-9]', client_id)):
        raise ValueError('Genesis Cloud self-service sign-in is not configured')
    device = http_json(GITHUB_DEVICE_URL, data={'client_id': client_id, 'scope': 'read:user'})
    device_code, user_code = device.get('device_code'), device.get('user_code')
    verification_uri = device.get('verification_uri')
    expires_in, interval = device.get('expires_in'), device.get('interval', 5)
    if (not isinstance(device_code, str) or not isinstance(user_code, str)
            or verification_uri != 'https://github.com/login/device'
            or type(expires_in) is not int or not 30 <= expires_in <= 1800
            or type(interval) is not int or not 1 <= interval <= 30):
        raise ValueError('GitHub device authorization could not be started')
    print('Signing in to ' + origin, file=sys.stderr)
    print('Open https://github.com/login/device and enter this one-time code:', file=sys.stderr)
    print(user_code, file=sys.stderr, flush=True)
    deadline = time.monotonic() + expires_in
    token = None
    while time.monotonic() < deadline:
        time.sleep(interval)
        result = http_json(GITHUB_TOKEN_URL, data={
            'client_id': client_id,
            'device_code': device_code,
            'grant_type': 'urn:ietf:params:oauth:grant-type:device_code',
        })
        if isinstance(result.get('access_token'), str):
            if result.get('scope') != 'read:user':
                raise ValueError('GitHub returned unexpected permissions')
            token = result['access_token']
            break
        error = result.get('error')
        if error == 'authorization_pending':
            continue
        if error == 'slow_down':
            interval += 5
            continue
        if error in ('access_denied', 'expired_token'):
            raise ValueError('GitHub device authorization was not completed')
        raise ValueError('GitHub device authorization failed')
    if token is None:
        raise ValueError('GitHub device authorization expired')
    session = request('POST', '/v1/auth/exchange', json.dumps({'github_token': token}).encode(),
                      runner=(origin, 'public'), timeout=30)
    now = time.time()
    if (not isinstance(session, dict) or not isinstance(session.get('ticket'), str)
            or not re.fullmatch(r'[0-9]{10}\.[1-9][0-9]{0,19}\.[a-f0-9]{32}\.[a-f0-9]{64}', session['ticket'])
            or not isinstance(session.get('login'), str)
            or not re.fullmatch(r'[A-Za-z0-9-]{1,39}', session['login'])
            or type(session.get('expires_at')) is not int
            or session['expires_at'] != int(session['ticket'].split('.', 1)[0])
            or not now < session['expires_at'] <= now + CLOUD_SESSION_TTL + CLOUD_CLOCK_SKEW):
        raise ValueError('Genesis Cloud returned an invalid session')
    save_runner_profile(origin, session['ticket'], session['login'])
    return {'status': 'authenticated', 'login': session['login'], 'expires_at': session['expires_at']}


def cloud_status():
    try:
        profile = runner_profile()
        origin, ticket = profile['url'], profile['ticket']
        valid_origin(origin)
        if not isinstance(ticket, str) or not ticket.strip():
            return {'status': 'not_authenticated'}
        stamp = ticket.split('.', 1)[0]
        expiry = int(stamp) if stamp.isdigit() else None
        if expiry is not None and expiry <= time.time():
            return {'status': 'expired', 'url': origin, 'expires_at': expiry}
        return {'status': 'authenticated', 'login': profile.get('login'), 'url': origin, 'expires_at': expiry}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, json.JSONDecodeError):
        return {'status': 'not_authenticated'}


def cloud_logout():
    if os.getenv('GENESIS_EDD_RUNNER_URL') or os.getenv('GENESIS_EDD_RUNNER_TOKEN'):
        raise ValueError('Unset GENESIS_EDD_RUNNER_URL and GENESIS_EDD_RUNNER_TOKEN to log out this shell')
    file = profile_path()
    try:
        files.check_directory(file.parent)
        info = file.lstat()
        if files.linked(file) or not stat.S_ISREG(info.st_mode) or (not files.WINDOWS and info.st_uid != os.getuid()):
            raise ValueError('Runner profile is not an owner-controlled file')
        file.unlink()
    except FileNotFoundError:
        pass
    return {'status': 'logged_out'}


def request(method, path, body=None, *, screen=None, runner=None, timeout=60, metadata=None):
    origin, ticket = runner if runner is not None else access()
    # Both the API and the desktop must use the exact configured HTTPS
    # origin. Reject ambiguous authorities before either URL parser sees it.
    valid_origin(origin)
    headers = {'Authorization':'Bearer '+ticket.strip(), 'Content-Type':'application/gzip'}
    if metadata is not None:
        if method == 'GET' and path == RECOVERY:
            if not set(metadata) <= {'X-Genesis-Fingerprint', 'Idempotency-Key'}:
                raise ValueError('Invalid recovery metadata')
        elif method != 'POST' or path not in ('/v1/jobs', GUARDED):
            raise ValueError('Invalid job metadata destination')
        headers.update(metadata)
    if screen:
        if path != '/v1/browser/jobs' or method != 'POST':
            raise ValueError('Invalid screen request')
        headers.update({'X-Genesis-Browser-Origin':screen, 'X-Genesis-Screen-Consent':'yes'})
    elif path.startswith(('/v1/browser/', '/v1/auth/')) or path.endswith('/model-key'):
        headers['Content-Type']='application/json'
    if path in ('/v1/auth/config', '/v1/auth/exchange'):
        # Older runners ignore this capability and still issue one-hour tickets.
        headers['X-Genesis-Session-TTL'] = str(CLOUD_SESSION_TTL)
    req = Request(origin+path,body,headers,method=method)
    limit = MAX_RESULT if path.endswith(('/result','/screen')) else MAX
    if path.startswith('/v1/replays/'):
        limit = 512 << 10
    if path.startswith('/v1/quota?') or path == RECOVERY:
        limit = 4096
    if path == '/v1/catalog':
        limit = 1 << 20
    if path.startswith(('/v1/browser/', '/v1/auth/')) or path.endswith('/model-key') or path=='/healthz':
        limit = 8192
    # Retry reads only. A lost POST reply may already have started a VM.
    attempts = 1
    # Only a known job's status and artifact get a longer backoff. Share one
    # time budget here; polling, downloads and reconciliation must not stack
    # their own retry loops or change admission and model handoff semantics.
    job_read = method == 'GET' and re.fullmatch(r'/v1/jobs/[a-f0-9]{32}(?:/result)?', path) is not None
    status_read = job_read and not path.endswith('/result')
    if job_read:
        attempts = 5
        deadline = time.monotonic() + timeout
    elif method == 'GET' and (path.startswith('/v1/jobs/') or path == '/healthz'):
        attempts = 3
    elif method == 'GET' and path == '/v1/catalog':
        attempts = 2
    remaining = 5 if path == '/v1/catalog' else 8 if path.startswith('/v1/replays/') else timeout
    for attempt in range(attempts):
        delay = 0.5 * (2 ** attempt if job_read else attempt + 1)
        # A hanging status lookup should leave time to reconnect. A large
        # artifact can use all the remaining time on its first transfer.
        socket_timeout = min(10, remaining) if status_read else remaining
        try:
            with build_opener(NoRedirect).open(req, timeout=socket_timeout) as response:
                length = response.headers.get('Content-Length')
                if length is not None and int(length)>limit:
                    raise ValueError('Response too large')
                result = response.read(limit+1)
                if len(result)>limit:
                    raise ValueError('Response too large')
                # A bounded read can return early on disconnect without raising.
                if (length is not None and len(result)<int(length)) or (job_read and length is None and not result):
                    raise IncompleteRead(b'')
                if path.startswith('/v1/quota?') or path == RECOVERY or status_read:
                    return cloud_json(result)
                return result if path.endswith(('/result','/screen')) else json.loads(result)
        except HTTPError as exc:
            # Classify only the runner's exact admission refusal. A generic
            # proxy 429, partial response or lost reply is not a receipt.
            if path == RECOVERY and exc.code == 404 and 'Idempotency-Key' not in (metadata or {}):
                exc.close()
                return None  # pre-upgrade runner: single POST, never infer a negative
            if method == 'POST' and path in ('/v1/jobs', GUARDED) and exc.code == 429:
                try:
                    raw = exc.read(1025)
                    length = exc.headers.get('Content-Length') if exc.headers else None
                    if (len(raw) <= 1024 and (length is None or int(length) == len(raw))
                            and cloud_json(raw) == {'error': 'self_service_hourly_limit'}):
                        raise HourlyLimit() from None
                finally:
                    exc.close()
            transient = exc.code in (500, 502, 503, 504) or (job_read and exc.code in (408, 429))
            if job_read and transient and exc.headers:
                retry_after = exc.headers.get('Retry-After')
                if retry_after is not None:
                    # Do not retry early on an unrecognized or distant date.
                    delay = max(delay, int(retry_after)) if re.fullmatch('[0-9]{1,6}', retry_after) else timeout
            message = 'Genesis runner HTTP '+str(exc.code)
            if exc.fp is not None:
                exc.close()
        except (OSError, *INTERRUPTED) as exc:
            if not job_read and not isinstance(exc, (URLError, *INTERRUPTED)):
                raise
            cause = exc.reason if isinstance(exc,URLError) else exc
            transient = (isinstance(cause,INTERRUPTED) or
                         isinstance(cause,gaierror) and cause.errno==EAI_AGAIN or
                         job_read and isinstance(cause, OSError) and cause.errno in
                         (errno.ENETDOWN, errno.ENETUNREACH, errno.EHOSTUNREACH))
            message = 'Genesis runner connection failed: '+type(cause).__name__
        if not transient or attempt + 1 == attempts or (job_read and time.monotonic() + delay >= deadline):
            break
        time.sleep(delay)
        if job_read:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
    error = RunnerTransportError(message)
    error.transient = transient
    raise error from None


def open_desktop(runner_origin, claim):
    # The default desktop handler runs outside the project, with no runner
    # ticket, BROWSER override or project PATH. Pass the URL on stdin only.
    env = {key: os.environ[key] for key in (
        'HOME', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR',
        'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS', 'SYSTEMROOT', 'USERPROFILE',
    ) if key in os.environ}
    if os.name == 'posix':
        env['PATH'] = '/usr/bin:/bin'
    launcher = """
import sys, webbrowser
if sys.platform == 'darwin':
    browser = webbrowser.get('macosx')
elif sys.platform == 'win32':
    browser = webbrowser.get('windows-default')
elif sys.platform.startswith('linux'):
    browser = webbrowser.GenericBrowser('/usr/bin/xdg-open')
else:
    sys.exit(1)
sys.exit(0 if browser.open(sys.stdin.read()) else 1)
"""
    result = subprocess.run([sys.executable, '-I', '-B', '-S', '-c', launcher],
                            input=(runner_origin + '/desktop/#' + claim).encode('ascii'),
                            cwd=Path(sys.executable).anchor, env=env, timeout=10,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return result.returncode == 0


def browser_control(operation, message):
    body = json.loads(message)
    origin = body['origin']
    if operation == 'connect' and (body.get('consent') is not True or set(body) != {'origin', 'consent'}):
        raise ValueError('Owner consent required')
    # Pin one runner for the control, local handoff and possible cancellation.
    runner = access()
    reply = request('POST', '/v1/browser/' + operation, message, runner=runner)
    status = reply.get('status')
    if (reply.get('origin') != origin or status not in
            ('awaiting_owner', 'saved', 'login_required', 'aborted', 'revoked')):
        raise ValueError('Invalid browser response')
    # Only project the public fields. Never echo provider text, credentials
    # or a desktop URL, even in replies to status, save, abort and revoke.
    public = dict(status=status, origin=origin)
    expires = reply.get('expires_at')
    current = type(expires) is int and time.time() < expires <= 2**53 - 1
    if status == 'saved':
        if not current:
            raise ValueError('Invalid session expiry')
        public['expires_at'] = expires
    if status != 'awaiting_owner':
        return public
    reference = reply.get('request')
    if not isinstance(reference, str) or not re.fullmatch('[a-f0-9]{32}', reference):
        raise ValueError('Invalid sign-in request')
    public['request'] = reference
    if operation == 'status':
        if not current:
            raise ValueError('Invalid sign-in expiry')
        return dict(public, expires_at=expires)
    if operation != 'connect':
        raise ValueError('Unexpected sign-in request')
    if 'claim' not in reply and 'expires_at' not in reply:
        return public  # Legacy operator-managed sign-in and explicit save.
    claim = reply.get('claim')
    if current and isinstance(claim, str) and re.fullmatch('[a-f0-9]{64}', claim):
        try:
            if open_desktop(runner[0], claim):
                return dict(public, opened=True, expires_at=expires)
        except Exception:
            pass
    # The sign-in may still be waiting on the runner. Attempt cancellation
    # exactly once and never relay an exception from either service.
    cancel = json.dumps(dict(origin=origin, request=reference)).encode()
    try:
        aborted = request('POST', '/v1/browser/abort', cancel, runner=runner, timeout=5)
        if aborted.get('origin') == origin and aborted.get('status') == 'aborted':
            return dict(origin=origin, status='desktop_open_failed', aborted=True)
    except Exception:
        pass
    return dict(origin=origin, status='desktop_open_failed', aborted=False, request=reference)


class InventoryReader:
    """Hash only the chunks tarfile actually copies into the reviewed archive."""
    def __init__(self, source):
        self.source = source
        self.digest = hashlib.sha256()

    def read(self, size=-1):
        chunk = self.source.read(size)
        self.digest.update(chunk)
        return chunk


def bundle(task, kit, opts, *, inventory=None):
    buf = io.BytesIO()
    # Stable bytes let a restarted client compare the exact uploaded input.
    # Transport-only fields and consent are never interpreted by the task.
    transport = opts.get('cloud')
    if 'cloud' in opts and transport is None:
        raise CloudJobBlocked('metadata_invalid')
    opts = {k: v for k, v in opts.items() if k != 'cloud'}
    if transport is not None:
        # An inventory can describe the exact archive before consent. Submission
        # still requires authorization here and independently in cloud_job.
        metadata = cloud_metadata if inventory is not None else cloud_options
        opts['cloud'] = metadata(transport, opts.get('services', {}))
    with gzip.GzipFile(fileobj=buf, mode='wb', filename='', mtime=0) as zipped, tarfile.open(fileobj=zipped,mode='w') as archive:
        def add(file, name):
            info = archive.gettarinfo(str(file), name)
            if files.WINDOWS and file.suffix == '.sh':
                info.mode = 0o755
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = ''
            with file.open('rb') as source:
                if inventory is None:
                    archive.addfile(info, source)
                else:
                    if not info.isfile():
                        raise ValueError('Unexpected job input')
                    reader = InventoryReader(source)
                    archive.addfile(info, reader)
                    inventory.append((info.name, info.size, reader.digest.hexdigest()))
        for root, name in [(task,'task'),(kit,'kit')]:
            files.check_directory(root)
            for f in sorted(root.rglob('*'), key=lambda f: f.relative_to(root).as_posix()):
                if files.linked(f):
                    raise ValueError('Unexpected job input')
                rel = f.relative_to(root)
                if '__pycache__' in rel.parts or f.is_dir():
                    continue
                if root==kit and f.suffix!='.py':
                    continue
                if not f.is_file() or any(part.startswith('.env') for part in rel.parts):
                    raise ValueError('Unexpected job input')
                add(f,name+'/'+rel.as_posix())
        if opts.get('desktop'):
            for file in ('genesis_desktop.py','desktop_recorder.py'):
                add(HERE/'harbor'/file,'kit/'+file)
        raw = json.dumps(opts,sort_keys=True,separators=(',',':')).encode()
        meta = tarfile.TarInfo('options.json')
        meta.size = len(raw)
        archive.addfile(meta,io.BytesIO(raw))
        if inventory is not None:
            inventory.append((meta.name, meta.size, hashlib.sha256(raw).hexdigest()))
    if buf.tell()>MAX:
        raise ValueError('Job exceeds 32 MiB')
    return buf.getvalue()


class HourlyLimit(RuntimeError):
    pass


class CloudJobBlocked(RuntimeError):
    def __init__(self, code, *, details=None):
        self.code = code
        self.details = details or {}
        self.status = 'blocked'
        super().__init__('Cloud execution blocked: '+code)


def cloud_options(options, services=None):
    if not isinstance(options, dict) or options.get('upload_authorized') is not True:
        raise CloudJobBlocked('upload_not_authorized')
    return cloud_metadata(options, services)


def cloud_metadata(options, services=None):
    if not isinstance(options, dict) or 'proof' in options:
        raise CloudJobBlocked('metadata_invalid')
    mode = options.get('mode', 'eval')
    if mode not in ('verify', 'check', 'eval'):
        raise CloudJobBlocked('unsupported_mode')
    if options.get('source', 'cloud') != 'cloud':
        raise CloudJobBlocked('unsupported_source')
    if options.get('runtime', 'instabox') != 'instabox':
        raise CloudJobBlocked('unsupported_runtime')
    bindings = options.get('service_bindings', {})
    keys = {'kind', 'service_version', 'capability_sha256', 'routes_sha256'}
    if (not isinstance(bindings, dict) or services is not None and set(bindings) != set(services)):
        raise CloudJobBlocked('binding_incomplete')
    for name, row in bindings.items():
        if (not isinstance(name, str) or not re.fullmatch('[a-z][a-z0-9]*(?:-[a-z0-9]+)*', name)
                or not isinstance(row, dict) or set(row) != keys
                or row['kind'] not in ('native', 'twin') or not isinstance(row['service_version'], str)
                or not row['service_version']
                or any(not isinstance(row[k], str) or not re.fullmatch('[0-9a-f]{64}', row[k])
                       for k in ('capability_sha256', 'routes_sha256'))):
            raise CloudJobBlocked('binding_incomplete')
    return dict(mode=mode, source='cloud', runtime='instabox', service_bindings=bindings)


def validate_proof(proof, mode):
    if mode != 'eval':
        raise CloudJobBlocked('unsupported_cloud_configuration')
    if (not isinstance(proof, dict) or proof.get('kind') not in
            ('runtime_probe', 'package_probe', 'package_patch', 'package_fixture')
            or not isinstance(proof.get('context_sha256'), str)
            or not re.fullmatch('[0-9a-f]{64}', proof['context_sha256'])):
        raise CloudJobBlocked('proof_invalid')
    keys = {'kind', 'context_sha256'}
    if proof['kind'] in ('package_patch', 'package_fixture'):
        keys.add('fixture')
        if not isinstance(proof.get('fixture'), str) or not proof['fixture']:
            raise CloudJobBlocked('proof_invalid')
    if proof['kind'] == 'package_fixture':
        keys.add('steps')
        if not isinstance(proof.get('steps'), list) or not all(isinstance(s, str) and s for s in proof['steps']):
            raise CloudJobBlocked('proof_invalid')
    if set(proof) != keys:
        raise CloudJobBlocked('proof_invalid')


def proof_request(opts):
    # Validate before looking up runner access or attempting a model handoff.
    if 'proof' not in opts:
        return None
    modern = opts.get('cloud')
    if (not isinstance(modern, dict) or opts.get('desktop', False) is not False
            or set(opts) - {'agent', 'steps', 'desktop', 'services', 'hosted_required', 'cloud', 'proof'}):
        raise CloudJobBlocked('unsupported_cloud_configuration')
    validate_proof(opts['proof'], modern.get('mode', 'eval'))
    return opts['proof']


def cloud_receipt(status, expected):
    keys = ('job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings')
    if (not isinstance(expected, dict) or any(k not in expected for k in keys)
            or not isinstance(expected.get('job'), str) or not re.fullmatch('[a-f0-9]{32}', expected['job'])
            or not isinstance(expected.get('input_sha256'), str) or not re.fullmatch('[a-f0-9]{64}', expected['input_sha256'])):
        raise CloudJobBlocked('receipt_identity_invalid')
    cloud_options(dict(expected, upload_authorized=True))
    if (not isinstance(status, dict) or any(k not in status or status[k] != expected[k]
            for k in ('job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings'))):
        raise CloudJobBlocked('receipt_binding_mismatch')
    if status.get('stage') not in ('queued', 'validate', 'provision', 'boot', 'upload', 'run', 'retrieve', 'download', 'cleanup', 'complete', 'failed', 'blocked'):
        raise CloudJobBlocked('unsupported_job_status')
    if 'audit' in status and not isinstance(status['audit'], dict):
        raise CloudJobBlocked('receipt_invalid')
    if any(k in status.get('audit', {}) and status['audit'][k] != expected[k]
           for k in ('job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings')):
        raise CloudJobBlocked('receipt_binding_mismatch')
    return status


def vm_diagnostic(status):
    if status.get('error') != 'vm_execution_failed':
        return {}
    raw = status.get('audit', {}).get('vm_failure')
    if not isinstance(raw, dict):
        return {}
    safe = {k: raw[k] for k in ('harbor_exit', 'record_count', 'record_replies', 'record_replies_planned',
                                'custom_requests', 'projected_source_files', 'input_record',
                                'expected_input_record', 'input_record_count')
            if type(raw.get(k)) is int and 0 <= raw[k] <= 100000}
    if raw.get('step') in ('package', 'runtime_setup', 'prepare_twins', 'configure_agent', 'model_setup',
                           'harbor_run', 'cli_input', 'seal_evidence', 'verify_proof'):
        safe['step'] = raw['step']
    if raw.get('category') in ('TransportEvidenceMismatch', 'EnvironmentReviewRequired', 'TimeoutExpired',
                               'CalledProcessError', 'RuntimeError', 'ValueError', 'FileNotFoundError',
                               'CliInputError'):
        safe['category'] = raw['category']
    if raw.get('code') in ('compose_network_not_internal', 'compose_receipt_mount_missing',
                           'compose_model_alias_invalid', 'compose_generated_dependency_invalid',
                           'compose_custom_service_invalid', 'compose_record_channel_conflict',
                           'compose_structure_invalid', 'compose_yaml_invalid', 'compose_input_invalid',
                           'cli_input_state_missing', 'cli_input_after_seal', 'cli_input_transport_broken',
                           'cli_input_sequence_invalid', 'cli_input_slack_parent_missing',
                           'cli_input_slack_parent_ambiguous', 'cli_input_slack_parent_invalid'):
        safe['code'] = raw['code']
    return {'vm_failure': safe} if safe else {}


def save_cloud_state(file, state):
    # No raw task bytes, credentials or provider messages enter the ledger.
    files.atomic_write(file, json.dumps(state, sort_keys=True, indent=2).encode())


def read_cloud_state(file):
    try:
        with files.read_file(file, private=True) as stream:
            info = os.fstat(stream.fileno())
            if info.st_size > 1 << 20:
                raise CloudJobBlocked('job_state_invalid')
            row = json.load(stream)
        if not isinstance(row, dict) or row.get('format') != 'genesis.cloud-job/1':
            raise CloudJobBlocked('job_state_invalid')
        return row
    except FileNotFoundError:
        return None
    except CloudJobBlocked:
        raise
    except Exception:
        raise CloudJobBlocked('job_state_invalid') from None


def recovery_request(identity, runner, send, key=None):
    raw = json.dumps(identity, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)
    fingerprint = hashlib.sha256(raw.encode()).hexdigest()
    headers = {'X-Genesis-Fingerprint': fingerprint}
    if key is not None:
        headers['Idempotency-Key'] = key
    data = send('GET', RECOVERY, runner=runner, metadata=headers, timeout=6)
    if data is None and key is None:
        return None
    if (not isinstance(data, dict) or data.get('format') != 'genesis.recovery/1'
            or data.get('fingerprint') != fingerprint):
        raise CloudJobBlocked('recovery_binding_mismatch')
    return data


def new_recovery_key(identity, runner, send):
    data = recovery_request(identity, runner, send)
    if data is None:
        return os.urandom(16).hex()
    key = data.get('key')
    if not isinstance(key, str) or not GUARD.fullmatch(key):
        raise CloudJobBlocked('recovery_binding_mismatch')
    return key


def lookup_submission(row, runner, send):
    """An absent row on an older runner, a reset DB or a network miss proves nothing."""
    key = row.get('idempotency_key')
    if not isinstance(key, str) or not (GUARD.fullmatch(key) or re.fullmatch('[a-f0-9]{32}', key)):
        return 'outcome_unknown', None
    try:
        data = recovery_request(row['identity'], runner, send, key)
    except Exception:
        return 'outcome_unknown', None
    if data.get('request_sha256') != hashlib.sha256(key.encode()).hexdigest():
        return 'outcome_unknown', None
    state, job = data.get('status'), data.get('job')
    if state in ('accepted', 'expired') and isinstance(job, str) and re.fullmatch('[a-f0-9]{32}', job):
        return state, job
    if (GUARD.fullmatch(key) and state in ('pending', 'not_accepted')
            and set(data) == {'format', 'fingerprint', 'request_sha256', 'status'}):
        return state, None
    return 'outcome_unknown', None


def resolve_submission(row, runner, send, *, transmit=None):
    # Only the live authorized invocation holds the exact bytes. An interrupted
    # client, a packed resume and a reconcile command are strictly GET-only.
    for attempt in range(2):
        transient = False
        if transmit is not None:
            try:
                response = transmit()
                job = response.get('job') if isinstance(response, dict) else None
                if isinstance(job, str) and re.fullmatch('[0-9a-f]{32}', job):
                    return job
            except HourlyLimit:
                if not attempt:
                    raise CloudJobBlocked('self_service_hourly_limit') from None
            except Exception as error:
                transient = isinstance(error, INTERRUPTED) or (
                    isinstance(error, RunnerTransportError) and getattr(error, 'transient', False))
        state, job = lookup_submission(row, runner, send)
        if state == 'accepted':
            return job
        if state == 'pending' and transient and not attempt:
            # The same ledger still admits this exact key. Concurrent delivery
            # of the first POST and this one can reserve only one worker.
            continue
        raise CloudJobBlocked({'expired': 'job_expired', 'not_accepted': 'not_accepted'}.get(state, 'outcome_unknown'))


def cloud_job(payload, options, target, *, services=None, runner=None, send=None, pause=None, on_status=None, proof=None):
    """Authorize one reservation, or read the same durable job.

    Modern callers explicitly select this protocol; a response that lacks the
    frozen identity is blocked and never falls back to the legacy protocol.
    The run ticket remains outside the package and state file.
    """
    identity = cloud_options(options, services)
    if proof is not None:
        validate_proof(proof, identity['mode'])
        if payload is None or on_status is not None:
            raise CloudJobBlocked('unsupported_cloud_configuration')
    runner = access() if runner is None else runner
    send = request if send is None else send
    pause = time.sleep if pause is None else pause
    target = Path(target)
    target.mkdir(parents=True, exist_ok=True)
    if files.linked(target):
        raise CloudJobBlocked('job_state_invalid')
    file = target/'job.json'
    identity['input_sha256'] = hashlib.sha256(payload).hexdigest() if payload is not None else options.get('input_sha256')
    if not isinstance(identity['input_sha256'], str) or not re.fullmatch('[a-f0-9]{64}', identity['input_sha256']):
        raise CloudJobBlocked('input_identity_invalid')
    scope = dict(origin=runner[0], principal_sha256=hashlib.sha256(runner[1].strip().encode()).hexdigest())
    # Advisory locks release on process death, so restart can safely resume GET.
    try:
        lock = files.job_lock(target/'job.lock')
    except BlockingIOError:
        raise CloudJobBlocked('job_busy') from None
    except (ValueError, OSError):
        raise CloudJobBlocked('job_state_invalid') from None
    with lock:
        row = read_cloud_state(file)
        if row is not None:
            if row.get('identity') != identity or (row.get('scope') or {}).get('origin') != scope['origin']:
                raise CloudJobBlocked('job_binding_mismatch')
            if payload is not None and 'expected_proof' in row and row['expected_proof'] != proof:
                raise CloudJobBlocked('job_binding_mismatch')
            if row.get('scope') != scope:
                # A renewed login can only read a guarded, server-confirmed job.
                if not GUARD.fullmatch(row.get('idempotency_key') or '') or on_status is not None:
                    raise CloudJobBlocked('job_binding_mismatch')
                state, found = lookup_submission(row, runner, send)
                if state != 'accepted' or row.get('job', found) != found:
                    raise CloudJobBlocked('job_binding_mismatch')
                row.update(job=found, scope=scope)
            if row.get('state') == 'rejected' and not row.get('job'):
                if row.get('error') in ('self_service_hourly_limit', 'runner_preflight_unavailable', 'not_accepted'):
                    raise CloudJobBlocked(row['error'])
            job = row.get('job')
            if job is None and row.get('state') in ('submitting', 'outcome_unknown'):
                job = resolve_submission(row, runner, send)
            if not isinstance(job, str) or not re.fullmatch('[0-9a-f]{32}', job):
                raise CloudJobBlocked('outcome_unknown')
            if options.get('job', job) != job:
                raise CloudJobBlocked('job_binding_mismatch')
            # A re-staged Check may upgrade an older ledger only after the
            # complete input hash, scope and existing job have matched.
            if proof is not None:
                row['expected_proof'] = proof
        else:
            if payload is None or 'job' in options:
                raise CloudJobBlocked('known_job_required')
            row = dict(format='genesis.cloud-job/1', identity=identity, scope=scope, state='submitting')
            # The proof comes from the local options sealed into this payload.
            # Persist it before POST, outside the runner's admission identity.
            if proof is not None:
                row['expected_proof'] = proof
            try:
                key = new_recovery_key(identity, runner, send)
            except Exception:
                row.update(state='rejected', error='runner_preflight_unavailable')
                save_cloud_state(file, row)
                raise CloudJobBlocked('runner_preflight_unavailable') from None
            row['idempotency_key'] = key
            save_cloud_state(file, row)
            route = GUARDED if GUARD.fullmatch(key) else '/v1/jobs'
            headers = {'X-Genesis-Mode': identity['mode'], 'X-Genesis-Source': identity['source'],
                       'X-Genesis-Runtime': identity['runtime'], 'Idempotency-Key': key,
                       'X-Genesis-Service-Bindings': json.dumps(identity['service_bindings'], sort_keys=True, separators=(',', ':'))}
            try:
                job = resolve_submission(row, runner, send,
                    transmit=lambda: send('POST', route, payload, runner=runner, metadata=headers))
            except CloudJobBlocked as error:
                rejected = error.code in ('self_service_hourly_limit', 'not_accepted')
                row.update(state='rejected' if rejected else 'outcome_unknown', error=error.code)
                save_cloud_state(file, row)
                raise
        if not row.get('job'):
            row.update(job=job, state='accepted', error=None)
            save_cloud_state(file, row)
        expected = dict(identity, job=job)
        while True:
            try:
                status = cloud_receipt(send('GET', '/v1/jobs/'+job, runner=runner), expected)
            except BaseException as error:
                code = error.code if isinstance(error, CloudJobBlocked) else 'status_unavailable'
                row.update(state='blocked', error=code)
                save_cloud_state(file, row)
                raise CloudJobBlocked(code) from None
            # Persist only protocol fields and bounded, public evidence hashes.
            row.update(state=status['stage'], receipt={k: status[k] for k in expected}, error=None)
            row['receipt']['stage'] = status['stage']
            row['receipt'].update(vm_diagnostic(status))
            save_cloud_state(file, row)
            if on_status is not None:
                on_status(status)
            if status['stage'] in ('complete', 'failed', 'blocked'):
                return status
            pause(1.2)


def publish_cloud_tree(source, destination):
    """Idempotently publish validated files after a download/restart, without overwrites."""
    if files.linked(destination):
        raise CloudJobBlocked('result_publication_conflict')
    if source.is_dir():
        if destination.exists() and not destination.is_dir():
            raise CloudJobBlocked('result_publication_conflict')
        destination.mkdir(parents=True, exist_ok=True)
        for entry in source.iterdir():
            publish_cloud_tree(entry, destination/entry.name)
        source.rmdir()
    elif destination.exists():
        if not destination.is_file() or source.read_bytes() != destination.read_bytes():
            raise CloudJobBlocked('result_publication_conflict')
        source.unlink()
    else:
        destination.parent.mkdir(parents=True, exist_ok=True)
        source.rename(destination)


def publish_cloud_attempt(staged, logs, target, attempts):
    # Each VM owns a separate Harbor job root (including result.json and
    # config.json). Only trial directories belong in the combined reader.
    # Keep the individual roots for diagnosis; replay must be byte-identical.
    for entry in staged.iterdir():
        parent = target/'harbor-job' if attempts > 1 and entry.is_file() else logs/'harbor'
        publish_cloud_tree(entry, parent/entry.name)


def cloud_json(raw):
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise CloudJobBlocked('invalid_job_result')
            value[key] = item
        return value
    def invalid(_):
        raise CloudJobBlocked('invalid_job_result')
    return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid)


def cloud_payload_digest(entries):
    try:
        raw = json.dumps(sorted(entries, key=lambda item: item['path']), sort_keys=True, separators=(',', ':'),
                         ensure_ascii=False, allow_nan=False).encode('utf-8')
        return hashlib.sha256(raw).hexdigest()
    except (TypeError, ValueError, UnicodeError, KeyError):
        raise CloudJobBlocked('vm_receipt_digest_mismatch') from None


def verify_runtime_trial(evidence, checks, service_states=None):
    # Mirror readCase: a trial or step exception invalidates even a passing
    # verifier. Never combine a trial with a different folder's evidence.
    trial = evidence['result.json']
    steps = trial.get('step_results')
    if (trial.get('exception_info') is not None or trial.get('error')
            or trial.get('status', 'completed') not in ('completed', 'complete', 'success')
            or 'finished_at' in trial and not trial['finished_at']
            or trial.get('reward_valid', True) is not True
            or steps is not None and (not isinstance(steps, list) or any(
                not isinstance(step, dict) or step.get('exception_info') is not None for step in steps))):
        raise CloudJobBlocked('runtime_probe_incomplete')
    reward = evidence.get('reward.json', {}).get('reward')
    result = trial.get('verifier_result')
    rewards = result.get('rewards') if isinstance(result, dict) else None
    reported = rewards.get('reward') if isinstance(rewards, dict) else None
    if (type(reward) not in (int, float) or reward != 1
            or type(reported) not in (int, float) or reported != reward):
        raise CloudJobBlocked('runtime_probe_incomplete')
    rows = evidence.get('check-results.json', {}).get('results')
    if not isinstance(rows, list) or len(rows) != len(checks):
        raise CloudJobBlocked('runtime_probe_incomplete')
    remaining = set(checks)
    services = {}
    for row in rows:
        key = row.get('id') if isinstance(row, dict) else None
        if (not isinstance(key, str) or key not in remaining or row.get('result') != 'pass' or row.get('blocked')
                or str(row.get('evidence', '')).lstrip().lower().startswith('blocked:')
                or key.startswith('service-') and row.get('evidence') not in ('ready', 'observed')):
            raise CloudJobBlocked('runtime_probe_incomplete')
        remaining.remove(key)
        if key.startswith('service-'):
            services[key[8:]] = row['evidence']
    if service_states is not None and services != service_states:
        raise CloudJobBlocked('runtime_probe_incomplete')


# Match Windows device aliases consistently, including on POSIX and older
# Python releases where pathlib recognizes different spellings.
_DEVICE = re.compile(r'(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])', re.I)


def archive_parts(name):
    # VM paths are POSIX on every host. Never let Windows reinterpret a
    # component as an absolute drive, a device, or an alternate data stream.
    path = PurePosixPath(name)
    if (not path.parts or path.is_absolute() or '..' in path.parts or path.as_posix() != name
            or '\\' in name or any(':' in part or part.endswith((' ', '.'))
            or _DEVICE.fullmatch(part.split('.', 1)[0].rstrip(' ')) for part in path.parts)):
        raise ValueError('Invalid job result')
    return path.parts


def cloud_result(data, status, expected, proof=None, verified_checks=None, service_states=None):
    """Validate the artifact, bound VM receipt, mode proof and verified cleanup."""
    cloud_receipt(status, expected)
    if proof is not None:
        validate_proof(proof, expected['mode'])
    if service_states is not None and (not isinstance(service_states, dict) or verified_checks is None):
        raise CloudJobBlocked('proof_invalid')
    if verified_checks is not None and (
            not proof or proof['kind'] != 'runtime_probe' or not isinstance(verified_checks, list) or not verified_checks
            or not all(isinstance(key, str) and key for key in verified_checks)
            or len(set(verified_checks)) != len(verified_checks)):
        raise CloudJobBlocked('proof_invalid')
    if expected.get('mode') not in ('check', 'eval') or status['stage'] != 'complete':
        raise CloudJobBlocked('result_receipt_missing')
    audit = status.get('audit', {})
    checksum = audit.get('result_sha256')
    if (not isinstance(data, bytes) or len(data) > MAX_RESULT or not isinstance(checksum, str)
            or not re.fullmatch('[a-f0-9]{64}', checksum) or hashlib.sha256(data).hexdigest() != checksum):
        raise CloudJobBlocked('result_digest_mismatch')
    receipt, receipt_raw, payload, seen, expanded = None, None, [], set(), 0
    trial_name, evidence = None, {}
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
            for member in archive:
                parts = archive_parts(member.name)
                expanded += member.size
                normalized = member.name.casefold() if files.WINDOWS else member.name
                if (not member.isfile() or normalized in seen or len(seen) >= 10000
                        or member.size < 0 or expanded > MAX_RESULT):
                    raise CloudJobBlocked('invalid_job_result')
                seen.add(normalized)
                stream = archive.extractfile(member)
                if stream is None:
                    raise CloudJobBlocked('invalid_job_result')
                if member.name == 'instabox.json':
                    if member.size > 1 << 20:
                        raise CloudJobBlocked('invalid_job_result')
                    receipt_raw = stream.read((1 << 20) + 1)
                    if len(receipt_raw) != member.size:
                        raise CloudJobBlocked('invalid_job_result')
                    receipt = cloud_json(receipt_raw)
                else:
                    digest = hashlib.sha256()
                    size = 0
                    # A Harbor job summary is not a trial. Only buffer the
                    # selected evidence; a verifier may precede its result.
                    raw = None
                    if proof is not None and parts[0] == 'harbor' and (
                            parts[2:] == ('result.json',) or verified_checks is not None and
                            parts[2:] in (('verifier', 'reward.json'), ('verifier', 'check-results.json'))):
                        if trial_name is not None and trial_name != parts[1]:
                            raise CloudJobBlocked('eval_execution_incomplete')
                        trial_name = parts[1]
                        raw = bytearray()
                    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                        size += len(chunk)
                        digest.update(chunk)
                        if raw is not None:
                            raw.extend(chunk)
                    if size != member.size:
                        raise CloudJobBlocked('invalid_job_result')
                    payload.append({'path': member.name, 'bytes': size, 'sha256': digest.hexdigest()})
                    if raw is not None:
                        evidence[parts[-1]] = cloud_json(raw)
                        if not isinstance(evidence[parts[-1]], dict):
                            raise CloudJobBlocked('invalid_job_result')
    except CloudJobBlocked:
        raise
    except Exception:
        raise CloudJobBlocked('invalid_job_result') from None
    if (not isinstance(receipt, dict) or any(k not in receipt or receipt[k] != expected[k]
            for k in ('job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings'))):
        raise CloudJobBlocked('vm_receipt_binding_mismatch')
    digest = receipt.get('result_sha256')
    receipt_checksum = hashlib.sha256(receipt_raw).hexdigest() if isinstance(receipt_raw, bytes) else None
    if (not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest)
            or digest != cloud_payload_digest(payload) or receipt_checksum != audit.get('vm_receipt_sha256')
            or audit.get('receipt_path') != 'instabox.json'):
        raise CloudJobBlocked('vm_receipt_digest_mismatch')
    if audit.get('cleanup_verified') is not True or audit.get('machine_deleted') is not True:
        raise CloudJobBlocked('machine_cleanup_unverified')
    if receipt.get('error') or status.get('error'):
        raise CloudJobBlocked('vm_execution_failed')
    count = 0 if expected['mode'] == 'check' else 1
    ready = expected['mode'] == 'check'
    if (type(receipt.get('eval_count')) is not int or receipt['eval_count'] != count
            or receipt.get('runtime_ready') is not ready
            or type(audit.get('eval_count')) is not int or audit['eval_count'] != count
            or audit.get('runtime_ready') is not ready):
        raise CloudJobBlocked('mode_execution_mismatch')
    if ready:
        steps = receipt.get('check_steps')
        names = ('package_extracted', 'pinned_harbor_runtime_installed', 'docker_daemon_ready',
                 'requested_services_prepared', 'requested_services_seeded')
        if (not isinstance(steps, list) or len(steps) != len(names)
                or not all(isinstance(step, dict) for step in steps)
                or tuple(step.get('name') for step in steps) != names
                or any(step.get('status') != 'complete' for step in steps)
                or steps[1].get('harbor_version') != '0.27.0'
                or steps[3].get('services') != sorted(expected['service_bindings'])
                or steps[4].get('services') != sorted(expected['service_bindings'])
                or audit.get('check_steps') != steps):
            raise CloudJobBlocked('runtime_check_incomplete')
    elif type(receipt.get('harbor_exit')) is not int or receipt['harbor_exit'] != 0:
        raise CloudJobBlocked('eval_execution_incomplete')
    if ('proof' in receipt) != (proof is not None) or receipt.get('proof') != proof:
        raise CloudJobBlocked('vm_proof_mismatch')
    if proof is not None:
        forbidden = {'model', 'model_access', 'model_provider', 'screen', 'browser', 'browser_origin', 'recording', 'check_steps'}
        if ('result.json' not in evidence or audit.get('execution', 'isolated_vm_job') != 'isolated_vm_job'
                or receipt.get('desktop', False) is not False or 'check_steps' in audit
                or forbidden.intersection(receipt)):
            raise CloudJobBlocked('eval_execution_incomplete')
        if verified_checks is not None:
            verify_runtime_trial(evidence, verified_checks, service_states)
    return receipt


def cloud_download(status, expected, target, runner, proof=None, *, update_ledger=True):
    cached = target/'result.tgz'
    if files.linked(cached):
        raise CloudJobBlocked('result_publication_conflict')
    data = None
    if cached.exists():
        if not cached.is_file() or cached.stat().st_size > MAX_RESULT:
            raise CloudJobBlocked('result_publication_conflict')
        with files.read_file(cached) as stream:
            data = stream.read(MAX_RESULT + 1)
    try:
        if data is None:
            checksum = status.get('audit', {}).get('result_sha256')
            if not isinstance(checksum, str) or not re.fullmatch('[a-f0-9]{64}', checksum):
                raise CloudJobBlocked('result_receipt_missing')
            try:
                data = request('GET', '/v1/jobs/'+expected['job']+'/result', runner=runner)
            except Exception:
                raise CloudJobBlocked('result_unavailable') from None
        receipt = cloud_result(data, status, expected, proof)
    except CloudJobBlocked as error:
        row = read_cloud_state(target/'job.json') if update_ledger else None
        if row is not None:
            row.update(state='blocked', error=error.code)
            save_cloud_state(target/'job.json', row)
        raise
    if not cached.exists():
        # Interrupted downloads never leave a partial authoritative cache.
        files.atomic_write(cached, data)
    return data, receipt


def receive(data, logs, number, expected=None, *, desktop=False, diagnostics=None, job_error=None, screen=False, model_provider=None, model_base_url=None, bound_inputs=None):
    # No links, traversal, special files, overwrites of another call, or remote code execution.
    expanded = 0
    receipt = None
    movies = []
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as tar:
        for e in tar:
            parts = archive_parts(e.name)
            expanded += e.size
            if not e.isfile() or expanded > MAX_RESULT:
                raise ValueError('Invalid job result')
            if screen and parts[-1].lower() in ('desktop.mp4','browser.mp4'):
                raise RuntimeError('Unexpected second recording')
            if parts[0]=='harbor' and len(parts)>=3:
                f = logs.joinpath(*parts)
            elif parts[0]=='harbor' and len(parts)==2:
                f = logs/'harbor'/parts[1]
                if f.exists():
                    continue
            else:
                f = logs/('attempt-'+str(number))/'remote'/Path(*parts)
            if not f.resolve().is_relative_to(logs.resolve()):
                raise ValueError('Result outside logs')
            f.parent.mkdir(parents=True,exist_ok=True)
            # Harbor moves the final agent log into its step directory on multi-step trials.
            movie = (parts[0] == 'harbor' and parts[-2:] == ('agent', 'desktop.mp4')
                     and (len(parts) == 4 or (len(parts) == 6 and parts[2] == 'steps')))
            checksum = hashlib.sha256() if movie else None
            with tar.extractfile(e) as source, f.open('xb') as out:
                for chunk in iter(lambda: source.read(1024 * 1024), b''):
                    out.write(chunk)
                    if movie:
                        checksum.update(chunk)
            if movie:
                movies.append(dict(path=e.name, bytes=e.size, sha256=checksum.hexdigest()))
            if e.name=='instabox.json':
                receipt = json.loads(f.read_bytes())
    movie = None
    if desktop or (receipt and receipt.get('desktop')):
        if len(movies) != 1 or not movies[0]['bytes']:
            raise RuntimeError(job_error or 'Expected one complete desktop recording for this hosted trial')
        # Older runners returned only the MP4. New runners also declare its digest.
        if receipt and 'recording' in receipt and receipt['recording'] != movies[0]:
            raise RuntimeError('Desktop recording does not match the VM receipt')
        movie = logs/movies[0]['path']
        metadata = movie.with_suffix('.json')
        if metadata.exists():
            recorded = json.loads(metadata.read_bytes())
            if any(recorded.get(k) != movies[0][k] for k in ('bytes','sha256')):
                raise RuntimeError('Desktop recording does not match the capture receipt')
    try:
        if job_error:
            raise RuntimeError(job_error)
        if bound_inputs and (not receipt or receipt.get('bound_inputs') != bound_inputs):
            raise RuntimeError('Missing CLI input binding receipt')
        expected_access = {'provider': model_provider, 'scope': 'attempt'}
        if model_base_url:
            expected_access['upstream_sha256'] = hashlib.sha256(model_base_url.encode()).hexdigest()
        if model_provider and (not receipt or receipt.get('model_access') != expected_access):
            raise RuntimeError('Missing VM model access receipt')
        if not receipt or receipt.get('error') or receipt.get('harbor_exit')!=0:
            raise RuntimeError('Cloud execution failed. Inspect the attempt log and Harbor result.')
        if expected or receipt.get('hosted'):
            evidence = json.loads((logs/('attempt-'+str(number))/'remote/twins.json').read_bytes())
            raw = json.dumps(evidence,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()
            if not expected or hashlib.sha256(raw).hexdigest()!=expected:
                raise RuntimeError('Trial evidence does not match the controller receipt')
    except Exception:
        # Keep a verified movie for diagnosis without publishing rejected trial results.
        if diagnostics and movie:
            movie.rename(diagnostics/'desktop.mp4')
            if metadata.exists():
                metadata.rename(diagnostics/'desktop.json')
        raise


def verified_screen(meta, movie):
    if (not isinstance(meta, dict) or not isinstance(movie, bytes) or len(movie) > 96 << 20
            or meta.get('bytes') != len(movie) or movie[4:8] != b'ftyp'
            or hashlib.sha256(movie).hexdigest() != meta.get('sha256')):
        raise RuntimeError('Screen recording verification failed')
    if (any(type(meta.get(k)) is not int or meta[k] <= 0 for k in ('width','height','frames'))
            or any(type(meta.get(k)) not in (int,float) or not math.isfinite(meta[k]) or meta[k] <= 0
                   for k in ('duration_seconds','capture_seconds'))
            or meta.get('black_display') is not False
            or meta['duration_seconds'] + .25 < meta['capture_seconds']):
        raise RuntimeError('Screen measurements unverified')
    steps = meta.get('steps')
    if not isinstance(steps, list) or not 1 <= len(steps) <= 200:
        return False
    return all(isinstance(step, dict) and set(step) == {'action', 'step', 'frame_sha256'}
               and type(step['step']) is int and step['step'] == index
               and step['action'] in ('observe', 'scroll', 'click')
               and isinstance(step['frame_sha256'], str)
               and re.fullmatch('[a-f0-9]{64}', step['frame_sha256'])
               for index, step in enumerate(steps, 1))


def submit_model_key(job, digest, provider, local, runner, *, before_post=None, prompt_key=None):
    """Wrap locally. The relay receives only job-bound ciphertext, once."""
    route = '/v1/jobs/'+job+'/model-key'
    offer = request('GET', route, runner=runner, timeout=8)
    if offer == {}:
        return False
    if (not isinstance(offer, dict) or offer.get('payload_sha256') != digest
            or not isinstance(offer.get('public_key'), str) or len(offer['public_key']) > 768):
        raise ValueError('Invalid job credential offer')
    options = dict(repo=local['repo'], provider=provider, source=local['source'],
                   job=job, digest=digest, public_key=offer['public_key'])
    fields = ['HOME','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS']
    if files.WINDOWS:
        fields.extend(['SYSTEMROOT', 'USERPROFILE', 'LOCALAPPDATA'])
    if options['source']=='environment':
        fields.append({'openai':'OPENAI_API_KEY','anthropic':'ANTHROPIC_API_KEY'}[provider])
    wire = json.dumps(options).encode()
    if options['source'] == 'prompt':
        if not prompt_key or not re.fullmatch(rb'[!-~]{1,318}', prompt_key):
            raise ValueError('Missing run-only model input')
        wire += b'\0' + prompt_key
    result = subprocess.run([local['node'],str(HERE/'model-wrap.mjs')],cwd=Path(sys.executable).anchor,
                            input=wire,stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=65,
                            env={k:os.environ[k] for k in fields if k in os.environ})
    if result.returncode or not re.fullmatch(rb'[A-Za-z0-9+/]{512}', result.stdout):
        raise RuntimeError('Cannot prepare the selected local model credential')
    data = json.dumps({'ciphertext':result.stdout.decode('ascii')}).encode()
    if before_post is not None:
        before_post()
    if request('POST', route, data, runner=runner, timeout=10) != {'accepted':True}:
        raise RuntimeError('Model key transfer not confirmed')
    return True


def model_handoff(target, job, digest, provider, local, runner, prompt_key=None):
    # A running VM may not have published its offer yet. An empty GET has
    # no side effects; wait for another status tick. A POST is never retried.
    marker = target/'model-key.json'
    previous = read_cloud_state(marker)
    if previous is not None:
        return previous.get('state') == 'accepted'
    state = dict(format='genesis.cloud-job/1', state='preparing')

    def before_post():
        save_cloud_state(marker, dict(state, state='submitting'))
        state['state'] = 'submitting'

    try:
        if not submit_model_key(job, digest, provider, local, runner,
                                before_post=before_post, prompt_key=prompt_key):
            return None
        state['state'] = 'accepted'
    except Exception:
        state['state'] = 'outcome_unknown' if state['state'] == 'submitting' else 'unavailable'
    save_cloud_state(marker, state)
    return state['state'] == 'accepted'


def checkpoint_attempt(logs, target, slot, digest):
    """Only a pending slot grants a new POST. An old job is always GET-only."""
    if not isinstance(slot, dict) or not re.fullmatch(r'[0-9]{8}-[0-9]{6}-[a-f0-9]{4}', slot.get('run', '')):
        raise CloudJobBlocked('checkpoint_invalid')
    case = logs.parent.name
    root = logs.parents[2] / slot['run']
    if files.linked(root) or files.linked(target):
        raise CloudJobBlocked('checkpoint_invalid')
    if 'job' not in slot:
        # Shared across successors: even an orphaned worker cannot spend a
        # slot twice. A lost slot without a job record is NOT non-admission.
        pending = root / 'slots' / case / target.name
        if files.linked(pending.parent) or files.linked(pending.parent.parent):
            raise CloudJobBlocked('checkpoint_invalid')
        try:
            with files.read_file(pending) as stream:
                if stream.read(65) != digest.encode():
                    raise CloudJobBlocked('checkpoint_input_changed')
            pending.unlink()
        except OSError:
            raise CloudJobBlocked('checkpoint_claim_missing') from None
        return None
    job = slot['job']
    source = root / case / 'logs' / target.name
    if (not isinstance(job, str) or not re.fullmatch('[a-f0-9]{32}', job) or source == target
            or any(files.linked(p) for p in (source, source.parent, source.parent.parent))):
        raise CloudJobBlocked('checkpoint_invalid')
    # The successor owns its own private copies. Never edit an older ledger,
    # reuse extracted files or trust a previous business verdict.
    row = read_cloud_state(source/'job.json')
    if not row or row.get('job', job) != job or row.get('identity', {}).get('input_sha256') != digest:
        raise CloudJobBlocked('job_binding_mismatch')
    for name in ('model-key.json', 'job.json'):
        prior = read_cloud_state(source/name)
        if prior:
            save_cloud_state(target/name, prior)
    if (source/'result.tgz').exists():
        with files.read_file(source/'result.tgz') as stream:
            data = stream.read(MAX_RESULT + 1)
        if len(data) > MAX_RESULT:
            raise CloudJobBlocked('result_publication_conflict')
        files.atomic_write(target/'result.tgz', data)
    return job


def main():
    task,kit,logs = map(Path,sys.argv[1:4])
    opts = cloud_json(sys.argv[5])
    checkpoint = opts.pop('checkpoint', None)
    approved_input = opts.pop('approved_input_sha256', None)
    recover_jobs = opts.pop('recover_jobs', {})
    proof = proof_request(opts)
    if (not isinstance(recover_jobs, dict) or recover_jobs and (not proof or not opts.get('cloud') or
            any(not re.fullmatch('attempt-[1-9][0-9]*', k) or not isinstance(v, str) or not re.fullmatch('[a-f0-9]{32}', v)
                for k, v in recover_jobs.items()))):
        raise CloudJobBlocked('job_binding_mismatch')
    modern = opts.get('cloud')
    if 'cloud' in opts and modern is None:
        raise CloudJobBlocked('metadata_invalid')
    if modern is not None:
        cloud_options(modern, opts.get('services', {}))
        if opts.get('browser_origin') or opts.get('model_provider') and modern.get('mode', 'eval') != 'eval':
            raise CloudJobBlocked('unsupported_cloud_configuration')
    # A connected browser has its own trusted display. Recording an empty
    # container desktop would publish a second, misleading movie.
    if opts.get('browser_origin'):
        opts = dict(opts, desktop=False)
    provider = opts.get('model_provider')
    slots = None
    if checkpoint is not None:
        if (not isinstance(checkpoint, dict) or proof or not modern or modern.get('mode') != 'eval'
                or recover_jobs or not isinstance(checkpoint.get('slots'), list)
                or len(checkpoint['slots']) != int(sys.argv[4]) or not all(isinstance(v, dict) for v in checkpoint['slots'])):
            raise CloudJobBlocked('checkpoint_invalid')
        slots = checkpoint['slots']
    needs_start = slots is None or any('job' not in slot for slot in slots)
    runner = access() if provider or modern is not None else None
    bindings = opts.get('input_bindings')
    base_url = opts.get('model_base_url')
    if needs_start and (bindings or provider):
        try:
            health = request('GET','/healthz',runner=runner,timeout=8)
        except RunnerTransportError:
            if modern is not None and provider:
                # No submission was attempted by this invocation. Never
                # overwrite or contradict an earlier durable job record.
                save_cloud_state(logs/'preflight.json', dict(stage='health', error='runner_preflight_unavailable'))
                raise CloudJobBlocked('runner_preflight_unavailable') from None
            raise
        if bindings and health.get('input_bindings') != 'slack-thread-v1':
            raise RuntimeError('Runner does not support CLI thread bindings')
        if base_url and health.get('model_upstream') != 'openai-https-v1':
            raise RuntimeError('Runner does not support custom model upstreams')
    prompt_key = None
    if provider and needs_start:
        local = json.loads(sys.argv[6])
        if (opts.get('browser_origin') or provider not in ('openai','anthropic')
                or local.get('source') not in ('prompt','environment','keychain','shared-keychain')):
            raise ValueError('Invalid provider selection')
        if local['source'] == 'prompt':
            prompt_key = sys.stdin.buffer.read(319)
            if not modern or not re.fullmatch(rb'[!-~]{1,318}', prompt_key):
                raise ValueError('Invalid run-only model input')
        if health.get('model_key') != 'rsa-oaep-sha256-v1':
            raise RuntimeError('Runner does not support temporary model access')
    payload = bundle(task,kit,opts)
    payload_digest = hashlib.sha256(payload).hexdigest()
    if approved_input is not None and approved_input != payload_digest:
        raise CloudJobBlocked('upload_plan_changed')
    if checkpoint is not None and checkpoint.get('input_sha256') != payload_digest:
        raise CloudJobBlocked('checkpoint_input_changed')
    for n in range(1,int(sys.argv[4])+1):
        target = logs/('attempt-'+str(n))
        target.mkdir(exist_ok=modern is not None)
        screen = opts.get('browser_origin')
        delivered = failed = False
        def handoff(status):
            nonlocal delivered, failed
            if provider and status['stage'] == 'run' and not delivered and not failed:
                delivery = model_handoff(target, status['job'], payload_digest, provider, local, runner, prompt_key)
                delivered = delivery is True
                failed = delivery is False
        if modern is not None:
            previous = checkpoint_attempt(logs, target, slots[n-1], payload_digest) if slots else recover_jobs.get(target.name)
            selected = dict(modern, job=previous) if previous else modern
            status = cloud_job(payload, selected, target, services=opts.get('services', {}), runner=runner, proof=proof,
                               on_status=handoff if provider and not previous else None)
            job = status['job']
            last = status['stage']
            # Keep the complete outer audit beside job.json (job + identity)
            # and result.tgz. The ledger's stage alone never proves a trial.
            save_cloud_state(target/'receipt.json', status)
            if provider and not delivered:
                saved = read_cloud_state(target/'model-key.json') or {}
                delivered = saved.get('state') == 'accepted'
                if (previous and saved.get('state') in ('outcome_unknown', 'submitting') and last == 'complete'
                        and status.get('audit', {}).get('model_handoff') == 'consumed'):
                    # The VM consumed the original envelope; do not submit it
                    # again. Only update the successor's local acknowledgement.
                    save_cloud_state(target/'model-key.json', dict(saved, state='accepted', recovered=True))
                    delivered = True
            if provider and not delivered:
                ambiguous = saved.get('state') in ('submitting', 'outcome_unknown')
                raise CloudJobBlocked('model_handoff_unknown' if ambiguous else 'model_handoff_incomplete')
            if last == 'blocked':
                raise CloudJobBlocked('remote_job_blocked')
            if modern.get('mode', 'eval') in ('verify', 'check'):
                if last != 'complete' or status.get('error'):
                    raise CloudJobBlocked('remote_job_failed')
                ready = status['mode'] == 'check'
                if ready:
                    expected = dict(cloud_options(modern), job=job, input_sha256=payload_digest)
                    cloud_download(status, expected, target, runner)
                elif status.get('audit', {}).get('runtime_ready') is not False or type(status.get('audit', {}).get('eval_count')) is not int or status['audit']['eval_count'] != 0:
                    raise CloudJobBlocked('mode_execution_mismatch')
                print(json.dumps(dict(mode=status['mode'], status='complete', runtime_ready=ready, eval_eligible=False)), flush=True)
                continue
        elif screen:
            job = request('POST', '/v1/browser/jobs', payload, screen=screen)['job']
        else:
            job = request('POST','/v1/jobs',payload,runner=runner)['job']
        if provider and not (isinstance(job,str) and re.fullmatch('[0-9a-f]{32}',job)):
            raise RuntimeError('Invalid runner job')
        route = '/v1/jobs/'+job
        # A launcher can verify this specific submission without inspecting
        # credentials, copying the task, or parsing progress messages.
        if isinstance(job, str) and re.fullmatch('[0-9a-f]{32}', job):
            pending = target/'submission.tmp'
            pending.write_text(json.dumps({'job':job, 'payload_sha256':payload_digest},
                                          indent=2)+'\n', encoding='utf-8')
            pending.replace(target/'submission.json')
        if modern is None:
            last = None
        while modern is None:
            status = request('GET',route,runner=runner)
            if provider and status['stage']=='run' and not delivered and not failed:
                try:
                    delivered = submit_model_key(job, payload_digest, provider, local, runner)
                except Exception:
                    # Never resubmit after an ambiguous write. Wait for VM cleanup.
                    failed = True
                    print('Model access failed. Waiting for sandbox cleanup.', file=sys.stderr)
            if status['stage']!=last:
                last = status['stage']
                print('Genesis job',job,last,flush=True)
            if last in ('complete','failed'):
                break
            time.sleep(1.2)
        # DELETE acknowledges a terminal result. It cannot cancel a running job.
        received = False
        try:
            if modern is None:
                (target/'receipt.json').write_text(json.dumps(status,indent=2))
            job_error = status.get('error')
            if provider and not delivered:
                job_error = 'Temporary model access was not confirmed'
            if not job_error and status['audit'].get('machine_deleted') is not True:
                job_error = 'Machine cleanup unverified'
            if last=='failed' and not job_error:
                job_error = 'Genesis job failed'
            if screen:
                meta = status['audit'].get('screen')
                observed = False
                if meta:
                    movie = request('GET',route+'/screen')
                    observed = verified_screen(meta, movie)
                    with (target/'browser.mp4').open('xb') as file:
                        file.write(movie)
                    measured = {k:meta[k] for k in ('bytes','sha256','width','height','frames',
                                                    'duration_seconds','capture_seconds','black_display')}
                    measurement = target/'browser.json'
                    measurement.write_text(json.dumps(dict(measured,interrupted=True)))
                if status['audit'].get('screen_sealed') is not True:
                    job_error = job_error or 'Browser evidence not sealed'
                if not observed:
                    job_error = job_error or 'Missing independent browser observations'
            result_digest = status['audit'].get('result_sha256')
            if modern is not None and (not isinstance(result_digest, str) or not re.fullmatch('[a-f0-9]{64}', result_digest)):
                raise CloudJobBlocked('result_receipt_missing')
            # A failed job may still have a recording, even after a cleanup error.
            try:
                if modern is not None:
                    expected = dict(cloud_options(modern), job=job, input_sha256=payload_digest)
                    data, _ = cloud_download(status, expected, target, runner, proof)
                else:
                    data = request('GET',route+'/result')
            except Exception as exc:
                if job_error:
                    raise RuntimeError(job_error) from exc
                raise
            if (result_digest or screen) and hashlib.sha256(data).hexdigest() != result_digest:
                raise RuntimeError('Downloaded evidence does not match the runner receipt')
            with tempfile.TemporaryDirectory(dir=target) as folder:
                staging = Path(folder)
                try:
                    receive(data,staging,n,status['audit'].get('evidence_sha256'),
                            desktop=opts.get('desktop', False), diagnostics=None if screen else target,
                            job_error=job_error, screen=bool(screen), model_provider=provider,
                            model_base_url=base_url, bound_inputs=len(bindings) if bindings else None)
                    if screen:
                        trials = [p.name for p in (staging/'harbor').iterdir() if (p/'result.json').is_file()]
                        if len(trials) != 1:
                            raise RuntimeError('Expected one trial and one independently recorded browser')
                        measurement.write_text(json.dumps(dict(measured,interrupted=False,trial=trials[0])))
                    if checkpoint is not None:
                        names = [p.name for p in (staging/'harbor').iterdir() if (p/'result.json').is_file()]
                        if len(names) != 1:
                            raise CloudJobBlocked('eval_execution_incomplete')
                        save_cloud_state(target/'trial.json', {'trial': names[0]})
                    if modern is not None:
                        publish_cloud_attempt(staging/'harbor', logs, target, int(sys.argv[4]))
                    else:
                        for entry in (staging/'harbor').iterdir():
                            published = logs/'harbor'/entry.name
                            published.parent.mkdir(exist_ok=True)
                            if entry.is_dir() or not published.exists():
                                entry.rename(published)
                finally:
                    remote = staging/target.name/'remote'
                    if remote.exists():
                        if modern is not None:
                            publish_cloud_tree(remote, target/'remote')
                        else:
                            remote.rename(target/'remote')
                    if (staging/'harbor').is_dir() and any((staging/'harbor').iterdir()):
                        (staging/'harbor').rename(target/'unpublished')
            received = True
        finally:
            try:
                if modern is None:
                    request('DELETE',route)
            except Exception as exc:
                detail = str(exc) if isinstance(exc,RunnerTransportError) else type(exc).__name__
                message = 'Runner result cleanup unverified: '+detail
                if received:
                    raise RuntimeError(message) from None
                print(message,file=sys.stderr)


def reconcile_attempt(target, *, recover=False, runner=None):
    """Read one saved eval job. Never submit, hand off a key, DELETE or change its ledger."""
    if not target.is_dir() or files.linked(target):
        return {'status': 'job_record_missing'}
    try:
        lock = files.job_lock(target/'job.lock')
    except BlockingIOError:
        return {'status': 'job_busy'}
    with lock:
        row = read_cloud_state(target/'job.json')
        if row is None:
            return {'status': 'job_record_missing'}
        identity = row.get('identity')
        if not isinstance(identity, dict) or identity.get('mode') != 'eval':
            raise CloudJobBlocked('job_binding_mismatch')
        digest = identity.get('input_sha256')
        if not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest):
            raise CloudJobBlocked('input_identity_invalid')
        result = {'input_sha256': digest}
        key = row.get('idempotency_key')
        if isinstance(key, str) and (GUARD.fullmatch(key) or re.fullmatch('[a-f0-9]{32}', key)):
            result['diagnostic_id'] = 'req-' + hashlib.sha256(key.encode()).hexdigest()[:20]
        job = row.get('job')
        if not job:
            if row.get('state') == 'rejected' and row.get('error') in (
                    'self_service_hourly_limit', 'runner_preflight_unavailable', 'not_accepted'):
                return dict(result, status=row['error'], accepted=False)
            if not row.get('idempotency_key') or row.get('state') not in ('submitting', 'outcome_unknown'):
                return dict(result, status='outcome_unknown')
        if identity != dict(cloud_options(dict(identity, upload_authorized=True)), input_sha256=digest):
            raise CloudJobBlocked('job_binding_mismatch')
        if recover and 'expected_proof' in row:
            validate_proof(row['expected_proof'], identity['mode'])
        try:
            runner = access() if runner is None else runner
        except Exception:
            return dict(result, status='runner_access_missing')
        scope = row.get('scope') or {}
        if scope.get('origin') != runner[0]:
            return dict(result, status='job_binding_mismatch')
        same_ticket = scope.get('principal_sha256') == hashlib.sha256(runner[1].strip().encode()).hexdigest()
        if not same_ticket and not GUARD.fullmatch(row.get('idempotency_key') or ''):
            return dict(result, status='job_binding_mismatch')
        if not job or not same_ticket:
            state, found = lookup_submission(row, runner, request)
            if job and found != job:
                return dict(result, status='job_binding_mismatch')
            if state == 'expired':
                return dict(result, status='job_expired', job=found, accepted=True)
            if state == 'not_accepted':
                return dict(result, status=state, accepted=False)
            if state != 'accepted':
                return dict(result, status='admission_pending' if state == 'pending' else 'outcome_unknown')
            job = found
            result['recovered_by_request'] = True
        if not isinstance(job, str) or not re.fullmatch('[0-9a-f]{32}', job):
            raise CloudJobBlocked('job_state_invalid')
        result['job'] = job
        expected = dict(identity, job=job)
        marker = read_cloud_state(target/'model-key.json') or {}
        if marker.get('state') in ('accepted', 'outcome_unknown', 'unavailable', 'submitting'):
            result['local_model_handoff'] = marker['state']
        try:
            status = cloud_receipt(request('GET', '/v1/jobs/'+job, runner=runner, timeout=10), expected)
        except CloudJobBlocked as error:
            return dict(result, status=error.code)
        except Exception:
            return dict(result, status='status_unavailable')
        result['accepted'] = True
        result['status'] = status['stage']
        audit = status.get('audit', {})
        if audit.get('failure_stage') in ('provision', 'run', 'retrieve', 'cleanup'):
            result['failure_stage'] = audit['failure_stage']
        if audit.get('model_handoff') in ('offered', 'submitted', 'consumed'):
            result['remote_model_handoff'] = audit['model_handoff']
        for key in ('cleanup_verified', 'machine_deleted', 'execution_excluded', 'account_start_credited'):
            result[key] = audit.get(key) if isinstance(audit.get(key), bool) else None
        count = audit.get('eval_count')
        result['eval_count'] = count if type(count) is int and count >= 0 else None
        # Never return arbitrary error text, account data, or provider payloads.
        if status.get('error') in ('vm_execution_failed', 'job_interrupted', 'eval_cleanup_unverified', 'machine_cleanup_unverified',
                                   'receipt_binding_mismatch', 'receipt_invalid', 'receipt_digest_mismatch'):
            result['error'] = status['error']
            result.update(vm_diagnostic(status))
        if recover and status['stage'] == 'complete' and not status.get('error'):
            proof = row.get('expected_proof')
            try:
                cloud_download(status, expected, target, runner, proof, update_ledger=False)
                result['result'] = 'verified_cache'
            except CloudJobBlocked as error:
                # Older Check ledgers need the native Check path to rebuild
                # and bind local inputs. Never infer a proof from the VM.
                missing = proof is None and error.code == 'vm_proof_mismatch'
                result['result'] = 'proof_required' if missing else error.code
        return result


def packed_job(target, manifest, *, resume=False, runner=None):
    """Transfer an approved archive, or recover the recorded job using GET only."""
    meta = dict(manifest, upload_authorized=True)
    identity = cloud_options(meta)
    approved = manifest.get('input_sha256')
    if not isinstance(approved, str) or not re.fullmatch('[a-f0-9]{64}', approved):
        raise CloudJobBlocked('input_identity_invalid')
    identity['input_sha256'] = approved
    if files.linked(target):
        raise CloudJobBlocked('job_state_invalid')
    if resume:
        saved = read_cloud_state(target/'job.json')
        if saved is None:
            raise CloudJobBlocked('known_job_required')
        if saved.get('identity') != identity:
            raise CloudJobBlocked('job_binding_mismatch')
        if saved.get('job'):
            meta['job'] = saved['job']
        payload = None
    else:
        with files.read_file(target/'input.tgz') as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                raise CloudJobBlocked('input_identity_invalid')
            payload = source.read(MAX+1)
        if len(payload) > MAX or hashlib.sha256(payload).hexdigest() != approved:
            raise CloudJobBlocked('input_identity_invalid')
    if runner is None:
        try:
            runner = access()
        except (OSError, ValueError, KeyError):
            raise CloudJobBlocked('runner_unconfigured') from None
    status = cloud_job(payload, meta, target, runner=runner)
    save_cloud_state(target/'receipt.json', status)
    if status['stage'] != 'complete' or status.get('error'):
        details = vm_diagnostic(status).get('vm_failure')
        raise CloudJobBlocked('remote_job_blocked' if status['stage'] == 'blocked' else 'remote_job_failed',
                              details={'vm_failure': details} if details else None)
    mode, job = identity['mode'], status['job']
    if mode == 'verify':
        audit = status.get('audit', {})
        if (audit.get('execution') != 'archive_verify_only' or audit.get('runtime_ready') is not False
                or type(audit.get('eval_count')) is not int or audit['eval_count'] != 0):
            raise CloudJobBlocked('mode_execution_mismatch')
        result_file = None
    else:
        cloud_download(status, dict(identity, job=job), target, runner)
        result_file = str(target/'result.tgz')
    return dict(status='complete', job=job, **identity, runtime_ready=mode == 'check',
                eval_eligible=mode == 'eval', artifact=result_file, verdict=None)


if __name__=='__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--reconcile-attempt' and sys.argv[3] in ('inspect', 'recover'):
        try:
            print(json.dumps(reconcile_attempt(Path(sys.argv[2]), recover=sys.argv[3] == 'recover')))
        except CloudJobBlocked as error:
            print(json.dumps(dict(status=error.code)))
        except Exception:
            print(json.dumps(dict(status='job_state_invalid')))
    elif len(sys.argv) == 3 and sys.argv[1] == '--cloud-login':
        try:
            print(json.dumps(cloud_login(sys.argv[2])))
        except Exception as error:
            detail = str(error) if isinstance(error, ValueError) else 'Cloud login failed'
            print(json.dumps({'status':'blocked','code':'cloud_auth_failed','message':detail}))
            sys.exit(1)
    elif len(sys.argv) == 2 and sys.argv[1] == '--cloud-status':
        print(json.dumps(cloud_status()))
    elif len(sys.argv) == 2 and sys.argv[1] == '--cloud-logout':
        try:
            print(json.dumps(cloud_logout()))
        except Exception:
            print(json.dumps({'status':'blocked','code':'cloud_logout_failed'}))
            sys.exit(1)
    elif len(sys.argv) == 4 and sys.argv[1] in ('--submit-packed', '--resume-packed'):
        try:
            print(json.dumps(packed_job(Path(sys.argv[2]), json.loads(sys.argv[3]), resume=sys.argv[1] == '--resume-packed')))
        except (CloudJobBlocked, ValueError, OSError) as error:
            print(json.dumps(dict(status='blocked', code=getattr(error, 'code', 'cloud_client_failed'),
                                  **getattr(error, 'details', {}))))
            sys.exit(1)
        sys.exit(0)
    elif len(sys.argv) in (4, 5, 6, 7) and sys.argv[1] == '--inspect-result':
        data = sys.stdin.buffer.read(MAX_RESULT+1)
        print(json.dumps(cloud_result(data, *map(cloud_json, sys.argv[2:]))))
        sys.exit(0)
    elif len(sys.argv) == 4 and sys.argv[1] == '--resume':
        print(json.dumps(cloud_job(None, json.loads(sys.argv[3]), Path(sys.argv[2]))))
        sys.exit(0)
    elif len(sys.argv) == 5 and sys.argv[1] == '--input-manifest':
        inventory = []
        payload = bundle(Path(sys.argv[2]), Path(sys.argv[3]), cloud_json(sys.argv[4]), inventory=inventory)
        print(json.dumps(dict(input_sha256=hashlib.sha256(payload).hexdigest(), upload_bytes=len(payload), files=inventory)))
        sys.exit(0)
    elif len(sys.argv) == 5 and sys.argv[1] == '--input-digest':
        options = cloud_json(sys.argv[4])
        print(hashlib.sha256(bundle(Path(sys.argv[2]), Path(sys.argv[3]), options)).hexdigest())
        sys.exit(0)
    elif len(sys.argv) == 6 and sys.argv[1] == '--pack':
        options = cloud_json(sys.argv[5])
        cloud_options(options.get('cloud'), options.get('services', {}))
        proof_request(options)
        payload = bundle(Path(sys.argv[2]), Path(sys.argv[3]), options)
        with Path(sys.argv[4]).open('xb') as output:
            output.write(payload)
        print(json.dumps(dict(input_sha256=hashlib.sha256(payload).hexdigest(), bytes=len(payload))))
        sys.exit(0)
    elif len(sys.argv) == 3 and sys.argv[1] == '--browser':
        if sys.argv[2] not in ('connect', 'save', 'abort', 'status', 'revoke'):
            sys.exit(1)
        try:
            message = sys.stdin.buffer.read(2049)
            if not 0 < len(message) <= 2048:
                sys.exit(1)
            print(json.dumps(browser_control(sys.argv[2], message)))
        except Exception:
            sys.exit(1)
        sys.exit(0)
    elif len(sys.argv) == 3 and sys.argv[1] == '--cloud-quota':
        try:
            if not re.fullmatch('[1-9][0-9]{0,8}', sys.argv[2]):
                sys.exit(1)
            quota = request('GET', '/v1/quota?starts='+sys.argv[2], timeout=8)
            if quota.get('limited') is False:
                print(json.dumps({'limited': False}))
            elif (quota.get('limited') is True
                  and all(type(quota[k]) is int for k in ('limit', 'remaining'))
                  and 0 <= quota['remaining'] <= quota['limit'] <= 2**53-1
                  and (quota['retry_at'] is None or (type(quota['retry_at']) is int
                       and 0 < quota['retry_at'] < 253402300800))):
                print(json.dumps({k: quota[k] for k in ('limited', 'limit', 'remaining', 'retry_at')}))
            else:
                sys.exit(1)
        except Exception:
            sys.exit(1)
    elif sys.argv[1:] == ['--catalog']:
        # No project name, case, selected services, or run data leave this host.
        try:
            print(json.dumps(request('GET', '/v1/catalog')))
        except Exception:
            sys.exit(1)
    else:
        try:
            main()
        except RunnerTransportError:
            sys.exit('Genesis runner connection unavailable')
        except CloudJobBlocked as error:
            sys.exit('Genesis Cloud: ' + error.code)
