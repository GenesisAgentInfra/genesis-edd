"""The hosted transport shares Genesis EDD's shipped service engine and definitions."""
import copy
import hashlib
import importlib.util
import json
import os
import re
import time
from pathlib import Path

from .errors import Problem


def provider_names(root):
    names = json.loads((root / "hosted.json").read_bytes())
    if (not isinstance(names, list) or not names
            or any(not isinstance(n, str) or not re.fullmatch(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*", n) for n in names)
            or len(names) != len(set(names))):
        raise ValueError("Invalid provider manifest")
    return names


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

MAX_STATE_BYTES = 512 * 1024


class Catalog:
    def __init__(self, assets=None):
        configured = assets or os.environ.get("TWINS_ASSETS")
        root = Path(configured) if configured else Path(__file__).resolve().parents[3] / "skills/write-eval/assets"
        spec = importlib.util.spec_from_file_location("genesis_standin", root / "standin.py")
        self.engine = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.engine)
        self.definitions = {n: json.loads((root / "standins" / (n + ".json")).read_text()) for n in provider_names(root)}

        for name, definition in self.definitions.items():
            if "seed_protocol" in definition and (definition["seed_protocol"] != name
                    or not hasattr(self.engine.PROTOCOLS.get(name), "seed")):
                raise ValueError("Missing or mismatched seed handler for " + name)
            if "mcp" in definition and (definition["mcp"] != name or name not in self.engine.PROTOCOLS):
                raise ValueError("Missing or mismatched MCP handler for " + name)
            for route in definition["routes"]:
                if "protocol" in route and (route["protocol"] != name or name not in self.engine.PROTOCOLS):
                    raise ValueError("Missing or mismatched service handler for " + name)
        self.uploads = {name: [(r["method"], self.engine.pattern(r["path"])) for r in definition["routes"]
                               if r.get("binary_in")] for name, definition in self.definitions.items()}
        self.metadata = {name: {"url_env": d["url_env"], "token_env": d.get("token_env"),
                       **({"mcp": "/mcp"} if d.get("mcp") else {}),
                       "routes_sha256": fingerprint(d.get("routes", [])),
                       "defaults_sha256": fingerprint(d["collections"]),
                       "routes": len(d.get("routes", []))}
                for name, d in self.definitions.items()}

    def describe(self):
        return copy.deepcopy(self.metadata)

    def baseline(self, name, seed):
        definition = self.definitions[name]
        if not isinstance(seed, dict) or seed.keys() - definition["collections"].keys():
            raise Problem(422, "unknown seed collection")
        if not all(isinstance(rows, list) and all(isinstance(r, dict) for r in rows) for rows in seed.values()):
            raise Problem(422, "seed collections must be arrays of JSON objects")
        try:
            cfg = {**definition, "collections": {**definition["collections"], **seed}}
            state = self.engine.initial_state(cfg, int(time.time()))
            if len(json.dumps(state).encode()) > MAX_STATE_BYTES:
                raise Problem(413, "initial service state limit reached")
        except (ArithmeticError, OSError, ValueError, TypeError) as exc:
            raise Problem(422, "invalid seed value") from exc
        return {"collections": state, "counters": {}, "served": {}}

    def call(self, name, snapshot, method, target, content_type, body, retry_key=None, workbook_session=None, dropbox_arg=None):
        definition = self.definitions[name]
        # Runtime authentication has already succeeded. Only synthetic provider headers
        # enter the engine. No bearer token, cookie or proxy header goes in the ledger.
        config = self.engine.merge([definition, {"collections": {k: [] for k in definition["collections"]}}])
        service = self.engine.Service(config)
        service.state = copy.deepcopy(snapshot["collections"])
        service.counters = dict(snapshot["counters"])
        service.served = {int(k): v for k, v in snapshot["served"].items()}
        # A provider may accept several SDK-specific spellings of its credential.
        headers = {k: v[0] if isinstance(v, list) else v for k, v in definition.get("headers", {}).items()}
        headers["content-type"] = content_type
        if name in ("loops","resend") and retry_key is not None:
            headers["idempotency-key"] = retry_key
        if name == "excel" and workbook_session is not None:
            headers["workbook-session-id"] = workbook_session
        if name == "dropbox" and dropbox_arg is not None:
            headers["dropbox-api-arg"] = dropbox_arg
        code, response, extra = service.handle(method, target, headers, body)
        if not service.ledger:
            raise Problem(404, "unknown provider route")
        record = service.ledger[-1]
        record.pop("headers", None)
        record.pop("seq", None)
        updated = {"collections": service.state, "counters": service.counters, "served": service.served}
        if len(json.dumps(updated).encode()) > MAX_STATE_BYTES:
            raise Problem(413, "service state limit reached")
        return updated, record, (code, response, extra)
