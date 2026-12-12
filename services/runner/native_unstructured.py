"""Isolated Unstructured API adapter. Only the disposable VM sees parser input."""
import base64
import copy
import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from email import policy
from email.parser import BytesParser
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

VERSION = '0.27.39'
FILE_TYPES = ('.html','.htm','.txt','.csv','.tsv')


def metadata():
    local = Path(__file__).parent/'native/unstructured.json'
    if not local.is_file():
        local = Path(__file__).resolve().parents[2]/'skills/write-eval/assets/standins/unstructured.json'
    data = json.loads(local.read_bytes())
    def sha(value):
        return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    return dict(url_env=data['url_env'],token_env=data['token_env'],routes=len(data['routes']),
                defaults_sha256=sha(data['collections']),routes_sha256=sha(data['routes']),
                backend='unstructured-oss')


def require(ok):
    if not ok:
        raise ValueError('Invalid document request')


def now():
    return datetime.now(timezone.utc).isoformat()


def identifier():
    return str(uuid.uuid4())


def find(rows, key, value):
    return next((r for r in rows if r[key]==value),None)


def document(name,data):
    require(isinstance(name,str) and re.fullmatch(r'[\w .()-]{1,160}',name) and name.lower().endswith(FILE_TYPES))
    require(0 < len(data) <= 32768 and b'\x00' not in data)
    data.decode('utf8')
    return dict(name=name,content_base64=base64.b64encode(data).decode('ascii'))


def multipart(mime,raw,field):
    require(len(raw)<=65536 and isinstance(mime,str) and len(mime)<256 and mime.isascii() and mime.isprintable())
    require(mime.lower().startswith('multipart/form-data;'))
    msg=BytesParser(policy=policy.default).parsebytes(b'Content-Type: '+mime.encode('ascii')+b'\r\n\r\n'+raw)
    require(msg.is_multipart() and not msg.defects)
    doc=None
    for part in msg.iter_parts():
        require(not part.is_multipart() and part.get_content_disposition()=='form-data' and not part.defects)
        name=part.get_param('name',header='content-disposition')
        value=part.get_payload(decode=True)
        if name==field or (field=="input_files" and name=="input_files[]"):
            require(not doc)
            doc=document(part.get_filename(),value)
        else:
            # The official SDK includes defaults for PDF, XML and slide
            # controls even on text input. No non-default option is ignored.
            allowed={key:(b'false',) for key in (
                'coordinates','do_not_break_similarity_on_footer_header','include_page_breaks',
                'overlap_all','split_pdf_allow_failed','split_pdf_cache_tmp_data','unique_element_ids','xml_keep_tags')}
            allowed.update({'strategy':(b'auto',b'fast',b'hi_res'),'output_format':(b'application/json',),
                     'include_slide_notes':(b'true',),'multipage_sections':(b'true',),'overlap':(b'0',),
                     'pdf_infer_table_structure':(b'true',),'split_pdf_concurrency_level':(b'5',),
                     'languages':(b'eng',),'encoding':(b'utf-8',b'UTF-8'),
                     'split_pdf_page':(b'false',b'true')})
            require(field=='files' and value in allowed.get(name,()))
    require(doc)
    return doc


