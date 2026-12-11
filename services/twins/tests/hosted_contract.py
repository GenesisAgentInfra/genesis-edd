"""Test the shipped VM bridge and controller against the real two-process HTTP service."""
import base64
import http.client
import json
import os
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote, urlsplit

import contract
from protocol_contract import exercise, slack_mcp, google_docs, google_sheets, google_slides, google_drive, directory, attio, loops, microsoft, onedrive, excel, excel_seed, dropbox, linear, linear_seed, resend

# The runner has a standalone module named twins. Load by path instead of
# shadowing the API's package on sys.path.
from importlib.util import module_from_spec, spec_from_file_location

root = Path(__file__).resolve().parents[3]
runner = root / 'services/runner'


def load(name, file):
    spec = spec_from_file_location(name, file)
    mod = module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


bridge = load('vm_bridge', runner / 'vm/vm.py')
broker = load('broker', runner / 'twins.py')
client = broker.Twins()
base = urlsplit(contract.BASE)
assert base.hostname == '127.0.0.1'
connect = http.client.HTTPConnection
assets = root / 'skills/write-eval/assets/standins'


def request(service, verb, path, data=None, auth=None, idem=None, workbook=None, dbx=None):
    h = {} if auth is None else {'Authorization': auth[0] if isinstance(auth,list) else auth}
    if idem is not None:
        h["Idempotency-Key"] = idem
    if dbx is not None:
        h["Dropbox-API-Arg"] = json.dumps(dbx)
    if workbook is not None:
        h["Workbook-Session-Id"] = workbook
    raw = data if isinstance(data,bytes) else b'' if data is None else json.dumps(data).encode()
    return bridge.provider(service, {'method':verb, 'path':path, 'headers':h, 'body':base64.b64encode(raw).decode()})


