#!/usr/bin/env python3
"""Local loopback HTTP service for the Material Symbols calibrator workbench."""
from __future__ import annotations

import argparse
import json
import math
import signal
import sys
import threading
import time
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

try:
    from . import engine as engine_module
    from . import fonts as fonts_module
except ImportError:  # Running as a script from tools/calibrator.
    import engine as engine_module
    import fonts as fonts_module

CalibrationEngine = engine_module.CalibrationEngine
CalibrationError = engine_module.CalibrationError
ReferenceFontRegistry = fonts_module.ReferenceFontRegistry
FontError = fonts_module.FontError

STATIC_DIR = Path(__file__).resolve().with_name("static")
STATIC_FILES = {
    "index.html": "text/html; charset=utf-8",
    "styles.css": "text/css; charset=utf-8",
    "i18n.js": "text/javascript; charset=utf-8",
    "app.js": "text/javascript; charset=utf-8",
    "constants.js": "text/javascript; charset=utf-8",
    "feedback.js": "text/javascript; charset=utf-8",
    "fonts.js": "text/javascript; charset=utf-8",
    "icons.js": "text/javascript; charset=utf-8",
    "localization.js": "text/javascript; charset=utf-8",
    "microscope.js": "text/javascript; charset=utf-8",
    "overlay.js": "text/javascript; charset=utf-8",
    "parameters.js": "text/javascript; charset=utf-8",
    "readout.js": "text/javascript; charset=utf-8",
    "serialization.js": "text/javascript; charset=utf-8",
    "session.js": "text/javascript; charset=utf-8",
    "state.js": "text/javascript; charset=utf-8",
    "utils.js": "text/javascript; charset=utf-8",
}

PARAMETER_KEYS = tuple(engine_module.BASELINE_PARAMS.keys())
AXIS_KEYS = tuple(engine_module.AXIS_INFO.keys())
METRICS_KEYS = set(
    ["variant", "icons", "latin", "chinese", "latinFont", "chineseFont", "fontSize", *PARAMETER_KEYS, *AXIS_KEYS]
)
FONT_KEYS = {"variant", "icons", *PARAMETER_KEYS}
MAX_QUERY_LENGTH = 8192
MAX_CONCURRENT_REQUESTS = 8
REQUEST_SLOT_WAIT = 1.0
REQUEST_TIMEOUT = 15.0
REQUEST_BODY_TIMEOUT = 30.0
BODY_CHUNK_SIZE = 64 * 1024


