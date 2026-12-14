"""Exercise the same offline snapshot builder and validator used by Web Replay."""

import copy
import io
import json
import socket
import ssl
import sys
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/write-eval/scripts"))
from web_capture import MAX_BYTES, MAX_PAGES, capture, encode, read_public, validate


def source(html="<h1>Catalogue</h1>", path="/", origin="https://docs.example"):
    return {"origin": origin, "pages": [{"path": path, "html": html}]}


class WebCapture(unittest.TestCase):
    def test_canonical_public_pages_work_offline(self):
        export = source("""
          <!doctype html><html><head><title>Books &amp; More</title></head><body>
          <main id="catalog" class="grid books" role="main" data-testid="shelf" title="精选">
            <a href="https://docs.example/a.html?q=deep%20sea&amp;page=2">Sea</a>
            <a href="../a.html?q=deep%20sea&amp;page=2#author">Author</a>
            <a href="?q=new+books">New</a>
            <p>Public &lt;list&gt;</p>
          </main></body></html>""", "/books/list")
        export["pages"].extend([
            {"path": "/books/list?q=new+books", "html": "<p>New books</p>"},
            {"path": "/a.html?q=deep%20sea&page=2", "html": "<h1 id='author'>海洋</h1>"},
        ])
        original = copy.deepcopy(export)
        with patch("socket.socket", side_effect=AssertionError("unexpected network access")):
            snapshot = capture(export)
            self.assertIsNone(validate(snapshot))
            export["pages"].reverse()
            self.assertEqual(encode(snapshot), encode(capture(export)))
        self.assertEqual(original["pages"], export["pages"][::-1])
        self.assertEqual(snapshot.keys(), {"origin", "pages", "version"})
        self.assertEqual(snapshot["version"], 1)
        self.assertEqual(snapshot["origin"], original["origin"])
        self.assertEqual([p["path"] for p in snapshot["pages"]],
                         sorted(p["path"] for p in export["pages"]))
        for page in snapshot["pages"]:
            self.assertEqual(page.keys(), {"path", "html"})
            self.assertIn("<strong>Web Replay</strong>", page["html"])
        html = snapshot["pages"][1]["html"]
        for field in ('title="精选"', 'class="grid books"', 'id="catalog"', 'role="main"',
                      'data-testid="shelf"', '<title>Books &amp; More</title>', 'Public &lt;list&gt;',
                      'href="/a.html?q=deep%20sea&amp;page=2"',
                      'href="/a.html?q=deep%20sea&amp;page=2#author"', 'href="/books/list?q=new+books"'):
            self.assertIn(field, html)
        self.assertEqual(encode(snapshot), json.dumps(snapshot, sort_keys=True, ensure_ascii=False,
                                                       separators=(",", ":")).encode())

    def test_only_captured_navigation_and_inert_text_remain(self):
        export = source("""
            <base href="https://outside.example/"><meta http-equiv="refresh" content="0">
            <style>body{display:none}</style><link rel=preload href="//outside.example">
            <div style="color:red" onclick="alert(1)">Safe</div>
            <script>run()</script><svg><a href="/">Vector</a></svg>
            <iframe srcdoc="bad">Fallback</iframe><object data="bad">Object</object>
            <img srcset="bad"><video poster="bad"></video><template>Template</template>
            <div hidden>Hidden</div><span style="display: none">Invisible</span>
            <span aria-hidden="true">Decorative</span><noscript>Alternate</noscript>
            <form action="/"><input value="red"><button>Read</button></form>
            <a href="/missing">Missing</a><a href="//outside.example/">Other</a>
            <a href="https://outside.example/">Outside</a><a href="http://docs.example/">HTTP</a>
            <a href="javascript:go()">Script</a><a href="data:text/html,go">Data</a>
            <a href="file:///file">File</a><a href="https://[">Broken</a>
            <a href="/">External base</a>
            <a href="https://docs.example/" ping="//outside.example" download target="_blank">Home</a>""")
        snapshot = capture(export)
        validate(snapshot)
        html = snapshot["pages"][0]["html"]
        self.assertEqual(html.count("href="), 1)
        self.assertIn('<a href="/">Home</a>', html)
        self.assertIn("<a>External base</a>", html)
        self.assertIn("<a>Missing</a>", html)
        self.assertIn("<div>Safe</div>", html)
        for removed in ("<script", "run()", "style", "onclick", "<svg", "Vector", "iframe", "Fallback",
                        "<object", "Object", "<img", "video", "Template", "Hidden", "Invisible", "Alternate",
                        "Decorative", "<form", "input", "button", "outside.example", "refresh", "ping", "_blank"):
            self.assertNotIn(removed, html)

    def test_ambiguous_references_do_not_create_captured_visits(self):
        export = source("""
            <a href="?">Clear query</a><a href="?#part">Clear then jump</a>
            <a href="/a/b?">Empty query</a><a href="a//b">Double slash</a>
            <a href="https:///outside.example/x">Malformed absolute</a>
            <a href="#/book/123">Client route</a><a href="#">Placeholder</a>
            <a href="/a/b#heading%202">Unsupported fragment</a>
            <a href="https://outside.example/x" href="/a/b">First attribute wins</a>
            <a href="a/b">Relative</a><a href="#part">Section</a>
            <a href="?page=2#part">Next</a><h2 id="part">Title</h2>
        """, "/list?page=1")
        for path in ("/a/b", "/outside.example/x", "/list?page=2"):
            export["pages"].append({"path": path, "html": '<h1 id="part">Result</h1>'})
        snapshot = capture(export)
        validate(snapshot)
        html = next(p["html"] for p in snapshot["pages"] if p["path"] == "/list?page=1")
        self.assertEqual(html.count("href="), 3)
        self.assertIn('<a href="/a/b">Relative</a>', html)
        self.assertIn('<a href="/list?page=1#part">Section</a>', html)
        self.assertIn('<a href="/list?page=2#part">Next</a>', html)

    def test_first_document_base_applies_even_when_hidden_or_late(self):
        for base, expected in [
            ('<base hidden href="https://outside.example/">', '<a>Item</a>'),
            ('<base href="https:///outside.example/">', '<a>Item</a>'),
            ('<base href="https://[">', '<a>Item</a>'),
            ('<base href="/a//">', '<a>Item</a>'),
            ('<base href="/a/"><base href="/">', '<a href="/a/item">Item</a>'),
            ('<template><base href="/a/"></template>', '<a href="/item">Item</a>'),
        ]:
            with self.subTest(base=base):
                export = source('<a href="item">Item</a>' + base +
                                '<a href="https://docs.example/item">Direct</a>')
                for path in ("/item", "/a/item"):
                    export["pages"].append({"path": path, "html": "Result"})
                snapshot = capture(export)
                validate(snapshot)
                self.assertIn(expected, snapshot["pages"][0]["html"])
                self.assertIn('<a href="/item">Direct</a>', snapshot["pages"][0]["html"])

    def test_html_is_reconstructed_from_escaped_fields(self):
        snapshot = capture(source("""<main><main><h1 title='&quot; onclick=&quot;alert(1)'>
            &lt;script&gt; &amp; Book <b>1"""))
        validate(snapshot)
        html = snapshot["pages"][0]["html"]
        self.assertIn('title="&quot; onclick=&quot;alert(1)"', html)
        self.assertIn("&lt;script&gt; &amp; Book", html)
        self.assertIn("</b></h1></main></main>", html)

    def test_invalid_input_fails_closed(self):
        for data in [None, {}, dict(source(), cookies=[]), dict(source(), version=1),
                     dict(source(), pages={}), dict(source(), pages=[]),
                     dict(source(), pages=[{"path": "/", "html": "OK", "extra": 1}]),
                     dict(source(), pages=source()["pages"] * 2),
                     dict(source(), pages=[{"path": f"/{i}", "html": "Book"} for i in range(MAX_PAGES + 1)]),
                     source(path=3), source(html=None), source(""), source("<script>only()</script>"),
                     source("<title>Only title</title>"), source("bad\ud800")]:
            with self.subTest(data=data), self.assertRaises(ValueError):
                capture(data)

    def test_rejects_noncanonical_or_ambiguous_targets(self):
        for origin in [None, "http://docs.example", "https://docs.example/", "https://UPPER.example",
                       "https://u:p@docs.example", "https://docs.example:443", "https://127.0.0.1",
                       "https://localhost", "https://site.local", "https://docs.example?q=1",
                       "https://docs.example#x", "https://docs..example", "https://docs.-example"]:
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                capture(source(origin=origin))
        for path in ["a", "https://docs.example/a", "//other", "/a//b", "/a/../b", "/a/.", "/%2e",
                     "/%2F", "/a\\b", "/a\nb", "/a b", "/a#fragment", "/__standin", "/login", "/?",
                     "/.env", "/nested/.hidden", "/?delete=1", "/" + "a" * 2048,
                     "/?a", "/?=q", "/?a=1&a=2", "/?q=1&Q=2", "/?q=ok&", "/?q=one%2ftwo",
                     "/?apiKey=abc", "/?access_token=a", "/?token=x", "/?cookie=x", "/?sig=x",
                     "/?redirect=evil", "/?callback=other", "/?session_id=a", "/?key=x", "/?pwd=x"]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                capture(source(path=path))

    def test_rejects_recognizable_private_material_without_echoing_it(self):
        for html in ['<input type="password">Book', '<input autocomplete="current-password">Book',
                     '<form action="/login">Enter</form>', 'Sign in', 'Private account', 'Confidential',
                     'Authoriz&#97;tion: Basic abc', 'Bearer example', 'Set-Cookie: sid=x', 'token=abc',
                     '<h1>pass<span>word</span></h1>', '-----BEGIN PRIVATE KEY-----',
                     'alice@example.com', 'https://user:pass@docs.example', '<a href="/?access_token=x">Read</a>']:
            with self.subTest(html=html), self.assertRaises(ValueError) as error:
                capture(source(html + " must-never-appear-in-errors"))
            self.assertNotIn("must-never-appear-in-errors", str(error.exception))

    def test_revalidates_the_full_downloaded_snapshot(self):
        first = source('<a href="/two">Two</a>')
        first["pages"].append({"path": "/two", "html": "<h1>Second</h1>"})
        snapshot = capture(first)
        validate(json.loads(encode(snapshot)))
        for bad in [first, dict(snapshot, version=True), dict(snapshot, version=1.0),
                    dict(snapshot, version=2), dict(snapshot, extra=True),
                    dict(snapshot, pages=snapshot["pages"][::-1]),
                    dict(snapshot, pages=snapshot["pages"][:1])]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate(bad)
        for before, after in [("Web Replay", "Live"), ("<body>", "<body onload='run()'>"),
                              ("Two", "<script>run()</script>"), ("Two", "<style>a{}</style>"),
                              ("Two", "Cookie: x"), ("/two", "https://outside.example/"),
                              ("/two", "javascript:go()"), ("/two", "/unlisted")]:
            bad = copy.deepcopy(snapshot)
            page = bad["pages"][0]
            page["html"] = page["html"].replace(before, after)
            with self.subTest(after=after), self.assertRaises(ValueError):
                validate(bad)

    def test_exact_utf8_json_byte_limit(self):
        overhead = len(encode(capture(source("a")))) - 1
        text = "海" * ((MAX_BYTES - overhead) // 3) + "a" * ((MAX_BYTES - overhead) % 3)
        snapshot = capture(source(text))
        self.assertEqual(len(encode(snapshot)), MAX_BYTES)
        validate(snapshot)
        with self.assertRaises(ValueError):
            capture(source(text + "a"))
        page = snapshot["pages"][0]
        page["html"] = page["html"].replace(text, text + "a")
        with self.assertRaises(ValueError):
            validate(snapshot)


class PublicReader(unittest.TestCase):
    origin = "https://docs.example"

    @staticmethod
    def address(ip):
        return (socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM,
                socket.IPPROTO_TCP, "", (ip, 443))

    def setUp(self):
        # Exercise real HTTP request/response parsing without opening sockets,
        # contacting a resolver or handling a live site's content.
        mocks = ExitStack()
        self.addCleanup(mocks.close)
        self.dns = mocks.enter_context(patch("socket.getaddrinfo", return_value=[self.address("93.184.216.34")]))
        self.sockets = mocks.enter_context(patch("socket.socket"))
        self.socket = self.sockets.return_value.__enter__.return_value
        self.wrap = mocks.enter_context(patch("ssl.SSLContext.wrap_socket", autospec=True))
        self.tls = self.wrap.return_value

    def test_pinned_tls_direct_anonymous_get_and_only_explicit_pages(self):
        self.tls.makefile.side_effect = [
            io.BytesIO(b'HTTP/1.1 200 OK\r\nContent-Type: text/html; charset="UTF-8"\r\n'
                       b'Set-Cookie: id=not-for-reuse\r\n\r\n<a href="/other">Other</a>'),
            io.BytesIO(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 4\r\n\r\nBook"),
        ]
        data = read_public(self.origin, ["/list?q=deep%20sea", "/detail"])
        self.assertEqual(data, {"origin": self.origin, "pages": [
            {"path": "/list?q=deep%20sea", "html": '<a href="/other">Other</a>'},
            {"path": "/detail", "html": "Book"}]})
        validate(capture(data))
        self.dns.assert_called_once_with("docs.example.", 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
        self.assertEqual(self.socket.connect.call_args_list, [call(("93.184.216.34", 443))] * 2)
        self.assertGreater(self.socket.settimeout.call_args.args[0], 0)
        self.assertEqual(self.wrap.call_count, 2)
        for args, kwargs in self.wrap.call_args_list:
            context, sock = args
            self.assertIs(sock, self.socket)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(context.check_hostname)
            self.assertEqual(kwargs, {"server_hostname": "docs.example"})
        requests = [item.args[0].decode() for item in self.tls.sendall.call_args_list]
        self.assertEqual(len(requests), 2)
        for request, page in zip(requests, data["pages"]):
            self.assertTrue(request.startswith(f'GET {page["path"]} HTTP/1.1\r\nHost: docs.example\r\n'))
            self.assertNotRegex(request.lower(), "cookie|authorization|referer|proxy")

    def test_validates_entire_request_before_dns(self):
        for paths in [[], None, "/", ["/", "/"], ["/", "/?session=1"], ["/", "/../"],
                      [f"/{i}" for i in range(MAX_PAGES + 1)]]:
            with self.subTest(paths=paths), self.assertRaises(ValueError):
                read_public(self.origin, paths)
        with self.assertRaises(ValueError):
            read_public("https://127.0.0.1", ["/"])
        self.dns.assert_not_called()
        self.sockets.assert_not_called()

    def test_rejects_mixed_and_nonpublic_dns_answers(self):
        for ip in ["127.0.0.1", "0.0.0.0", "10.0.0.1", "169.254.169.254", "172.16.1.1", "192.168.0.1",
                   "100.64.1.1", "192.0.2.1", "224.0.0.1", "::", "::1", "::ffff:127.0.0.1",
                   "fe80::1", "fc00::2", "ff00::1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1"]:
            self.dns.return_value = [self.address("93.184.216.34"), self.address(ip)]
            with self.subTest(ip=ip), self.assertRaises(ValueError):
                read_public(self.origin, ["/"])
        self.dns.return_value = []
        with self.assertRaises(ValueError):
            read_public(self.origin, ["/"])
        self.sockets.assert_not_called()

    def test_rejects_redirects_private_and_invalid_responses(self):
        for status, headers, body in [
            ("302 Found", "Location: https://elsewhere.example/", "Next"),
            ("401 Unauthorized", "WWW-Authenticate: Basic", "Unauthorized"),
            ("200 OK", "Content-Type: application/json", "{}"),
            ("200 OK", "Content-Encoding: gzip", "Data"),
            ("200 OK", "Cache-Control: no-store", "Page"),
            ("200 OK", "Cache-Control: private, max-age=3600", "Page"),
            ("200 OK", "Vary: Accept, Cookie", "Page"),
            ("200 OK", "Vary: Authorization", "Page"),
            ("200 OK", "Refresh: 0", "Page"),
            ("200 OK", "Content-Length: 5000000", "Page"),
            ("200 OK", "Content-Length: 9", "Page"),
            ("200 OK", "X-Test: data", '<form><input type=password></form>'),
        ]:
            response = f"HTTP/1.1 {status}\r\nContent-Type: text/html\r\n{headers}\r\n\r\n{body}"
            self.tls.makefile.return_value = io.BytesIO(response.encode())
            self.tls.sendall.reset_mock()
            with self.subTest(status=status, headers=headers), self.assertRaises(ValueError):
                read_public(self.origin, ["/"])
            self.tls.sendall.assert_called_once()

    def test_bounded_body_reads_and_failure_without_unpinned_retry(self):
        def page(size):
            return io.BytesIO(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n" + b"a" * size)
        with patch("web_capture._PAGE_BYTES", 8), patch("web_capture._TOTAL_BYTES", 12):
            self.tls.makefile.side_effect = [page(9), page(8), page(5)]
            with self.assertRaises(ValueError):
                read_public(self.origin, ["/"])
            with self.assertRaises(ValueError):
                read_public(self.origin, ["/", "/two"])
        self.dns.reset_mock()
        self.socket.connect.reset_mock()
        self.wrap.side_effect = ssl.SSLCertVerificationError()
        with self.assertRaises(ValueError):
            read_public(self.origin, ["/"])
        self.dns.assert_called_once()
        self.socket.connect.assert_called_once()


if __name__ == "__main__":
    unittest.main()