def run():
    catalog = client.catalog()
    assert sorted(catalog) == sorted(json.loads((assets.parent/'hosted.json').read_bytes()))
    cfg = {n: json.loads((assets/(n+'.json')).read_bytes()) for n in catalog}
    bridge.hosted = {n: bridge.hosted_seed(n, cfg[n], {}, catalog[n]) for n in catalog}
    assert all(not item for item in bridge.hosted.values())
    bridge.auth = {n: d.get('headers', {}) for n,d in cfg.items()}
    bridge.local = {}
    def cloud(op, **kwargs):
        assert op == 'call'
        return client.call(kwargs)
    bridge.cloud = cloud
    bridge.hosted['excel'] = excel_seed()
    bridge.hosted['linear'] = linear_seed()
    client.begin(bridge.hosted)
    try:
        issue_path = '/repos/acme/webapp/issues'
        assert request('github', 'GET', issue_path, auth='wrong')[0] == 401
        status, issue, _ = request('github','POST',issue_path,{'title':'Review staging'},'token genesis-test-github')
        assert status == 201
        target = issue_path+'/'+str(issue['number'])
        status, read, _ = request('github','GET',target,auth='Bearer genesis-test-github')
        assert status == 200 and read['title']=='Review staging'
        status, closed, _ = request('github','PATCH',target,{'state':'closed'},'bearer genesis-test-github')
        assert status == 200 and closed['state']=='closed'
        li = 'Bearer genesis-test-linkedin'
        code, text, info = request('linkedin','POST','/rest/posts',{'author':'urn:li:person:9','commentary':'A test post'},li)
        assert code==201 and text=='' and 'x-restli-id' in info
        post = '/rest/posts/'+quote(info['x-restli-id'],safe='')
        assert request('linkedin','GET',post,auth=li)[1]['commentary']=='A test post'
        assert request('linkedin','DELETE',post,auth=li)[0]==204
        assert request('linkedin','GET',post,auth=li)[0]==404
        def provider(name, method, path, expected, body, idem=None, workbook=None, dbx=None):
            status, data, _ = request(name, method, path, body, cfg[name]['headers']['authorization'], idem, workbook, dbx)
            assert status == expected, (name, method, path, status, data)
            return data
        exercise(provider)
        google_docs(provider)
        google_sheets(provider)
        google_slides(provider)
        google_drive(provider)
        directory(provider)
        attio(provider)
        loops(provider)
        microsoft(provider)
        onedrive(provider)
        excel(provider,linked=True)
        dropbox(provider)
        linear(provider)
        resend(provider)
        def drive(method, path="", data=None, status=200):
            return provider("google-drive", method, "/drive/v3/files"+path, status, data)
        listed = drive("GET", "?fields=files(id,mimeType,name)")["files"]
        google_types = {row["mimeType"] for row in listed}
        assert all("application/vnd.google-apps."+t in google_types for t in ["presentation","document","spreadsheet"])
        for svc, api, typ, key in [
            ("google-docs","/v1/documents/","document","documentId"),
            ("google-sheets","/v4/spreadsheets/","spreadsheet","spreadsheetId"),
            ("google-slides","/v1/presentations/","presentation","presentationId"),
        ]:
            added=drive("POST",data={"name":"From Drive","mimeType":"application/vnd.google-apps."+typ})
            identity=added["id"]
            assert provider(svc,"GET",api+identity,200,None)[key]==identity
            drive("PATCH","/"+identity,{"name":"Edited in Drive"})
            row=provider(svc,"GET",api+identity,200,None)
            assert row.get("properties",row)["title"]=="Edited in Drive"
            drive("DELETE","/"+identity,status=204)
            provider(svc,"GET",api+identity,404,None)
        calendar_path="/calendar/v3/calendars/primary/events"
        meeting={"summary":"Meeting", "start":{"dateTime":"2030-01-15T17:00:00Z"},
                 "end":{"dateTime":"2030-01-15T18:00:00Z"},
                 "conferenceData":{"createRequest":{"requestId":"test","conferenceSolutionKey":{"type":"hangoutsMeet"}}}}
        added=provider("google-calendar","POST",calendar_path+"?conferenceDataVersion=1",200,meeting)
        code=added["conferenceData"]["conferenceId"]
        room=provider("google-meet","GET","/v2/spaces/"+code,200,None)
        assert room["meetingUri"]==added["hangoutLink"]
        records=provider("google-meet","GET","/v2/conferenceRecords",200,None)
        assert records["conferenceRecords"]==[]
        provider("google-calendar","DELETE",calendar_path+"/"+added["id"],204,None)
        slack_mcp(provider)
        evidence = client.finish()
        rows=[e['entry'] for e in evidence['events'] if e['service']=='linear']
        assert len(evidence['final']['linear']['issues'])==2
        assert [r['operation'] for r in rows if r['operation'] in ('create','update')]==['create','update','create']
        assert all(r['operation'] is None for r in rows if r['response'].get('errors'))
        assert 'loops-retry-test-1' not in json.dumps(evidence)
        assert len(evidence['final']['loops']['events']) == 1
        assert len(evidence['events'])==len(client.statuses) and len(client.statuses)>45
        assert len(evidence['final']['google-calendar']['events'])==1
        assert evidence['final']['discord']['messages']==[]
        assert len(evidence['final']['github']['issues']) == len(evidence['initial']['github']['issues']) + 1
        assert evidence['final']['linkedin']==evidence['initial']['linkedin']
        assert 'genesis-test-' not in json.dumps(evidence['events'])
        assert evidence['events'][1]['entry']['response']['state']=='open'
        contract.call(client.root+'/reset', client.record['owner_token'], 'POST')
        assert client.inspect('/state')['services']==evidence['initial']
    finally:
        assert client.destroy()['read_after_delete']==404
    print('PASS: VM -> controller -> HTTP -> Postgres, provider writes, headers, evidence, reset and destruction')


if __name__=='__main__':
    # The only substitution is DNS for the test deployment. Request parsing,
    # bearer checks, JSON/empty replies and the database are the real ones.
    os.environ['TWINS_URL']='http://twins-api.railway.internal:8080'
    def local(host, port, **kwargs):
        assert host=='twins-api.railway.internal' and port==8080
        return connect(base.hostname, base.port, **kwargs)
    with patch.object(broker, 'http', SimpleNamespace(client=SimpleNamespace(HTTPConnection=local))):
        run()
