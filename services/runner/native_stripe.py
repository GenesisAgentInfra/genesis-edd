"""Single-run Stripe customer sandbox. The VM never receives a provider key."""
import base64
import hashlib
import http.client
import json
import os
import re
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from reserve import consume
from urllib.parse import parse_qs, urlencode


def provision():
    # No inherited profile, key, login, git identity or agent-controlled arguments.
    import tomllib
    with tempfile.TemporaryDirectory(prefix='edd-stripe-') as home:
        env = {'HOME': home, 'XDG_CONFIG_HOME': home + '/.config', 'PATH': os.environ['PATH'],
               'STRIPE_CLI_TELEMETRY_OPTOUT': '1', 'BROWSER': 'false'}
        try:
            subprocess.run(['stripe', 'sandbox', 'create', '--non-interactive', '--email', 'you@example.com'],
                           env=env, cwd=home, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=20, check=True)
            config = tomllib.loads((Path(home)/'.config/stripe/config.toml').read_text())
            profile = config['profiles']['default']
            key, expiry = profile['test_mode_api_key'], profile['sandbox_expires_at']
            if not key.startswith('rkcs_test_') or not profile.get('sandbox_claim_url') or not expiry:
                raise ValueError()
            return key, expiry
        except (OSError, KeyError, ValueError, subprocess.SubprocessError):
            raise RuntimeError('Stripe temporary sandbox provisioning failed') from None


