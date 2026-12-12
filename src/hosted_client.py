"""Credential-separated client for the Genesis runner. Standard library only."""
import io
import hashlib
import json
import os
import sys
import tempfile
import tarfile
import time
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlsplit
from urllib.error import HTTPError

MAX = 32 << 20
MAX_RESULT = 128 << 20
HERE = Path(__file__).resolve().parent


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


def request(method, path, body=None):
    origin, ticket = access()
    url = urlsplit(origin)
    if url.scheme!='https' or origin!='https://'+url.netloc or url.username or not url.hostname:
        raise ValueError('Expected a trusted HTTPS origin')
    req = Request(origin+path,body,{'Authorization':'Bearer '+ticket.strip(),
                                    'Content-Type':'application/gzip'},method=method)
    try:
        with build_opener(NoRedirect).open(req,timeout=60) as response:
            limit = MAX_RESULT if path.endswith('/result') else MAX
            result = response.read(limit+1)
            if len(result)>limit:
                raise ValueError('Response too large')
            return result if path.endswith('/result') else json.loads(result)
    except HTTPError as e:
        raise RuntimeError('Genesis runner HTTP '+str(e.code)) from None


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


def receive(data, logs, number, expected=None, *, desktop=False):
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
            movie = len(parts) == 4 and parts[0] == 'harbor' and parts[2:] == ('agent', 'desktop.mp4')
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
    if not receipt or receipt.get('error') or receipt.get('harbor_exit')!=0:
        raise RuntimeError('Cloud execution failed. Inspect the attempt log and Harbor result.')
    if desktop or receipt.get('desktop'):
        if len(movies) != 1 or not movies[0]['bytes']:
            raise RuntimeError('Expected one complete desktop recording for this hosted trial')
        # Older runners returned only the MP4. New runners also declare its digest.
        if 'recording' in receipt and receipt['recording'] != movies[0]:
            raise RuntimeError('Desktop recording does not match the VM receipt')
    if expected or receipt.get('hosted'):
        evidence = json.loads((logs/('attempt-'+str(number))/'remote/twins.json').read_bytes())
        raw = json.dumps(evidence,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()
        if not expected or hashlib.sha256(raw).hexdigest()!=expected:
            raise RuntimeError('Trial evidence does not match the controller receipt')


def main():
    task,kit,logs = map(Path,sys.argv[1:4])
    opts = json.loads(sys.argv[5])
    payload = bundle(task,kit,opts)
    for n in range(1,int(sys.argv[4])+1):
        target = logs/('attempt-'+str(n))
        target.mkdir()
        job = request('POST','/v1/jobs',payload)['job']
        route = '/v1/jobs/'+job
        last = None
        while True:
            status = request('GET',route)
            if status['stage']!=last:
                last = status['stage']
                print('Genesis job',job,last,flush=True)
            if last in ('complete','failed'):
                break
            time.sleep(1.2)
        (target/'receipt.json').write_text(json.dumps(status,indent=2))
        if status['error'] or not status['audit'].get('machine_deleted'):
            raise RuntimeError(status['error'] or 'Machine cleanup unverified')
        data = request('GET',route+'/result')
        digest = status['audit'].get('result_sha256')
        if digest and hashlib.sha256(data).hexdigest() != digest:
            raise RuntimeError('Downloaded evidence does not match the runner receipt')
        try:
            with tempfile.TemporaryDirectory(dir=target) as folder:
                staging = Path(folder)
                try:
                    receive(data,staging,n,status['audit'].get('evidence_sha256'),desktop=opts['desktop'])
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
        finally:
            request('DELETE',route)


if __name__=='__main__':
    main()
