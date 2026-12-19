"""Single-replica private-job runner. The only public listener is this authenticated API."""
import base64
import collections
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import subprocess
import tarfile
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request as URLRequest, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError, URLError
from session import Session
from reserve import purge_expired

LIMIT = 32 << 20
RESULT_LIMIT = 128 << 20
JOBS = {}
LOCK = threading.Lock()
STARTS = collections.deque()
STARTS_BY_USER = {}
AUTH_CHECKS = collections.deque()
LEGACY_TTL = 3600
SESSION_TTL = 7 * 24 * 3600
HOME = Path(__file__).resolve().parent


def ticket_parts(token):
    if not isinstance(token, str):
        return None
    parts = token.split('.')
    if (len(parts) == 3 and re.fullmatch(r'[0-9]{10}', parts[0])
            and re.fullmatch(r'[a-f0-9]{32}', parts[1])
            and re.fullmatch(r'[a-f0-9]{64}', parts[2])):
        return parts[0], None, parts[1], parts[2]
    if (len(parts) == 4 and re.fullmatch(r'[0-9]{10}', parts[0])
            and re.fullmatch(r'[1-9][0-9]{0,19}', parts[1])
            and re.fullmatch(r'[a-f0-9]{32}', parts[2])
            and re.fullmatch(r'[a-f0-9]{64}', parts[3])):
        return parts[0], parts[1], parts[2], parts[3]
    return None


def authorized(token):
    key = os.environ.get('RUNNER_SIGNING_KEY', '')
    parts = ticket_parts(token)
    if len(key) < 32 or parts is None:
        return False
    stamp, user_id, nonce, digest = parts
    body = '.'.join((stamp, nonce) if user_id is None else (stamp, user_id, nonce))
    expected = hmac.new(key.encode(), body.encode(), hashlib.sha256).hexdigest()
    return int(stamp) > time.time() and hmac.compare_digest(expected, digest)


def principal(token):
    parts = ticket_parts(token)
    if parts and parts[1] is not None:
        return 'github:' + parts[1]
    return 'ticket:' + hashlib.sha256(token.encode()).hexdigest()


def session_ttl(headers):
    # EDD <= 0.20.0 rejects sessions longer than an hour.
    return SESSION_TTL if headers.get('X-Genesis-Session-TTL') == str(SESSION_TTL) else LEGACY_TTL


def issue_user_ticket(user_id, ttl=SESSION_TTL):
    expiry = int(time.time()) + ttl
    nonce = secrets.token_hex(16)
    body = f'{expiry}.{user_id}.{nonce}'
    signature = hmac.new(os.environ['RUNNER_SIGNING_KEY'].encode(), body.encode(), hashlib.sha256).hexdigest()
    return body + '.' + signature, expiry


