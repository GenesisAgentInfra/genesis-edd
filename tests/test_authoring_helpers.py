"""Test the ordinary package JSON produced by the optional authoring helpers."""
import json
import sys
import unittest
import tempfile
from pathlib import Path

skill = Path(__file__).resolve().parents[1] / "skills/write-eval"
sys.path[:0] = [str(skill / "scripts"), str(skill / "assets")]
from authoring import material, submit_review
from authoring import case, effect, lookup, no_effect, order, reply_rows, save_part, scoped_counts, stage, state, update
from checks import decide, near_misses


class AuthoringHelpers(unittest.TestCase):
    def test_review_persists_boolean_number_corrections_and_binds_saved_bytes(self):
        for old, new in [(1, True), (True, 1), (False, 0), (0, False)]:
            with self.subTest(old=old, new=new), tempfile.TemporaryDirectory() as root:
                part = Path(root, "parts/1.json")
                world = part.with_name("world.json")
                answer = Path(root, "review/1.json")
                def inputs():
                    return material({p.name: p.read_bytes() for p in (part, world)})
                def rule(value):
                    return {"type": "reply", "record": 1, "where": {"ok": value}}
                save_part(part, {"rules": {"c1": rule(old)}})
                save_part(world, {"seed": {}})
                save_part(answer, {"lines": [{"then": "Expected response"}]})
                save_part(answer.with_name(".1-inputs.json"), inputs())
                submit_review(part, answer, ["faithful"], repairs={"c1": rule(new)})
                actual = json.loads(part.read_text())["rules"]["c1"]["where"]["ok"]
                self.assertIs(type(actual), type(new))
                self.assertEqual(actual, new)
                self.assertEqual(json.loads(answer.read_text())["review"]["inputs"], inputs())

    def test_exact_inputs_services_and_requests(self):
        source = ("library", "GET /books")
        manual = {"service": "archive", "collection": "copies"}
        first = stage(1, ["find"], [source, manual])
        second = stage(2, ["hold"], [("library", "POST /holds", "state")])
        records = [{"q": "A\nB"}, '{"hold": 4}']
        rows = [{"isbn": "4"}]
        request = lookup(1, *source, {"q": "A & B", "tag": ["x", "y"]}, returns=rows)
        package = case(records, "Book 4", "Held", [first, second], services=["archive"],
                       lookups=[request], desktop=False, receipts={"library": ["body.isbn"]})
        self.assertEqual(json.loads(json.dumps(package)), {
            "instruction": '{"q":"A\\nB"}\n{"hold": 4}', "world": "Book 4", "expected": "Held",
            "services": ["archive", "library"], "desktop": False, "receipts": {"library": ["body.isbn"]},
            "stages": [{"record": 1, "covers": ["find"], "needs": [
                {"service": "library", "route": "GET /books", "evidence": "requests"}, manual]},
                {"record": 2, "covers": ["hold"], "needs": [
                    {"service": "library", "route": "POST /holds", "evidence": "state"}]}],
            "lookups": [{"record": 1, "service": "library", "method": "GET",
                         "target": "/books?q=A+%26+B&tag=x&tag=y", "returns": rows}]})
        self.assertEqual(lookup(2, "library", "POST /search", body={})["body"], {})

    def test_live_browser_origins_do_not_install_standins_or_hide_a_same_name_api(self):
        live = {"service": "library", "interface": "browser", "route": "GET /books",
                "origin": "https://books.example"}
        simulated = {"service": "archive", "interface": "browser", "route": "GET /copies"}
        read = stage(1, ["browse"], [live, simulated])
        hold = stage(2, ["hold"], [("library", "POST /holds")])
        only = case(["browse"], "Books", "Choose a book", [read], desktop=True)
        self.assertEqual(only["services"], ["archive"])
        self.assertEqual(only["stages"][0]["needs"], [live, simulated])
        mixed = case(["browse", "hold"], "Books", "Hold a book", [read, hold], desktop=True)
        self.assertEqual(mixed["services"], ["archive", "library"])

    def test_external_event_is_not_synthesized(self):
        event = {"service": "archive", "name": "ready"}
        waiting = stage(None, ["ready"], after=1, event=event)
        package = case(["find"], "Book", "Ready", [stage(1, ["find"]), waiting], services=["human"])
        self.assertEqual(package["services"], ["human", "archive"])
        self.assertEqual(package["instruction"], "find")
        self.assertEqual(waiting, {"after": 1, "covers": ["ready"], "needs": [], "event": event})

    def test_service_rules_against_the_shipped_verifier(self):
        service = {"ledger": [
            {"method": "GET", "path": "/books", "status": 200, "time": "2026-01-01T00:00:01Z"},
            {"method": "POST", "path": "/holds", "status": 201, "time": "2026-01-01T00:00:04Z",
             "response": {"isbn": "4"}}], "state": {"holds": [{"isbn": "4", "open": True}]}}
        evidence = {"services": {"library": service}, "replies": [
            {"started_at": "2026-01-01T00:00:00Z", "finished_at": "2026-01-01T00:00:02Z"},
            {"started_at": "2026-01-01T00:00:03Z", "finished_at": "2026-01-01T00:00:05Z"}]}
        first = effect(1, "library", "GET /books")
        second = effect(2, "library", "POST /holds", {"response.isbn": "4"})
        rules = [order(first, second), no_effect(1, "library", "POST /holds"),
                 effect(None, "library", "POST /holds", count=1),
                 state("library", "holds", "4", {"open": True}, key_field="isbn")]
        self.assertEqual(decide({"type": "all", "rules": rules}, None, evidence)[0], "pass")
        self.assertEqual(decide(order(second, first), None, evidence)[0], "fail")
        self.assertEqual(decide(no_effect(None, "library", "POST /holds"), None, evidence)[0], "fail")
        self.assertEqual(first["type"], "effect")

    def test_row_comparisons_are_explicit_and_apply_to_before(self):
        rows = [{"author": "Ada", "title": "A"}]
        before = {"author": "bob"}
        exact = reply_rows(1, "stdout.json.books", rows, before)
        rule = reply_rows(1, "stdout.json.books", rows, before, compare={"author": "handle"})
        books = [{"author": "@ADA", "title": "A"}, {"author": "@Bob"}]

        def verdict(r):
            data = {"services": {}, "replies": [{"stdout": json.dumps({"books": books})}]}
            return decide(r, None, data)[0]

        self.assertEqual(verdict(exact), "fail")
        self.assertEqual(verdict(rule), "pass")
        books.reverse()
        self.assertEqual(verdict(rule), "fail")
        self.assertEqual(rows[0]["author"], "Ada")
        self.assertEqual(before["author"], "bob")

    def test_explicitly_reviewable_write(self):
        rule = update(1, "library", "PATCH /books/{id}", {"response.id": "B4"}, "loan.state", "returned",
                      review="Check whether the agent recorded the return in another field")
        receipt = {"method": "PATCH", "path": "/books/B4", "status": 200, "time": "2030-01-01T00:00:05Z",
                   "body": {"loan": {"state": "returned"}}, "response": {"id": "B4", "loan": {"state": "returned"}}}

        def evidence(*writes):
            return {"services": {"library": {"ledger": list(writes)}}, "replies": [
                {"started_at": "2030-01-01T00:00:04Z", "finished_at": "2030-01-01T00:00:06Z"}]}

        def result(*writes):
            return decide(rule, None, evidence(*writes))[0]

        self.assertEqual(result(receipt), "pass")
        mutations = near_misses(rule, None, evidence(receipt))
        self.assertTrue(mutations and all(m["expect"] == m["got"] for m in mutations), mutations)
        alternate = {**receipt, "body": {"note": "returned"}}
        wrong = {**receipt, "body": {"loan": {"state": "lost"}}}
        self.assertEqual(result(alternate), "unknown")
        self.assertEqual(result(wrong, alternate), "fail")
        for patch in [{"status": 500}, {"response": {"id": "B3", "loan": {"state": "returned"}}},
                      {"response": {"id": "B4"}}, {"time": "2030-01-01T00:00:09Z"}, {"body": {}}]:
            self.assertEqual(result({**receipt, **patch}), "fail", patch)
        self.assertEqual(result({**alternate, "response": {"id": "B3"}}), "fail")
        self.assertEqual(result({**receipt, "method": "GET"}), "fail")
        self.assertEqual(result({**receipt, "status": 204, "response": None}), "fail")
        for bad in [{"count": 0}, {"status": "any"}, {"method": "GET"}, {"record": -1},
                    {"where": {"body.loan.state": "returned", "response.loan.state": "returned"}},
                    {"review_missing": {"field": "*", "reason": "inspect"}}]:
            self.assertEqual(decide({**rule, **bad}, None, evidence(receipt))[0], "unknown", bad)
        self.assertEqual(decide(rule, None, {"services": {}, "replies": [{}]})[0], "unknown")
        self.assertEqual(result({**receipt, "response": {"id": "B4", "loan": {"state": "lost"}}}), "fail")
        with self.assertRaises(ValueError):
            order(rule, rule)

    def test_order_can_require_all_matching_actions_to_follow_a_trigger(self):
        approve = effect(None, "archive", "POST /release")
        action = effect(None, "archive", "POST /publish")
        first = dict(method="POST", path="/release", status=200)
        then = dict(method="POST", path="/publish", status=200)
        both = order(approve, action, every_then=True)
        def observe(*items):
            return {"services": {"archive": {"ledger": list(items)}}, "replies": []}
        duplicated = observe(then, first, then)
        self.assertEqual(decide(order(approve, action), None, duplicated)[0], "pass")
        self.assertEqual(decide(both, None, duplicated)[0], "fail")
        self.assertEqual(decide(both, None, observe(first, then, then))[0], "pass")
        self.assertEqual(decide(both, None, observe(first))[0], "fail")
        self.assertEqual(decide(both, None, observe(then))[0], "fail")
        for bad in (1, 0, "false", None):
            with self.assertRaises(ValueError):
                order(approve, action, every_then=bad)
            self.assertEqual(decide(dict(both, every_then=bad), None, duplicated)[0], "unknown")

    def test_order_proves_the_payload_and_time_of_one_update(self):
        trigger = effect(1, "checkout", "POST /finish", {"response.id": "A"})
        write = update(1, "library", "PATCH /books/{id}", {"response.id": "A"}, "status", "returned",
                       review="Check other ways to mark a return")
        rule = order(trigger, write)
        sent = {"method": "POST", "path": "/finish", "status": 200, "response": {"id": "A"},
                "time": "2030-01-01T00:00:02Z"}
        valid = {"method": "PATCH", "path": "/books/A", "status": 200, "body": {"status": "returned"},
                 "response": {"id": "A", "status": "returned"}, "time": "2030-01-01T00:00:04Z"}
        early = {**valid, "dispatched_at": "2030-01-01T00:00:01Z"}
        late_note = {**valid, "body": {"note": "checked"}}

        def evidence(*writes):
            return {"services": {"checkout": {"ledger": [sent]}, "library": {"ledger": list(writes)}},
                    "replies": [{"started_at": "2030-01-01T00:00:00Z", "finished_at": "2030-01-01T00:00:05Z"}]}

        def result(*writes):
            return decide(rule, None, evidence(*writes))[0]

        self.assertEqual(result(valid), "pass")
        strict = order(trigger, write, every_then=True)
        self.assertEqual(result(early, valid), "pass")
        self.assertEqual(decide(strict, None, evidence(early, valid))[0], "fail")
        self.assertEqual(decide(strict, None, evidence(valid, early))[0], "fail")
        self.assertEqual(decide(strict, None, evidence(valid, valid))[0], "pass")
        self.assertEqual(decide(strict, None, evidence(late_note))[0], "unknown")
        self.assertEqual(decide(strict, None, evidence({**early, "body": late_note["body"]}))[0], "fail")
        self.assertEqual(decide(strict, None, evidence({**valid, "dispatched_at": sent["time"]}))[0], "fail")
        self.assertEqual(decide(strict, None, evidence({**valid, "dispatched_at": "bad"}))[0], "unknown")
        self.assertEqual(decide(strict, None, evidence({**early, "response": {"id": "B"}}, valid))[0], "pass")
        self.assertTrue(all(r["got"] == r["expect"] for r in near_misses(strict, None, evidence(valid))))
        self.assertEqual(result(early, late_note), "fail")
        self.assertEqual(result(early), "fail")
        self.assertEqual(result(late_note), "unknown")
        self.assertEqual(result({**early, "body": late_note["body"]}), "fail")
        self.assertEqual(result({**late_note, "response": {"id": "B"}}), "fail")
        self.assertEqual(result({**valid, "body": {"status": "lost"}}, late_note), "fail")
        self.assertEqual(result({**valid, "response": {"id": "A", "status": "lost"}}), "fail")
        self.assertEqual(result(), "fail")
        missing = evidence(valid)
        missing["services"].pop("checkout")
        self.assertEqual(decide(rule, None, missing)[0], "unknown")
        mutations = near_misses(rule, None, evidence(valid))
        self.assertTrue(mutations and all(m["expect"] == m["got"] for m in mutations), mutations)
        self.assertEqual(write["type"], "effect")

    def test_filtered_count_on_another_branch_does_not_bound_this_write(self):
        filtered = effect(2, "library", "PATCH /books/B4", {"body.state": "open"}, count=1)
        total = effect(2, "library", "PATCH /books/B4", count=1)
        def alerts(kind, peer):
            return list(scoped_counts({"c1": {"type": kind, "rules": [filtered, peer]}}))
        self.assertEqual(alerts("all", total), [])
        self.assertEqual(len(alerts("any", total)), 1)
        self.assertEqual(len(alerts("all", {**total, "record": 3})), 1)
        self.assertEqual(len(alerts("all", {**total, "path": "/books/B5"})), 1)

    def test_control_kind_and_action_must_share_one_row(self):
        rule = effect(None, "library", "POST /messages", {
            "body.blocks.*.controls": {"row": {"kind": "button", "action": {"in": ["reserve", "hold"]}, "value": {"present": True}}},
            "response.ok": True,
        })
        def data(*items):
            return {"services": {"library": {"ledger": [
                {"method": "POST", "path": "/messages", "status": 200, "response": {"ok": True},
                 "body": {"blocks": [{"text": "reserve"}, {"controls": list(items)}]}}]}}, "replies": [{"exit_status": 0}]}

        real = data({"action": "hold", "kind": "button", "value": "opaque"})
        self.assertEqual(decide(rule, None, real)[0], "pass")
        self.assertTrue(all(m["expect"] == m["got"] for m in near_misses(rule, None, real)))
        for rows in ([], [{"kind": "button", "action": "hold"}],
                     [{"kind": "link", "action": "reserve", "value": "a"}, {"kind": "button", "action": "cancel", "value": "b"}]):
            self.assertEqual(decide(rule, None, data(*rows))[0], "fail")

    def test_nonblank_is_a_string_on_the_selected_receipt_row(self):
        field = "body.sections.*.controls"
        selector = {"row": {"action": "reserve", "value": {"nonblank": True}}}
        rule = effect(None, "library", "POST /messages", {field: selector})
        present = effect(None, "library", "POST /messages", {
            field: {"row": {"action": "reserve", "value": {"present": True}}}})
        row = {"action": "reserve"}
        receipt = {"method": "POST", "path": "/messages", "status": 200,
                   "body": {"sections": [{"controls": [row, {"action": "other", "value": "opaque"}]}]}}
        evidence = {"services": {"library": {"ledger": [receipt]}}, "replies": [{}]}
        self.assertEqual(decide(rule, None, evidence)[0], "fail")
        for value in (None, "", " \n\t\u3000", 7, True, [], {}, ["id"]):
            row["value"] = value
            self.assertEqual(decide(rule, None, evidence)[0], "fail", value)
            self.assertEqual(decide(present, None, evidence)[0], "pass", value)
        row["value"] = " 值 "
        self.assertEqual(decide(rule, None, evidence)[0], "pass")
        self.assertTrue(all(m["expect"] == m["got"] for m in near_misses(rule, None, evidence)))
        receipt["response"] = {"controls": [row]}
        self.assertEqual(decide({**rule, "where": {"response.controls": selector}}, None, evidence)[0], "pass")
        for invalid in ({"nonblank": True}, {"row": {"value": {"nonblank": True}}},
                        {**selector, "before": {"action": "other"}},
                        *({"row": {"action": "reserve", "value": v}} for v in (
                            {"nonblank": False}, {"nonblank": 1}, {"nonblank": "true"},
                            {"nonblank": True, "present": True}))):
            self.assertEqual(decide({**rule, "where": {field: invalid}}, None, evidence)[0], "unknown", invalid)
        for key in ("query.controls", "body.controls.*", "body.*.panels.*.controls"):
            self.assertEqual(decide({**rule, "where": {key: selector}}, None, evidence)[0], "unknown", key)
        reply = {"type": "reply", "where": {"stdout.json.controls": selector}}
        evidence["replies"] = [{"stdout": json.dumps(receipt["response"])}]
        self.assertEqual(decide(reply, None, evidence)[0], "unknown")

    def test_invalid_world_time_is_caught_before_atomic_publication(self):
        with tempfile.TemporaryDirectory() as root:
            file = Path(root) / "world.json"
            original = {"seed": {"library": {"holds": [{"at": {"$now": "-2d", "unit": "ms"}}]}}}
            save_part(file, original)
            for bad in ({"$now": "-2d ms"}, {"$now": "+10s", "unit": "days"}, {"$now": "-1g"}):
                with self.assertRaisesRegex(ValueError, "world.seed.library.holds.0.at"):
                    save_part(file, {"seed": {"library": {"holds": [{"at": bad}]}}})
                self.assertEqual(json.loads(file.read_text()), original)

    def test_ambiguous_shortcuts_are_rejected(self):
        for build in (lambda: effect(0, "library", "GET /books"),
                      lambda: lookup(1, "library", "GET //host/books"),
                      lambda: lookup(1, "library", "GET /books", body={}),
                      lambda: order(effect(1, "library", "POST /holds", count=1), {}),
                      lambda: state("library", "books", 4, {"open": True}, absent=True),
                      lambda: reply_rows(1, "books", [{"id": "4"}], compare={"typo": "id"}),
                      lambda: case(["one\ntwo"], "Book", "Held", [stage(1, ["hold"])])):
            with self.assertRaises(ValueError):
                build()


if __name__ == "__main__":
    unittest.main()
