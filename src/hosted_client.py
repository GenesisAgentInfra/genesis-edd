"""Credential-separated client for the Genesis runner. Standard library only."""
import io
import hashlib
import json
import os
import re
import math
import subprocess
import sys
import tempfile
import tarfile
import time
from http.client import IncompleteRead
from pathlib import Path
from socket import EAI_AGAIN, gaierror, timeout as SocketTimeout
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlsplit
from urllib.error import HTTPError, URLError

MAX = 32 << 20
MAX_RESULT = 128 << 20
HERE = Path(__file__).resolve().parent
INTERRUPTED = (ConnectionError,TimeoutError,SocketTimeout,IncompleteRead)


class RunnerTransportError(RuntimeError):
    """Only the status code or error type is safe to include in diagnostics."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def access():
    if os.getenv('GENESIS_EDD_RUNNER_URL') or os.getenv('GENESIS_EDD_RUNNER_TOKEN'):
        return os.environ['GENESIS_EDD_RUNNER_URL'], os.environ['GENESIS_EDD_RUNNER_TOKEN']
    file = Path.home()/'.config/genesis-edd/runner.json'
    with os.fdopen(os.open(file,os.O_RDONLY | os.O_NOFOLLOW)) as f:
        info = os.fstat(f.fileno())
        if info.st_uid!=os.getuid() or info.st_mode & 0o077:
            raise ValueError('Use an owner-only runner configuration')
        cfg = json.load(f)
    return cfg['url'],cfg['ticket']


def request(method, path, body=None, *, screen=None, runner=None, timeout=60):
    origin, ticket = runner if runner is not None else access()
    # Both the API and the desktop must use the exact configured HTTPS
    # origin. Reject ambiguous authorities before either URL parser sees it.
    if not re.fullmatch(r'https://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?', origin):
        raise ValueError('Expected a trusted HTTPS origin')
    url = urlsplit(origin)
    if not url.hostname or url.port == 0:
        raise ValueError('Expected a trusted HTTPS origin')
    headers = {'Authorization':'Bearer '+ticket.strip(), 'Content-Type':'application/gzip'}
    if screen:
        if path != '/v1/browser/jobs' or method != 'POST':
            raise ValueError('Invalid screen request')
        headers.update({'X-Genesis-Browser-Origin':screen, 'X-Genesis-Screen-Consent':'yes'})
    elif path.startswith('/v1/browser/') or path.endswith('/model-key'):
        headers['Content-Type']='application/json'
    req = Request(origin+path,body,headers,method=method)
    limit = MAX_RESULT if path.endswith(('/result','/screen')) else MAX
    if path.startswith('/v1/replays/'):
        limit = 512 << 10
    if path == '/v1/catalog':
        limit = 1 << 20
    if path.startswith('/v1/browser/') or path.endswith('/model-key') or path=='/healthz':
        limit = 8192
    # Only re-read an existing job. A lost POST reply may already have started a VM.
    attempts = 3 if method=='GET' and path.startswith('/v1/jobs/') else 1
    for attempt in range(attempts):
        try:
            with build_opener(NoRedirect).open(req,timeout=3 if path=='/v1/catalog' else 8 if path.startswith('/v1/replays/') else timeout) as response:
                length = response.headers.get('Content-Length')
                if length is not None and int(length)>limit:
                    raise ValueError('Response too large')
                result = response.read(limit+1)
                if len(result)>limit:
                    raise ValueError('Response too large')
                # A bounded read can return early on disconnect without raising.
                if length is not None and len(result)<int(length):
                    raise IncompleteRead(b'')
                return result if path.endswith(('/result','/screen')) else json.loads(result)
        except HTTPError as exc:
            transient = exc.code in (500,502,503,504)
            message = 'Genesis runner HTTP '+str(exc.code)
            if exc.fp is not None:
                exc.close()
        except (URLError, *INTERRUPTED) as exc:
            cause = exc.reason if isinstance(exc,URLError) else exc
            transient = (isinstance(cause,INTERRUPTED) or
                         isinstance(cause,gaierror) and cause.errno==EAI_AGAIN)
            message = 'Genesis runner connection failed: '+type(cause).__name__
        if not transient or attempt+1==attempts:
            raise RunnerTransportError(message) from None
        time.sleep(0.5 * (attempt+1))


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


def bundle(task, kit, opts):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf,mode='w:gz') as archive:
        for root, name in [(task,'task'),(kit,'kit')]:
            for f in sorted(root.rglob('*')):
                rel = f.relative_to(root)
                if '__pycache__' in rel.parts or f.is_dir():
                    continue
                if root==kit and f.suffix!='.py':
                    continue
                if not f.is_file() or f.is_symlink() or any(part.startswith('.env') for part in rel.parts):
                    raise ValueError('Unexpected job input')
                archive.add(f,arcname=name+'/'+rel.as_posix(),recursive=False)
        if opts['desktop']:
            for file in ('genesis_desktop.py','desktop_recorder.py'):
                archive.add(HERE/'harbor'/file,arcname='kit/'+file,recursive=False)
        raw = json.dumps(opts).encode()
        meta = tarfile.TarInfo('options.json')
        meta.size = len(raw)
        archive.addfile(meta,io.BytesIO(raw))
    if buf.tell()>MAX:
        raise ValueError('Job exceeds 32 MiB')
    return buf.getvalue()


def receive(data, logs, number, expected=None, *, desktop=False, diagnostics=None, job_error=None, screen=False, model_provider=None):
    # No links, traversal, special files, overwrites of another call, or remote code execution.
    expanded = 0
    receipt = None
    movies = []
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as tar:
        for e in tar:
            parts = Path(e.name).parts
            expanded += e.size
            if not e.isfile() or not parts or '..' in parts or Path(e.name).is_absolute() or expanded > MAX_RESULT:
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
        if model_provider and (not receipt or receipt.get('model_access') != {'provider': model_provider, 'scope': 'attempt'}):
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


def submit_model_key(job, digest, provider, local, runner):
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
    if options['source']=='environment':
        fields.append({'openai':'OPENAI_API_KEY','anthropic':'ANTHROPIC_API_KEY'}[provider])
    result = subprocess.run([local['node'],str(HERE/'model-wrap.mjs')],cwd='/',
                            input=json.dumps(options).encode(),stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=65,
                            env={k:os.environ[k] for k in fields if k in os.environ})
    if result.returncode or not re.fullmatch(rb'[A-Za-z0-9+/]{512}', result.stdout):
        raise RuntimeError('Cannot prepare the selected local model credential')
    data = json.dumps({'ciphertext':result.stdout.decode('ascii')}).encode()
    if request('POST', route, data, runner=runner, timeout=10) != {'accepted':True}:
        raise RuntimeError('Model key transfer not confirmed')
    return True


def main():
    task,kit,logs = map(Path,sys.argv[1:4])
    opts = json.loads(sys.argv[5])
    # A connected browser has its own trusted display. Recording an empty
    # container desktop would publish a second, misleading movie.
    if opts.get('browser_origin'):
        opts = dict(opts, desktop=False)
    provider = opts.get('model_provider')
    runner = access() if provider else None
    if provider:
        local = json.loads(sys.argv[6])
        if (opts.get('browser_origin') or provider not in ('openai','anthropic')
                or local.get('source') not in ('environment','keychain','shared-keychain')):
            raise ValueError('Invalid provider selection')
        if request('GET','/healthz',runner=runner,timeout=8).get('model_key') != 'rsa-oaep-sha256-v1':
            raise RuntimeError('Runner does not support temporary model access')
    payload = bundle(task,kit,opts)
    payload_digest = hashlib.sha256(payload).hexdigest()
    for n in range(1,int(sys.argv[4])+1):
        target = logs/('attempt-'+str(n))
        target.mkdir()
        screen = opts.get('browser_origin')
        if screen:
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
        last = None
        delivered = failed = False
        while True:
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
            (target/'receipt.json').write_text(json.dumps(status,indent=2))
            job_error = status['error']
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
            # A failed job may still have a recording, even after a cleanup error.
            try:
                data = request('GET',route+'/result')
            except Exception as exc:
                if job_error:
                    raise RuntimeError(job_error) from exc
                raise
            result_digest = status['audit'].get('result_sha256')
            if (result_digest or screen) and hashlib.sha256(data).hexdigest() != result_digest:
                raise RuntimeError('Downloaded evidence does not match the runner receipt')
            with tempfile.TemporaryDirectory(dir=target) as folder:
                staging = Path(folder)
                try:
                    receive(data,staging,n,status['audit'].get('evidence_sha256'),
                            desktop=opts['desktop'], diagnostics=None if screen else target,
                            job_error=job_error, screen=bool(screen), model_provider=provider)
                    if screen:
                        trials = [p.name for p in (staging/'harbor').iterdir() if (p/'result.json').is_file()]
                        if len(trials) != 1:
                            raise RuntimeError('Expected one trial and one independently recorded browser')
                        measurement.write_text(json.dumps(dict(measured,interrupted=False,trial=trials[0])))
                    for entry in (staging/'harbor').iterdir():
                        published = logs/'harbor'/entry.name
                        published.parent.mkdir(exist_ok=True)
                        if entry.is_dir() or not published.exists():
                            entry.rename(published)
                finally:
                    remote = staging/target.name/'remote'
                    if remote.exists():
                        remote.rename(target/'remote')
                    if (staging/'harbor').is_dir() and any((staging/'harbor').iterdir()):
                        (staging/'harbor').rename(target/'unpublished')
            received = True
        finally:
            try:
                request('DELETE',route)
            except Exception as exc:
                detail = str(exc) if isinstance(exc,RunnerTransportError) else type(exc).__name__
                message = 'Runner result cleanup unverified: '+detail
                if received:
                    raise RuntimeError(message) from None
                print(message,file=sys.stderr)


if __name__=='__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--browser':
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
    if sys.argv[1:] == ['--catalog']:
        # No project name, case, selected services, or run data leave this host.
        try:
            print(json.dumps(request('GET', '/v1/catalog')))
        except Exception:
            sys.exit(1)
    else:
        main()
