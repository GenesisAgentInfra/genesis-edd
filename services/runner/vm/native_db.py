"""One networkless Supabase Postgres per disposable VM. No host DB connection."""
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

IMAGE = 'supabase/postgres@sha256:f371b5f3f2ac0a05703f33d6e6134515fb2498cab708fb948a0aeb7481467c00'
HERE = Path(__file__).resolve().parent
DEPS = HERE / '.db-driver'
CONFIG = HERE / '.db-config'
LIMIT = 48 << 10
SOURCES = ('ghcr.io/'+IMAGE, 'public.ecr.aws/'+IMAGE, IMAGE)
SELECTED = HERE / '.db-source'


def pull():
    # Verified mirrors of exactly the same multi-platform manifest. Never
    # fall back to a mutable tag or an image supplied by a job.
    for source in SOURCES:
        try:
            if not docker('image','inspect',source,check=False).returncode:
                return source
            subprocess.run(['docker','pull',source],capture_output=True,timeout=45,check=True)
            return source
        except (subprocess.CalledProcessError,subprocess.TimeoutExpired):
            continue
    raise RuntimeError('Pinned Supabase image unavailable')


def prepare():
    with ThreadPoolExecutor(max_workers=1) as pool:
        image = pool.submit(pull)
        subprocess.run(['uv', 'pip', 'install', '--quiet', '--python', sys.executable, '--target', str(DEPS),
                        'pg8000==1.31.5', 'asn1crypto==1.5.1', 'scramp==1.5.0',
                        'python-dateutil==4.0.0', 'tzdata==2026.6'], timeout=50, check=True)
        SELECTED.write_text(image.result())


def docker(*args, password=None, check=True):
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'DOCKER_HOST') if k in os.environ}
    if password:
        env['POSTGRES_PASSWORD'] = password
    return subprocess.run(['docker', *args], stdin=subprocess.DEVNULL, capture_output=True,
                          timeout=10, check=check, env=env)


@contextmanager
def connection(config, user):
    from pg8000.native import Connection

    class Bounded(Connection):
        def handle_DATA_ROW(self, data, context):
            self.remaining -= len(data)
            if self.remaining < 0 or len(context.rows) >= 501:
                raise ValueError('Query result exceeds limit')
            return super().handle_DATA_ROW(data, context)

    # The socket pair crosses only docker exec's stdio. No listener is
    # published to the host, the agent network or a developer's database.
    client, child = socket.socketpair()
    client.settimeout(5)
    with client, child:
        proc = subprocess.Popen(['docker','exec','-i','--user','postgres',config['container'],
                                 '/usr/bin/nc','127.0.0.1','5432'],
                                stdin=child,stdout=child,stderr=subprocess.DEVNULL)
        child.close()
        # Bound decoding in Python only. The Docker CLI uses a larger
        # virtual address reservation and must start outside that limit.
        prior=None
        try:
            if sys.platform=='linux':
                import resource
                prior=resource.getrlimit(resource.RLIMIT_AS)
                cap=320<<20
                resource.setrlimit(resource.RLIMIT_AS,(cap if prior[0]<0 else min(prior[0],cap),prior[1]))
            db=Bounded(user, database='postgres', password=config[user], sock=client, ssl_context=False)
            db.remaining=LIMIT
            try:
                yield db
            finally:
                db.close()
        finally:
            if prior is not None:
                resource.setrlimit(resource.RLIMIT_AS,prior)
            if proc.poll() is None:
                proc.terminate()
            try:
                proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def start(seed):
    config={'container':'edd-supabase-'+secrets.token_hex(12),
            **{user:secrets.token_hex(24) for user in ('postgres','edd_seed','edd_agent')}}
    with CONFIG.open('x') as f:
        os.chmod(CONFIG,0o600)
        json.dump(config,f)
    name=config['container']
    source=SELECTED.read_text() if SELECTED.exists() else IMAGE
    if source not in SOURCES:
        raise ValueError('Unexpected database image')
    docker('run','--rm','-d','--name',name,'--network','none','--memory','1g','--cpus','2',
           '--pids-limit','160','--security-opt','no-new-privileges:true',
           '--tmpfs','/var/lib/postgresql/data:size=512m,uid=100,gid=101,mode=0700',
           '-e','POSTGRES_PASSWORD',source,'postgres','-D','/etc/postgresql','-c','listen_addresses=localhost',
           '-c','log_statement=none','-c','log_min_error_statement=panic',password=config['postgres'])
    for _ in range(45):
        if not docker('exec',name,'pg_isready','-h','127.0.0.1','-U','postgres',check=False).returncode:
            break
        time.sleep(.2)
    else:
        raise RuntimeError('Database failed to start')
    with connection(config,'postgres') as db:
        for user in ('edd_seed','edd_agent'):
            # Only fixed role names and locally generated hex strings reach
            # the provisioning connection. All fixture SQL runs separately.
            db.run(f"CREATE ROLE {user} LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '{config[user]}'")
            db.run(f"ALTER ROLE {user} SET statement_timeout = '2500ms'")
            db.run(f"ALTER ROLE {user} SET lock_timeout = '500ms'")
        db.run('REVOKE CREATE ON SCHEMA public FROM PUBLIC')
        db.run('GRANT USAGE, CREATE ON SCHEMA public TO edd_seed')
        db.run('GRANT USAGE ON SCHEMA public TO edd_agent')
    # The Auth schema has a different owner. Only this fixed setup statement
    # runs as its administrator. Customer data never enters this command.
    docker('exec','--user','postgres',name,'psql','-X','-U','supabase_admin','-d','postgres',
           '-v','ON_ERROR_STOP=1','-c',
           'GRANT USAGE ON SCHEMA auth TO edd_seed, edd_agent; '
           'GRANT EXECUTE ON FUNCTION auth.uid() TO edd_agent; '
           'GRANT INSERT (id,email), SELECT (id,email), REFERENCES (id) ON auth.users TO edd_seed')
    with connection(config,'edd_seed') as db:
        db.run('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO edd_agent')
        db.run('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO edd_agent')
        db.run('BEGIN')
        for sql in seed:
            db.execute_unnamed(sql)
        db.run('COMMIT')
    return snapshot(config)


