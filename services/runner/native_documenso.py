"""Forward draft-only operations to the disposable VM's official Documenso API."""
import base64
import hashlib
import json
import re
import secrets
from email import policy
from email.parser import BytesParser
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

VERSION='2.22.0'
BASE='/api/v2/'
COLLECTIONS=('folders','envelopes')
SEEDS=(*COLLECTIONS,'documents','templates')


def metadata():
    path=Path(__file__).parent/'native/documenso.json'
    if not path.is_file():
        path=Path(__file__).resolve().parents[2]/'skills/write-eval/assets/standins/documenso.json'
    data=json.loads(path.read_bytes())
    def digest(value):
        return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    return dict(url_env=data['url_env'],token_env=data['token_env'],routes=len(data['routes']),
                defaults_sha256=digest(data['collections']),routes_sha256=digest(data['routes']),backend='documenso-oss')


def check(ok):
    if not ok:
        raise ValueError('Invalid draft request')


def decode(data):
    def unique(pairs):
        value=dict(pairs)
        check(len(value)==len(pairs))
        return value
    value=json.loads(data,object_pairs_hook=unique)
    json.dumps(value,allow_nan=False)
    return value


def synthetic(email):
    return isinstance(email,str) and re.fullmatch(r'[a-zA-Z0-9._+-]{1,64}@(?:example\.test|[a-zA-Z0-9.-]+\.invalid)',email)


def nested(body,resource,action):
    if action=='delete':
        key=resource+'Id'
        check(body.keys()=={key} and type(body[key]) is int)
        return
    check(body.keys()=={'data','envelopeId'} and isinstance(body['envelopeId'],str))
    check(isinstance(body['data'],list) and 1<=len(body['data'])<=16)
    for row in body['data']:
        check(isinstance(row,dict))
        if action=='update':
            check(type(row['id']) is int)
        if resource=='recipient':
            check(row.keys()<={'id','email','role','name','signingOrder'})
            if action=='create' or 'email' in row:
                check(synthetic(row['email']))
        else:
            check(row.keys()<={'id','type','recipientId','envelopeItemId','page','positionX','positionY','width','height','fieldMeta'})


def valid_payload(value):
    check(isinstance(value,dict) and value.keys()<={'type','title','externalId','visibility','folderId','recipients','meta'})
    check(value['type'] in ('DOCUMENT','TEMPLATE') and isinstance(value['title'],str))
    recipients=value.get('recipients',[])
    check(isinstance(recipients,list) and len(recipients)<=8)
    for row in recipients:
        check(isinstance(row,dict) and row.keys()<={'name','email','role','signingOrder','fields'})
        check(value['type']=='TEMPLATE' and row['email']=='' or synthetic(row['email']))
        check(row['role'] in ('SIGNER','APPROVER','VIEWER','CC','ASSISTANT'))
        fields=row.get('fields',[])
        check(isinstance(fields,list) and len(fields)<=16)
        for field in fields:
            check(isinstance(field,dict) and field.keys()<={'identifier','type','page','positionX','positionY','width','height','fieldMeta'})
    check(isinstance(value.get('meta',{}),dict) and value.get('meta',{}).keys()<={'signingOrder','subject','message','language','timezone'})
    return value


def upload(mime,raw):
    check(isinstance(mime,str) and mime.isascii() and mime.isprintable() and len(mime)<256)
    check(mime.lower().startswith('multipart/form-data;'))
    message=BytesParser(policy=policy.default).parsebytes(b'Content-Type: '+mime.encode()+b'\r\n\r\n'+raw)
    check(message.is_multipart() and not message.defects and len(message.get_payload())==2)
    result={}
    for part in message.iter_parts():
        check(not part.is_multipart() and not part.defects and part.get_content_disposition()=='form-data')
        key=part.get_param('name',header='content-disposition')
        data=part.get_payload(decode=True)
        if key=='files':
            filename=part.get_filename()
            check(re.fullmatch(r'[\w ()-]{1,96}\.pdf',filename,re.I) and part.get_content_type()=='application/pdf')
            check(data.startswith(b'%PDF-') and len(data)<=32768)
            file_bytes=data
            result['files']=[dict(name=filename,sha256=hashlib.sha256(data).hexdigest(),size=len(data))]
        elif key=='payload':
            result['payload']=valid_payload(decode(data))
    check(result.keys()=={'files','payload'})
    return result,file_bytes


def parse(req):
    method=req['method']
    path=req['path']
    check(isinstance(path,str) and path.startswith(BASE) and path.isascii() and path.isprintable() and len(path)<2048)
    url=urlsplit(path)
    check(not url.fragment and not url.netloc and not url.scheme)
    endpoint=url.path[len(BASE):]
    raw=base64.b64decode(req['body'],validate=True)
    check(len(raw)<=65536)
    mime=req['mime']
    params=parse_qs(url.query,max_num_fields=16,keep_blank_values=True,strict_parsing=True) if url.query else {}
    check(all(len(values)==1 for values in params.values()))
    query={k:v[0] for k,v in params.items()}
    body=None
    if method=='GET':
        check(not raw and (endpoint in ('folder','envelope') or re.fullmatch('envelope/envelope_[a-zA-Z0-9_-]{1,96}',endpoint)))
        check(query.keys()<={'page','perPage','query','parentId','type','status','folderId','orderByColumn','orderByDirection','source'})
        action='get' if '/' in endpoint else 'list'
    else:
        check(method=='POST' and not url.query)
        sub=re.fullmatch('envelope/(recipient|field)/(create-many|update-many|delete)',endpoint)
        check(sub or re.fullmatch('(folder|envelope)/(create|delete|update)',endpoint))
        action=endpoint.split('/')[-1].split('-')[0]
        if endpoint=='envelope/create':
            body,content=upload(mime,raw)
            # Forward only the validated parts, never ambiguous MIME input.
            raw,mime=draft(body['payload'],content,body['files'][0]['name'])
        else:
            check(mime.split(';')[0].lower()=='application/json')
            body=decode(raw)
            check(isinstance(body,dict))
            if sub:
                nested(body,sub[1],action)
            elif endpoint=='folder/create':
                check(body.keys()<={'name','type','parentId'})
            else:
                ref=endpoint.split('/')[0]+'Id'
                check(isinstance(body[ref],str))
                if action=='delete':
                    check(body.keys()=={ref})
                else:
                    check(body.keys()=={ref,'data'} and isinstance(body['data'],dict))
                    allowed=('title','externalId','folderId','visibility') if ref=='envelopeId' else ('name','parentId','visibility','pinned')
                    check(body['data'].keys()<=set(allowed))
            mime='application/json'
            raw=json.dumps(body).encode()
    operation=dict(op='call',method=method,path=path[len(BASE):],mime=mime if raw else '',body=base64.b64encode(raw).decode())
    return operation,dict(method=method,path=url.path,query=query,body=body,operation=action,collection=endpoint.split('/')[0]+'s')


