"""Private controller. Provider credentials and owner reads stay on Railway."""
import base64
import hashlib
import http.client
import json
import os
import re
from urllib.parse import urlsplit, unquote


class Twins:
    def __init__(self):
        self.record = None
        self.initial = None
        self.sealed = False
        self.statuses = []
        self.providers = None

    def request(self, method, path, token, raw=None, mime='application/json', retry_digest=None, workbook_session=None, dropbox_arg=None):
        url = urlsplit(os.environ['TWINS_URL'])
        if not (url.scheme == 'http' and url.hostname.endswith('.railway.internal') and not url.path):
            raise ValueError('A private Twins origin is required')
        conn = http.client.HTTPConnection(url.hostname, url.port, timeout=12)
        try:
            outgoing = {'Authorization': 'Bearer '+token, 'Content-Type': mime}
            if retry_digest is not None:
                outgoing['Idempotency-Key'] = retry_digest
            if workbook_session is not None:
                outgoing['Workbook-Session-Id'] = workbook_session
            if dropbox_arg is not None:
                outgoing['Dropbox-API-Arg'] = dropbox_arg
            conn.request(method, path, raw, outgoing)
            response = conn.getresponse()
            body = response.read()
            if '/services/' in path:
                headers = {k.lower(): v for k, v in response.getheaders()
                           if k.lower() in ('content-type', 'retry-after', 'x-restli-id', 'etag', 'link', 'dropbox-api-result')
                           and v.isascii() and v.isprintable() and len(v) < 4096}
                kind = headers.get('content-type', '').split(';')[0]
                if kind == 'application/octet-stream':
                    answer = {'content_base64':base64.b64encode(body).decode('ascii')}
                else:
                    answer = body.decode('utf-8') if kind == 'text/plain' else json.loads(body) if body else None
                return response.status, answer, headers
            return response.status, json.loads(body) if body else None
        finally:
            conn.close()

    def inspect(self, path):
        status, data = self.request('GET', self.root+path, self.record['owner_token'])
        if status != 200:
            raise RuntimeError('Twins inspection failed')
        return data

    def catalog(self):
        if self.providers is None:
            code, data = self.request('GET', '/v1/catalog', '')
            services = data.get('services') if code == 200 and isinstance(data, dict) else None
            if not isinstance(services, dict) or not services:
                raise RuntimeError('Private provider catalog unavailable')
            self.providers = services
        return self.providers

    def begin(self, seed):
        if self.record or not isinstance(seed, dict) or not seed or not set(seed) <= self.catalog().keys():
            raise ValueError('Invalid service selection')
        data = json.dumps({'services': list(seed), 'seed': seed, 'ttl_seconds': 900}).encode()
        if len(data) > 65536:
            raise ValueError('Twins seed exceeds 64 KiB')
        code, record = self.request('POST', '/v1/runs', os.environ['TWINS_CREATE_KEY'].strip(), data)
        if code != 201:
            raise RuntimeError('Twins create failed (HTTP %d)' % code)
        self.record = record
        self.root = '/v1/runs/'+record['id']
        self.initial = self.inspect('/state')['services']
        return {'id': record['id']}

    def call(self, req):
        route = req['path']
        if not self.record or self.sealed or req['service'] not in self.record['services']:
            raise ValueError('No active service')
        if (req['method'] not in ('GET','POST','PATCH','PUT','DELETE') or not re.fullmatch(r'/[^/\s#][^\s#]*|/',route)
                or any(s in ('.','..','__standin') for s in unquote(route.split('?',1)[0]).split('/'))):
            raise ValueError('Invalid provider request')
        raw = base64.b64decode(req['body'], validate=True)
        if len(raw) > 65536:
            raise ValueError('Body exceeds 64 KiB')
        path = self.record['services'][req['service']]['base_path']+route
        options = {}
        if req['service'] in ('loops','resend') and 'idempotency' in req:
            key = req['idempotency']
            # Never forward the caller's raw header. An invalid key must still
            # reach the engine as an invalid value for an auditable rejection.
            valid = isinstance(key,str) and 0 < len(key) <= (256 if req['service']=='resend' else 100) and key.isascii() and key.isprintable()
            options['retry_digest'] = hashlib.sha256(key.encode()).hexdigest() if valid else ''
        if req['service'] == 'excel' and 'workbook_session' in req:
            key = req['workbook_session']
            valid = isinstance(key,str) and re.fullmatch(r'[0-9a-f]{32}',key)
            options['workbook_session'] = key if valid else 'invalid'
        if req['service']=='dropbox' and 'dropbox_arg' in req:
            value=req['dropbox_arg']
            valid=isinstance(value,str) and value.isascii() and value.isprintable() and len(value)<4096
            options['dropbox_arg']=value if valid else 'invalid'
        code, data, headers = self.request(req['method'],path,self.record['agent_token'],raw,req['mime'],**options)
        self.statuses.append([req['service'],req['method'],route.split('?')[0],code])
        return [code,data,headers]

    def finish(self):
        if not self.record or self.sealed:
            raise ValueError('No open session')
        self.sealed = True
        events, after = [], 0
        while True:
            page = self.inspect('/events?limit=50&after='+str(after))
            events.extend(page['events'])
            if len(page['events']) < 50:
                break
            after = page['next_after']
        return dict(initial=self.initial, final=self.inspect('/state')['services'], events=events)

    def destroy(self):
        if not self.record:
            return None
        owner = self.record['owner_token']
        status,_ = self.request('DELETE',self.root,owner)
        check,_ = self.request('GET',self.root,owner)
        if status not in (204,404) or check != 404:
            raise RuntimeError('Twins cleanup could not be verified')
        return dict(id=self.record['id'], deleted=True, read_after_delete=check)
