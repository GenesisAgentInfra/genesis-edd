"""Offline tests of callback linkage and required handoffs."""
import json
import unittest
from copy import deepcopy
from datetime import datetime
from urllib.parse import parse_qs, urlencode

from interactions import observe
from slack_events import block_actions


def at(n):
    return f"2026-02-01T00:00:0{n}+00:00"


class Interactions(unittest.TestCase):
    def setUp(self):
        event = {"service": "slack", "name": "block_actions"}
        marker = dict(event, channel="C1", actor="U1", contains=["Dune"], action_id="renew")
        self.instruction = '{}\n' + json.dumps({"kind": "event", "items": [{"$event": marker}]}) + '\n{}'
        self.stage = {"record": 2, "event": event, "handoff": {
            "record": 3, "service": "mail", "method": "POST", "path": "/send",
            "where": {"body.to": "reader"}, "equals": {"body.text": "blocks.0.text.text"}}}
        self.card = {
            "time": at(1), "method": "POST", "path": "/chat.postMessage", "status": 200,
            "response": {"channel": "C1", "ok": True, "ts": "1.1"},
            "body": {"channel": "C1", "blocks": [
                {"type": "section", "text": {"text": "Dune • Renewed", "type": "plain_text"}},
                {"type": "actions", "elements": [{"type": "button", "action_id": "renew", "value": "opaque"}]},
            ]},
        }
        self.req = block_actions(self.card, actor="U1", action_id="renew", secret="genesis-test-demo",
                                 now=datetime.fromisoformat(at(2)).timestamp())
        self.command = {"items": [self.req], "kind": "event"}
        self.effect = {"method": "POST", "path": "/send", "status": 201, "time": at(6),
                       "body": {"to": "reader", "text": "Dune • Renewed"}}
        self.logs = {"replies": [{}, {"started_at": at(3), "finished_at": at(4)},
                                 {"started_at": at(5), "finished_at": at(7)}],
                     "services": {"slack": {"ledger": [self.card]}, "mail": {"ledger": [self.effect]}}}
        self.logs["replies"][1]["stdin"] = json.dumps(self.command)

    def expect(self, status):
        self.logs["replies"][1]["stdin"] = json.dumps(self.command)
        result, = observe([{"record": 1}, self.stage], self.instruction, self.logs)
        self.assertNotIn("handoff_result", result)
        self.assertEqual(result["observation"], status)
        self.assertEqual(result["record"], 2)
        if status == "matched" and "handoff" in self.stage:
            import hashlib
            raw = '{"body.text":"Dune • Renewed","body.to":"reader"}'
            self.assertEqual(result["fields_sha256"], hashlib.sha256(raw.encode()).hexdigest())
        else:
            self.assertNotIn("fields_sha256", result)
        for sensitive in ("Dune", "opaque", "reader", self.req["headers"]["X-Slack-Signature"]):
            self.assertNotIn(sensitive, json.dumps(result))

    def test_matching_after_key_reordering(self):
        self.card.update(json.loads(json.dumps(self.card, sort_keys=True)))
        self.expect("matched")
        del self.stage["handoff"]
        del self.logs["services"]["mail"]
        self.expect("matched")
        self.assertEqual(observe([], None, {}), [])

    def test_ambiguous_or_invalid_card(self):
        self.logs["services"]["slack"]["ledger"].append(self.card)
        self.expect("not_matched")
        self.logs["services"]["slack"]["ledger"].pop()
        self.card["response"]["ok"] = False
        self.expect("not_matched")

    def test_envelope_and_payload(self):
        self.command["kind"] = "other"
        self.expect("not_matched")
        self.command["kind"] = "event"
        data = json.loads(parse_qs(self.req["raw_body"])["payload"][0])
        for item, key in [(data["actions"][0], "value"), (data["user"], "id"), (data["message"], "ts")]:
            old, item[key] = item[key], "changed"
            self.req["raw_body"] = urlencode({"payload": json.dumps(data)})
            self.expect("not_matched")
            item[key] = old

    def test_time_and_missing_evidence(self):
        self.card["time"] = at(8)
        self.expect("not_matched")
        self.card["time"] = at(1)
        self.req["headers"]["X-Slack-Request-Timestamp"] = "1"
        self.expect("not_matched")
        del self.req["raw_body"]
        self.expect("unknown")

    def test_empty_recipient_and_write_crossing_callback(self):
        for dispatch in (at(1), at(4), at(7)):
            self.effect["dispatched_at"] = dispatch
            self.expect("not_matched")
        self.effect["dispatched_at"] = at(5)
        self.expect("matched")
        self.stage["handoff"]["where"] = {}
        self.effect["body"]["to"] = "other"
        self.expect("not_matched")

    def test_wrong_or_duplicate_request(self):
        for field, changed in (("status", 500), ("time", at(2)), ("time", at(8)),
                               ("body", {"to": "other", "text": "Dune • Renewed"}),
                               ("body", {"to": "reader", "text": "other"})):
            old, self.effect[field] = self.effect[field], changed
            self.expect("not_matched")
            self.effect[field] = old
        self.logs["services"]["mail"]["ledger"].append(self.effect)
        self.expect("not_matched")

    def handoff(self, status):
        self.stage["handoff"]["required"] = True
        result, = observe([self.stage], self.instruction, self.logs)
        self.assertEqual(result["handoff_result"], status, result)
        self.assertEqual(result["handoff_record"], self.stage["handoff"]["record"])
        self.assertTrue(result["reason"])
        self.assertEqual("fields_sha256" in result, status == "pass")
        if status != "unknown":
            self.assertEqual(result["observation"], "matched" if status == "pass" else "not_matched")
        for sensitive in ("Dune", "opaque", "reader", "changed", self.req["headers"]["X-Slack-Signature"]):
            self.assertNotIn(sensitive, json.dumps(result))
        return result

    def test_required_handoff_with_local_or_relay_timing(self):
        self.effect["seq"] = 1
        self.assertEqual(self.handoff("pass")["request_seq"], 1)
        self.effect.update(provider_time=at(9), dispatched_at=at(5))
        self.handoff("pass")
        del self.effect["dispatched_at"]
        self.handoff("unknown")
        self.effect["dispatched_at"] = at(4)
        self.handoff("fail")
        self.effect["dispatched_at"] = at(7)  # A reply before dispatch is unreliable.
        self.handoff("unknown")
        self.effect.update(dispatched_at=at(5), time=at(8))
        self.handoff("fail")
        self.stage["handoff"]["record"] = 2
        self.effect.update(dispatched_at=at(4), time=at(4))
        self.handoff("pass")
        self.effect.update(dispatched_at=at(3))
        self.handoff("fail")

    def other_card(self, stamp, selected, peer):
        card = deepcopy(self.card)
        card["response"]["ts"] = stamp
        card["body"]["blocks"][0]["text"]["text"] = "Another title"
        card["body"]["blocks"][1]["elements"] = [
            dict(type="button", action_id=key, value=value)
            for key, value in [("hold", peer), ("renew", selected), ("cancel", peer)]]
        return card

    def test_reciprocal_controls_only_add_a_count_to_the_original_result(self):
        original = self.handoff("pass")
        rows = self.logs["services"]["slack"]["ledger"]
        for n in (2, 4):
            a, b = "opaque-a" + str(n), "opaque-b" + str(n)
            left, right = self.other_card(str(n), a, b), self.other_card(str(n+1), b, a)
            right["path"] = "/api/chat.postMessage"
            right["body"]["blocks"][1]["elements"].reverse()
            rows.extend([left, right])
            before = deepcopy(self.logs)
            self.assertEqual(self.handoff("pass"), dict(original, possible_crossed_controls=n))
            self.assertEqual(self.logs, before)
        self.effect["body"]["text"] = "changed"
        self.assertEqual(self.handoff("fail")["possible_crossed_controls"], 4)
        self.logs["replies"][1]["stdin"] = self.logs["replies"][1]["stdin"].replace("U1", "U2")
        self.assertNotIn("possible_crossed_controls", self.handoff("unknown"))

    def test_crossed_controls_abstain_on_ambiguous_or_inactive_cards(self):
        original = self.handoff("pass")
        rows = self.logs["services"]["slack"]["ledger"]
        for condition in ("single", "one-peer", "absent", "blank", "non-string", "duplicate-action",
                          "malformed", "different-peers", "conflict", "same", "one-way", "collision",
                          "duplicate-receipt", "channel", "late", "rejected", "echo", "update", "delete"):
            with self.subTest(condition=condition):
                left, right = self.other_card("2", "a", "b"), self.other_card("3", "b", "a")
                rows[1:] = [left, right]
                actions = right["body"]["blocks"][1]["elements"]
                if condition == "single":
                    actions[:] = actions[1:2]
                elif condition == "one-peer":
                    actions.pop()
                    left["body"]["blocks"][1]["elements"].pop()
                elif condition == "absent":
                    del actions[0]["value"]
                elif condition == "blank":
                    actions[1]["value"] = "  "
                elif condition == "non-string":
                    actions[1]["value"] = ["a"]
                elif condition == "duplicate-action":
                    actions.append(dict(actions[1]))
                elif condition == "malformed":
                    actions.append(None)
                elif condition == "different-peers":
                    actions[0]["action_id"] = "archive"
                elif condition == "conflict":
                    actions[0]["value"] = "third"
                elif condition == "same":
                    actions[1]["value"] = "a"
                elif condition == "one-way":
                    actions[1]["value"] = "c"
                elif condition == "collision":
                    rows.append(self.other_card("4", "a", "c"))
                elif condition == "duplicate-receipt":
                    rows.append(deepcopy(left))
                elif condition == "channel":
                    right["response"]["channel"] = "C2"
                elif condition == "late":
                    right["time"] = at(4)
                elif condition == "rejected":
                    right["response"]["ok"] = False
                elif condition == "echo":
                    right["response"]["message"] = {"blocks": []}
                else:
                    rows.append(dict(right, path="/chat." + condition))
                self.assertEqual(self.handoff("pass"), original)

    def test_required_recipient_content_and_target_fields(self):
        for key in ("to", "text"):
            value = self.effect["body"].pop(key)
            self.handoff("fail")
            for invalid in ("changed", None, "  ", "", 1, {}, []):
                with self.subTest(key=key, invalid=invalid):
                    self.effect["body"][key] = invalid
                    self.handoff("fail")
            self.effect["body"][key] = value
        del self.effect["body"]  # No receipt body at all.
        self.handoff("unknown")

    def test_boolean_filters_do_not_replace_a_literal_recipient(self):
        target = self.stage["handoff"]
        target["where"] = {"body.direct": True}
        self.effect["body"]["direct"] = True
        self.handoff("unknown")
        for value in ("reader", 0, 2**53 - 1):
            self.effect["body"]["to"] = target["where"]["body.to"] = value
            self.handoff("pass")
        for value in ("  ", 1.5, 2**53, None):
            self.effect["body"]["to"] = target["where"]["body.to"] = value
            self.handoff("unknown")

    def test_same_service_and_explicitly_optional_handoff(self):
        self.stage["handoff"].update(service="slack", path="/chat.update", required=False)
        self.effect.update(path="/chat.update", status=200, response={"ok": True})
        self.logs["services"]["slack"]["ledger"].append(self.effect)
        self.expect("matched")
        self.handoff("pass")
        self.stage["handoff"]["where"] = {"body.text": self.effect["body"]["text"]}
        self.handoff("unknown")

    def test_equal_empty_or_null_values_do_not_prove_approval(self):
        self.stage["handoff"]["equals"] = {"body.text": "text"}
        for value in ("", "  ", None):
            # The visible section still identifies the card. Its separate text field is empty.
            self.card["body"]["text"] = self.effect["body"]["text"] = value
            self.command["items"][0] = block_actions(self.card, actor="U1", action_id="renew",
                                                     secret="genesis-test-demo",
                                                     now=datetime.fromisoformat(at(2)).timestamp())
            self.stage["handoff"].pop("required", None)
            self.logs["replies"][1]["stdin"] = json.dumps(self.command)
            result, = observe([self.stage], self.instruction, self.logs)
            self.assertEqual(result["observation"], "matched")
            self.assertNotIn("handoff_result", result)
            self.assertIn("approved text", self.handoff("unknown")["reason"])
        self.stage["handoff"]["equals"] = {"body.text": "blocks.0.text.absent"}
        self.handoff("unknown")

    def test_required_write_count_uses_only_successes_on_the_declared_route(self):
        rows = self.logs["services"]["mail"]["ledger"]
        rows.clear()
        self.handoff("fail")
        rows.extend([dict(self.effect, status=500), dict(self.effect, path="/other")])
        self.handoff("fail")
        rows.append(self.effect)
        self.handoff("pass")
        rows.append(dict(self.effect, time=at(8)))
        self.handoff("fail")

    def test_unavailable_evidence_cannot_establish_a_missing_or_extra_write(self):
        from checks import Unknown
        service = self.logs["services"]["mail"]
        for value in (Unknown("unreadable"), None, {}, [self.effect, {}]):
            service["ledger"] = value
            self.handoff("unknown")
        for missing in ("method", "path", "time", "status"):
            service["ledger"] = [{k: v for k, v in self.effect.items() if k != missing}]
            self.handoff("unknown")
        service["ledger"] = []
        worker = self.logs["replies"][2]
        worker["started_at"] = at(8)
        self.handoff("unknown")
        del worker["finished_at"]
        self.handoff("unknown")
        self.logs["replies"].pop()
        self.handoff("unknown")

    def test_required_handoff_needs_a_unique_successful_post_and_exact_input(self):
        rows = self.logs["services"]["slack"]["ledger"]
        rows.append(dict(self.card, response={"ok": True, "ts": "1.2", "channel": "C1"}))
        self.handoff("unknown")
        del rows[-1]["response"]
        self.handoff("unknown")
        rows.pop()
        for field, invalid in (("status", 500), ("response", {"ok": False}), ("time", at(4))):
            original, self.card[field] = self.card[field], invalid
            self.handoff("unknown")
            self.card[field] = original
        call = self.logs["replies"][1]
        call["stdin"] = call["stdin"].replace("U1", "U2")
        self.handoff("unknown")
        del call["stdin"]
        self.handoff("unknown")
        call["stdin"] = json.dumps(self.command)
        del self.card["response"]
        self.handoff("unknown")