def fingerprint(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def metadata():
    local = Path(__file__).parent / 'native' / 'stripe.json'
    if not local.is_file():
        local = Path(__file__).resolve().parents[2] / 'skills/write-eval/assets/standins/stripe.json'
    data = json.loads(local.read_bytes())
    return dict(url_env=data['url_env'],token_env=data['token_env'],routes=len(data['routes']),
                defaults_sha256=fingerprint(data['collections']),routes_sha256=fingerprint(data['routes']),
                backend='stripe-temporary-sandbox')


def form(raw):
    if not raw:
        return {}
    fields = parse_qs(raw,keep_blank_values=True,strict_parsing=True,max_num_fields=16,errors='strict')
    if any(len(values)!=1 for values in fields.values()):
        raise ValueError()
    return {key: values[0] for key, values in fields.items()}


def safe_fields(data):
    if not isinstance(data,dict) or set(data)-{'email','name','description'}:
        return False
    if not all(isinstance(v,str) and len(v)<=500 and not re.search(r'[\x00-\x1f]',v) for v in data.values()):
        return False
    return 'email' not in data or bool(re.fullmatch(r'[a-zA-Z0-9.+_-]+@(?:example\.(?:com|org|net)|[a-zA-Z0-9-]+\.invalid)',data['email']))


class Stripe:
    name = 'stripe'
    base = '/v1/customers'

    def __init__(self, owner=None):
        self.owner = owner
        self.key = None
        self.expiry = None
        self.calls = 0
        self.empty_at_start = False
        self.events = []
        self.initial = {}

    def begin(self, seed):
        if (not isinstance(seed,dict) or set(seed)-{'customers'} or not isinstance(seed.get('customers',[]),list)
                or len(seed.get('customers',[]))>5 or not all(safe_fields(row) for row in seed.get('customers',[]))):
            raise ValueError('Expected up to five synthetic customer seeds, without preset identifiers')
        self.key, self.expiry = consume(self.owner) or provision()
        if self.snapshot()['customers']:
            raise RuntimeError('Stripe sandbox is not empty')
        self.empty_at_start = True
        for row in seed.get('customers',[]):
            status, _ = self.send('POST',self.base,row)
            if status!=200:
                raise RuntimeError('Stripe rejected sandbox seed')
        self.initial = self.snapshot()

    def send(self, method, path, values=None, idem=None):
        if not self.key or not self.key.startswith('rkcs_test_'):
            raise RuntimeError('No temporary Stripe sandbox')
        headers = {'Authorization':'Bearer '+self.key,'Content-Type':'application/x-www-form-urlencoded'}
        if idem:
            headers['Idempotency-Key'] = idem
        conn = http.client.HTTPSConnection('api.stripe.com', timeout=6)
        try:
            conn.request(method,path,urlencode(values or {}),headers)
            response = conn.getresponse()
            raw = response.read(1 << 20)
            answer = json.loads(raw)
            if (not isinstance(answer,dict) or answer.get('livemode') or self.key.encode() in raw
                    or response.status in (401,403,429) or response.status>=500 or 300<=response.status<400):
                raise RuntimeError('Stripe sandbox unavailable or returned an unsafe response')
            if response.status==200:
                if answer.get('object') == 'customer':
                    identity = answer['id']
                    if not re.fullmatch(r'cus_[A-Za-z0-9]+',identity):
                        raise RuntimeError('Unexpected Stripe identifier')
                elif answer.get('object')!='list' or any(row.get('livemode') is not False for row in answer['data']):
                    raise RuntimeError('Unexpected Stripe response')
            return response.status,answer
        finally:
            conn.close()

    def snapshot(self):
        code,data = self.send('GET',self.base+'?limit=100')
        if code!=200 or data.get('has_more'):
            raise RuntimeError('Incomplete Stripe state')
        return {'customers':data['data']}

    def call(self, req):
        self.calls += 1
        if self.calls>32:
            raise RuntimeError('Stripe call limit reached')
        method = req['method']
        path = req['path']
        match = re.fullmatch(r'/v1/customers(?:/(cus_[A-Za-z0-9]+))?(?:\?([^#\s]*))?',path)
        identity = match[1] if match else None
        operation = {'GET':'get' if identity else 'list','POST':'update' if identity else 'create','DELETE':'delete'}.get(method)
        code,answer = 400,{'error':{'type':'invalid_request_error','message':'Unsupported sandbox request'}}
        body,query = {},{}
        try:
            raw = base64.b64decode(req['body'],validate=True)
            if len(raw)>8192 or not match or not operation or (method=='DELETE' and not identity):
                raise ValueError()
            query = form(match[2] or '')
            if query and (method!='GET' or identity or set(query)-{'email','limit','starting_after','ending_before'}):
                raise ValueError()
            if 'email' in query and not safe_fields({'email':query['email']}):
                raise ValueError()
            if raw:
                if method!='POST' or req['mime'].split(';')[0].strip().lower()!='application/x-www-form-urlencoded':
                    raise ValueError()
                body = form(raw.decode('utf-8'))
                if not safe_fields(body):
                    raise ValueError()
            idem = req.get('idempotency')
            if idem is not None and (method!='POST' or not isinstance(idem,str) or not re.fullmatch('[ -~]{1,255}',idem)):
                raise ValueError()
            target = self.base + ('/'+identity if identity else '') + ('?'+urlencode(query) if query else '')
        except (ValueError, UnicodeError):
            body,query = {},{}
        else:
            code,answer = self.send(method,target,body,idem)
        event = dict(time=datetime.now(timezone.utc).isoformat(),method=method,path=path.split('?',1)[0],
                     query=query,body=body,status=code,response=answer,operation=operation,collection='customers',
                     backend='stripe-temporary-sandbox')
        self.events.append(dict(service=self.name,entry=event))
        return [code,answer,{'content-type':'application/json'}]

    def destroy(self):
        if self.key is None:
            return None
        try:
            if not self.empty_at_start:
                raise RuntimeError('Stripe initial state could not be verified')
            # Discover successful writes even if the VM timed out awaiting a response.
            rows = self.snapshot()['customers']
            for row in rows:
                if not re.fullmatch(r'cus_[A-Za-z0-9]+',row['id']):
                    raise RuntimeError('Unexpected Stripe identifier')
                code,obj = self.send('DELETE',self.base+'/'+row['id'])
                if code!=200 or obj.get('deleted') is not True:
                    raise RuntimeError('Stripe cleanup failed')
            if self.snapshot()['customers']:
                raise RuntimeError('Stripe cleanup unverified')
            return dict(customers_remaining=0,credential_discarded=True,sandbox_expires_at=self.expiry)
        finally:
            self.key = None
