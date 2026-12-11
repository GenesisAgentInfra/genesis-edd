"""Exercise the deployed HTTP contract without printing any run credentials."""
import concurrent.futures
import json
import os
import urllib.error
import urllib.request

BASE = os.getenv("TWINS_URL", "http://127.0.0.1:" + os.getenv("PORT", "8080")).rstrip("/")
KEY = os.environ["TWINS_CREATE_KEY"].strip()


def call(path, token=None, method="GET", data=None, status=200):
    headers = {"content-type": "application/json"}
    if token:
        headers["authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, method=method, headers=headers,
                                 data=None if data is None else json.dumps(data).encode())
    try:
        res = urllib.request.urlopen(req, timeout=12)
    except urllib.error.HTTPError as exc:
        res = exc
    with res:
        raw = res.read()
        assert res.status == status, (method, path, res.status, status, raw[:150])
        return json.loads(raw) if raw else None


def run():
    assert call("/healthz")["status"] == "ok"
    assert {"slack","gmail","notion"} <= call("/v1/catalog")["services"].keys()
    call("/v1/runs", method="POST", data={}, status=401)
    call("/v1/runs", KEY, "POST", {"services":["unknown"]}, 422)
    payload = {"services":["slack","gmail","notion"], "seed":{"slack":{"messages":[]}}, "ttl_seconds":600}
    created = []
    try:
        for _ in range(2):
            created.append(call("/v1/runs", KEY, "POST", payload, 201))
        a, b = created
        root = "/v1/runs/" + a["id"]
        slack = a["services"]["slack"]["base_path"]
        other = b["services"]["slack"]["base_path"]
        post, history = "/chat.postMessage", "/conversations.history?channel=C0LAUNCH01"
        token, owner = a["agent_token"], a["owner_token"]
        assert not call(slack + history, token)["messages"]
        call(slack + post, b["agent_token"], "POST", {}, 404)
        call(root + "/state", token, status=404)
        call(root + "/reset", token, "POST", status=404)
        call(slack + "/__standin/state", token, status=404)
        call(slack + post, owner, "POST", {}, 404)
        def send(i):
            return call(slack + post, token, "POST", {"channel":"C0LAUNCH01","text":"test-" + str(i)})["ts"]
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as runner:
            assert len(set(runner.map(send, range(8)))) == 8
        assert len(call(slack + history, token)["messages"]) == 8
        assert not call(other + history, b["agent_token"])["messages"]
        assert len(call(root + "/state", owner)["services"]["slack"]["messages"]) == 8
        call(a["services"]["gmail"]["base_path"] + "/gmail/v1/users/me/messages", token)
        call(a["services"]["notion"]["base_path"] + "/v1/users/me", token)
        call(slack + "/unsupported", token, status=404)
        assert call(root + "/reset", owner, "POST")["generation"] == 2
        assert not call(slack + history, token)["messages"]
        events = call(root + "/events", owner)["events"]
        assert [e["seq"] for e in events] == list(range(1, len(events)+1))
        assert len(events) == 14 and events[-1]["generation"] == 2 and events[-2]["entry"]["status"] == 404
        assert len(call(root + "/events?limit=2&after=3", owner)["events"]) == 2
        assert token not in json.dumps(events)
        assert call(root, owner)["last_seq"] == len(events)
        print("PASS: 2 isolated runs, 3 providers, 8 concurrent writes, 14 receipts, owner-only inspection, reset and pagination")
    finally:
        for s in created:
            endpoint = "/v1/runs/" + s["id"]
            call(endpoint, s["owner_token"], "DELETE", status=204)
            call(endpoint, s["owner_token"], status=404)
    print("PASS: both test runs destroyed")


if __name__ == "__main__":
    run()
