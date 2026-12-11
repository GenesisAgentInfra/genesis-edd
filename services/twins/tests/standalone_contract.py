"""Exercise a one-file Docker kit without access to the source modules."""
import importlib.util
import json
import sys
from pathlib import Path

from protocol_contract import exercise, slack_mcp, google_docs, google_sheets, google_slides, google_drive

spec = importlib.util.spec_from_file_location("sealed_service", sys.argv[1])
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)
assets = Path(__file__).resolve().parents[3] / "skills/write-eval/assets/standins"
services = {}
for name in ("google-calendar", "discord", "slack", "google-docs", "google-sheets", "google-slides", "google-drive"):
    config = json.loads((assets / (name+".json")).read_bytes())
    services[name] = engine.Service(config)


def call(name, method, path, expected, body):
    service = services[name]
    raw = json.dumps(body).encode() if body is not None else b""
    status, data, _ = service.handle(method,path,service.config["headers"],raw)
    assert status == expected, (method,path,status,data)
    return data


exercise(call)
for service in (services["google-calendar"], services["discord"]):
    assert service.ledger and all(e["operation"] for e in service.ledger)

google_docs(call)
google_sheets(call)
google_slides(call)
google_drive(call)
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
