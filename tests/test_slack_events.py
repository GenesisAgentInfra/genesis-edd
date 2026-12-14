"""Offline protocol tests for Slack message interactions."""
import copy
import hashlib
import hmac
import json
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs

from slack_events import block_actions, select_message


BUTTON = {
    "type": "button", "text": {"type": "plain_text", "text": "Renew"},
    "action_id": "renew", "value": "opaque+&/%=秘密",
}
SECRET = "genesis-test-demo"
CHANNEL = "C0001"
STAMP = "1750000000.000123"


def posted(title="Library • Dune", channel=CHANNEL, ts=STAMP):
    blocks = [
        {"type": "section", "text": {"type": "mrkdwn", "text": title}},
        {"type": "actions", "block_id": "books", "elements": [BUTTON.copy()]},
    ]
    return {
        "method": "POST", "status": 200, "path": "/chat.postMessage",
        "body": {"channel": channel, "blocks": blocks, "text": "fallback only"},
        "response": {"ok": True, "ts": ts, "channel": channel, "message": {"ts": ts}},
    }


def click(receipt, **kwargs):
    args = dict(actor="U0001", action_id="renew", secret=SECRET)
    return block_actions(receipt, **{**args, **kwargs})


def payload(event):
    return json.loads(parse_qs(event["raw_body"], strict_parsing=True)["payload"][0])


class MessageTests(unittest.TestCase):
    def test_select_by_card_and_match_channel_across_services(self):
        target = {"service": "slack", "entry": posted()}
        rows = [posted("Library • Foundation"), {"service": "other", "entry": posted()},
                target, posted(channel="C0002")]
        self.assertIs(select_message(rows, channel=CHANNEL, contains=["Library", "Dune"]), target)
        for selector in ["fallback only", BUTTON["value"], "renew", "", [], ["Dune", "unknown"]]:
            with self.subTest(selector=selector), self.assertRaises(ValueError):
                select_message(rows, channel=CHANNEL, contains=selector)

    def test_ambiguous_missing_and_stale_messages(self):
        for rows in ([], [posted(), posted(ts="1750000000.000456")], [posted(), posted()]):
            with self.assertRaises(ValueError):
                select_message(rows, channel=CHANNEL, contains="Dune")
        for path in ("/api/chat.update", "/chat.delete"):
            mutation = {**posted(), "path": path}
            with self.assertRaises(ValueError):
                select_message([posted(), mutation], channel=CHANNEL, contains="Dune")
            mutation["response"]["ok"] = False
            self.assertEqual(select_message([posted(), mutation], channel=CHANNEL, contains="Dune"), posted())

    def test_must_have_success_and_consistent_response_identity(self):
        original = posted()
        for row in (
            {"service": "other", "entry": original},
            {**original, "method": "GET"}, {**original, "status": 400},
            {**original, "path": "/chat.scheduleMessage"},
            {**original, "response": {**original["response"], "ok": False}},
            {**original, "response": {**original["response"], "ts": "1.2"}},
            {**original, "response": {**original["response"], "channel": ""}},
            {**original, "response": {"ok": True}},
        ):
            with self.assertRaises(ValueError):
                click(row)

    @patch("slack_events.time.time", return_value=1750001000.25)
    def test_real_wire_format_and_signature(self, clock):
        receipt = {"service": "slack", "entry": posted()}
        clean = copy.deepcopy(receipt)
        event = click(receipt, team="T0001")
        self.assertEqual(receipt, clean)
        clock.assert_called_once_with()
        headers = event["headers"]
        self.assertEqual(headers["Content-Type"], "application/x-www-form-urlencoded")
        self.assertEqual(headers["X-Slack-Request-Timestamp"], "1750001000")
        base = b"v0:1750001000:" + event["raw_body"].encode("ascii")
        expected = "v0=" + hmac.new(SECRET.encode(), base, hashlib.sha256).hexdigest()
        self.assertEqual(headers["X-Slack-Signature"], expected)
        self.assertNotIn(SECRET, json.dumps(event))
        data = payload(event)
        self.assertEqual(data["type"], "block_actions")
        self.assertEqual(data["channel"]["id"], CHANNEL)
        self.assertEqual(data["user"], {"id": "U0001", "team_id": "T0001"})
        self.assertEqual(data["team"]["id"], "T0001")
        self.assertEqual(data["message"]["ts"], STAMP)
        self.assertEqual(data["container"]["message_ts"], STAMP)
        self.assertEqual(data["container"]["channel_id"], CHANNEL)
        self.assertEqual(data["message"]["blocks"], posted()["body"]["blocks"])
        self.assertEqual(data["actions"], [{**BUTTON, "block_id": "books", "action_ts": "1750001000.250000"}])

    def test_provider_echo_wins_and_form_blocks_decode(self):
        row = posted()
        row["path"] = "/api/chat.postMessage"
        row["body"]["blocks"] = json.dumps(row["body"]["blocks"])
        self.assertEqual(payload(click(row))["actions"][0]["value"], BUTTON["value"])
        row["response"]["message"]["blocks"] = [
            {"type": "section", "accessory": {**BUTTON, "value": "new"}},
        ]
        action = payload(click(row))["actions"][0]
        self.assertNotIn("block_id", action)
        self.assertEqual(action["value"], "new")
        row["response"]["message"]["blocks"] = []
        with self.assertRaises(ValueError):
            click(row)

    def test_button_must_be_unique(self):
        row = posted()
        row["body"]["blocks"].append({"type": "actions", "block_id": "films",
                                      "elements": [{**BUTTON, "value": "film"}]})
        with self.assertRaises(ValueError):
            click(row)
        self.assertEqual(payload(click(row, block_id="films"))["actions"][0]["value"], "film")
        with self.assertRaises(ValueError):
            click(row, action_id="unissued")

    def test_invalid_selector_secret_clock_and_blocks(self):
        for args in ({"secret": ""}, {"secret": "prod"}, {"secret": "genesis-test-"},
                     {"secret": None}, {"actor": ""}, {"action_id": []}, {"now": float("nan")},
                     {"now": -1}, {"now": True}, {"team": ""}):
            with self.assertRaises(ValueError):
                click(posted(), **args)
        for blocks in (None, "[", [None], [{"type": "actions", "elements": None}]):
            row = posted()
            row["body"]["blocks"] = blocks
            with self.assertRaises(ValueError):
                click(row)


if __name__ == "__main__":
    unittest.main()
