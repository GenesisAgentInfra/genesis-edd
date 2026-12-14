"""Exercise a one-file Docker kit without access to the source modules."""
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

from protocol_contract import exercise, slack_mcp, google_docs, google_sheets, google_slides, google_drive, directory, attio, loops, microsoft, onedrive, excel, excel_seed, dropbox, linear, linear_seed, resend

spec = importlib.util.spec_from_file_location("sealed_service", sys.argv[1])
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)
assets = Path(__file__).resolve().parents[3] / "skills/write-eval/assets/standins"
services = {}
for name in ("google-calendar", "discord", "slack", "google-docs", "google-sheets", "google-slides", "google-drive", "google-workspace", "attio", "loops", "microsoft", "onedrive", "excel", "dropbox", "linear", "resend"):
    config = json.loads((assets / (name+".json")).read_bytes())
    if name=="linear":
        config["collections"].update(linear_seed())
    if name=="excel":
        config["collections"].update(excel_seed())
    services[name] = engine.Service(config)


def call(name, method, path, expected, body, idem=None, workbook=None, dbx=None):
    service = services[name]
    raw = body if isinstance(body,bytes) else json.dumps(body).encode() if body is not None else b""
    headers = {k:v[0] if isinstance(v,list) else v for k,v in service.config["headers"].items()}
    if idem is not None:
        headers["Idempotency-Key"] = idem
    if dbx is not None:
        headers["Dropbox-API-Arg"] = json.dumps(dbx)
    if workbook is not None:
        headers["Workbook-Session-Id"] = workbook
    status, data, _ = service.handle(method,path,headers,raw)
    assert status == expected, (method,path,status,data)
    if name == 'resend':
        # The local judge can compare retries, but never sees the raw key or authorization.
        expected_headers = {} if idem is None else {'idempotency-key': 'sha256:' + hashlib.sha256(idem.encode()).hexdigest()}
        assert service.ledger[-1]['headers'] == expected_headers
    return data


exercise(call)
for service in (services["google-calendar"], services["discord"]):
    assert service.ledger and all(e["operation"] for e in service.ledger)

google_docs(call)
google_sheets(call)
google_slides(call)
google_drive(call)
directory(call)
attio(call)
loops(call)
microsoft(call)
onedrive(call)
excel(call)
dropbox(call)
linear(call)
resend(call)
for path, status in [('/emails', 401), ('/unknown', 404)]:
    headers = {'Authorization': 'Bearer invalid', 'Idempotency-Key': 'synthetic'}
    assert services['resend'].handle('POST', path, headers, b'{}')[0] == status
    assert services['resend'].ledger[-1]['headers'] == {}
slack_mcp(call)
assert len([e for e in services['slack'].ledger if e.get('collection')=='messages' and e.get('operation')=='create'])==2

# Native Stripe is reserved for hosted jobs. Offline kits can replay a
# customer request and preserve the original reply after a later update.
stripe = engine.Service(json.loads((assets/'stripe.json').read_bytes()))
headers = {**stripe.config['headers'],'content-type':'application/x-www-form-urlencoded'}
url = '/v1/customers'
create = {**headers,'idempotency-key':'customer-1'}
code, customer, _ = stripe.handle('POST',url,create,b'name=Initial')
assert code==200
reference = url+'/'+customer['id']
assert stripe.handle('POST',reference,headers,b'name=Updated')[1]['name']=='Updated'
assert stripe.handle('POST',url,create,b'name=Initial')[1]['name']=='Initial'
assert stripe.handle('GET',url,headers,b'')[1]['data'][0]['name']=='Updated'
assert stripe.handle('DELETE',reference,headers,b'')[1]['deleted']
assert not stripe.handle('GET',url,headers,b'')[1]['data']

# The standalone Meet container can start from a meeting code, without a
# connection to Calendar, Directory or any real conferencing service.
meet_config = json.loads((assets/"google-meet.json").read_bytes())
meet_config["collections"].update(
    clock=[{"now":"2030-09-07T13:05:00Z"}],
    conferences=[{"meeting_code":"abc-defg-hij","organizer_email":"owner@example.test",
                  "start_time":"2030-09-07T12:00:00Z","end_time":"2030-09-07T13:00:00Z",
                  "transcripts":[{"entries":[{"speaker_email":"owner@example.test","text":"Approved"}]}]}])
services["google-meet"] = engine.Service(meet_config)
record = call("google-meet","GET","/v2/conferenceRecords?filter=space.meeting_code%3D%22abc-defg-hij%22",200,None)
resource = record["conferenceRecords"][0]["name"]
transcript = call("google-meet","GET","/v2/"+resource+"/transcripts",200,None)["transcripts"][0]
assert call("google-meet","GET","/v2/"+transcript["name"]+"/entries",200,None)["transcriptEntries"][0]["text"]=="Approved"