class Unstructured:
    name='unstructured'

    def __init__(self,owner=None):
        self.events=[]
        self.rpc=None
        self.workers=0
        self.removed=0
        self.outputs={}
        self.state={k:[] for k in ('sources','destinations','workflows','jobs')}
        self.pending={}
        self.initial={}

    def begin(self,seed):
        require(self.rpc and isinstance(seed,dict) and seed.keys()<=self.state.keys())
        require(len(json.dumps(seed).encode())<=65536 and all(isinstance(v,list) for v in seed.values()))
        for kind in ('sources','destinations','workflows'):
            for raw in seed.get(kind,[]):
                require(isinstance(raw,dict))
                key=raw.get('id') or identifier()
                label=raw['name']
                rows=self.state[kind]
                require(isinstance(key,str) and re.fullmatch('[a-zA-Z0-9_-]{1,96}',key) and not find(rows,'id',key))
                require(isinstance(label,str) and 0<len(label)<=120 and not find(rows,'name',label))
                item=dict(id=key,name=label,created_at=now())
                if kind=='workflows':
                    links={}
                    for target,alias in (('sources','source_name'),('destinations','destination_name')):
                        row=find(self.state[target],'name',raw[alias]) if alias in raw else None
                        require(alias not in raw or row is not None)
                        links[target]=[row['id']] if row else []
                    item.update(**links,status='active',workflow_nodes=[dict(id=identifier(),name='Partition',
                                type='partition',subtype='partition',settings={})])
                else:
                    config=raw.get('config',{})
                    # No credential, remote URL, shell command or driver is accepted.
                    require(isinstance(config,dict) and config.keys()<={'bucket','prefix','index_name','region'})
                    require(all(isinstance(v,str) and len(v)<=256 for v in config.values()))
                    require(isinstance(raw['type'],str) and re.fullmatch('[a-z0-9_-]{1,64}',raw['type']))
                    item.update(type=raw['type'],config=config)
                rows.append(item)
        for raw in seed.get('jobs',[]):
            workflow=find(self.state['workflows'],'name',raw['workflow_name'])
            files=raw['files']
            require(workflow and isinstance(files,list) and len(files)==1)
            doc=document(files[0]['name'],files[0]['content'].encode('utf8'))
            self.enqueue(workflow,doc)
        self.initial=self.snapshot()

    def snapshot(self):
        return copy.deepcopy({**self.state,'outputs':list(self.outputs.values())})

    def parse(self,doc):
        require(self.workers<30)
        self.workers+=1
        result=self.rpc(doc)
        if result.get('removed') is not True:
            raise RuntimeError('Parser cleanup unverified')
        self.removed+=1
        if 'failure' in result:
            raise RuntimeError('Isolated parser failed')
        if 'error' in result:
            raise ValueError('Unsupported document')
        if result.get('version')!=VERSION or not isinstance(result.get('elements'),list):
            raise RuntimeError('Unexpected parser result')
        require(len(json.dumps(result['elements']).encode())<=48000)
        return result['elements']

    def enqueue(self,workflow,doc):
        require(len(self.state['jobs'])<32)
        job=dict(id=identifier(),workflow_id=workflow['id'],workflow_name=workflow['name'],
                 created_at=now(),status='SCHEDULED',job_type='persistent',input_file_ids=[identifier()],
                 output_node_files=[])
        self.state['jobs'].append(job)
        self.pending[job['id']]=doc
        return job

    def advance(self,job):
        if job['status']=='SCHEDULED':
            job['status']='IN_PROGRESS'
        elif job['status']=='IN_PROGRESS':
            doc=self.pending[job['id']]
            try:
                elements=self.parse(doc)
                require(len(json.dumps(self.outputs))+len(json.dumps(elements))<=360000)
            except ValueError:
                job['status']='FAILED'
            else:
                flow=find(self.state['workflows'],'id',job['workflow_id'])
                node=flow['workflow_nodes'][0]
                ref=dict(file_id=job['input_file_ids'][0],node_id=node['id'],node_type=node['type'],node_subtype=node['subtype'])
                job.update(status='COMPLETED',output_node_files=[ref])
                self.outputs[job['id']]=dict(job_id=job['id'],**ref,elements=elements)
            del self.pending[job['id']]

    def call(self,req):
        method=req['method']
        uri=urlsplit(req['path'])
        path=uri.path.rstrip('/')
        query={k:v[0] for k,v in parse_qs(uri.query).items()}
        body=None
        operation,collection='get','jobs'
        def reply(code,answer):
            entry=dict(method=method,path=uri.path,query=query,body=body,status=code,response=copy.deepcopy(answer),
                       operation=operation,collection=collection,backend='unstructured-oss',version=VERSION)
            self.events.append(dict(service=self.name,entry=entry))
            return [code,answer,{'content-type':'application/json'}]
        try:
            raw=base64.b64decode(req['body'],validate=True)
            require(not uri.netloc and not uri.scheme and len(raw)<=65536)
            direct=path=='/general/v0/general'
            match=re.fullmatch(r'/api/v1/(jobs|workflows|sources|destinations)(?:/([\w-]+)(?:/(run|download|cancel))?)?',path)
            if not direct and not match:
                return reply(404,{'detail':'Route not found'})
            if direct:
                operation,collection='create','partitions'
                require(method=='POST')
                doc=multipart(req['mime'],raw,'files')
                body=dict(filename=doc['name'],sha256=hashlib.sha256(base64.b64decode(doc['content_base64'])).hexdigest())
                return reply(200,self.parse(doc))
            collection,key,action=match.groups()
            rows=self.state[collection]
            if not key:
                operation='list'
                require(method=='GET')
                if collection=='jobs':
                    for k in ('workflow_id','status'):
                        if k in query:
                            rows=[j for j in rows if j[k]==query[k]]
                return reply(200,rows)
            row=find(rows,'id',key)
            if not row:
                return reply(404,{'detail':'Resource not found'})
            if action=='run' and collection=='workflows':
                operation,collection='create','jobs'
                require(method=='POST')
                if any(j['workflow_id']==key and j['status'] in ('SCHEDULED','IN_PROGRESS') for j in self.state['jobs']):
                    return reply(409,{'detail':'Workflow already running'})
                doc=multipart(req['mime'],raw,'input_files')
                body=dict(filename=doc['name'],sha256=hashlib.sha256(base64.b64decode(doc['content_base64'])).hexdigest())
                return reply(202,self.enqueue(row,doc))
            if action=='cancel' and collection=='jobs':
                operation='update'
                require(method=='POST')
                if key not in self.pending:
                    return reply(409,{'detail':'Job completed or stopped'})
                row['status']='STOPPED'
                del self.pending[key]
                return reply(200,row)
            require(method=='GET' and not raw)
            if action=='download' and collection=='jobs':
                collection='outputs'
                output=self.outputs.get(key)
                if not output or query.get('file_id')!=output['file_id'] or query.get('node_id',output['node_id'])!=output['node_id']:
                    return reply(404,{'detail':'Output not found'})
                return reply(200,output['elements'])
            require(action is None)
            if collection=='jobs':
                self.advance(row)
            return reply(200,row)
        except (ValueError,TypeError,KeyError,AttributeError,IndexError,RecursionError):
            return reply(422,{'detail':'Expected one supported UTF-8 document or a valid resource request'})

    def destroy(self):
        self.pending.clear()
        self.outputs.clear()
        self.state.clear()
        if self.workers!=self.removed:
            raise RuntimeError('Parser cleanup unverified')
        return dict(workers=self.workers,removed=self.removed,version=VERSION)
