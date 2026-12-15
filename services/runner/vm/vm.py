"""Only runs in a disposable InstaBox VM. The user package never executes on the broker."""
import base64
import hashlib
import importlib.util
import json
import os
import secrets
import shutil
import socketserver
import subprocess
import sys
import tarfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from http.client import IncompleteRead

ROOT = Path.cwd()
TASK = ROOT/'task'
ENV = TASK/'environment'
BUS = ENV/'.edd-bus'
EVIDENCE = ENV/'.edd-receipts'
LOGS = ROOT/'logs'
CONTROL = {}


def cloud(op, **data):
    # Caller holds the bus lock (or is the single startup path). Retries
    # always carry the identical byte sequence and cannot create a new call.
    seq=CONTROL.get('sequence',0)+1
    raw=json.dumps(dict(op=op,sequence=seq,**data)).encode()
    deadline=time.monotonic()+(20 if op=='call' else 28)
    for attempt in range(3):
        request=Request(CONTROL['url'],raw,
                        {'Authorization':'Bearer '+CONTROL['token'],'Content-Type':'application/json'})
        left=deadline-time.monotonic()
        if left<=0:
            raise TimeoutError('Broker response deadline exceeded')
        try:
            with urlopen(request,timeout=left) as response:
                result=json.load(response)
            CONTROL['sequence']=seq
            return result
        except HTTPError as exc:
            exc.close()
            if exc.code not in (502,503,504) or attempt==2:
                raise
        except (ConnectionError,TimeoutError,URLError,IncompleteRead):
            if attempt==2:
                raise
        time.sleep(.1*(attempt+1))


def write(path, item):
    path.write_text(json.dumps(item,ensure_ascii=False))


def provider(name, data):
    path = data['path']
    if not path.startswith('/') or path.startswith(('/__standin','//')):
        return [403,{},{}]
    headers = {k.lower():v for k,v in data['headers'].items()}
    if name == '@screen':
        if CONTROL.get('screen') is not True:
            return [404,{},{}]
        if path != '/v1/action' or data['method'] != 'POST':
            return [403,{},{}]
        command = json.loads(base64.b64decode(data['body'],validate=True))
        # The broker also checks these bounds and the live viewport. Do not
        # relay free-form text, headers or extra keys across the VM boundary.
        op = command.get('action') if isinstance(command, dict) else None
        if not ((op == 'observe' and len(command) == 1)
                or (op == 'scroll' and len(command) == 2 and type(command.get('dy')) is int
                    and 0 < abs(command['dy']) <= 1200)
                or (op == 'click' and len(command) == 3 and all(
                    type(command.get(k)) is int and 0 <= command[k] < 65536 for k in ('x','y')))):
            return [403,{},{}]
        result = cloud('screen',action=command)
        png = base64.b64decode(result['png'],validate=True)
        if (not png.startswith(b'\x89PNG\r\n\x1a\n') or len(png) > 6 << 20
                or hashlib.sha256(png).hexdigest() != result['sha256']):
            raise ValueError('Invalid screen receipt')
        return [200,{'content_base64':result['png']},{'Content-Type':'image/png','Cache-Control':'no-store'}]
    if name in local:
        return local[name].handle(data['method'],path,headers,base64.b64decode(data['body']))
    if name not in hosted:
        return [404,{},{}]
    if any(headers.get(k.lower()) not in (v if isinstance(v, list) else [v]) for k,v in auth[name].items()):
        return [401,{'error':'invalid provider credential'},{}]
    # Slack SDK base URLs can include /api. The hosted catalog is relative to that base.
    if name=='slack' and path.startswith('/api/'):
        path = path[4:]
    extra = {}
    if 'idempotency-key' in headers and name in ('stripe', 'loops', 'resend'):
        extra['idempotency'] = headers['idempotency-key']
    if name == 'dropbox' and 'dropbox-api-arg' in headers:
        extra['dropbox_arg'] = headers['dropbox-api-arg']
    if name == 'excel' and 'workbook-session-id' in headers:
        extra['workbook_session'] = headers['workbook-session-id']
    return cloud('call',service=name,**extra,method=data['method'],path=path,body=data['body'],
                 mime=headers.get('content-type','application/json'))


