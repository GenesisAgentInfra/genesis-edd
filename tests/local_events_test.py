"""Exercise the real standalone providers and the in-process fixture probe offline."""
import json
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, sys.argv.pop(1))
ASSETS = Path(sys.argv.pop(1))
import standin

SLACK = json.loads((ASSETS / "standins/slack.json").read_text())
CHAT = dict(service="slack", method="POST", path="/chat.postMessage")
CREATE = dict(service="tasks", method="POST", path="/tasks")
UPDATE = dict(service="tasks", method="PATCH", path="/tasks/{response.id}")
TASKS = dict(collections={"tasks": []}, routes=[
    dict(method="POST", path="/tasks", action="create", collection="tasks", id_prefix="T"),
    dict(method="PATCH", path="/tasks/{id}", action="update", collection="tasks"),
    dict(method="GET", path="/tasks", action="list", collection="tasks"),
    dict(method="POST", path="/bad", body={"results": [{"success": False}]}),
])


def approval(delay=1000, **attrs):
    return dict(id="review", when=dict(CHAT, body={"text": "Review?"}, response={"ok": True}),
                delay_ms=delay, action={**CHAT, "actor": "U1", "body": {
                    "channel": {"$ref": "body.channel"}, "text": "Approved",
                    "thread_ts": {"$ref": "response.ts"}}, **attrs})


def slack_seed(rule):
    return dict(collections=dict(users=[{"id": "U1"}], messages=[],
                                 channels=[{"id": "C1", "members": ["U0GENBOT01", "U1"]}]), events=[rule])


def call(service, body=None, path="/chat.postMessage", method="POST", headers=None):
    code, answer, _ = service.handle(method, path, headers if headers is not None else service.config["headers"],
                                      b"" if body is None else json.dumps(body).encode())
    return answer


