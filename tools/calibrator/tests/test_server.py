"""HTTP contract tests for the local calibrator workbench server."""

from __future__ import annotations

import concurrent.futures
import http.client
import json
import os
import queue
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import unittest
import urllib.parse
import urllib.request
from io import BytesIO
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
TESTS_DIR = Path(__file__).resolve().parent
for entry in (ROOT, TESTS_DIR):
    if str(entry) not in sys.path:
        sys.path.insert(0, str(entry))

from fontTools.ttLib import TTFont

from font_fixture import build_dual_ttc_bytes, build_test_font_bytes
from tools.calibrator import server as server_module
from tools.calibrator.server import CalibratorApp, create_server


class CalibratorServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.app = CalibratorApp(quiet=True)
        cls.server = create_server("127.0.0.1", 0, app=cls.app, quiet=True)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        request_headers = {"Connection": "close"}
        if headers:
            request_headers.update(headers)
        try:
            connection.request(method, path, body=body, headers=request_headers)
            response = connection.getresponse()
            data = response.read()
            headers_map = {key.lower(): value for key, value in response.getheaders()}
            return response.status, headers_map, data
        finally:
            connection.close()

    def json_request(self, method: str, path: str, **kwargs):
        status, headers, data = self.request(method, path, **kwargs)
        payload = json.loads(data.decode("utf-8")) if data else None
        return status, headers, payload

    def assert_error(self, status: int, payload: dict, expected_status: int, expected_code: str) -> None:
        self.assertEqual(status, expected_status, payload)
        self.assertIn("error", payload)
        self.assertEqual(payload["error"]["code"], expected_code)
        self.assertTrue(payload["error"]["message"])

    def test_static_assets_contracts_and_traversal(self) -> None:
        status, headers, data = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/html"))
        html = data.decode("utf-8")
        self.assertIn("<html", html)
        self.assertIn('type="range"', html)
        self.assertIn('type="checkbox"', html)
        self.assertIn("<select", html)
        self.assertIn("<button", html)
        self.assertIn("sandbox-samples", html)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        param_defaults = {
            "param-scale": "1.2",
            "param-dx": "-96",
            "param-dy": "-214",
            "param-advance": "960",
            "param-ascent": "842",
            "param-descent": "-118",
            "param-capHeight": "724",
            "param-xHeight": "724",
            "param-winAscent": "968",
            "param-winDescent": "231",
        }
        for field, value in param_defaults.items():
            self.assertRegex(
                html,
                rf'id="{field}"[^>]*\bvalue="{re.escape(value)}"',
                f"{field} default value",
            )

        status, headers, data = self.request("GET", "/static/styles.css")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/css"))
        css = data.decode("utf-8")
        self.assertIn("color-scheme: light dark", css)
        self.assertIn("@supports not (accent-color", css)
        self.assertIn(":user-invalid", css)
        self.assertIsNone(re.search(r"(?<!user-):invalid\b", css))
        self.assertNotIn("user-select", css)
        self.assertNotIn("is-invalid", css)
        self.assertRegex(css, r"(?<![.\w])search\s*\{\s*display:\s*block;")
        self.assertIn("pointer-events: none", css)
        self.assertRegex(css, r"\.baseline-probe\s*\{[^}]*width:\s*0;[^}]*height:\s*0;")
        self.assertRegex(css, r"\.baseline-probe\s*\{[^}]*vertical-align:\s*baseline;")

        status, headers, data = self.request("GET", "/static/app.js")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/javascript"))
        script = data.decode("utf-8")
        status, headers, data = self.request("GET", "/static/i18n.js")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/javascript"))
        i18n_source = data.decode("utf-8")
        self.assertIn("export const dictionaries", i18n_source)
        self.assertIn("export function t(", i18n_source)

        scripts = {"app.js": script, "i18n.js": i18n_source}
        static_dir = ROOT / "tools" / "calibrator" / "static"
        disk_files = {path.name for path in static_dir.iterdir() if path.is_file()}
        self.assertEqual(set(server_module.STATIC_FILES), disk_files)
        for filename in sorted(disk_files):
            if filename in ("index.html", "styles.css", "app.js", "i18n.js"):
                continue
            status, headers, module_data = self.request("GET", f"/static/{filename}")
            self.assertEqual(status, 200, filename)
            self.assertTrue(headers["content-type"].startswith("text/javascript"), filename)
            scripts[filename] = module_data.decode("utf-8")
        all_scripts = "\n".join(scripts.values())
        for symbol in (
            "new FontFace(",
            "ResizeObserver",
            "MutationObserver",
            "document.visibilityState",
            "requestAnimationFrame",
            "baseline-probe",
            "document.fonts",
        ):
            self.assertIn(symbol, all_scripts)
        for source in scripts.values():
            self.assertNotIn("user-select", source)
            self.assertNotIn("slice(0, 32)", source)
            self.assertNotIn("not present in the unpatched script", source)
        self.assertIn("targetCyFromParameters", scripts["parameters.js"])
        self.assertIn("const isCollection =", scripts["fonts.js"])
        self.assertIn('from "./i18n.js"', script)
        self.assertIn("SCALE = ${params.scale}", scripts["serialization.js"])
        self.assertIn("winAscent: 1062", scripts["parameters.js"])
        self.assertIn("winDescent: 91", scripts["parameters.js"])
        self.assertIn("iconSearchSequence", scripts["icons.js"])
        self.assertIn("measureOverlayGeometry", scripts["overlay.js"])
        self.assertIn("globalListenersAttached", scripts["overlay.js"])
        self.assertIn("disposeOverlayObservers", scripts["overlay.js"])
        self.assertIn("trimReferenceFaces", scripts["fonts.js"])
        self.assertIn("rememberUploadBuffer", scripts["fonts.js"])
        self.assertIn("setLanguageHandler", scripts["parameters.js"])
        self.assertIn("pagehide", script)
        node = shutil.which("node")
        if node:
            for filename in sorted(disk_files):
                if not filename.endswith(".js"):
                    continue
                result = subprocess.run(
                    [node, "--check", str(static_dir / filename)],
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                self.assertEqual(result.returncode, 0, result.stderr)

        for bad_path in (
            "/static/nope.js",
            "/static/..%2Fserver.py",
            "/static/%2e%2e%2fserver.py",
            "/api/unknown",
        ):
            status, _, payload = self.json_request("GET", bad_path)
            self.assert_error(status, payload, 404, "not_found")
        status, _, payload = self.json_request("PUT", "/api/meta")
        self.assert_error(status, payload, 405, "method_not_allowed")

    def test_i18n_dictionaries_and_html_bindings_align(self) -> None:
        status, headers, data = self.request("GET", "/static/i18n.js")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/javascript"))

        node = shutil.which("node")
        self.assertIsNotNone(node, "node is required to inspect calibrator dictionaries")
        module_url = (ROOT / "tools" / "calibrator" / "static" / "i18n.js").as_uri()
        probe = (
            "const mod = await import(process.argv[1]);"
            "console.log(JSON.stringify({ dictionaries: mod.dictionaries, sample: mod.t(\"app.title\") }));"
        )
        result = subprocess.run(
            [node, "--input-type=module", "-e", probe, module_url],
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        dictionaries = payload["dictionaries"]
        self.assertEqual(set(dictionaries), {"zh-CN", "en"})
        zh_keys = set(dictionaries["zh-CN"])
        en_keys = set(dictionaries["en"])
        self.assertTrue(zh_keys)
        self.assertEqual(zh_keys, en_keys)
        for language, table in dictionaries.items():
            for key, value in table.items():
                self.assertIsInstance(value, str, f"{language} {key}")
                self.assertTrue(value.strip(), f"empty translation for {language} {key}")
        self.assertTrue(payload["sample"])

        html = self.request("GET", "/")[2].decode("utf-8")
        bound_keys = set(re.findall(r'data-i18n(?:-placeholder|-aria-label)?="([^"]+)"', html))
        self.assertTrue(bound_keys)
        missing = bound_keys - zh_keys
        self.assertFalse(missing, f"missing i18n keys: {sorted(missing)}")

    def test_meta_and_icon_search(self) -> None:
        status, headers, payload = self.json_request("GET", "/api/meta")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("application/json"))
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(payload["variants"], ["outlined", "rounded", "sharp"])
        self.assertEqual(payload["iconCount"], 4326)
        self.assertEqual(len(payload["icons"]), 4326)
        self.assertIn("home", payload["icons"])
        self.assertEqual(set(payload["axes"]), {"FILL", "GRAD", "opsz", "wght"})
        self.assertEqual(payload["defaults"]["latin"], "A")
        self.assertEqual(payload["defaults"]["chinese"], "国")
        self.assertEqual(payload["defaults"]["fontSize"], 64)
        self.assertIn("latin", payload["fonts"])
        self.assertIn("cjk", payload["fonts"])
        self.assertTrue(payload["fonts"]["latin"])
        self.assertTrue(payload["fonts"]["cjk"])

        status, _, payload = self.json_request("GET", "/api/icons?query=home&limit=10")
        self.assertEqual(status, 200)
        self.assertEqual(payload["icons"][0], "home")
        self.assertGreater(payload["total"], 1)
        self.assertLessEqual(len(payload["icons"]), 10)

        status, _, payload = self.json_request("GET", "/api/icons?query=&limit=200")
        self.assertEqual(status, 200)
        self.assertEqual(payload["total"], 4326)
        self.assertEqual(len(payload["icons"]), 200)

        status, _, payload = self.json_request("GET", "/api/icons?limit=201")
        self.assert_error(status, payload, 400, "invalid_parameter")
        status, _, payload = self.json_request("GET", "/api/icons?limit=0")
        self.assert_error(status, payload, 400, "invalid_parameter")
        status, _, payload = self.json_request("GET", "/api/icons?bogus=1")
        self.assert_error(status, payload, 400, "unknown_parameter")

    def test_font_endpoint_returns_valid_ttf_and_rejects_bad_requests(self) -> None:
        query = urllib.parse.urlencode(
            {
                "variant": "outlined",
                "icons": "home,square",
                "scale": 1,
                "dx": -80,
                "dy": -135,
                "advance": 800,
            }
        )
        status, headers, data = self.request("GET", f"/api/font?{query}")
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "font/ttf")
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertTrue(data.startswith(b"\x00\x01\x00\x00"))
        font = TTFont(BytesIO(data), recalcTimestamp=False)
        self.assertEqual(font["head"].unitsPerEm, 960)
        self.assertEqual(
            (font["hhea"].ascent, font["hhea"].descent, font["hhea"].lineGap),
            (842, -118, 0),
        )
        self.assertIn("home", font.getGlyphOrder())
        self.assertIn("home.fill", font.getGlyphOrder())

        status, headers, data = self.request(
            "HEAD", "/api/font?icons=home&variant=rounded"
        )
        self.assertEqual(status, 200)
        self.assertEqual(data, b"")
        self.assertGreater(int(headers["content-length"]), 0)

        cases = [
            ("/api/font?variant=outlined", 400, "missing_icons"),
            ("/api/font?variant=bogus&icons=home", 400, "unknown_variant"),
            ("/api/font?variant=outlined&icons=not_an_icon_name", 400, "unknown_icon"),
            ("/api/font?variant=outlined&icons=home&scale=0", 400, "invalid_parameter"),
            ("/api/font?variant=outlined&icons=home&unknown=1", 400, "unknown_parameter"),
        ]
        status, _, payload = self.json_request("GET", cases[0][0])
        self.assert_error(status, payload, cases[0][1], cases[0][2])
        for path, expected_status, code in cases[1:]:
            status, _, payload = self.json_request("GET", path)
            self.assert_error(status, payload, expected_status, code)

        status, _, data = self.request(
            "GET", "/api/font?variant=outlined&icons=home,home,"
        )
        self.assertEqual(status, 200)
        self.assertTrue(data.startswith(b"\x00\x01\x00\x00"))

        meta_status, _, meta = self.json_request("GET", "/api/meta")
        self.assertEqual(meta_status, 200)
        many_icons = ",".join(meta["icons"][:65])
        status, _, payload = self.json_request(
            "GET", f"/api/font?variant=outlined&icons={many_icons}"
        )
        self.assert_error(status, payload, 400, "too_many_icons")

        long_query = "icons=home&x=" + "a" * 9000
        status, _, payload = self.json_request("GET", f"/api/font?{long_query}")
        self.assert_error(status, payload, 414, "query_too_long")

    def test_metrics_endpoint_contract_and_reference_fonts(self) -> None:
        query = urllib.parse.urlencode(
            {
                "variant": "outlined",
                "icons": "home,square",
                "latin": "A",
                "chinese": "国",
                "fontSize": 64,
            }
        )
        status, headers, payload = self.json_request("GET", f"/api/metrics?{query}")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("application/json"))
        self.assertEqual(payload["variant"], "outlined")
        self.assertEqual(payload["fontSize"], 64)
        self.assertEqual(payload["font"]["unitsPerEm"], 960)
        self.assertEqual(payload["font"]["metrics"]["ascent"], 842)
        self.assertAlmostEqual(
            payload["font"]["normalized"]["halfXHeight"], 362 / 960, places=6
        )
        self.assertEqual(len(payload["icons"]), 2)
        home = payload["icons"][0]
        self.assertEqual(home["name"], "home")
        self.assertFalse(home["fill"])
        self.assertAlmostEqual(home["height"], 0.9)
        self.assertAlmostEqual(home["cy"], 362 / 960, places=6)
        self.assertTrue(home["path"])
        self.assertEqual(payload["axes"], {"FILL": 0, "GRAD": 0, "opsz": 24, "wght": 400})
        latin = payload["reference"]["latin"]
        chinese = payload["reference"]["chinese"]
        self.assertTrue(latin["available"])
        self.assertTrue(chinese["available"])
        self.assertIn("halfXHeight", latin["fontMetrics"])
        self.assertGreater(latin["height"], 0.5)
        self.assertGreater(chinese["height"], 0.5)

        query_fill = urllib.parse.urlencode(
            {"icons": "home", "FILL": 1, "latin": "H", "chinese": "中", "fontSize": 48}
        )
        status, _, payload = self.json_request("GET", f"/api/metrics?{query_fill}")
        self.assertEqual(status, 200)
        self.assertTrue(payload["icons"][0]["fill"])
        self.assertEqual(payload["icons"][0]["glyph"], "home.fill")
        self.assertEqual(payload["fontSize"], 48)
        self.assertEqual(payload["reference"]["latin"]["character"], "H")
        self.assertEqual(payload["reference"]["chinese"]["character"], "中")
        self.assertTrue(payload["reference"]["latin"]["available"])
        self.assertTrue(payload["reference"]["chinese"]["available"])

        for path, expected_status, code in (
            ("/api/metrics", 400, "missing_icons"),
            ("/api/metrics?icons=home&latin=AB", 400, "invalid_character"),
            ("/api/metrics?icons=home&fontSize=0", 400, "invalid_parameter"),
            ("/api/metrics?icons=home&FILL=2", 400, "invalid_parameter"),
            ("/api/metrics?icons=home&latinFont=no-such-font", 400, "unknown_font"),
            ("/api/metrics?icons=home&variant=bogus", 400, "unknown_variant"),
            ("/api/metrics?icons=home&wght=abc", 400, "invalid_parameter"),
        ):
            status, _, payload = self.json_request("GET", path)
            self.assert_error(status, payload, expected_status, code)

    def test_upload_font_file_endpoint_and_limits(self) -> None:
        font_bytes = build_test_font_bytes(family="Upload Fixture")
        status, _, payload = self.request(
            "POST",
            "/api/fonts?name=fixture.ttf&index=0",
            body=font_bytes,
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(status, 201)
        body = json.loads(payload.decode("utf-8"))
        descriptor = body["font"]
        self.assertTrue(descriptor["id"].startswith("upload-"))
        self.assertEqual(descriptor["family"], "Upload Fixture")
        self.assertTrue(descriptor["hasLatin"])
        self.assertFalse(descriptor["hasCjk"])

        status, headers, data = self.request(
            "GET", f"/api/fonts/file?id={urllib.parse.quote(descriptor['id'])}"
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "font/ttf")
        self.assertEqual(data, font_bytes)

        metrics_query = urllib.parse.urlencode(
            {"icons": "home", "latinFont": descriptor["id"], "latin": "A"}
        )
        status, _, metrics = self.json_request("GET", f"/api/metrics?{metrics_query}")
        self.assertEqual(status, 200)
        self.assertTrue(metrics["reference"]["latin"]["available"])
        self.assertEqual(metrics["reference"]["latin"]["font"]["id"], descriptor["id"])
        self.assertAlmostEqual(metrics["reference"]["latin"]["height"], 0.717)

        status, _, payload = self.json_request(
            "POST",
            "/api/fonts?name=bad.ttf",
            body=b"not a font",
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assert_error(status, payload, 400, "invalid_font")
        status, _, payload = self.json_request(
            "POST", "/api/fonts", body=b"", headers={"Content-Type": "application/octet-stream"}
        )
        self.assert_error(status, payload, 400, "invalid_font")
        status, _, payload = self.json_request(
            "POST",
            "/api/fonts?index=70000",
            body=font_bytes,
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assert_error(status, payload, 400, "invalid_parameter")
        status, _, payload = self.json_request(
            "GET", "/api/fonts/file?id=upload-doesnotexist"
        )
        self.assert_error(status, payload, 400, "unknown_font")

        with mock.patch("tools.calibrator.server.fonts_module.MAX_UPLOAD_BYTES", 100):
            status, _, payload = self.json_request(
                "POST",
                "/api/fonts?name=big.ttf",
                body=font_bytes,
                headers={"Content-Type": "application/octet-stream"},
            )
            self.assert_error(status, payload, 413, "font_too_large")

        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as sock:
            sock.sendall(b"POST /api/fonts HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            chunks = []
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                chunks.append(chunk)
            raw = b"".join(chunks).decode("utf-8", "replace")
        self.assertIn("411", raw.splitlines()[0])
        self.assertIn("length_required", raw)

    def test_upload_ttc_serves_selected_single_face_sfnt(self) -> None:
        collection_bytes = build_dual_ttc_bytes()
        status, _, data = self.request(
            "POST",
            "/api/fonts?name=dual.ttc&index=1",
            body=collection_bytes,
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(status, 201)
        descriptor = json.loads(data.decode("utf-8"))["font"]
        self.assertEqual(descriptor["family"], "Dual Face One")

        status, headers, font_bytes = self.request(
            "GET", f"/api/fonts/file?id={urllib.parse.quote(descriptor['id'])}"
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "font/ttf")
        self.assertNotEqual(font_bytes[:4], b"ttcf")
        self.assertTrue(font_bytes.startswith(b"\x00\x01\x00\x00"))
        exported = TTFont(BytesIO(font_bytes), recalcTimestamp=False)
        self.assertEqual(exported["hmtx"]["A"], (1800, 20))
        self.assertEqual(exported["name"].getDebugName(1), "Dual Face One")

        metrics_query = urllib.parse.urlencode(
            {
                "icons": "home",
                "latinFont": descriptor["id"],
                "latin": "A",
                "fontSize": 100,
            }
        )
        status, _, metrics = self.json_request("GET", f"/api/metrics?{metrics_query}")
        self.assertEqual(status, 200)
        latin = metrics["reference"]["latin"]
        self.assertTrue(latin["available"])
        self.assertAlmostEqual(latin["advance"], 1.8)
        self.assertAlmostEqual(latin["height"], 0.717)
        self.assertEqual(latin["font"]["family"], "Dual Face One")

    def test_request_timeouts_body_guard_and_concurrency_limit(self) -> None:
        self.assertEqual(server_module.RequestHandler.timeout, server_module.REQUEST_TIMEOUT)
        self.assertEqual(
            server_module.CalibratorHTTPServer.max_concurrent_requests,
            server_module.MAX_CONCURRENT_REQUESTS,
        )
        fake = type("FakeHandler", (), {"rfile": BytesIO(b"abc")})()
        with self.assertRaises(server_module.HttpError) as ctx:
            server_module.RequestHandler._read_body(fake, 5)
        self.assertEqual((ctx.exception.status, ctx.exception.code), (400, "incomplete_body"))

        class SlowReader(BytesIO):
            def read(self, size: int = -1) -> bytes:
                return super().read(1)

        slow = type("SlowHandler", (), {"rfile": SlowReader(b"abc")})()
        with mock.patch.object(server_module.time, "monotonic", side_effect=[0.0, 999.0]):
            with self.assertRaises(server_module.HttpError) as ctx:
                server_module.RequestHandler._read_body(slow, 5)
        self.assertEqual((ctx.exception.status, ctx.exception.code), (408, "request_timeout"))

        dedicated = create_server("127.0.0.1", 0, app=self.app, quiet=True)
        thread = threading.Thread(target=dedicated.serve_forever, daemon=True)
        thread.start()
        acquired = 0
        try:
            while dedicated._request_slots.acquire(blocking=False):
                acquired += 1
            self.assertEqual(acquired, server_module.MAX_CONCURRENT_REQUESTS)
            with mock.patch.object(server_module, "REQUEST_SLOT_WAIT", 0.05):
                with socket.create_connection(("127.0.0.1", dedicated.server_address[1]), timeout=5) as sock:
                    sock.sendall(b"GET /api/meta HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
                    raw = b""
                    while True:
                        chunk = sock.recv(4096)
                        if not chunk:
                            break
                        raw += chunk
            self.assertTrue(raw.startswith(b"HTTP/1.1 503 Service Unavailable"), raw[:80])
        finally:
            for _ in range(acquired):
                dedicated._request_slots.release()
            dedicated.shutdown()
            dedicated.server_close()
            thread.join(timeout=5)

    def test_idle_keep_alive_connections_do_not_hold_request_slots(self) -> None:
        dedicated = create_server("127.0.0.1", 0, app=self.app, quiet=True)
        thread = threading.Thread(target=dedicated.serve_forever, daemon=True)
        thread.start()
        port = dedicated.server_address[1]
        idle_connections: list[http.client.HTTPConnection] = []
        try:
            for _ in range(6):
                connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                connection.request("GET", "/api/meta", headers={"Connection": "keep-alive"})
                response = connection.getresponse()
                response.read()
                self.assertEqual(response.status, 200)
                idle_connections.append(connection)

            def fetch(index: int) -> int:
                connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                try:
                    connection.request("GET", "/api/icons", headers={"Connection": "close"})
                    response = connection.getresponse()
                    response.read()
                    return response.status
                finally:
                    connection.close()

            with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
                statuses = list(executor.map(fetch, range(5)))
            self.assertEqual(statuses, [200] * 5)
        finally:
            for connection in idle_connections:
                connection.close()
            dedicated.shutdown()
            dedicated.server_close()
            thread.join(timeout=5)

    def test_cli_boots_and_sigint_exits_cleanly(self) -> None:
        if os.name == "nt":
            self.skipTest("SIGINT subprocess semantics differ on Windows")
        process = subprocess.Popen(
            [
                sys.executable,
                "-u",
                str(ROOT / "tools" / "calibrator" / "server.py"),
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--quiet",
            ],
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        lines: queue.Queue[str] = queue.Queue()

        def read_stdout() -> None:
            assert process.stdout is not None
            lines.put(process.stdout.readline())

        reader = threading.Thread(target=read_stdout, daemon=True)
        reader.start()
        try:
            line = lines.get(timeout=15)
            match = re.search(r"http://127\.0\.0\.1:(\d+)/", line)
            self.assertIsNotNone(match, f"unexpected server banner: {line!r}")
            port = int(match.group(1))
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/meta", timeout=15) as response:
                self.assertEqual(response.status, 200)
                meta = json.loads(response.read().decode("utf-8"))
                self.assertEqual(meta["iconCount"], 4326)
            process.send_signal(signal.SIGINT)
            returncode = process.wait(timeout=15)
            self.assertEqual(returncode, 0)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
            if process.stdout:
                process.stdout.close()
            if process.stderr:
                stderr = process.stderr.read()
                process.stderr.close()
            else:
                stderr = ""
        self.assertEqual(stderr.strip(), "")


if __name__ == "__main__":
    unittest.main()