class Bus(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            data = json.loads(self.rfile.readline(131072))
        except Exception:
            broken.set()
            self.wfile.write(b'[502,{},{}]\n')
            return
        with lock:
            try:
                result = [409,{},{}] if frozen.is_set() or broken.is_set() else provider(data['service'],data)
            except Exception as exc:
                print('Provider transport failed',type(exc).__name__,flush=True)
                broken.set()
                result = [502,{},{}]
            self.request.settimeout(10)
            try:
                self.wfile.write(json.dumps(result).encode()+b'\n')
            except OSError:
                broken.set()


class Seal(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_POST(self):
        if not secrets.compare_digest(self.headers.get('Authorization',''),seal_token):
            self.send_error(403)
            return
        with lock:
            frozen.set()
            if broken.is_set():
                self.send_error(502)
                return
            if hosted:
                evidence = cloud('finish')
                write(LOGS/'twins.json',evidence)
                for name in hosted:
                    write(EVIDENCE/(name+'.initial.json'),evidence['initial'][name])
                    write(EVIDENCE/(name+'.state.json'),evidence['final'][name])
                    with (EVIDENCE/(name+'.jsonl')).open('w') as f:
                        for e in evidence['events']:
                            if e['service']==name:
                                f.write(json.dumps(dict(e['entry'],seq=e['seq']),ensure_ascii=False)+'\n')
            elif CONTROL.get('screen') is True:
                if cloud('seal_screen') != {'sealed':True}:
                    broken.set()
                    self.send_error(502)
                    return
            self.send_response(204)
            self.end_headers()


def background(server):
    threading.Thread(target=server.serve_forever,daemon=True).start()


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def hosted_seed(name, cfg, seed, entry):
    if set(seed)-{'collections'}:
        raise ValueError('The hosted service requires a data-only seed')
    if cfg.get('mcp') and entry.get('mcp') != '/mcp':
        raise ValueError('Requested MCP transport unavailable for '+name)
    if entry.get('routes_sha256') != fingerprint(cfg.get('routes', [])):
        raise ValueError('Different hosted routes for '+name+'. Sync the service definition before running.')
    defaults = cfg.get('collections', {})
    # Send only overrides for stock definitions. A custom starting world must
    # survive transport even when many providers share the request size limit.
    base = {} if entry.get('defaults_sha256') == fingerprint(defaults) else defaults
    return {**base, **seed.get('collections', {})}


def prepare(services, required):
    BUS.mkdir()
    EVIDENCE.mkdir()
    shutil.copy2('transport.py',BUS/'transport.py')
    if '@screen' in services:
        raise ValueError('Reserved service')
    screen = {'@screen':'127.0.0.1'} if CONTROL.get('screen') is True else {}
    write(BUS/'hosts.json',{**services,**screen})
    if services:
        spec = importlib.util.spec_from_file_location('standin',ENV/'.edd-kit/environment/standin.py')
        engine = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(engine)
    catalog = cloud('catalog') if services else {}
    if not set(required) <= catalog.keys():
        raise RuntimeError('The hosted catalog is missing a requested provider')
    for name in services:
        cfg = json.loads((ENV/'.edd-kit/standins'/(name+'.json')).read_bytes())
        seed = json.loads((ENV/'standins'/(name+'.json')).read_bytes())
        if name in catalog:
            if catalog[name].get('backend') and name not in required:
                raise ValueError('Native sandboxes require a current EDD package')
            hosted[name] = hosted_seed(name, cfg, seed, catalog[name])
            auth[name] = cfg.get('headers',{})
        else:
            local[name] = engine.Service(engine.merge([cfg,seed]),str(EVIDENCE/(name+'.jsonl')),str(EVIDENCE/(name+'.state.json')))
    def initialize(worker, timeout):
        started=time.monotonic()
        subprocess.run(['venv/bin/python','-I',worker,'prepare'],check=True,timeout=timeout)
        return round(time.monotonic()-started,3)
    workers={'supabase':('native_db.py',155),'unstructured':('native_document.py',185),
             'documenso':('native_documenso.py',190)}
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs={n:pool.submit(initialize,*spec) for n,spec in workers.items() if n in hosted}
        for name,job in jobs.items():
            receipt[name+'_prepare_seconds']=job.result()
    if hosted:
        receipt['session'] = cloud('begin',seed=hosted)['id']
    receipt.update(hosted=list(hosted), vm_services=list(local))
    background(socketserver.UnixStreamServer(str(BUS/'socket'),Bus))
    seal = HTTPServer(('127.0.0.1',0),Seal)
    background(seal)
    return 'http://127.0.0.1:'+str(seal.server_port)


def run():
    os.umask(0o022)
    with tarfile.open('input.tgz','r:gz') as archive:
        size = 0
        for member in archive:
            size += member.size
            if (size>128<<20 or not member.isfile() or member.name.split('/')[0] not in ('task','kit','options.json')
                    or '..' in Path(member.name).parts):
                raise ValueError('Bad job archive')
            archive.extract(member,ROOT,filter='data')
    cfg = json.loads(Path('options.json').read_bytes())
    receipt['desktop'] = bool(cfg['desktop'])
    LOGS.mkdir(exist_ok=True)
    env = {**os.environ,'PYTHONPATH':str(ROOT)+':'+str(ROOT/'kit'),'GENESIS_DESKTOP_AGENT':cfg['agent'],
           'GENESIS_DESKTOP_STEPS':str(cfg['steps']),'EDD_STEPS':str(cfg['steps'])}
    agent = 'genesis_desktop:DesktopAgent' if cfg['desktop'] else cfg['agent']
    tic = time.monotonic()
    subprocess.run(['uv','venv','--python','3.12','venv'],check=True)
    subprocess.run(['uv','pip','install','--python','venv/bin/python','--quiet','harbor==0.27.0'],check=True)
    receipt['setup_seconds'] = round(time.monotonic()-tic,3)
    use_bus = bool(cfg['services']) or CONTROL.get('screen') is True
    if use_bus:
        env.update(EDD_ADAPTER=agent,EDD_SEAL_URL=prepare(cfg['services'], cfg.get('hosted_required', [])),EDD_SEAL=seal_token)
        agent = 'edd_hosted:HostedAgent'
    cmd = ['venv/bin/harbor','run','-p',str(TASK),'-a',agent,'-k','1','-n','1','-o',str(LOGS),'--job-name','harbor','--quiet','--yes']
    if cfg.get('model'):
        cmd += ['-m',cfg['model']]
    tic = time.monotonic()
    outcome = subprocess.run(cmd,env=env,timeout=360)
    receipt['harbor_seconds'] = round(time.monotonic()-tic,3)
    receipt['harbor_exit'] = outcome.returncode
    if use_bus and not frozen.is_set():
        raise RuntimeError('Run did not reach the evidence check')
    if broken.is_set():
        raise RuntimeError('Simulation transport failed')


def package_result(logs, destination, receipt):
    # Keep a single finalized movie on the same transfer as the trial logs.
    # Never turn a missing or oversized requested recording into a successful run.
    files = [file for file in logs.rglob('*')
             if file != logs/'instabox.json' and file.is_file() and not file.is_symlink()]
    # Multi-step Harbor archives the shared agent log in the final step.
    def recording(parts):
        return (parts[0] == 'harbor' and parts[-2:] == ('agent', 'desktop.mp4')
                and (len(parts) == 4 or (len(parts) == 6 and parts[2] == 'steps')))
    movies = [file for file in files if recording(file.relative_to(logs).parts)]
    if receipt.get('desktop'):
        if len(movies) != 1 or not movies[0].stat().st_size:
            receipt.setdefault('error', 'Missing or ambiguous desktop recording')
        else:
            movie = movies[0]
            digest = hashlib.sha256()
            with movie.open('rb') as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(chunk)
            receipt['recording'] = {
                'path': movie.relative_to(logs).as_posix(),
                'bytes': movie.stat().st_size,
                'sha256': digest.hexdigest(),
            }
    selected = [file for file in files if file in movies or file.stat().st_size < 32 << 20]
    # Leave space for the receipt and tar/gzip overhead inside the transfer limit.
    if sum(file.stat().st_size for file in selected) > 127 << 20:
        receipt.setdefault('error', 'Hosted evidence exceeds 127 MiB')
        selected = [file for file in selected if file.name == 'vm.log']
    write(logs/'instabox.json', receipt)
    with tarfile.open(destination, 'w:gz') as tar:
        for file in [logs/'instabox.json', *selected]:
            tar.add(file, arcname=file.relative_to(logs).as_posix(), recursive=False)


if __name__=='__main__':
    CONTROL = json.loads(Path('control.json').read_bytes())
    Path('control.json').unlink()
    lock, broken, frozen = threading.Lock(),threading.Event(),threading.Event()
    local,hosted,auth,receipt = {},{},{},{}
    seal_token = secrets.token_hex(32)
    LOGS.mkdir(exist_ok=True)
    with (LOGS/'vm.log').open('w') as log:
        os.dup2(log.fileno(),1)
        os.dup2(log.fileno(),2)
        try:
            run()
        except Exception as exc:
            import traceback
            traceback.print_exc()
            receipt['error'] = type(exc).__name__
    package_result(LOGS, Path('result.tgz'), receipt)
