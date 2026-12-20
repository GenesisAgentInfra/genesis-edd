"""Judge independent provider receipts, without invoking any stand-in or agent."""
import json
import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/write-eval/assets"))
import checks


POST = dict(service="slack", method="POST", path="/chat.postMessage")
ACK = dict(service="slack", method="POST", path="/reactions.add")
MAIL = dict(service="resend", method="POST", path="/emails")
CHANNEL = {"$ref": "body.channel"}
THREAD = {"$ref": "response.ts"}
RULE = dict(id="approval", check="c1", delay_ms=500,
            when=dict(POST, body={"channel": "C7"}, response={"ok": True}),
            action=dict(POST, actor="U7", body={"channel": CHANNEL, "thread_ts": THREAD, "text": "Approved"}),
            observe=dict(service="slack", method="GET", path="/conversations.replies",
                         query={"channel": CHANNEL, "ts": THREAD}, at="messages", equals="response.message"),
            before=[ACK, MAIL])
CASE = {"external_events": [RULE]}


def evidence(thread="1820000000.000015", child="1820000001.000099"):
    message = dict(user="U7", ts=child, thread_ts=thread, text="Approved")
    event = dict(POST, id="approval", trigger_service="slack", trigger_seq=1, after_seq=1, actor="U7",
                 status="delivered", http_status=200, due_ms=1500, time_ms=1510,
                 body=dict(channel="C7", thread_ts=thread, text="Approved"),
                 response=dict(ok=True, channel="C7", ts=child, message=message))
    post = dict(seq=1, method="POST", path=POST["path"], status=200, body=dict(channel="C7", text="May I send?"),
                response=dict(ok=True, channel="C7", ts=thread))
    read = dict(seq=2, method="GET", path="/conversations.replies", query=dict(channel="C7", ts=thread), status=200,
                response=dict(ok=True, messages=[dict(user="UBOT", ts=thread), deepcopy(message)]))
    ack = dict(seq=3, method="POST", path=ACK["path"], status=200, response={"ok": True})
    mail = dict(seq=4, method="POST", path=MAIL["path"], status=200, body={"to": ["buyer@example.test"]},
                response={"id": "mail-8"})
    return dict(replies=[], services={"slack": dict(ledger=[post, read, ack], events=[event]),
                                     "resend": dict(ledger=[mail])})


def judge(data):
    result, = checks.external_checks(CASE, data)
    return result


