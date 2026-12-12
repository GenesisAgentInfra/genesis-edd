"""Per-job official Documenso image with a private Postgres on isolated loopback."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
CONFIG = HERE / '.documenso'
POSTGRES = 'postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67'
IMAGE = 'documenso/documenso@sha256:f9976d2142d34ee89506e161b0a5ec859a0c327f3fe0a398b46d3941fc8dd35e'


def docker(*args, env=None, data=None, timeout=12, check=True):
    context={k:os.environ[k] for k in ('HOME','PATH','DOCKER_HOST') if k in os.environ}
    cmd=subprocess.run(['docker',*args],env={**context,**(env or {})},input=data,capture_output=True,
                       text=True,timeout=timeout)
    if check and cmd.returncode:
        raise RuntimeError('Documenso container operation failed')
    return cmd.stdout.strip()


def names(tag):
    if not re.fullmatch('[a-f0-9]{24}',tag):
        raise ValueError('Invalid run')
    return 'edd-docs-'+tag,'edd-store-'+tag


def remove():
    if not CONFIG.exists():
        raise RuntimeError('Missing Documenso cleanup record')
    refs=names(json.loads(CONFIG.read_text())['tag'])
    for ref in refs:
        try:
            docker('rm','-fv',ref,check=False,timeout=4)
        except subprocess.TimeoutExpired:
            pass
    if any(docker('ps','-aq','--filter','name=^/'+ref+'$',timeout=3) for ref in refs):
        raise RuntimeError('Documenso container remains')
    CONFIG.unlink()
    return {'removed':True}


def pull(image):
    if not docker('image','inspect',image,'--format','{{.Id}}',check=False):
        docker('pull',image,timeout=105)


def prepare():
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(pull,(IMAGE,POSTGRES)))
    tag=secrets.token_hex(12)
    app,pg=names(tag)
    token='api_'+secrets.token_hex(16)
    pw=secrets.token_hex(20)
    url='postgresql://documenso:'+pw+'@127.0.0.1:5432/documenso'
    with CONFIG.open('x') as f:
        os.chmod(CONFIG,0o600)
        json.dump({'tag':tag,'token':token},f)
    # No bridge, network egress, host port, user volume, or external SMTP.
    # Both processes can only communicate via this job's private loopback.
    base=['run','--rm','-d','--pids-limit','196','--security-opt','no-new-privileges:true']
    try:
        docker(*base,'--name',pg,'--network','none','--memory','768m','--cpus','1',
               '--tmpfs','/var/lib/postgresql/data:rw,nosuid,nodev,size=384m',
               '-e','POSTGRES_PASSWORD','-e','POSTGRES_USER=documenso',POSTGRES,env=dict(POSTGRES_PASSWORD=pw))
        for _ in range(35):
            if 'accepting connections' in docker('exec',pg,'pg_isready','-h','127.0.0.1','-U','documenso',check=False):
                break
            time.sleep(.25)
        else:
            raise RuntimeError('Private database unavailable')
        config=dict(NEXT_PRIVATE_DATABASE_URL=url,NEXT_PRIVATE_DIRECT_DATABASE_URL=url,NEXTAUTH_SECRET=secrets.token_hex(32),
                    NEXT_PRIVATE_ENCRYPTION_KEY=secrets.token_hex(16),NEXT_PRIVATE_ENCRYPTION_SECONDARY_KEY=secrets.token_hex(16),
                    NEXT_PUBLIC_WEBAPP_URL='http://127.0.0.1:3000',NEXT_PRIVATE_INTERNAL_WEBAPP_URL='http://127.0.0.1:3000',
                    NEXT_PRIVATE_SMTP_TRANSPORT='smtp-auth',NEXT_PRIVATE_SMTP_HOST='127.0.0.1',NEXT_PRIVATE_SMTP_PORT='2525',
                    NEXT_PRIVATE_SMTP_FROM_ADDRESS='no-reply@example.test',NEXT_PRIVATE_SMTP_FROM_NAME='Development',
                    NEXT_PRIVATE_SIGNING_TRANSPORT='local',NEXT_PRIVATE_TELEMETRY_KEY='',NEXT_PRIVATE_TELEMETRY_HOST='',
                    DO_NOT_TRACK='1',NEXT_TELEMETRY_DISABLED='1',NODE_ENV='production',
                    NPM_CONFIG_OFFLINE='true',NPM_CONFIG_UPDATE_NOTIFIER='false')
        docker(*base,'--name',app,'--network','container:'+pg,'--cap-drop','ALL','--memory','1700m','--cpus','2',
               *[v for k in config for v in ['-e',k]],IMAGE,env=config)
        for _ in range(75):
            if docker('exec',app,'node','-e',"fetch('http://127.0.0.1:3000/api/health').then(x=>console.log(x.status)).catch(()=>{})",check=False)=='200':
                break
            time.sleep(.5)
        else:
            raise RuntimeError('Documenso unavailable')
        result=docker('exec','-i',app,'node','-e',(HERE/'documenso/seed.cjs').read_text(),data=token)
        if json.loads(result)!={'initialized':True}:
            raise RuntimeError('Unable to seed isolated identity')
    except Exception:
        remove()
        raise


def dispatch(req):
    if req.get('op')=='destroy':
        return remove()
    if req.get('op') not in ('snapshot','call'):
        raise ValueError('Unknown command')
    config=json.loads(CONFIG.read_text())
    app,_=names(config['tag'])
    payload=json.dumps({'op':req['op'],'requests':[req],'token':config['token']})
    data=docker('exec','-i',app,'node','-e',(HERE/'documenso/api.cjs').read_text(),data=payload)
    if config['token'] in data or len(data.encode())>60000:
        raise ValueError('Invalid application result')
    return json.loads(data)


if __name__=='__main__':
    os.umask(0o077)
    if sys.argv[1:]==['prepare']:
        prepare()
    else:
        try:
            answer=dispatch(json.loads(sys.stdin.buffer.read(100000)))
            print(json.dumps(answer,allow_nan=False,ensure_ascii=False))
        except Exception:
            print(json.dumps({'failure':'Documenso unavailable'}))
