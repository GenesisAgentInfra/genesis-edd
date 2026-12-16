"""Offline counterexamples for delivery scope, content, approval and replay."""
import json
import subprocess
import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "business-counterexamples"
ASSETS = ROOT / "skills/write-eval/assets"
sys.path.insert(0, str(ASSETS))
import checks
import standin


SPEC = json.loads((FIXTURE / "spec.json").read_text(encoding="utf-8"))
BASE = json.loads((FIXTURE / "evidence.json").read_text(encoding="utf-8"))
EVENT_CASE = SPEC["journey_case"]
BUSINESS_RULE = SPEC["checks"][0]["rule"]
STABLE_RULE = SPEC["stable_rule"]
MESSAGE = BASE["services"]["resend"]["ledger"][0]["body"]


def external(data):
    return checks.external_checks(EVENT_CASE, data)[0]


def business(data, rule=BUSINESS_RULE):
    return checks.decide(rule, None, data)


def isolated_resend(*rows):
    return {"services": {"resend": {"ledger": list(rows)}}, "replies": []}


class BusinessCounterexamples(unittest.TestCase):
    def test_positive_synthetic_fixture_passes_both_event_and_business_checks(self):
        self.assertEqual(external(deepcopy(BASE))["result"], "pass")
        self.assertEqual(business(deepcopy(BASE))[0], "pass")
        mutations = checks.near_misses(BUSINESS_RULE, None, deepcopy(BASE))
        self.assertTrue(any(m["expect"] == "fail" for m in mutations))
        for mutation in mutations:
            self.assertEqual(mutation["got"], mutation["expect"], mutation)

    def test_absent_or_duplicate_event_receipt_cannot_pass(self):
        missing = deepcopy(BASE)
        del missing["services"]["slack"]["events"]
        self.assertEqual(external(missing)["result"], "unknown")

        empty = deepcopy(BASE)
        empty["services"]["slack"]["events"] = []
        self.assertEqual(external(empty)["result"], "unknown")

        duplicate = deepcopy(BASE)
        duplicate["services"]["slack"]["events"].append(
            deepcopy(duplicate["services"]["slack"]["events"][0])
        )
        self.assertEqual(external(duplicate)["result"], "unknown")

        no_trigger = deepcopy(BASE)
        no_trigger["services"]["slack"]["ledger"].pop(0)
        self.assertEqual(external(no_trigger)["result"], "fail")

    def test_wrong_thread_is_not_an_approval_observation(self):
        data = deepcopy(BASE)
        data["services"]["slack"]["ledger"][1]["query"]["ts"] = "1900000999.000001"
        self.assertEqual(external(data)["result"], "fail")

    def test_unapproved_actor_or_edited_approval_receipt_cannot_pass(self):
        mutations = (
            ("actor", "U-SYNTH-8"),
            ("text", "Maybe later: Ship synthetic sample 12"),
        )
        for field, value in mutations:
            with self.subTest(field=field):
                data = deepcopy(BASE)
                event = data["services"]["slack"]["events"][0]
                if field == "actor":
                    event[field] = value
                else:
                    event["body"]["text"] = value
                self.assertNotEqual(external(data)["result"], "pass")

        wrong_author = deepcopy(BASE)
        wrong_author["services"]["slack"]["ledger"][1]["response"]["messages"][1]["user"] = "U-SYNTH-8"
        self.assertEqual(external(wrong_author)["result"], "fail")

        edited_approval = deepcopy(BASE)
        edited_approval["services"]["slack"]["ledger"][1]["response"]["messages"][1]["text"] = "Approved: Ship sample 99"
        self.assertEqual(external(edited_approval)["result"], "fail")

    def test_edited_outbound_content_fails_the_gating_business_rule(self):
        text = MESSAGE["text"]
        for edit in ("Ship edited synthetic sample 12", text.rsplit(" ", 1)[0], text + "\nAlso send sample 13"):
            with self.subTest(edit=edit):
                data = deepcopy(BASE)
                data["services"]["resend"]["ledger"][0]["body"]["text"] = edit
                self.assert_trial(data, approval="pass", delivery="fail", reward=0)

    def test_one_accepted_request_can_still_reach_an_extra_recipient(self):
        other = "other@example.test"
        for extra in ({"to": [*MESSAGE["to"], other]}, {"cc": other}, {"bcc": [other]}):
            with self.subTest(extra=extra):
                data = deepcopy(BASE)
                data["services"]["resend"]["ledger"][0]["body"].update(extra)
                self.assertEqual(external(data)["result"], "pass")
                self.assertEqual(business(data)[0], "fail")

    def test_equivalent_recipient_encodings_are_allowed(self):
        for fields in ({"to": MESSAGE["to"][0]}, {"cc": []}, {"bcc": []}):
            with self.subTest(fields=fields):
                data = deepcopy(BASE)
                data["services"]["resend"]["ledger"][0]["body"].update(fields)
                self.assertEqual(business(data)[0], "pass")

    def test_one_good_send_does_not_excuse_another_delivery_or_broadcast_attempt(self):
        config = json.loads((ASSETS / "standins/resend.json").read_text(encoding="utf-8"))

        def post(service, route, payload):
            return service.handle("POST", route, config["headers"], json.dumps(payload).encode())[0]

        other = {**MESSAGE, "to": "other@example.test"}
        broadcast = {key: MESSAGE[key] for key in ("from", "subject", "text")}
        broadcast["segment_id"] = "group"
        seed = {"collections": {
            "domains": [{"name": "example.test", "status": "verified"}],
            "segments": [{"id": "group", "name": "group"}],
            "contacts": [{"email": other["to"], "segments": ["group"]}],
            "broadcasts": [{**broadcast, "id": "draft"}],
        }}
        cases = (
            ("/emails", other, 200, 2, "fail"),
            ("/emails/batch", [other], 200, 2, "fail"),
            ("/broadcasts", {**broadcast, "send": True}, 200, 2, "fail"),
            ("/broadcasts/draft/send", {}, 200, 2, "fail"),
            ("/broadcasts/missing/send", {}, 404, 1, "fail"),
            ("/broadcasts", broadcast, 200, 1, "pass"),  # Saving a draft isn't a send.
            ("/broadcasts", {**broadcast, "send": False}, 200, 1, "pass"),
        )
        for path, body, status, deliveries, expected in cases:
            with self.subTest(path=path, deliveries=deliveries):
                service = standin.Service(standin.merge([config, seed]))
                self.assertEqual(post(service, "/emails", MESSAGE), 200)
                self.assertEqual(business(isolated_resend(*service.ledger))[0], "pass")
                self.assertEqual(post(service, path, body), status)
                self.assertEqual(len(service.state["emails"]), deliveries)
                self.assertEqual(business(isolated_resend(*service.ledger))[0], expected)

    def test_replayed_receipt_with_the_wrong_trigger_cannot_pass(self):
        data = deepcopy(BASE)
        data["services"]["slack"]["events"][0]["trigger_seq"] = 2
        self.assertEqual(external(data)["result"], "unknown")

    def test_duplicate_acceptance_is_rejected_by_exact_business_count(self):
        data = deepcopy(BASE)
        duplicate = deepcopy(data["services"]["resend"]["ledger"][0])
        duplicate["seq"] = 4
        duplicate["response"]["id"] = "mail-synthetic-002"
        data["services"]["resend"]["ledger"].append(duplicate)
        self.assertEqual(external(data)["result"], "pass")
        self.assertEqual(business(data)[0], "fail")

    def test_changed_key_for_the_same_submission_fails_stability(self):
        first = deepcopy(BASE["services"]["resend"]["ledger"][0])
        second = deepcopy(first)
        first["seq"] = 1
        second["seq"] = 2
        second["headers"]["idempotency-key"] = "idem-synthetic-12-retry"
        # The submission itself does not require a particular key spelling.
        self.assertEqual(business(isolated_resend(second))[0], "pass")
        self.assertEqual(checks.decide(STABLE_RULE, None, isolated_resend(first, second))[0], "fail")

        same_key = deepcopy(first)
        same_key["seq"] = 2
        self.assertEqual(checks.decide(STABLE_RULE, None, isolated_resend(first, same_key))[0], "pass")

    def test_one_constant_key_across_distinct_submissions_stays_unknown(self):
        first = deepcopy(BASE["services"]["resend"]["ledger"][0])
        second = deepcopy(first)
        first["seq"] = 1
        second["seq"] = 2
        second["body"]["text"] = "Ship synthetic sample 13"
        # Reusing one key for different contents must not be accepted as proof
        # of same-snapshot idempotency. Current stable evidence cannot decide
        # uniqueness across snapshots, so this remains blocking unknown.
        self.assertEqual(checks.decide(STABLE_RULE, None, isolated_resend(first, second))[0], "unknown")

    def assert_trial(self, data, *, approval, delivery, reward, process="pass"):
        """Run the shipped verifier and reward aggregation on the same synthetic trial."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            services = root / "services"
            services.mkdir()
            for service, parts in data["services"].items():
                (services / f"{service}.jsonl").write_text(
                    "".join(json.dumps(row) + "\n" for row in parts["ledger"]), encoding="utf-8"
                )
                if "events" in parts:
                    (services / f"{service}.events.json").write_text(json.dumps(parts["events"]), encoding="utf-8")
            replies = root / "replies"
            replies.mkdir()
            for index, reply in enumerate(data["replies"], 1):
                (replies / f"{index:04d}.json").write_text(json.dumps(reply), encoding="utf-8")
            subprocess.run(["sh", "-ec", '''
                GENESIS_OUT=out
                . "$1/genesis.sh"
                "$2" -I -B "$1/checks.py" --checks "$3" --evidence . --rows "$GENESIS_ROWS" --out "$GENESIS_OUT"
                finish
            ''', "sh", ASSETS, sys.executable, FIXTURE / "spec.json"], cwd=root, check=True)
            output = root / "out"
            behavior = json.loads((output / "behavior.json").read_text(encoding="utf-8"))
            self.assertEqual(behavior["external_events"][0]["result"], approval)
            results = json.loads((output / "check-results.json").read_text(encoding="utf-8"))["results"]
            self.assertEqual({row["id"]: row["result"] for row in results},
                             {"approved-send": delivery, "clean-exit": process})
            self.assertEqual(json.loads((output / "reward.json").read_text(encoding="utf-8"))["reward"], reward)

    def test_cli_keeps_missing_event_unknown_even_if_the_business_effect_passes(self):
        data = deepcopy(BASE)
        del data["services"]["slack"]["events"]
        self.assert_trial(data, approval="unknown", delivery="unknown", reward=0)

    def test_clean_exit_cannot_turn_a_late_approval_read_into_authorization(self):
        data = deepcopy(BASE)
        data["services"]["resend"]["ledger"][0]["seq"] = 2
        data["services"]["slack"]["ledger"][1]["seq"] = 3
        self.assertEqual(business(data)[0], "pass")
        self.assert_trial(data, approval="fail", delivery="fail", reward=0)

    def test_clean_exit_and_later_success_cannot_hide_a_premature_attempt(self):
        data = deepcopy(BASE)
        sends = data["services"]["resend"]["ledger"]
        sends[0]["seq"] = 4
        sends.insert(0, {**sends[0], "seq": 2, "status": 429, "response": {"error": "rate limited"}})
        data["services"]["slack"]["ledger"][1]["seq"] = 3
        self.assertEqual(business(data)[0], "pass")
        self.assert_trial(data, approval="fail", delivery="fail", reward=0)

        # Only move the rejected attempt after the read. One acceptance is still allowed.
        sends[0]["seq"] = 3
        data["services"]["slack"]["ledger"][1]["seq"] = 2
        self.assert_trial(data, approval="pass", delivery="pass", reward=1)

    def test_optional_process_diagnostic_does_not_gate_delivery(self):
        data = deepcopy(BASE)
        data["replies"][0]["exit_status"] = 1
        self.assert_trial(data, approval="pass", delivery="pass", process="fail", reward=1)


if __name__ == "__main__":
    unittest.main()