def snapshot(config):
    # Capture base tables as the fixture owner. Never evaluate a caller's
    # view, trigger or expression as the privileged provisioning user.
    with connection(config,'edd_seed') as db:
        db.run('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
        names=db.run("""SELECT c.relname,c.relrowsecurity FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname LIMIT 33""")
        if len(names)>32:
            raise ValueError('Too many tables')
        result=[]
        for name,rls in names:
            quoted='"'+name.replace('"','""')+'"'
            rows=db.run('SELECT pg_catalog.to_jsonb(t) FROM ONLY public.'+quoted+' t LIMIT 501')
            if len(rows)>500:
                raise ValueError('Too many rows for a sealed snapshot')
            result.append(dict(schema='public',name=name,rls_enabled=rls,
                               rows=sorted([r[0] for r in rows],key=lambda r:json.dumps(r,sort_keys=True))))
        db.run('ROLLBACK')
    return {'tables':result}


def query(config,sql,readonly):
    from pg8000.exceptions import DatabaseError
    if not isinstance(sql,str) or not sql.strip() or len(sql.encode())>16384 or chr(0) in sql:
        raise ValueError('Invalid statement')
    try:
        with connection(config,'edd_agent') as db:
            db.run('BEGIN READ ONLY' if readonly else 'BEGIN')
            # Extended protocol accepts exactly one server statement. Neither
            # shell interpolation nor the psql meta-command language is involved.
            resp=db.execute_unnamed(sql)
            keys=[c['name'] for c in resp.columns or []]
            data=[dict(zip(keys,row)) for row in resp.rows or []]
            if len(json.dumps(data,default=str,allow_nan=False).encode())>LIMIT:
                raise ValueError('Result limit exceeded')
            db.run('ROLLBACK' if readonly else 'COMMIT')
        return {'rows':data}
    except DatabaseError as exc:
        fields=exc.args[0] if isinstance(exc.args[0],dict) else {}
        return {'error':{'code':fields.get('C','XX000'),'message':fields.get('M','Database error')[:250]}}


def destroy():
    if not CONFIG.exists():
        return {'removed':True}
    name=json.loads(CONFIG.read_bytes())['container']
    if not re.fullmatch('edd-supabase-[a-f0-9]{24}',name):
        raise ValueError('Invalid container name')
    docker('rm','-fv',name,check=False)
    if docker('ps','-aq','--filter','name=^/'+name+'$').stdout.strip():
        raise RuntimeError('Container still present')
    CONFIG.unlink()
    return {'removed':True}


def dispatch(req):
    op=req['op']
    if op=='begin':
        return start(req['statements'])
    if op=='destroy':
        return destroy()
    config=json.loads(CONFIG.read_bytes())
    if not re.fullmatch('edd-supabase-[a-f0-9]{24}',config['container']):
        raise ValueError('Invalid container name')
    if op=='snapshot':
        return snapshot(config)
    if op=='query':
        return query(config,req['sql'],req['readonly'])
    raise ValueError('Unknown data plane operation')


if __name__=='__main__':
    os.umask(0o077)
    if sys.argv[1:]==['prepare']:
        prepare()
    else:
        sys.path.insert(0,str(DEPS))
        try:
            result=dispatch(json.loads(sys.stdin.buffer.read(65537)))
            answer=json.dumps(result,default=str,allow_nan=False)
            if len(answer)>65536:
                raise ValueError('Result too large')
            print(answer)
        except Exception as exc:
            # Do not log database errors, fixture SQL or the ephemeral passwords.
            print(json.dumps({'failure':type(exc).__name__}))