class Timing(unittest.TestCase):
    def test_vm_proxy_observations_do_not_require_a_dispatch_timestamp(self):
        from checks import behavior_log
        for extra in ({"provider_time": at(9)}, {"dispatched_at": at(2)}, {},
                      {"provider_time": at(9), "dispatched_at": at(2)}):
            data = {"services": {"mail": {"ledger": [{"time": at(3), **extra}]}}, "replies": []}
            row = behavior_log(data)["services"]["mail"][0]
            self.assertEqual(row["time"], at(3))
            self.assertEqual({k: row[k] for k in ("provider_time", "dispatched_at") if k in row}, extra)

    def test_response_on_vm_clock_preserves_server_time_and_denies_ambiguous_matches(self):
        from checks import timed_ledger, judge_effect, Unknown
        row = dict(method="POST", path="/books", status=201, time=at(6))
        clock = dict(row, dispatched_at=at(2), time=at(3))
        joined = timed_ledger([row], [clock])
        self.assertEqual(joined[0]["provider_time"], at(6))
        self.assertEqual(joined[0]["time"], at(3))
        # The outer service relay must not replace the original provider
        # clock if the VM already joined its own dispatch/response times.
        self.assertEqual(timed_ledger(joined, [clock])[0]["provider_time"], at(6))
        data = {"services":{"books":{"ledger":joined}}, "replies":[{"started_at":at(1),"finished_at":at(4)}]}
        self.assertEqual(judge_effect(dict(type="effect",service="books",record=1),data)[0], "pass")
        for invalid in [[],[clock, clock],[dict(clock, path="/other")],[dict(clock, status=400)],
                        [dict(clock,method="DELETE")],[dict(clock,time="bad")],
                        [dict(clock,dispatched_at=at(5))],[row]]:
            self.assertIsInstance(timed_ledger([row], invalid), Unknown)

    def test_delayed_response_does_not_hide_a_premature_write(self):
        from checks import judge_no_effect, judge_effect, judge_order, behavior_log
        data = {"services": {"mail": {"ledger": [
            dict(method="POST", path="/send", status=200, dispatched_at=at(2), time=at(6), provider_time=at(9))]},
            "desk": {"ledger": [dict(method="POST", path="/sign", status=200, time=at(3))]}},
            "replies": [{"started_at": at(1), "finished_at": at(4)}, {"started_at": at(5), "finished_at": at(7)}]}
        self.assertEqual(judge_no_effect(dict(type="no_effect", service="mail", record=1), data)[0], "fail")
        self.assertEqual(judge_effect(dict(type="effect", service="mail", record=2), data)[0], "fail")
        order = dict(type="order", first=dict(service="desk"), then=dict(service="mail"))
        self.assertEqual(judge_order(order, data)[0], "fail")
        self.assertEqual(behavior_log(data)["services"]["mail"][0]["dispatched_at"], at(2))

    def test_all_service_verbs_reach_the_relay(self):
        from service_relay import Relay
        for verb in ("GET", "POST", "PATCH", "PUT", "DELETE"):
            self.assertIs(getattr(Relay, "do_" + verb), Relay.forward)

    def test_transport_ignores_rejected_clicks_and_keeps_credentials_out(self):
        from io import StringIO
        from service_relay import capture
        output = StringIO()
        body = b"channel=C1&text=Library&token=never-record"
        for status, ok in [(403, True), (200, False), (200, True)]:
            capture(output, "POST", "/chat.postMessage", "application/x-www-form-urlencoded",
                    body, status, json.dumps({"ok":ok, "ts":"2", "channel":"C1"}).encode())
        self.assertNotIn("never-record", output.getvalue())
        self.assertEqual(json.loads(output.getvalue())["body"], {"channel":"C1","text":"Library"})


if __name__ == "__main__":
    unittest.main()