def github_user(token):
    client_id = os.environ.get('GITHUB_OAUTH_CLIENT_ID', '')
    client_secret = os.environ.get('GITHUB_OAUTH_CLIENT_SECRET', '')
    if (not isinstance(token, str) or not 20 <= len(token) <= 256
            or not re.fullmatch(r'[A-Za-z0-9_]+', token)
            or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.]{6,62}[A-Za-z0-9]', client_id) or len(client_secret) < 16):
        return None
    credentials = base64.b64encode((client_id + ':' + client_secret).encode()).decode('ascii')
    req = URLRequest('https://api.github.com/applications/' + client_id + '/token',
        data=json.dumps({'access_token':token}).encode(), headers={
            'Accept': 'application/vnd.github+json', 'Authorization': 'Basic ' + credentials,
            'Content-Type': 'application/json', 'User-Agent': 'Genesis-EDD-Cloud',
            'X-GitHub-Api-Version': '2022-11-28',
        }, method='POST')
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, *args):
            return None
    try:
        with build_opener(NoRedirect).open(req, timeout=8) as response:
            if response.status != 200:
                return None
            data = response.read(8193)
        if len(data) > 8192:
            return None
        result = json.loads(data)
    except (HTTPError, URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError):
        return None
    app = result.get('app') if isinstance(result, dict) else None
    if not isinstance(app, dict) or app.get('client_id') != client_id:
        return None
    scopes = result.get('scopes')
    user = result.get('user')
    if (not isinstance(scopes, list) or any(not isinstance(scope, str) for scope in scopes)
            or not set(scopes).issubset({'read:user'}) or 'read:user' not in scopes
            or not isinstance(user, dict)):
        return None
    user_id, login = user.get('id'), user.get('login')
    if (type(user_id) is not int or not 1 <= user_id <= 2**63-1
            or not isinstance(login, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,39}', login)):
        return None
    return user_id, login


def ib(*args, payload=None, timeout=90):
    # No Railway or signing credentials in provider subprocesses.
    env = {k:os.environ[k] for k in ('PATH','HOME','INSTABOX_API_KEY','INSTABOX_NO_TELEMETRY','INSTABOX_QUIET') if k in os.environ}
    r = subprocess.run(['instabox',*args],input=payload,capture_output=True,env=env,timeout=timeout)
    if r.returncode:
        raise RuntimeError('InstaBox %s exit %d' % (args[0],r.returncode))
    return json.loads(r.stdout) if '--json' in args else None


def pack(data, job):
    # Treat the entire client archive as opaque on the trusted host.
    buf = io.BytesIO()
    config = dict(url=os.environ['RUNNER_ORIGIN']+'/v1/jobs/'+job.id+'/twins', token=job.vm)
    if job.browser is not None:
        config['screen'] = True
    with tarfile.open(fileobj=buf,mode='w') as tar:
        for file in sorted((HOME/'vm').glob('*.py')):
            tar.add(file,arcname=file.name,recursive=False)
        for name in ('worker.py','requirements.lock','Dockerfile'):
            tar.add(HOME/'vm/parser'/name,arcname='parser/'+name,recursive=False)
        for name in ('api.cjs','seed.cjs'):
            tar.add(HOME/'vm/documenso'/name,arcname='documenso/'+name,recursive=False)
        for name, raw in [('input.tgz',data),('control.json',json.dumps(config).encode())]:
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(raw), 0o600
            tar.addfile(info,io.BytesIO(raw))
    return buf.getvalue()


class Job:
    def __init__(self, owner):
        self.id, self.vm = secrets.token_hex(16), secrets.token_urlsafe(32)
        self.owner = hashlib.sha256(owner.encode()).digest()
        self.browser = self.movie = None
        self.screen_sealed = False
        self.lock, self.twins = threading.Lock(), Session(self.owner)
        self.sequence, self.last_digest, self.last_reply = 0, None, None
        self.stage, self.done, self.result, self.error = 'queued', None, None, None
        self.audit = {'job':self.id,'provider':'instabox','template':'agent-browser','ttl_minutes':10}

    def database(self, operation):
        # Opaque stdin goes only to this job’s sandbox. No input-controlled
        # command, target, connection string or environment is used.
        command = 'cd /tmp/edd && venv/bin/python -I native_db.py'
        out = ib('exec', self.machine, '--stdin', '--timeout', '15', '--json', '--', command,
                 payload=json.dumps(operation).encode(), timeout=20)
        if out.get('exitCode') or out.get('timedOut'):
            raise RuntimeError('Isolated database worker failed')
        result = json.loads(out['stdout'])
        if not isinstance(result,dict) or 'failure' in result:
            raise RuntimeError('Isolated database operation failed')
        return result

    def documenso(self, operation):
        command = 'cd /tmp/edd && venv/bin/python -I native_documenso.py'
        out = ib('exec', self.machine, '--stdin', '--timeout', '17', '--json', '--', command,
                 payload=json.dumps(operation).encode(), timeout=20)
        if out.get('exitCode') or out.get('timedOut'):
            raise RuntimeError('Documenso worker failed')
        result = json.loads(out['stdout'])
        if not isinstance(result,dict) or 'failure' in result:
            raise RuntimeError('Documenso operation failed')
        return result

    def document(self, operation):
        command = 'cd /tmp/edd && venv/bin/python -I native_document.py'
        out = ib('exec', self.machine, '--stdin', '--timeout', '18', '--json', '--', command,
                 payload=json.dumps(operation).encode(), timeout=20)
        if out.get('exitCode') or out.get('timedOut'):
            raise RuntimeError('Isolated document worker failed')
        result = json.loads(out['stdout'])
        if not isinstance(result,dict) or result.get('removed') is not True:
            raise RuntimeError('Document worker cleanup unverified')
        if 'failure' in result:
            reason = result['failure']
            if reason not in ('worker_exit','worker_timeout','worker_output'):
                reason = 'worker_error'
            self.audit['document_failure'] = reason
            self.error = 'Isolated parser failed'
        return result

    def close_screen(self):
        # Finish before result retrieval or provider teardown, even when a VM
        # fails without sealing the normal service ledger.
        if self.browser:
            browser, self.browser = self.browser, None
            self.audit['screen_sealed'] = self.screen_sealed
            incomplete = self.sequence > 0 and self.last_reply is None
            self.last_reply = None
            try:
                try:
                    browser.check()
                    if incomplete or not self.screen_sealed:
                        raise ValueError('Unfinished action')
                finally:
                    self.movie, self.audit['screen'] = browser.finish()
            except Exception:
                raise ValueError('Screen session or cleanup unverified') from None
            if not browser.steps:
                raise ValueError('No observed browser operation')

    def run(self, data):
        start, machine = time.monotonic(), None
        name = 'edd-'+self.id[:18]
        try:
            self.stage = 'provision'
            box = ib('create','--json','--template','agent-browser','--name',name,'--meta','genesis='+self.id,
                     '--secrets','none','--no-vault','--delete-after','10m','--ready-timeout','75s')
            machine = self.machine = box['id']
            self.twins.database = self.database
            self.twins.document = self.document
            self.twins.documenso = self.documenso
            self.audit['create_seconds'] = round(time.monotonic()-start,3)
            self.stage = 'run'
            cmd = 'set -eu; umask 077; mkdir /tmp/edd; cd /tmp/edd; tar xf -; python3 -I -u vm.py'
            out = ib('exec',machine,'--stdin','--timeout','435','--json','--',cmd,payload=pack(data,self),timeout=465)
            if out.get('exitCode') or out.get('timedOut'):
                raise RuntimeError('VM task failed')
            with self.lock:
                self.close_screen()
            self.stage = 'retrieve'
            with tempfile.TemporaryDirectory() as folder:
                file = Path(folder)/'result.tgz'
                ib('pull',machine,'/tmp/edd/result.tgz',str(file),'--json')
                if not file.is_file() or file.is_symlink() or file.stat().st_size > RESULT_LIMIT:
                    raise RuntimeError('Unexpected artifact')
                self.result = file.read_bytes()
                self.audit['result_sha256'] = hashlib.sha256(self.result).hexdigest()
        except Exception as exc:
            self.error = self.stage+' failed: '+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__)
            print('job',self.id,self.error,flush=True)
        finally:
            self.stage = 'cleanup'
            try:
                with self.lock:
                    self.close_screen()
            except Exception:
                self.error = 'Browser cleanup or recording unverified'
            try:
                with self.lock:
                    self.vm = self.last_reply = None
                    self.audit['sealed'] = self.twins.sealed
                    self.audit['requests'] = self.twins.statuses
                    self.audit['twins'] = self.twins.destroy()
            except Exception:
                self.audit['twins'] = self.twins.cleanup
                self.error = ((self.error + '. ') if self.error else '') + 'Twins cleanup unverified'
            try:
                for attempt in range(4):
                    rows = ib('ls','--json',timeout=15)
                    targets = [b for b in rows if b['name']==name and b.get('metadata',{}).get('genesis')==self.id
                               and (not machine or b['id']==machine)]
                    if not targets and not any(b['id']==machine for b in rows):
                        self.audit['machine_deleted'] = True
                        break
                    if targets:
                        try:
                            ib('rm',targets[0]['id'],'--yes',timeout=55)
                        except (RuntimeError,subprocess.TimeoutExpired):
                            pass  # Reconcile deletions whose acknowledgements were lost.
                    time.sleep(1)
                if not self.audit.get('machine_deleted'):
                    raise RuntimeError('unverified')
            except Exception:
                self.error = 'Machine cleanup unverified, 10-minute deletion timer set'
            self.audit['seconds'] = round(time.monotonic()-start,3)
            self.done = time.monotonic()
            self.stage = 'failed' if self.error else 'complete'
            print('job',self.id,self.stage,self.audit['seconds'],flush=True)

    def exchange(self, raw):
        # One serialized VM stream per job. A lost HTTP acknowledgement can
        # replay just its response, never the provider mutation. Hold job.lock.
        data=json.loads(raw)
        seq=data.pop('sequence',None) if isinstance(data,dict) else None
        if type(seq) is not int or seq<=0:
            raise ValueError('Missing operation sequence')
        digest=hashlib.sha256(raw).digest()
        if seq==self.sequence and digest==self.last_digest and self.last_reply is not None:
            if data.get('op') == 'screen':
                if not self.browser or self.screen_sealed:
                    raise ValueError('Screen unavailable')
                self.browser.check()
            self.audit['replayed_responses']=self.audit.get('replayed_responses',0)+1
            return self.last_reply
        if seq!=self.sequence+1 or (self.sequence and self.last_reply is None):
            raise ValueError('Stale, conflicting or incomplete operation')
        self.sequence,self.last_digest,self.last_reply=seq,digest,None
        self.last_reply=self.dispatch(data)
        return self.last_reply

    def dispatch(self, data):
        op = data.get('op')
        # Only a byte-identical retry of the seal itself can be acknowledged
        # after the verifier takes over. No later action may change the trial.
        if self.screen_sealed:
            raise ValueError('Screen sealed')
        if op == 'seal_screen' and self.browser:
            if set(data) != {'op'} or self.twins.started:
                raise ValueError('Expected combined seal')
            self.browser.check()
            self.screen_sealed = True
            return {'sealed':True}
        if op == 'screen' and self.browser:
            return self.browser.dispatch(data)
        if op=='catalog':
            return self.twins.catalog()
        if op=='begin':
            return self.twins.begin(data['seed'])
        if op=='call':
            return self.twins.call(data)
        if op=='finish':
            evidence = self.twins.finish()
            if self.browser:
                self.browser.check()
                self.screen_sealed = True
            raw = json.dumps(evidence,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()
            self.audit['evidence_sha256'] = hashlib.sha256(raw).hexdigest()
            return evidence
        raise ValueError('Unknown operation')


def prune():
    with LOCK:
        for k,j in list(JOBS.items()):
            if j.done and time.monotonic()-j.done > 300:
                del JOBS[k]
        while STARTS and time.monotonic()-STARTS[0]>3600:
            STARTS.popleft()
        for user, starts in list(STARTS_BY_USER.items()):
            while starts and time.monotonic()-starts[0]>3600:
                starts.popleft()
            if not starts:
                del STARTS_BY_USER[user]


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def log_message(self,*args):
        pass

    def reply(self,status,body):
        raw = isinstance(body,bytes)
        data = body if raw else json.dumps(body,ensure_ascii=False).encode()
        self.send_response(status)
        media = 'video/mp4' if self.path.endswith('/screen') else 'application/gzip'
        self.send_header('Content-Type', media if raw else 'application/json')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self, maximum):
        n = int(self.headers.get('Content-Length','0'))
        if not 0 < n <= maximum:
            raise ValueError()
        data = self.rfile.read(n)
        if len(data) != n:
            raise ValueError()
        return data

    def route(self):
        if self.path=='/healthz' and self.command=='GET':
            return self.reply(200,{'status':'ok','protocol':1,'harbor':'0.27.0'})
        if self.path == '/v1/auth/config' and self.command == 'GET':
            client_id = os.environ.get('GITHUB_OAUTH_CLIENT_ID', '')
            if (not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.]{6,62}[A-Za-z0-9]', client_id)
                    or len(os.environ.get('GITHUB_OAUTH_CLIENT_SECRET', '')) < 16):
                return self.reply(200, {'status':'unavailable'})
            return self.reply(200, {'status':'available', 'github_client_id':client_id,
                                    'expires_in':session_ttl(self.headers)})
        if self.path == '/v1/auth/exchange' and self.command == 'POST':
            if (not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.]{6,62}[A-Za-z0-9]', os.environ.get('GITHUB_OAUTH_CLIENT_ID', ''))
                    or len(os.environ.get('GITHUB_OAUTH_CLIENT_SECRET', '')) < 16):
                return self.reply(503, {'error':'Authentication unavailable'})
            try:
                body = json.loads(self.body(8192))
            except (ValueError, json.JSONDecodeError):
                return self.reply(400, {'error':'Invalid authentication request'})
            if not isinstance(body, dict) or set(body) != {'github_token'}:
                return self.reply(400, {'error':'Invalid authentication request'})
            with LOCK:
                now = time.monotonic()
                while AUTH_CHECKS and now - AUTH_CHECKS[0] > 60:
                    AUTH_CHECKS.popleft()
                if len(AUTH_CHECKS) >= 30:
                    return self.reply(429, {'error':'Authentication rate limit reached'})
                AUTH_CHECKS.append(now)
            user = github_user(body['github_token'])
            if user is None:
                return self.reply(401, {'error':'GitHub authorization is invalid'})
            ticket, expiry = issue_user_ticket(user[0], session_ttl(self.headers))
            return self.reply(200, {'ticket':ticket, 'expires_at':expiry, 'login':user[1]})
        value = self.headers.get('Authorization','')
        token = value[7:] if value.startswith('Bearer ') and value.isascii() else ''
        match = re.fullmatch(r'/v1/jobs/([0-9a-f]{32})(/twins|/result|/screen)?',self.path)
        job = JOBS.get(match[1]) if match else None
        if self.command=='POST' and job and match[2]=='/twins':
            with job.lock:
                if not job.vm or not secrets.compare_digest(token,job.vm):
                    return self.reply(403,{})
                return self.reply(200,job.exchange(self.body(128<<10)))
        if not authorized(token):
            return self.reply(401,{'error':'A valid Genesis run ticket is required'})
        owner = hashlib.sha256(token.encode()).digest()
        browser_job = self.path == '/v1/browser/jobs'
        if self.path.startswith('/v1/browser/'):
            access = getattr(self.server, 'browser_access', None)
            if self.command != 'POST' or access is None or not access.allows(owner):
                return self.reply(404, {'error':'Browser unavailable'})
            if not browser_job:
                if self.headers.get_content_type() != 'application/json':
                    return self.reply(415, {})
                def unique_fields(pairs):
                    fields = dict(pairs)
                    if len(fields) != len(pairs):
                        raise ValueError('Duplicate browser control')
                    return fields
                body = json.loads(self.body(2048), object_pairs_hook=unique_fields)
                return self.reply(200, access.control(owner, self.path[12:], body))
            origins = self.headers.get_all('X-Genesis-Browser-Origin', [])
            if len(origins) != 1 or self.headers.get_all('X-Genesis-Screen-Consent', []) != ['yes']:
                return self.reply(400, {'error':'Explicit origin and consent required'})
        if self.command=='POST' and (self.path=='/v1/jobs' or browser_job):
            data = self.body(LIMIT)
            if not data.startswith(b'\x1f\x8b'):
                return self.reply(400,{'error':'Expected a compressed job'})
            prune()
            owner = principal(token)
            with LOCK:
                starts = STARTS_BY_USER.setdefault(owner, collections.deque())
                if any(j.done is None for j in JOBS.values()) or len(STARTS)>=8 or len(starts)>=2:
                    return self.reply(429,{'error':'Runner busy or hourly limit reached'})
                job = Job(token)
                JOBS[job.id] = job
                now = time.monotonic()
                STARTS.append(now)
                starts.append(now)
            try:
                if browser_job:
                    job.browser = access.bind(owner, job.id, origins[0])
                threading.Thread(target=job.run,args=(data,),daemon=True).start()
            except BaseException:
                with LOCK:
                    JOBS.pop(job.id, None)
                job.close_screen()
                raise
            return self.reply(202,{'job':job.id})
        if job and hmac.compare_digest(job.owner,hashlib.sha256(token.encode()).digest()):
            if self.command=='GET' and match[2] is None:
                return self.reply(200,dict(stage=job.stage,error=job.error,audit=job.audit if job.done else {}))
            if job.done and self.command=='GET' and match[2]=='/screen' and job.movie:
                return self.reply(200,job.movie)
            if job.done and self.command=='GET' and match[2]=='/result' and job.result:
                return self.reply(200,job.result)
            if job.done and self.command=='DELETE' and match[2] is None:
                with LOCK:
                    JOBS.pop(job.id,None)
                return self.reply(200,{'removed':True})
        self.reply(404,{})

    def handle_request(self):
        try:
            self.route()
        except (KeyError,ValueError,TypeError):
            self.reply(400,{'error':'Invalid request'})
        except (ConnectionError,TimeoutError):
            return
        except Exception as exc:
            print('request failure',type(exc).__name__,flush=True)
            self.reply(502,{'error':'Provider unavailable'})

    do_GET = do_POST = do_DELETE = handle_request


def serve(browser_access=None):
    for key in ('RUNNER_SIGNING_KEY','INSTABOX_API_KEY','TWINS_URL','TWINS_CREATE_KEY','RUNNER_ORIGIN'):
        if not os.environ.get(key):
            raise RuntimeError('Missing '+key)
    class Server(ThreadingHTTPServer):
        next_purge = 0
        def service_actions(self):
            prune()
            if time.monotonic() >= self.next_purge:
                self.next_purge = time.monotonic()+30
                try:
                    purge_expired()
                except OSError:
                    print('Could not expire sandbox reservations',flush=True)
    with Server(('0.0.0.0',int(os.getenv('PORT',8080))),Handler) as server:
        server.browser_access = browser_access
        server.serve_forever()


if __name__=='__main__':
    serve()