class HttpError(Exception):
    """Error rendered as a structured JSON response."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _query_single(query: dict[str, list[str]], key: str) -> str | None:
    values = query.get(key)
    if not values:
        return None
    return values[-1]


def _parse_number(
    query: dict[str, list[str]],
    key: str,
    default: float | int,
    minimum: float,
    maximum: float,
) -> float | int:
    raw = _query_single(query, key)
    if raw is None or raw == "":
        return default
    try:
        value = float(raw)
    except ValueError as error:
        raise HttpError(400, "invalid_parameter", f"{key} must be a number") from error
    if not math.isfinite(value):
        raise HttpError(400, "invalid_parameter", f"{key} must be finite")
    if not minimum <= value <= maximum:
        raise HttpError(400, "invalid_parameter", f"{key} must be between {minimum} and {maximum}")
    if key != "scale" and value.is_integer():
        return int(value)
    return value


def _parse_parameters(query: dict[str, list[str]]) -> dict[str, float | int]:
    params: dict[str, float | int] = {}
    for key in PARAMETER_KEYS:
        if key in query:
            low, high = engine_module.PARAM_LIMITS[key]
            default = engine_module.BASELINE_PARAMS[key]
            params[key] = _parse_number(query, key, default, low, high)
    return engine_module.normalize_parameters(params)


def _parse_axes(query: dict[str, list[str]]) -> dict[str, float | int]:
    axes: dict[str, float | int] = {}
    for key in AXIS_KEYS:
        if key in query:
            info = engine_module.AXIS_INFO[key]
            axes[key] = _parse_number(query, key, info["default"], info["min"], info["max"])
    return engine_module.normalize_axes(axes)


def _parse_icons(query: dict[str, list[str]]) -> list[str]:
    raw_values = query.get("icons")
    if not raw_values:
        raise HttpError(400, "missing_icons", "at least one icon name is required")
    joined = ",".join(raw_values)
    icons = [name.strip() for name in joined.split(",") if name.strip()]
    if not icons:
        raise HttpError(400, "missing_icons", "at least one icon name is required")
    return icons


def _parse_character(query: dict[str, list[str]], key: str, default: str) -> str:
    value = _query_single(query, key)
    if value is None or value == "":
        return default
    if len(value) != 1 or ord(value) < 32:
        raise HttpError(400, "invalid_character", f"{key} must be a single printable character")
    return value


def _validate_query_keys(query: dict[str, list[str]], allowed: set[str]) -> None:
    unknown = sorted(set(query) - allowed - {"_"})
    if unknown:
        raise HttpError(400, "unknown_parameter", f"unknown parameter(s): {', '.join(unknown)}")


class CalibratorApp:
    """Application services shared by request handlers."""

    def __init__(
        self,
        engine: CalibrationEngine | None = None,
        fonts: ReferenceFontRegistry | None = None,
        quiet: bool = False,
    ) -> None:
        self.engine = engine or CalibrationEngine()
        self.fonts = fonts or ReferenceFontRegistry()
        self.quiet = quiet
        self.static_dir = STATIC_DIR

    def metadata(self) -> dict[str, Any]:
        payload = self.engine.metadata()
        payload["fonts"] = self.fonts.list_fonts()
        return payload

    def metrics_response(
        self,
        variant: str,
        icons: list[str],
        parameters: dict[str, float | int],
        axes: dict[str, float | int],
        latin: str,
        chinese: str,
        latin_font: str | None,
        chinese_font: str | None,
        font_size: float | int,
    ) -> dict[str, Any]:
        result = self.engine.measure_icons(variant, icons, parameters, axes)
        result["reference"] = {
            "latin": self.fonts.measure_character(latin_font, latin, "latin"),
            "chinese": self.fonts.measure_character(chinese_font, chinese, "cjk"),
        }
        result["fontSize"] = font_size
        return result


class CalibratorHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    max_concurrent_requests = MAX_CONCURRENT_REQUESTS

    def __init__(self, address: tuple[str, int], app: CalibratorApp) -> None:
        self.app = app
        self._request_slots = threading.BoundedSemaphore(self.max_concurrent_requests)
        super().__init__(address, RequestHandler)

    def acquire_request_slot(self, timeout: float | None = None) -> bool:
        return self._request_slots.acquire(
            blocking=True,
            timeout=REQUEST_SLOT_WAIT if timeout is None else timeout,
        )

    def release_request_slot(self) -> None:
        self._request_slots.release()

    def handle_error(self, request: Any, client_address: Any) -> None:
        if sys.exc_info()[0] in (BrokenPipeError, ConnectionResetError):
            return
        super().handle_error(request, client_address)


class RequestHandler(BaseHTTPRequestHandler):
    server: CalibratorHTTPServer
    protocol_version = "HTTP/1.1"
    timeout = REQUEST_TIMEOUT

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        if not self.server.app.quiet:
            super().log_message(format, *args)

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if extra_headers:
                for key, value in extra_headers.items():
                    self.send_header(key, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8")

    def _send_error(self, status: int, code: str, message: str) -> None:
        self._send_json(status, {"error": {"code": code, "message": message}})

    def _parse_query(self) -> dict[str, list[str]]:
        parsed = urllib.parse.urlsplit(self.path)
        if len(parsed.query) > MAX_QUERY_LENGTH:
            raise HttpError(414, "query_too_long", "request query string is too long")
        return urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

    def _served_path(self) -> tuple[str, str]:
        parsed = urllib.parse.urlsplit(self.path)
        raw_path = urllib.parse.unquote(parsed.path)
        if raw_path in ("/", "/index.html"):
            return "index.html", STATIC_FILES["index.html"]
        if raw_path.startswith("/static/"):
            name = raw_path[len("/static/") :]
            if name not in STATIC_FILES:
                raise HttpError(404, "not_found", "resource not found")
            return name, STATIC_FILES[name]
        raise HttpError(404, "not_found", "resource not found")

    def _serve_static(self) -> None:
        name, content_type = self._served_path()
        path = (self.server.app.static_dir / name).resolve()
        if path.parent != self.server.app.static_dir.resolve() or not path.is_file():
            raise HttpError(404, "not_found", "resource not found")
        body = path.read_bytes()
        self._send_bytes(200, body, content_type)

    def _handle_get(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        if path == "/api/meta":
            _validate_query_keys(self._parse_query(), set())
            self._send_json(200, self.server.app.metadata())
            return
        if path == "/api/icons":
            query = self._parse_query()
            _validate_query_keys(query, {"query", "q", "limit"})
            query_text = _query_single(query, "query")
            if query_text is None:
                query_text = _query_single(query, "q") or ""
            limit = _parse_number(query, "limit", 50, 1, 200)
            payload = self.server.app.engine.search_icons(query_text, int(limit))
            self._send_json(200, payload)
            return
        if path == "/api/font":
            query = self._parse_query()
            _validate_query_keys(query, FONT_KEYS)
            variant = _query_single(query, "variant") or "outlined"
            icons = _parse_icons(query)
            params = _parse_parameters(query)
            font_bytes = self.server.app.engine.transform_ttf(variant, icons, params)
            self._send_bytes(200, font_bytes, "font/ttf")
            return
        if path == "/api/fonts/file":
            query = self._parse_query()
            _validate_query_keys(query, {"id"})
            font_id = _query_single(query, "id")
            if not font_id:
                raise HttpError(400, "missing_font", "font id is required")
            data, content_type = self.server.app.fonts.file_bytes(font_id)
            self._send_bytes(200, data, content_type)
            return
        if path == "/api/metrics":
            query = self._parse_query()
            _validate_query_keys(query, METRICS_KEYS)
            variant = _query_single(query, "variant") or "outlined"
            icons = _parse_icons(query)
            params = _parse_parameters(query)
            axes = _parse_axes(query)
            latin = _parse_character(query, "latin", "A")
            chinese = _parse_character(query, "chinese", "国")
            latin_font = _query_single(query, "latinFont") or None
            chinese_font = _query_single(query, "chineseFont") or None
            if latin_font is not None:
                self.server.app.fonts.get_record(latin_font)
            if chinese_font is not None:
                self.server.app.fonts.get_record(chinese_font)
            font_size = _parse_number(query, "fontSize", 64, 1, 512)
            payload = self.server.app.metrics_response(
                variant,
                icons,
                params,
                axes,
                latin,
                chinese,
                latin_font,
                chinese_font,
                font_size,
            )
            self._send_json(200, payload)
            return
        self._serve_static()

    def _read_body(self, length: int) -> bytes:
        deadline = time.monotonic() + REQUEST_BODY_TIMEOUT
        chunks: list[bytes] = []
        remaining = length
        while remaining > 0:
            if time.monotonic() > deadline:
                raise HttpError(408, "request_timeout", "request body timed out")
            chunk = self.rfile.read(min(BODY_CHUNK_SIZE, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        data = b"".join(chunks)
        if len(data) != length:
            raise HttpError(400, "incomplete_body", "uploaded font was truncated")
        return data

    def _handle_post(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        if path != "/api/fonts":
            raise HttpError(404, "not_found", "resource not found")
        query = self._parse_query()
        _validate_query_keys(query, {"name", "index"})
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            raise HttpError(411, "length_required", "Content-Length header is required")
        try:
            length = int(length_header)
        except ValueError as error:
            raise HttpError(400, "invalid_content_length", "Content-Length must be an integer") from error
        if length <= 0:
            raise HttpError(400, "invalid_font", "uploaded font is empty")
        if length > fonts_module.MAX_UPLOAD_BYTES:
            raise HttpError(413, "font_too_large", "uploaded font exceeds the size limit")
        data = self._read_body(length)
        index_value = _parse_number(query, "index", 0, 0, 65535)
        name = _query_single(query, "name") or ""
        if len(name) > 160:
            raise HttpError(400, "invalid_name", "font name is too long")
        descriptor = self.server.app.fonts.register_upload(
            data,
            filename=name,
            face_index=int(index_value),
        )
        self._send_json(201, {"font": descriptor})

    def _dispatch(self, handler: Any) -> None:
        if not self.server.acquire_request_slot():
            self.close_connection = True
            try:
                self._send_error(503, "server_busy", "too many concurrent requests")
            except OSError:
                pass
            return
        try:
            handler()
        except HttpError as error:
            self.close_connection = True
            self._send_error(error.status, error.code, error.message)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except TimeoutError:
            self.close_connection = True
            try:
                self._send_error(408, "request_timeout", "request timed out")
            except OSError:
                pass
        except (CalibrationError, FontError) as error:
            self.close_connection = True
            self._send_error(400, getattr(error, "code", "invalid_request"), str(error))
        except Exception as error:  # pragma: no cover - defensive boundary
            self.close_connection = True
            if not self.server.app.quiet:
                traceback.print_exc()
            self._send_error(500, "internal_error", f"internal error: {error.__class__.__name__}")
        finally:
            self.server.release_request_slot()

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch(self._handle_get)

    def do_HEAD(self) -> None:  # noqa: N802
        self._dispatch(self._handle_get)

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch(self._handle_post)

    def do_PUT(self) -> None:  # noqa: N802
        self._send_error(405, "method_not_allowed", "method not allowed")

    def do_DELETE(self) -> None:  # noqa: N802
        self._send_error(405, "method_not_allowed", "method not allowed")

    def do_PATCH(self) -> None:  # noqa: N802
        self._send_error(405, "method_not_allowed", "method not allowed")


def create_server(
    host: str = "127.0.0.1",
    port: int = 4173,
    app: CalibratorApp | None = None,
    quiet: bool = False,
) -> CalibratorHTTPServer:
    """Create a threaded calibrator server bound to the requested address."""
    if app is None:
        app = CalibratorApp(quiet=quiet)
    return CalibratorHTTPServer((host, port), app)


def _display_url(host: str, port: int) -> str:
    display_host = host
    if host in ("0.0.0.0", "::"):
        display_host = "127.0.0.1"
    if ":" in display_host and not display_host.startswith("["):
        display_host = f"[{display_host}]"
    return f"http://{display_host}:{port}/"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="calibrate",
        description="Serve the Material Symbols calibration workbench on a local port.",
    )
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=4173, help="port to listen on, 0 picks a free port (default: 4173)")
    parser.add_argument("--open", action="store_true", help="open the workbench URL in the default browser")
    parser.add_argument("--quiet", action="store_true", help="suppress request logging")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535:
        parser.error("--port must be between 0 and 65535")
    server = create_server(args.host, args.port, quiet=args.quiet)
    host, port = server.server_address[:2]
    url = _display_url(args.host if args.host not in ("", "0.0.0.0") else str(host), int(port))
    print(f"Material Symbols calibrator: {url}", flush=True)

    if args.open:
        threading.Timer(0.2, lambda: webbrowser.open(url)).start()

    def stop_server(_signum: int, _frame: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, stop_server)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, stop_server)
    try:
        server.serve_forever(poll_interval=0.1)
    finally:
        server.server_close()
        if not args.quiet:
            print("Calibrator stopped.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