def pdf():
    data=b'%PDF-1.4\n'
    offsets=[]
    for index,obj in enumerate((b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources <<>> /Contents 4 0 R >>',
        b'<< /Length 4 >>\nstream\nq Q\nendstream'),1):
        offsets.append(len(data))
        data+=str(index).encode()+b' 0 obj\n'+obj+b'\nendobj\n'
    position=len(data)
    data+=b'xref\n0 5\n0000000000 65535 f \n'
    for offset in offsets:
        data+=('%010d 00000 n \n'%offset).encode()
    return data+b'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+str(position).encode()+b'\n%%EOF\n'

def draft(payload,content=None,filename='Draft.pdf'):
    boundary='----'+secrets.token_hex(16)
    raw=('--'+boundary+'\r\nContent-Disposition: form-data; name="payload"\r\n\r\n'+json.dumps(payload)+'\r\n--'+boundary+'\r\nContent-Disposition: form-data; name="files"; filename="'+filename+'"\r\nContent-Type: application/pdf\r\n\r\n').encode()+(pdf() if content is None else content)+('\r\n--'+boundary+'--\r\n').encode()
    return raw,'multipart/form-data; boundary='+boundary


class Documenso:
    name='documenso'

    def __init__(self,owner=None):
        self.events=[]
        self.rpc=None
        self.initial={}

    def begin(self,seed):
        check(self.rpc and isinstance(seed,dict) and seed.keys()<=set(SEEDS))
        check(all(isinstance(rows,list) for rows in seed.values()) and sum(map(len,seed.values()))<=5)
        mapping={}
        for kind in SEEDS:
            for row in seed.get(kind,[]):
                data=decode(json.dumps(row))
                check(isinstance(data,dict))
                alias=data.pop('id',None)
                check(not alias or isinstance(alias,str) and alias not in mapping)
                field='parentId' if kind=='folders' else 'folderId'
                if field in data:
                    data[field]=mapping[data[field]]
                if kind=='folders':
                    raw,mime=json.dumps(data).encode(),'application/json'
                else:
                    check(data.pop('status','DRAFT')=='DRAFT')
                    default_type='TEMPLATE' if kind=='templates' else 'DOCUMENT'
                    check(kind=='envelopes' or data.get('type',default_type)==default_type)
                    data.setdefault('type',default_type)
                    if 'documentMeta' in data:
                        data['meta']=data.pop('documentMeta')
                    # Seed fixtures may infer the discriminator. API calls
                    # retain the official validation rules.
                    for recipient in data.get('recipients',[]):
                        for field in recipient.get('fields',[]):
                            if 'fieldMeta' in field:
                                field['fieldMeta'].setdefault('type',field['type'].lower())
                    raw,mime=draft(data)
                req=dict(method='POST',path=BASE+('folder' if kind=='folders' else 'envelope')+'/create',body=base64.b64encode(raw).decode(),mime=mime)
                result=self.rpc(parse(req)[0])
                check(result['status']==200 and result['data']['id'])
                if alias:
                    mapping[alias]=result['data']['id']
        self.initial=self.snapshot()

    def snapshot(self):
        snapshot=self.rpc({'op':'snapshot'})
        if set(snapshot)!=set(COLLECTIONS) or not all(isinstance(v,list) for v in snapshot.values()):
            raise RuntimeError('Invalid Documenso state')
        return snapshot

    def call(self,req):
        if len(self.events)>=80:
            raise RuntimeError('Documenso call limit exceeded')
        try:
            operation,entry=parse(req)
        except (ValueError,TypeError,KeyError,AttributeError,IndexError,RecursionError):
            entry=dict(method=req['method'],path=req['path'].split('?')[0],body=None,query={},operation=None,collection=None)
            status,data=422,{'message':'Use a supported draft operation and synthetic recipients.'}
        else:
            result=self.rpc(operation)
            status,data=result['status'],result['data']
            if type(status) is not int or status not in (200,201,400,401,403,404,409,422,429):
                raise RuntimeError('Unexpected Documenso API result')
        entry.update(status=status,response=data,backend='documenso-oss',version=VERSION)
        self.events.append(dict(service=self.name,entry=entry))
        return [status,data,{'content-type':'application/json'}]

    def destroy(self):
        if not self.rpc or self.rpc({'op':'destroy'}).get('removed') is not True:
            raise RuntimeError('Documenso cleanup unverified')
        return dict(removed=True,version=VERSION)
