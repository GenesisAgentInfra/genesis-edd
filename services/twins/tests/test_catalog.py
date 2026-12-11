import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from twins.catalog import Catalog
from twins.errors import Problem


class CatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog()

    def test_runtime_uses_existing_rules_and_does_not_mutate_seed(self):
        base = self.catalog.baseline("slack", {"messages": []})
        new, event, (status, _, _) = self.catalog.call("slack", base, "POST", "/chat.postMessage",
                                           "application/json", b'{"channel":"C1","text":"first"}')
        self.assertEqual(status, 200)
        self.assertEqual(base["collections"]["messages"], [])
        self.assertNotIn("headers", event)
        self.assertEqual(new["collections"]["messages"][0]["text"], "first")

    def test_admin_routes_cannot_return_engine_evidence(self):
        with self.assertRaises(Problem):
            self.catalog.call("slack", self.catalog.baseline("slack", {}), "GET", "/__standin/ledger", "", b"")

    def test_seed_is_data_only(self):
        for seed in [{"messages":"bad"}, {"routes":[]}, {"headers":{}}, []]:
            with self.subTest(seed=seed), self.assertRaises(Problem):
                self.catalog.baseline("slack", seed)

    def test_unknown_operation_is_a_failed_receipt(self):
        _, event, (status, _, _) = self.catalog.call("notion", self.catalog.baseline("notion", {}),
                                                   "GET", "/unsupported", "", b"")
        self.assertEqual((status, event["status"]), (404, 404))


if __name__ == "__main__":
    unittest.main()