class Events(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)

    def service(self, name, descriptor, seed):
        return standin.Service(standin.merge([descriptor, seed]), str(self.root / (name + ".jsonl")),
                               str(self.root / (name + ".state.json")))

    def test_real_timer_fires_without_another_provider_call(self):
        service = self.service("slack", SLACK, slack_seed(approval(delay=250)))
        action = dict(channel="C1", text="Review?", user="U1", ts="made-up", event_actor="U1")
        self.assertIn("error", call(service, action, headers={}))
        self.assertFalse(call(service, dict(action, channel="other"))["ok"])
        answer = call(service, action, headers={**SLACK["headers"], "x-world-actor": "U1"})
        self.assertEqual(answer["message"]["user"], "U0GENBOT01")
        self.assertNotEqual(answer["ts"], action["ts"])
        receipts = self.root / "slack.events.json"
        self.assertEqual(json.loads(receipts.read_text()), [])
        # No request, healthcheck, or call to advance() while the timer runs.
        end = time.monotonic() + 4
        while not json.loads(receipts.read_text()) and time.monotonic() < end:
            time.sleep(.01)
        event, = json.loads(receipts.read_text())
        self.assertEqual((event["id"], event["status"], event["actor"]), ("review", "delivered", "U1"))
        self.assertEqual((event["trigger_seq"], event["after_seq"], event["http_status"]), (3, 3, 200))
        self.assertGreaterEqual(event["time_ms"], event["due_ms"])
        self.assertNotIn("headers", event)
        self.assertEqual(event["body"]["thread_ts"], answer["ts"])
        self.assertEqual(json.loads((self.root / "slack.initial.json").read_text())["messages"], [])
        parent, reply = json.loads((self.root / "slack.state.json").read_text())["messages"]
        self.assertEqual((parent["reply_users"], reply["user"], reply["thread_ts"]), (["U1"], "U1", answer["ts"]))
        self.assertNotIn("bot_id", reply)
        self.assertEqual(len((self.root / "slack.jsonl").read_text().splitlines()), 3)
        self.assertEqual(len(service.ledger), 3)

    def test_probe_read_and_agent_receipts_across_services(self):
        services = standin.scenario({"slack": [SLACK, slack_seed(approval())], "tasks": [TASKS]}, self.root)
        slack, tasks = services["slack"], services["tasks"]
        root = call(slack, dict(channel="C1", text="Review?"))
        target = "/conversations.replies?channel=C1&ts=" + root["ts"]
        self.assertEqual(call(slack, path=target, method="GET")["messages"], [root["message"]])
        call(tasks, path="/tasks", method="GET")
        slack.events.flush()
        event, = slack.events.receipts
        self.assertEqual((event["trigger_seq"], event["after_seq"]), (1, 3))
        parent, reply = call(slack, path=target, method="GET")["messages"]
        self.assertEqual(parent["reply_count"], 1)
        self.assertEqual(reply, event["response"]["message"])
        self.assertEqual(reply["user"], "U1")
        call(tasks, {"status": "done"}, "/tasks")
        self.assertEqual([e["seq"] for e in slack.ledger], [1, 2, 4])
        self.assertEqual([e["seq"] for e in tasks.ledger], [3, 5])
        call(slack, dict(channel="C1", text="Review?"))
        slack.events.flush()
        self.assertEqual(len(slack.events.receipts), 1)
        self.assertFalse(call(slack, dict(channel="C1", ts=reply["ts"]), "/chat.delete")["ok"])

    def test_scalar_binding_ordered_writes_and_no_recursion(self):
        rules = [
            dict(id="first", when=dict(CREATE, body={"flags": [True]}), action=dict(UPDATE, body={
                "stage": "waiting", "owner": {"$ref": "body.owners.0.code"}})),
            dict(id="second", when=dict(CREATE, body={"flags": [True]}), action=dict(UPDATE, body={"stage": "done"})),
            dict(id="ignored", when=dict(UPDATE, path="/tasks/T2"), action=dict(CREATE, body={"name": "extra"})),
        ]
        tasks = self.service("tasks", TASKS, dict(events=rules))
        call(tasks, dict(flags=[1]), "/tasks")
        self.assertEqual(tasks.events.receipts, [])
        original = call(tasks, dict(flags=[True], owners=[dict(code=4)]), "/tasks")
        self.assertNotIn("stage", original)
        self.assertNotIn("stage", tasks.ledger[-1]["response"])
        self.assertEqual(len(tasks.ledger), 2)
        self.assertEqual(len(tasks.state["tasks"]), 2)
        first, second = tasks.events.receipts
        self.assertEqual((first["path"], first["response"]["stage"]), ("/tasks/T2", "waiting"))
        self.assertEqual((second["response"]["stage"], second["response"]["owner"]), ("done", 4))

    def test_consumes_invalid_bindings_and_provider_failures_once(self):
        rules = [
            dict(id="missing", when=CREATE, action=dict(UPDATE, body={"owner": {"$ref": "body.owner"}})),
            dict(id="path", when=CREATE, action=dict(UPDATE, path="/tasks/{body.name}")),
            dict(id="rejected", when=CREATE, action=dict(UPDATE, path="/tasks/absent")),
            dict(id="batch", when=dict(CREATE, path="/bad"), action=CREATE),
        ]
        tasks = self.service("tasks", TASKS, dict(events=rules))
        call(tasks, {}, "/bad")
        call(tasks, {"name": "../redirect"}, "/tasks")
        call(tasks, {"owner": "U1", "name": "valid"}, "/tasks")
        self.assertEqual([r["reason"] for r in tasks.events.receipts],
                         ["binding_failed", "binding_failed", "provider_rejected"])
        self.assertEqual(len(tasks.state["tasks"]), 2)
        self.assertEqual(len(tasks.ledger), 3)

    def test_membership_rechecked_and_invalid_plans_refused(self):
        for rule in (approval(actor="U0GENBOT01"), approval(actor="U2"), approval(service="tasks"),
                     approval(path="/chat.update"), approval(delay=True), approval(path="/__standin/state"),
                     approval(body={"text": {"$ref": "headers.authorization"}}), approval(headers={"actor": "U1"})):
            with self.subTest(rule=rule), self.assertRaises(ValueError):
                self.service("slack", SLACK, slack_seed(rule))
        slack = standin.scenario({"slack": [SLACK, slack_seed(approval())]}, self.root)["slack"]
        call(slack, dict(channel="C1", text="Review?"))
        slack.state["channels"][0]["members"].remove("U1")
        slack.events.flush()
        self.assertEqual(slack.events.receipts[0]["reason"], "provider_rejected")
        self.assertEqual(len(slack.state["messages"]), 1)

    def test_shared_sequence_serializes_concurrent_providers(self):
        services = [self.service("other", TASKS, {}),
                    self.service("tasks", TASKS, dict(events=[dict(id="update", when=CREATE, action=UPDATE)]))]
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda i: call(services[i % 2], path="/tasks", method="GET"), range(30)))
        self.assertEqual(sorted(r["seq"] for svc in services for r in svc.ledger), list(range(1, 31)))


if __name__ == "__main__":
    unittest.main()
