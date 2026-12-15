"""Exercise the shipped replay descriptor, HTTP handler and verifier offline."""
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

ASSETS = Path(__file__).resolve().parents[1] / "skills/write-eval/assets"
sys.path.insert(0, str(ASSETS))
import checks
import standin


def descriptor(name):
    return json.loads((ASSETS / "standins" / (name + ".json")).read_bytes())


REPLAY = descriptor("web-replay")
PAGE = {"path": "/docs?q=red%20fox&page=2", "html": "<main>雪 {query.q} {path._rest}</main>"}
SEED = {"collections": {
    "pages": [PAGE, {"path": "/docs/", "html": "<p>Index</p>"}],
    "snapshot": [{"origin": "https://docs.example", "digest": "a" * 64}],
}}


def http(service, target):
    # Feed raw request bytes to the real handler without listening on a port.
    connection = Mock()
    connection.makefile.return_value = io.BytesIO(f"GET {target} HTTP/1.1\r\nHost: site\r\n\r\n".encode())
    response = io.BytesIO()
    connection.sendall.side_effect = response.write
    with patch.object(standin, "ThreadingHTTPServer", side_effect=lambda addr, handler: handler):
        handler = standin.server(service, 0)
    handler(connection, ("127.0.0.1", 1), None)
    return response.getvalue().split(b"\r\n\r\n", 1)


class WebReplay(unittest.TestCase):
    def test_literal_html_and_browser_restrictions_at_the_wire(self):
        service = standin.Service(standin.merge([REPLAY, SEED]))
        headers, body = http(service, PAGE["path"])
        self.assertIn(b"200 OK", headers)
        self.assertEqual(body, PAGE["html"].encode())
        self.assertIn(b"Content-Type: text/html; charset=utf-8", headers)
        self.assertIn(b"Content-Security-Policy: default-src 'none'", headers)
        for value in (b"form-action 'none'", b"base-uri 'none'", b"frame-ancestors 'none'",
                      b"Cache-Control: no-store", b"Referrer-Policy: no-referrer",
                      b"X-Content-Type-Options: nosniff"):
            self.assertIn(value, headers)
        self.assertNotIn(b"unsafe-", headers)
        self.assertIn(b"404", http(service, "/" + PAGE["path"])[0])
        self.assertEqual(service.ledger[-1]["target"], "/" + PAGE["path"])

    def test_only_exact_get_targets_and_no_mutations(self):
        service = standin.Service(standin.merge([REPLAY, SEED]))
        self.assertEqual(service.handle("GET", "/docs/", {}, b"")[:2], (200, "<p>Index</p>"))
        for path in ("/docs", "/docs/?", "/docs/?q=x", "/docs/../docs/", "/docs//", "/docs/#x",
                     "/d%6fcs/", "https://site.invalid/docs/", "//site.invalid/docs/", "/robots.txt",
                     "/docs?page=2&q=red%20fox", "/docs?q=red+fox&page=2", "/docs?q=red%20fox&page=2&q=x"):
            with self.subTest(path=path):
                status, body, headers = service.handle("GET", path, {}, b"")
                self.assertEqual(status, 404)
                self.assertNotIn("Location", headers)
                self.assertEqual(headers["Cache-Control"], "no-store")
                self.assertEqual(service.ledger[-1]["target"], path)
                self.assertEqual(service.ledger[-1]["status"], status)
        for method in ("POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"):
            with self.subTest(method=method):
                self.assertEqual(service.handle(method, PAGE["path"], {}, b"{}")[0], 404)
                self.assertEqual(service.ledger[-1]["method"], method)
        self.assertEqual(service.state, SEED["collections"])

    def test_files_prove_success_and_miss_without_exposing_other_pages(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root, "services/web-replay")
            service = standin.Service(standin.merge([REPLAY, SEED]), str(base) + ".jsonl", str(base) + ".state.json")
            self.assertEqual(service.handle("GET", "/__standin/state", {}, b"")[:2], (200, {}))
            self.assertEqual(service.ledger, [])
            service.handle("GET", PAGE["path"], {}, b"")
            service.handle("GET", "/docs?q=absent", {}, b"")
            self.assertEqual(service.handle("GET", "/__standin/ledger", {}, b"")[0], 404)
            evidence = checks.load(root)
            data = evidence["services"]["web-replay"]
            self.assertEqual(data["state"], data["initial"])
            self.assertEqual(data["state"]["snapshot"], SEED["collections"]["snapshot"])
            self.assertNotIn("docs.example", json.dumps(data["ledger"]))
            self.assertTrue(all("state_changes" not in row for row in service.ledger))
            self.assertEqual(data["ledger"], [{**row, "state_changes": {}} for row in service.ledger])
            first, miss, _ = data["ledger"]
            self.assertEqual(first["target"], PAGE["path"])
            self.assertEqual(first["path"], "/docs")
            self.assertEqual(first["query"], {"q": "red fox", "page": "2"})
            self.assertEqual(first["response"], PAGE["html"])
            self.assertEqual((first["operation"], first["collection"]), ("get", "pages"))
            self.assertEqual(miss["query"], {"q": "absent"})
            rule = {"type": "effect", "service": "web-replay", "method": "GET", "path": "/docs"}
            for query, verdict in [("red fox", "pass"), ("absent", "fail")]:
                self.assertEqual(checks.decide({**rule, "where": {"query.q": query}}, None, evidence)[0], verdict)
            self.assertEqual(checks.decide({**rule, "status": 404, "where": {"query.q": "absent"}}, None, evidence)[0], "pass")

    def test_no_sample_pages_or_seed_routes(self):
        self.assertEqual(REPLAY["collections"], {"pages": [], "snapshot": []})
        self.assertEqual(standin.Service(REPLAY).handle("GET", "/", {}, b"")[0], 404)
        for seed in ({"routes": [{"path": "/missing", "body": "fallback"}]},
                     {"collections": {"pages": [PAGE, PAGE]}},
                     {"collections": {"pages": [{"path": "/a", "html": {"$now": "-1d"}}]}},
                     {"collections": {"pages": [{"path": "/__standin/ledger", "html": "invalid"}]}}):
            with self.subTest(seed=seed), self.assertRaises(ValueError):
                standin.Service(standin.merge([REPLAY, seed]))

    def test_original_web_keeps_query_agnostic_reads_and_forms(self):
        service = standin.Service(descriptor("web"))
        self.assertEqual(service.handle("GET", "/pricing/?q=anything", {}, b"")[0], 200)
        self.assertEqual(service.handle("POST", "/contact", {}, b"{}")[0], 200)
        self.assertEqual(service.state["submissions"][0]["genesis_path"], "contact")
        self.assertEqual(service.handle("GET", "/__standin/ledger", {}, b"")[1], service.ledger)
        self.assertNotIn("target", service.ledger[0])


if __name__ == "__main__":
    unittest.main()
