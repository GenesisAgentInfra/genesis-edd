"""Exercise a one-file Docker kit without access to the source modules."""
import importlib.util
import json
import sys
from pathlib import Path

from protocol_contract import exercise

spec = importlib.util.spec_from_file_location("sealed_service", sys.argv[1])
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)
assets = Path(__file__).resolve().parents[3] / "skills/write-eval/assets/standins"
services = {}
for name in ("google-calendar", "discord"):
    config = json.loads((assets / (name+".json")).read_bytes())
    services[name] = engine.Service(config)


def call(name, method, path, expected, body):
    service = services[name]
    raw = json.dumps(body).encode() if body is not None else b""
    status, data, _ = service.handle(method,path,service.config["headers"],raw)
    assert status == expected, (method,path,status,data)
    return data


exercise(call)
for service in services.values():
    assert service.ledger and all(e["operation"] for e in service.ledger)