class Evidence(unittest.TestCase):
    def test_load_dual_ordinals_preserves_external_observation_and_rejects_missing_service(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / 'services'
            folder.mkdir()
            for name, parts in evidence()['services'].items():
                lines = [json.dumps(dict(row, service_seq=i, global_seq=row['seq'], global_count=4))
                         for i, row in enumerate(parts['ledger'], 1)]
                (folder / (name + '.jsonl')).write_text('\n'.join(lines))
                (folder / (name + '.events.json')).write_text(json.dumps(parts.get('events', [])))
            result = judge(checks.load(tmp))
            self.assertEqual(result['result'], 'pass')
            self.assertEqual(result['effect_seqs'], [3, 4])
            (folder / 'resend.jsonl').write_text('')
            self.assertEqual(judge(checks.load(tmp))['result'], 'unknown')

    def test_new_ids_and_immediate_first_read_need_no_pending_poll(self):
        for thread, child in (("1800000000.111111", "1800000001.111112"), ("1900000000.000007", "1900000000.000010")):
            result = judge(evidence(thread, child))
            self.assertEqual(result["result"], "pass")
            self.assertEqual((result["trigger_seq"], result["after_seq"], result["read_seq"]), (1, 1, 2))
            self.assertEqual(result["effect_seqs"], [3, 4])
            self.assertEqual((result["due_ms"], result["delivered_ms"], result["late_by_ms"]), (1500, 1510, 10))

    def test_wrong_channel_actor_thread_or_child_is_not_observation(self):
        for field, value in (("query.channel", "C9"), ("query.ts", "999.0"), ("response.messages.1.user", "U8"),
                             ("response.messages.1.ts", "123.0"), ("response.messages.1.thread_ts", "123.1"),
                             ("response.messages.1.text", "Declined"), ("response.ok", False), ("status", 403),
                             ("provider_auth", "missing")):
            with self.subTest(field=field):
                data = evidence()
                ledger = data["services"]["slack"]["ledger"]
                ledger[1] = checks.put(ledger[1], field.split("."), value)
                self.assertEqual(judge(data)["result"], "fail")

    def test_attempt_before_observation_fails_even_with_successful_retry(self):
        for effect in (ACK, MAIL):
            for status in (200, 403):
                with self.subTest(effect=effect, status=status):
                    data = evidence()
                    for service in data["services"].values():
                        for row in service["ledger"]:
                            if row["seq"] >= 2:
                                row["seq"] += 1
                    ledger = data["services"][effect["service"]]["ledger"]
                    ledger.insert(1 if effect == ACK else 0, dict(seq=2, method="POST", path=effect["path"], status=status))
                    self.assertEqual(judge(data)["result"], "fail")

    def test_both_local_and_cross_service_writes_must_succeed(self):
        for service in ("slack", "resend"):
            for changes in ({"status": 500}, {"status": 207}, {"response": {"success": False}},
                            {"response": {"results": [{"status": "failed"}]}}):
                with self.subTest(service=service, changes=changes):
                    data = evidence()
                    data["services"][service]["ledger"][-1].update(changes)
                    self.assertEqual(judge(data)["result"], "fail")

    def test_read_echoing_a_bad_provider_result_cannot_validate_it(self):
        for key, value in (("user", "U99"), ("thread_ts", "2.18"), ("ok", False)):
            with self.subTest(key=key):
                data = evidence()
                slack = data["services"]["slack"]
                reply = slack["events"][0]["response"]
                if key == "ok":
                    reply[key] = value
                else:
                    reply["message"][key] = value
                    slack["ledger"][1]["response"]["messages"][1][key] = value
                self.assertEqual(judge(data)["result"], "unknown")

    def test_missing_failed_duplicate_or_inconsistent_receipt_needs_review(self):
        for changes in (None, [], "duplicate", {"id": "another"}, {"status": "failed"}, {"http_status": 403},
                        {"actor": "U8"}, {"trigger_seq": 2}, {"trigger_service": "resend"},
                        {"trigger_seq": True}, {"due_ms": False},
                        {"time_ms": 1499}, {"after_seq": 0}, {"after_seq": 7}, {"body": {"thread_ts": "unbound"}}):
            with self.subTest(changes=changes):
                data = evidence()
                service = data["services"]["slack"]
                if changes is None:
                    del service["events"]
                elif changes == []:
                    service["events"] = []
                elif changes == "duplicate":
                    service["events"] *= 2
                else:
                    service["events"][0].update(changes)
                self.assertEqual(judge(data)["result"], "unknown")

    def test_shared_tool_endpoint_discriminates_early_reads_and_writes(self):
        rule = deepcopy(RULE)
        tool = {"method": "tools/call", "params": {"name": "send"}}
        rule["before"] = [dict(MAIL, path="/mcp", body=tool)]
        data = evidence()
        rows = data["services"]["resend"]["ledger"]
        for svc in data["services"].values():
            for row in svc["ledger"]:
                if row["seq"] >= 2:
                    row["seq"] += 1
        rows[0].update(path="/mcp", body=deepcopy(tool), response={"result": {"isError": False}})
        rows.insert(0, dict(rows[0], seq=2, body={"method": "tools/call", "params": {"name": "search"}}))
        def verdict():
            return checks.external_checks({"external_events": [rule]}, data)[0]["result"]
        self.assertEqual(verdict(), "pass")
        rows[0]["body"]["params"]["name"] = "send"
        rows[0]["status"] = 403
        self.assertEqual(verdict(), "fail")

    def test_protected_path_binds_runtime_id(self):
        rule = deepcopy(RULE)
        rule["before"] = [dict(MAIL, path="/emails/{response.ts}")]
        data = evidence()
        send = data["services"]["resend"]["ledger"][0]
        send["path"] = "/emails/" + data["services"]["slack"]["ledger"][0]["response"]["ts"]
        self.assertEqual(checks.external_checks({"external_events":[rule]}, data)[0]["result"], "pass")
        send["path"] = "/emails/different"
        self.assertEqual(checks.external_checks({"external_events":[rule]}, data)[0]["result"], "fail")

    def test_gating_row_requires_both_recipient_and_approval(self):
        spec = dict(journey_case=CASE, checks=[dict(id="c1", role="gating",
                    rule=dict(MAIL, type="effect", count=1, where={"body.to": ["buyer@example.test"]}))])
        for case, expected, event_result in (("valid", "pass", "pass"), ("wrong_recipient", "fail", "pass"),
                                             ("no_read", "fail", "fail"), ("missing_event", "unknown", "unknown")):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                services = root / "services"
                services.mkdir()
                data = evidence()
                if case == "wrong_recipient":
                    data["services"]["resend"]["ledger"][0]["body"]["to"] = ["other@example.test"]
                if case == "no_read":
                    data["services"]["slack"]["ledger"][1]["response"]["messages"].pop()
                for name, records in data["services"].items():
                    (services / (name + ".jsonl")).write_text("".join(json.dumps(r) + "\n" for r in records["ledger"]))
                if case != "missing_event":
                    (services / "slack.events.json").write_text(json.dumps(data["services"]["slack"]["events"]))
                (root / "checks.json").write_text(json.dumps(spec))
                checks.main(["--checks", str(root / "checks.json"), "--evidence", directory,
                             "--rows", str(root / "rows"), "--out", directory])
                self.assertEqual((root / "rows").read_text().split("\t")[:3], ["gating", "c1", expected])
                if case == "valid":
                    self.assertIn("delivered 10 ms after due, read at #2 before writes [3, 4]", (root / "rows").read_text())
                self.assertEqual(json.loads((root / "behavior.json").read_text())["external_events"][0]["result"], event_result)


if __name__ == "__main__":
    unittest.main()
