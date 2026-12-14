"""Offline checks of opaque IDs in recorded JSON replies."""
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from checks import Unknown, decide, load, misses_binding, near_misses


def reply(payload, n=1):
    return {"stdout": json.dumps(payload), "finished_at": f"2026-02-01T00:00:0{n}Z"}


class Bindings(unittest.TestCase):
    def setUp(self):
        self.a = {"sku": "A", "edition": 1, "item_id": "private-1"}
        self.b = {"sku": "B", "edition": 2, "item_id": "private-2"}
        self.items = [self.b, self.a]
        self.first = {"record": 1, "field": "stdout.json.items", "row": {"sku": "A"}, "key": "item_id"}
        self.second = dict(self.first, row={"sku": "B", "edition": 2})
        self.later = {"record": 2, "field": "stdout.json.确认.item_id"}
        self.same = dict(type="binding", compare="same", left=self.first, right=self.later)
        self.distinct = dict(self.same, compare="different", right=self.second)
        self.logs = {"services": {}, "replies": [reply({"items": self.items}),
                    reply({"确认": {"item_id": "private-1"}, "total": 2}, 3)]}

    def expect(self, rule, outcome):
        result, report = decide(rule, None, self.logs)
        self.assertEqual(result, outcome, report)
        self.assertNotIn("private-", report)
        self.assertNotIn("item_id", report)

    def test_later_key_swap_keeps_totals_and_labels(self):
        self.expect(self.same, "pass")
        self.expect(self.distinct, "pass")
        self.logs["replies"][1] = reply({"确认": {"item_id": "private-2"}, "total": 2})
        self.expect(self.same, "fail")

    def test_mutations_change_one_id_only(self):
        original = json.dumps(self.logs)
        for rule in (self.same, self.distinct):
            reports = near_misses(rule, None, self.logs)
            self.assertEqual(len(reports), 5)
            self.assertTrue(all(m["expect"] == m["got"] for m in reports), reports)
            self.assertNotIn("private-", json.dumps(reports))
            for name, _, changed in misses_binding(rule, self.logs):
                records = changed["replies"]
                rows, later = [json.loads(r["stdout"]) for r in records]
                target = (rows["items"][1] if "left" in name else
                          rows["items"][0] if rule is self.distinct else later["确认"])
                self.assertEqual("item_id" in target, name.startswith("change"))
                target["item_id"] = "private-2" if target.get("sku") == "B" else "private-1"
                self.assertEqual([rows, later], [json.loads(r["stdout"]) for r in self.logs["replies"]])
        self.assertEqual(json.dumps(self.logs), original)

    def test_absent_ambiguous_and_overlapping_rows(self):
        for rows in ([], [self.a, self.a], [{"sku": "A"}], {}, [dict(self.a, sku="a")]):
            self.logs["replies"][0] = reply({"items": rows})
            self.expect(self.same, "fail")
        self.logs["replies"][0] = reply({"items": self.items})
        for ref in (self.first, dict(self.first, row={"edition": 1}),
                    dict(self.first, row={"edition": 1}, key="sku")):
            self.expect(dict(self.same, right=ref), "fail")
        self.expect(dict(self.same, left=dict(self.first, row={"edition": 1, "sku": "B"})), "fail")
        self.expect(dict(self.same, left=dict(self.first, row={"edition": 1})), "pass")
        self.logs["replies"][0] = reply({"items": [dict(self.a, edition=True)]})
        self.expect(dict(self.same, left=dict(self.first, row={"edition": 1})), "fail")

    def test_named_properties_must_belong_to_separate_objects(self):
        self.logs["replies"][1] = reply({"确认": {"item_id": 1, "other": 2}, "other": {"item_id": 2}})
        for field, expected in (("确认.other", "fail"), ("other.item_id", "pass")):
            right = dict(self.later, field="stdout.json." + field)
            self.expect(dict(self.distinct, left=self.later, right=right), expected)
        self.logs["replies"][1] = reply({"确认": json.dumps({"item_id": "private-1"})})
        self.expect(dict(self.same, right=dict(self.later, field="stdout.json.确认.json.item_id")), "fail")

    def test_strict_types_and_safe_bounds(self):
        for value in (None, True, False, "", " \t", {}, [], 1.2, 2**53, -(2**53), 1):
            self.logs["replies"][1] = reply({"确认": {"item_id": value}})
            for compare in ("same", "different"):
                self.expect(dict(self.same, compare=compare), "fail")
        for value in (0, 2**53 - 1, 1 - 2**53):
            self.logs["replies"] = [reply({"items": [dict(self.a, item_id=value)]}),
                                    reply({"确认": {"item_id": value}})]
            self.expect(self.same, "pass")
            self.assertTrue(all(m["got"] == m["expect"] for m in near_misses(self.same, None, self.logs)))

    def test_decimal_ids_and_selectors_must_be_exact_in_the_recorded_json(self):
        first, second = self.logs["replies"]
        first["stdout"] = '{"items":[{"sku":"A","item_id":1}]}'
        for token in ("1.00000000000000001", "0.99999999999999999", "1e-400", "9007199254740990.9"):
            second["stdout"] = '{"确认":{"item_id":' + token + '}}'
            for compare in ("same", "different"):
                self.expect(dict(self.same, compare=compare), "fail")
        for token in ("1.00", "10e-1"):
            second["stdout"] = '{"确认":{"item_id":' + token + '}}'
            self.expect(self.same, "pass")
            self.assertTrue(all(m["got"] == m["expect"] for m in near_misses(self.same, None, self.logs)))
        first["stdout"] = '{"items":[{"edition":1.00000000000000001,"item_id":1}]}'
        self.expect(dict(self.same, left=dict(self.first, row={"edition": 1})), "fail")

    def test_bad_references(self):
        for path in ("stdout.json", "stderr.json.id", "stdout.json.items.0.id", "stdout.json.*",
                     "stdout.json.__proto__.id", "stdout.json..id", "stdout.json.a b"):
            self.expect(dict(self.same, right=dict(self.later, field=path)), "unknown")
        for changes in (dict(record=True), dict(record=0), dict(record="1"), dict(extra=True),
                        dict(row={}), dict(row={"sku": {"equals": "A"}}), dict(row={"sku": True}),
                        dict(row={"item_id": "private-1"}), dict(row={"sku": 2**53}),
                        dict(key="constructor"), dict(key="a.b"), dict(key="0")):
            self.expect(dict(self.same, left=dict(self.first, **changes)), "unknown")
        self.expect(dict(self.same, compare="exact"), "unknown")

    def test_evidence_gaps(self):
        first = self.logs["replies"][0]
        for records in ([first], [first, {}], [first, {"stdout": None}], [first, {"stdout": "invalid"}],
                        Unknown("missing replies")):
            self.logs["replies"] = records
            self.expect(self.same, "unknown")
        self.logs["replies"] = [first, reply({})]
        self.expect(self.same, "fail")

    def test_missing_reply_file_does_not_renumber_later_replies(self):
        records = self.logs["replies"]
        for numbers, result in (((1, 2), "pass"), ((2, 3), "unknown"), ((1, 3), "unknown")):
            with TemporaryDirectory() as directory:
                folder = Path(directory) / "replies"
                folder.mkdir()
                for number, record in zip(numbers, records):
                    (folder / f"{number:04d}.json").write_text(json.dumps(record))
                self.logs = load(directory)
                self.expect(self.same, result)

    def test_read_deadlines(self):
        read = dict(type="read", service="store", collection="items", item={"sku": "A"})
        entry = dict(operation="list", collection="items", status=200, response=self.items,
                     time="2026-02-01T00:00:02Z")
        self.logs["services"]["store"] = {"ledger": [entry]}
        early = dict(type="reply", record=1, where={})
        for rules in ([self.distinct], [early, self.same], [self.distinct, self.same],
                      [dict(type="any", rules=[early, self.distinct])]):
            rule = dict(type="all", rules=[read] + rules)
            self.expect(rule, "fail")
            entry["time"] = "2026-02-01T00:00:00Z"
            self.expect(rule, "pass")
            entry["time"] = "2026-02-01T00:00:02Z"

    def test_cross_record_binding_bounds_reads_by_the_later_reply(self):
        read = dict(type="read", service="store", collection="items", item={"sku": "A"})
        entry = dict(operation="list", collection="items", status=200, response=self.items)
        self.logs["services"]["store"] = {"ledger": [entry]}
        reversed_link = dict(self.same, left=self.later, right=self.first)
        for link in (self.same, reversed_link, dict(type="any", rules=[self.same, reversed_link])):
            rule = dict(type="all", rules=[read, link])
            entry["time"] = "2026-02-01T00:00:04Z"
            self.expect(rule, "fail")
            entry["time"] = "2026-02-01T00:00:03Z"
            self.expect(rule, "pass")


if __name__ == "__main__":
    unittest.main()
