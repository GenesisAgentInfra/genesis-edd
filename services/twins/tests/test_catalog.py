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

    def test_prepared_presentation_is_initial_state_and_not_an_agent_write(self):
        request = {"createSlide":{"objectId":"start","slideLayoutReference":{"predefinedLayout":"TITLE_AND_BODY"}}}
        seed = {"presentations":[{"title":"Example","requests":[request]}]}
        state = self.catalog.baseline("google-slides",seed)
        deck = state["collections"]["presentations"][0]
        self.assertEqual(len(deck["slides"][0]["pageElements"]),2)
        self.assertNotIn("requests",deck)
        self.assertNotIn("slides",seed["presentations"][0])
        seed["presentations"][0]["requests"].append(request)
        with self.assertRaises(Problem):
            self.catalog.baseline("google-slides",seed)

    def test_permissions_are_checked_before_mutation(self):
        cases = [
            ("google-calendar", {"calendars":[{"id":"shared","accessRole":"reader"}]},
             "POST", "/calendar/v3/calendars/shared/events", b'{"start":{"date":"2027-06-01"},"end":{"date":"2027-06-02"}}'),
            ("discord", {"messages":[{"id":"5","channel_id":"1200000000000000003","author":{"id":"other"}}]},
             "PATCH", "/api/v10/channels/1200000000000000003/messages/5", b'{"content":"tamper"}'),
        ]
        for service, seed, verb, path, body in cases:
            with self.subTest(service=service):
                state = self.catalog.baseline(service, seed)
                after, event, (code, _, _) = self.catalog.call(service, state, verb, path, "application/json", body)
                self.assertEqual((code,event["status"]), (403,403))
                self.assertEqual(after,state)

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
