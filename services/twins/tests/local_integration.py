"""Additional checks against two local API instances sharing a disposable PostgreSQL database."""
import json
import os
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

import psycopg
import contract
from twins.store import Store

here = Path(__file__).resolve().parents[1]
other = os.environ["TWINS_SECOND_URL"]
dsn = os.environ["DATABASE_URL"]
assert all(urlsplit(url).hostname in ("localhost","127.0.0.1") for url in (dsn, contract.BASE, other))
base = contract.BASE


def cli(*args, check=True):
    r = subprocess.run(["node", str(here / "cli.mjs"), *args], capture_output=True, text=True, timeout=15)
    if check:
        assert r.returncode == 0, r.stderr
        return json.loads(r.stdout)
    return r


def run():
    with tempfile.TemporaryDirectory() as tmp:
        file = Path(tmp) / "session.json"
        args = ["--session", str(file)]
        cli("create", *args, "--service", "slack")
        saved = json.loads(file.read_text())
        path = "/v1/runs/" + saved["id"]
        try:
            assert file.stat().st_mode & 0o077 == 0
            assert cli("create", *args, "--service", "slack", check=False).returncode != 0
            assert saved["owner_token"] not in json.dumps(cli("env", *args))
            svc = saved["services"]["slack"]["base_path"]
            contract.call(svc + "/chat.postMessage", saved["agent_token"], "POST", {"channel":"C1","text":"cross-instance"})
            contract.BASE = other
            state = contract.call(path + "/state", saved["owner_token"])
            assert any(r["text"] == "cross-instance" for r in state["services"]["slack"]["messages"])
            assert cli("status", *args)["last_seq"] == 1
            assert cli("events", *args)["events"][0]["entry"]["operation"] == "create"
            assert cli("reset", *args)["generation"] == 2
        finally:
            contract.BASE = base
            cli("destroy", *args)
        assert not file.exists()
    s = contract.call("/v1/runs", contract.KEY, "POST", {"services":["slack"],"ttl_seconds":60}, 201)
    root = "/v1/runs/" + s["id"]
    with psycopg.connect(dsn) as db:
        db.execute("UPDATE twin_run SET expires_at=now()-interval '1 second' WHERE id=%s",(s["id"],))
    contract.call(root, s["owner_token"], status=404)
    contract.call(s["services"]["slack"]["base_path"] + "/auth.test", s["agent_token"], status=404)
    store = Store(dsn)
    store.open()
    try:
        store.purge()
        with store.pool.connection() as db:
            assert db.execute("SELECT 1 FROM twin_service WHERE run_id=%s",(s["id"],)).fetchone() is None
    finally:
        store.pool.close()
    print("PASS: CLI lifecycle, private credentials, independent API processes, expiry and cascading cleanup")


if __name__ == "__main__":
    run()
