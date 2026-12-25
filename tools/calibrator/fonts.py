"""Reference font discovery, upload registry, and glyph measurement."""
from __future__ import annotations

import os
import secrets
import shutil
import subprocess
import sys
import threading
from collections import OrderedDict
from io import BytesIO
from pathlib import Path
from typing import Any

from fontTools.ttLib import TTCollection, TTFont

try:
    from .engine import measure_glyph_vector
except ImportError:  # Running as a script from tools/calibrator.
    from engine import measure_glyph_vector

FONT_EXTENSIONS = {".ttf", ".otf", ".ttc", ".woff2"}
MAX_UPLOAD_BYTES = 32 * 1024 * 1024
MAX_UPLOADED_FONTS = 8
MAX_UPLOADED_BYTES = 64 * 1024 * 1024
FONT_CACHE_MAX_ENTRIES = 32
EXPORT_CACHE_MAX_ENTRIES = 64
EXPORT_CACHE_MAX_BYTES = 64 * 1024 * 1024

LATIN_FAMILY_PREFERENCES = (
    "noto sans",
    "inter",
    "dejavu sans",
    "liberation sans",
    "arial",
    "helvetica",
    "segoe ui",
    "roboto",
    "ubuntu",
    "cantarell",
    "noto serif",
    "georgia",
    "times new roman",
)

CJK_FAMILY_PREFERENCES = (
    "noto sans cjk sc",
    "noto serif cjk sc",
    "source han sans sc",
    "source han serif sc",
    "pingfang sc",
    "microsoft yahei",
    "simhei",
    "simsun",
    "wenquanyi",
    "droid sans fallback",
    "maple mono nf cn",
)

LATIN_BLOCKLIST = (
    "symbol",
    "icon",
    "emoji",
    "dingbat",
    "awesome",
    "brands",
    "music",
    "math",
)


class FontError(ValueError):
    """Base error for reference-font operations."""

    code = "font_error"


class InvalidFontError(FontError):
    code = "invalid_font"


class UnknownFontError(FontError):
    code = "unknown_font"


class FontTooLargeError(FontError):
    code = "font_too_large"


class InvalidFontIndexError(FontError):
    code = "invalid_font_index"


def _normalize_style(style: str) -> str:
    first = style.split(",")[0].strip()
    return first or "Regular"


def _is_regular_style(style: str) -> bool:
    normalized = _normalize_style(style).lower()
    if normalized in ("regular", "book", "normal", "roman", ""):
        return True
    if "italic" in normalized or "oblique" in normalized:
        return False
    if any(token in normalized for token in ("bold", "black", "thin", "light", "medium", "semi")):
        return False
    return "regular" in normalized


def _family_rank(family: str, preferences: tuple[str, ...]) -> int:
    lower = family.strip().lower()
    for index, preferred in enumerate(preferences):
        if lower == preferred:
            return index * 2
        if preferred in lower:
            return index * 2 + 1
    return 100


def _languages_from_fc(lang_field: str) -> set[str]:
    return {token for token in lang_field.split("|") if token}


def _has_english(languages: set[str]) -> bool:
    return "en" in languages


def _has_chinese(languages: set[str]) -> bool:
    return any(token == "zh" or token.startswith("zh-") or token in ("cmn", "yue") for token in languages)


def _parse_fc_list() -> list[dict[str, Any]]:
    executable = shutil.which("fc-list")
    if not executable:
        return []
    try:
        completed = subprocess.run(
            [
                executable,
                "--format",
                "%{file}\t%{index}\t%{family}\t%{style}\t%{lang}\n",
            ],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    if completed.returncode != 0:
        return []

    entries: dict[tuple[str, int], dict[str, Any]] = {}
    for line in completed.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 5:
            continue
        raw_path, raw_index, raw_family, raw_style, raw_lang = parts[:5]
        path = Path(raw_path.strip())
        if not path.is_file():
            continue
        try:
            face_index = int(raw_index) & 0xFFFF
        except ValueError:
            continue
        family = raw_family.split(",")[0].strip() or path.stem
        if raw_style.strip():
            style = _normalize_style(raw_style)
        elif "italic" in path.stem.lower() or "oblique" in path.stem.lower():
            style = "Italic"
        else:
            style = "Regular"
        languages = _languages_from_fc(raw_lang)
        key = (str(path.resolve()), face_index)
        entry = entries.get(key)
        if entry is None:
            entries[key] = {
                "path": path,
                "index": face_index,
                "family": family,
                "style": style,
                "languages": languages,
                "preferred_style": _is_regular_style(style),
            }
            continue
        entry["languages"] |= languages
        if _is_regular_style(style) and not entry["preferred_style"]:
            entry["family"] = family
            entry["style"] = style
            entry["preferred_style"] = True
    return list(entries.values())


def _system_font_directories() -> list[Path]:
    if sys.platform.startswith("win"):
        local = os.environ.get("LOCALAPPDATA")
        dirs = [Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"]
        if local:
            dirs.append(Path(local) / "Microsoft" / "Windows" / "Fonts")
        return dirs
    if sys.platform == "darwin":
        return [
            Path("/System/Library/Fonts"),
            Path("/Library/Fonts"),
            Path.home() / "Library" / "Fonts",
        ]
    return [
        Path("/usr/share/fonts"),
        Path("/usr/local/share/fonts"),
        Path.home() / ".local" / "share" / "fonts",
        Path.home() / ".fonts",
    ]


def _probe_font(
    path: Path,
    face_index: int,
    family: str | None = None,
    style: str | None = None,
) -> dict[str, Any] | None:
    try:
        font = TTFont(path, fontNumber=face_index, lazy=True, recalcTimestamp=False)
    except Exception:
        return None
    try:
        cmap = font.getBestCmap() or {}
        has_latin = 0x41 in cmap
        has_cjk = 0x56FD in cmap or 0x4E2D in cmap
        if not has_latin and not has_cjk:
            return None
        units_per_em = int(font["head"].unitsPerEm)
        resolved_family = family
        resolved_style = style
        if not resolved_family and "name" in font:
            name = font["name"]
            resolved_family = name.getDebugName(16) or name.getDebugName(1) or path.stem
        if not resolved_style and "name" in font:
            name = font["name"]
            resolved_style = name.getDebugName(17) or name.getDebugName(2) or "Regular"
        return {
            "family": resolved_family or path.stem,
            "style": _normalize_style(resolved_style or "Regular"),
            "hasLatin": has_latin,
            "hasCjk": has_cjk,
            "unitsPerEm": units_per_em,
        }
    except Exception:
        return None
    finally:
        font.close()


def _scan_font_directories() -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()
    for directory in _system_font_directories():
        if not directory.is_dir():
            continue
        try:
            paths = sorted(directory.rglob("*"))
        except OSError:
            continue
        for path in paths:
            if path.suffix.lower() not in FONT_EXTENSIONS or not path.is_file():
                continue
            face_indices = [0]
            if path.suffix.lower() == ".ttc":
                try:
                    collection = TTCollection(path, lazy=True)
                    face_indices = list(range(len(collection.fonts)))
                    collection.close()
                except Exception:
                    face_indices = [0]
            for index in face_indices:
                key = (str(path.resolve()), index)
                if key in seen:
                    continue
                seen.add(key)
                probed = _probe_font(path, index)
                if not probed:
                    continue
                languages = set()
                if probed["hasLatin"]:
                    languages.add("en")
                if probed["hasCjk"]:
                    languages.add("zh-cn")
                entries.append(
                    {
                        "path": path,
                        "index": index,
                        "family": probed["family"],
                        "style": probed["style"],
                        "languages": languages,
                        "preferred_style": _is_regular_style(probed["style"]),
                    }
                )
    return entries


class ReferenceFontRegistry:
    """Discover system fonts and manage uploaded reference fonts."""

    def __init__(self, discover: bool = True) -> None:
        self._lock = threading.RLock()
        self._records: dict[str, dict[str, Any]] = {}
        self._font_cache: OrderedDict[str, TTFont] = OrderedDict()
        self._export_cache: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
        self._export_cache_bytes = 0
        self._upload_ids: list[str] = []
        self._latin_ids: list[str] = []
        self._cjk_ids: list[str] = []
        if discover:
            self._discover_system_fonts()

    def _add_record(self, record: dict[str, Any]) -> None:
        self._records[record["id"]] = record

    def _discover_system_fonts(self) -> None:
        raw_entries = _parse_fc_list()
        use_fc = bool(raw_entries)
        if not raw_entries:
            raw_entries = _scan_font_directories()

        latin_candidates: list[dict[str, Any]] = []
        cjk_candidates: list[dict[str, Any]] = []
        seen_candidates: set[tuple[str, int]] = set()
        for entry in raw_entries:
            path = entry["path"]
            stem = path.stem.lower()
            if use_fc and ("italic" in stem or "oblique" in stem):
                continue
            if use_fc and not entry.get("preferred_style", True):
                continue
            family = entry["family"]
            lower = family.lower()
            languages = entry.get("languages", set())
            key = (str(path.resolve()), int(entry["index"]))
            if key in seen_candidates:
                continue
            if _has_english(languages) and not any(word in lower for word in LATIN_BLOCKLIST):
                seen_candidates.add(key)
                latin_candidates.append(entry)
            if _has_chinese(languages):
                seen_candidates.add(key)
                cjk_candidates.append(entry)

        def _variant_rank(item: dict[str, Any]) -> int:
            stem = item["path"].stem.lower()
            return 1 if "-vf" in stem or "variable" in stem else 0

        def _dedupe_entries(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
            seen_families: set[tuple[str, str]] = set()
            unique: list[dict[str, Any]] = []
            for entry in entries:
                key = (entry["family"].lower(), entry["style"].lower())
                if key in seen_families:
                    continue
                seen_families.add(key)
                unique.append(entry)
            return unique

        latin_candidates.sort(
            key=lambda item: (
                _family_rank(item["family"], LATIN_FAMILY_PREFERENCES),
                item["family"],
                item["style"],
                _variant_rank(item),
                str(item["path"]),
            )
        )
        cjk_candidates.sort(
            key=lambda item: (
                _family_rank(item["family"], CJK_FAMILY_PREFERENCES),
                item["family"],
                item["style"],
                _variant_rank(item),
                str(item["path"]),
            )
        )
        latin_candidates = _dedupe_entries(latin_candidates)[:30]
        cjk_candidates = _dedupe_entries(cjk_candidates)[:20]

        system_records: list[dict[str, Any]] = []
        seen_faces: set[tuple[str, int]] = set()
        for candidate in latin_candidates + cjk_candidates:
            key = (str(candidate["path"].resolve()), int(candidate["index"]))
            if key in seen_faces:
                continue
            seen_faces.add(key)
            languages = candidate.get("languages", set())
            if use_fc:
                probed = {
                    "family": candidate["family"],
                    "style": candidate["style"],
                    "hasLatin": _has_english(languages),
                    "hasCjk": _has_chinese(languages),
                    "unitsPerEm": None,
                }
            else:
                probed = _probe_font(
                    candidate["path"],
                    int(candidate["index"]),
                    candidate.get("family"),
                    candidate.get("style"),
                )
            if not probed:
                continue
            if not probed["hasLatin"] and not probed["hasCjk"]:
                continue
            record = {
                "id": "",
                "family": probed["family"],
                "style": probed["style"],
                "source": "system",
                "hasLatin": probed["hasLatin"],
                "hasCjk": probed["hasCjk"],
                "unitsPerEm": probed["unitsPerEm"],
                "path": candidate["path"],
                "index": int(candidate["index"]),
                "bytes": None,
            }
            system_records.append(record)

        latin_records = [r for r in system_records if r["hasLatin"]]
        cjk_records = [r for r in system_records if r["hasCjk"]]
        latin_records.sort(
            key=lambda r: (
                _family_rank(r["family"], LATIN_FAMILY_PREFERENCES),
                r["family"],
                r["style"],
                str(r["path"]),
            )
        )
        cjk_records.sort(
            key=lambda r: (
                _family_rank(r["family"], CJK_FAMILY_PREFERENCES),
                r["family"],
                r["style"],
                str(r["path"]),
            )
        )

        counter = 1
        for record in system_records:
            record_id = f"sys-{counter:04d}"
            counter += 1
            record["id"] = record_id
            public = {
                "id": record_id,
                "family": record["family"],
                "style": record["style"],
                "source": "system",
                "hasLatin": record["hasLatin"],
                "hasCjk": record["hasCjk"],
            }
            if record["unitsPerEm"] is not None:
                public["unitsPerEm"] = record["unitsPerEm"]
            self._add_record({**record, "public": public})

        def ranked(records: list[dict[str, Any]], preferences: tuple[str, ...]) -> list[str]:
            ordered = sorted(
                records,
                key=lambda item: (
                    _family_rank(item["family"], preferences),
                    item["family"],
                    item["style"],
                    str(item["path"]),
                    item["id"],
                ),
            )
            return [item["id"] for item in ordered]

        self._latin_ids = ranked(latin_records, LATIN_FAMILY_PREFERENCES)[:60]
        self._cjk_ids = ranked(cjk_records, CJK_FAMILY_PREFERENCES)[:30]

    def _public_descriptor(self, record: dict[str, Any]) -> dict[str, Any]:
        return dict(record["public"])

    def list_fonts(self) -> dict[str, list[dict[str, Any]]]:
        with self._lock:
            latin = [self._public_descriptor(self._records[rid]) for rid in self._latin_ids if rid in self._records]
            cjk = [self._public_descriptor(self._records[rid]) for rid in self._cjk_ids if rid in self._records]
            for record in self._records.values():
                if record["source"] == "upload":
                    public = self._public_descriptor(record)
                    if record["hasLatin"]:
                        latin.append(public)
                    if record["hasCjk"]:
                        cjk.append(public)
            return {"latin": latin, "cjk": cjk}

    def default_font_id(self, language: str) -> str | None:
        with self._lock:
            ids = self._latin_ids if language == "latin" else self._cjk_ids
            for record_id in ids:
                if record_id in self._records:
                    return record_id
            for record_id, record in self._records.items():
                if record["source"] == "upload" and (record["hasLatin"] if language == "latin" else record["hasCjk"]):
                    return record_id
            return None

    def get_record(self, font_id: str) -> dict[str, Any]:
        with self._lock:
            record = self._records.get(font_id)
            if record is None:
                raise UnknownFontError(f"unknown font id: {font_id}")
            return record

    def _trim_export_cache(self) -> None:
        while len(self._export_cache) > 1 and (
            len(self._export_cache) > EXPORT_CACHE_MAX_ENTRIES
            or self._export_cache_bytes > EXPORT_CACHE_MAX_BYTES
        ):
            _, (evicted, _) = self._export_cache.popitem(last=False)
            self._export_cache_bytes -= len(evicted)

    def _evict_upload(self, font_id: str) -> None:
        record = self._records.get(font_id)
        if record is None or record.get("source") != "upload":
            return
        self._records.pop(font_id, None)
        if font_id in self._upload_ids:
            self._upload_ids.remove(font_id)
        font = self._font_cache.pop(font_id, None)
        if font is not None:
            try:
                font.close()
            except Exception:
                pass
        cached = self._export_cache.pop(font_id, None)
        if cached is not None:
            self._export_cache_bytes -= len(cached[0])

    def _trim_uploads(self) -> None:
        while self._upload_ids and (
            len(self._upload_ids) > MAX_UPLOADED_FONTS
            or sum(len(self._records[fid].get("bytes") or b"") for fid in self._upload_ids) > MAX_UPLOADED_BYTES
        ):
            oldest = self._upload_ids[0]
            self._evict_upload(oldest)

    def file_bytes(self, font_id: str) -> tuple[bytes, str]:
        """Return font bytes and a browser content type for a registered font."""
        record = self.get_record(font_id)
        with self._lock:
            cached = self._export_cache.get(font_id)
            if cached is not None:
                self._export_cache.move_to_end(font_id)
                return cached
            if record["bytes"] is not None:
                data = record["bytes"]
                suffix = Path(record.get("filename", "")).suffix.lower()
            else:
                data = Path(record["path"]).read_bytes()
                suffix = Path(record["path"]).suffix.lower()
            if data[:4] == b"ttcf" or suffix == ".ttc":
                font = self._load_font(record)
                buffer = BytesIO()
                font.save(buffer)
                data = buffer.getvalue()
                content_type = "font/otf" if ("CFF " in font or "CFF2" in font) else "font/ttf"
            else:
                content_types = {
                    ".ttf": "font/ttf",
                    ".otf": "font/otf",
                    ".ttc": "font/collection",
                    ".woff2": "font/woff2",
                }
                content_type = content_types.get(suffix, "application/octet-stream")
            exported = (data, content_type)
            if len(data) <= EXPORT_CACHE_MAX_BYTES:
                self._export_cache[font_id] = exported
                self._export_cache_bytes += len(data)
                self._trim_export_cache()
            return exported

    def _load_font(self, record: dict[str, Any]) -> TTFont:
        with self._lock:
            font_id = record["id"]
            cached = self._font_cache.get(font_id)
            if cached is not None:
                self._font_cache.move_to_end(font_id)
                return cached
            if record["bytes"] is not None:
                font = TTFont(
                    BytesIO(record["bytes"]),
                    fontNumber=record["index"],
                    recalcTimestamp=False,
                )
            else:
                font = TTFont(
                    record["path"],
                    fontNumber=record["index"],
                    recalcTimestamp=False,
                )
            self._font_cache[font_id] = font
            while len(self._font_cache) > FONT_CACHE_MAX_ENTRIES:
                evicted_id, evicted_font = self._font_cache.popitem(last=False)
                if evicted_id == font_id:
                    self._font_cache[font_id] = evicted_font
                    break
                try:
                    evicted_font.close()
                except Exception:
                    pass
            return font

    def register_upload(
        self,
        data: bytes,
        filename: str = "",
        face_index: int = 0,
        name: str | None = None,
    ) -> dict[str, Any]:
        if len(data) == 0:
            raise InvalidFontError("uploaded font is empty")
        if len(data) > MAX_UPLOAD_BYTES:
            raise FontTooLargeError(f"font exceeds {MAX_UPLOAD_BYTES} bytes")
        if face_index < 0 or face_index > 0xFFFF:
            raise InvalidFontIndexError("font index must be between 0 and 65535")
        try:
            font = TTFont(
                BytesIO(data),
                fontNumber=face_index,
                recalcTimestamp=False,
            )
            cmap = font.getBestCmap() or {}
            has_latin = 0x41 in cmap
            has_cjk = 0x56FD in cmap or 0x4E2D in cmap
            if not has_latin and not has_cjk:
                raise InvalidFontError("font has no Latin or Chinese glyphs for reference")
            units_per_em = int(font["head"].unitsPerEm)
            family = name
            style = "Regular"
            if "name" in font:
                family = family or font["name"].getDebugName(16) or font["name"].getDebugName(1)
                style = font["name"].getDebugName(17) or font["name"].getDebugName(2) or "Regular"
            family = family or Path(filename).stem or "Uploaded font"
            token = secrets.token_hex(6)
            font_id = f"upload-{token}"
            public = {
                "id": font_id,
                "family": family,
                "style": _normalize_style(style),
                "source": "upload",
                "hasLatin": has_latin,
                "hasCjk": has_cjk,
                "unitsPerEm": units_per_em,
                "filename": Path(filename).name if filename else "uploaded-font",
            }
            record = {
                **public,
                "path": None,
                "index": face_index,
                "bytes": data,
                "public": public,
            }
            with self._lock:
                self._records[font_id] = record
                self._upload_ids.append(font_id)
                self._font_cache[font_id] = font
                self._trim_uploads()
            return public
        except (InvalidFontError, FontTooLargeError, InvalidFontIndexError):
            raise
        except Exception as error:
            raise InvalidFontError(f"could not read font: {error}") from error

    def _font_metrics(self, font: TTFont, glyph_set: Any, upem: int) -> dict[str, float]:
        hhea = font["hhea"] if "hhea" in font else None
        os2 = font["OS/2"] if "OS/2" in font else None
        ascent_units = float(getattr(hhea, "ascent", upem))
        descent_units = float(getattr(hhea, "descent", 0))
        line_gap_units = float(getattr(hhea, "lineGap", 0))
        cap_units = float(getattr(os2, "sCapHeight", 0) or 0)
        x_units = float(getattr(os2, "sxHeight", 0) or 0)
        if cap_units <= 0:
            cmap = font.getBestCmap() or {}
            glyph_name = cmap.get(ord("H"))
            if glyph_name:
                from fontTools.pens.boundsPen import BoundsPen

                pen = BoundsPen(glyph_set)
                glyph_set[glyph_name].draw(pen)
                if pen.bounds:
                    cap_units = float(pen.bounds[3])
        if x_units <= 0:
            cmap = font.getBestCmap() or {}
            glyph_name = cmap.get(ord("x"))
            if glyph_name:
                from fontTools.pens.boundsPen import BoundsPen

                pen = BoundsPen(glyph_set)
                glyph_set[glyph_name].draw(pen)
                if pen.bounds:
                    x_units = float(pen.bounds[3])
        scale = 1.0 / upem
        return {
            "ascent": round(ascent_units * scale, 6),
            "descent": round(descent_units * scale, 6),
            "lineGap": round(line_gap_units * scale, 6),
            "capHeight": round(cap_units * scale, 6),
            "xHeight": round(x_units * scale, 6),
            "halfXHeight": round(x_units * scale / 2, 6),
        }

    def measure_character(
        self,
        font_id: str | None,
        character: str,
        language: str,
    ) -> dict[str, Any]:
        resolved_id = font_id or self.default_font_id(language)
        if not resolved_id:
            return {
                "available": False,
                "reason": "no_reference_font",
                "character": character,
                "font": None,
                "glyph": None,
                "path": None,
                "bounds": None,
                "designBounds": None,
                "cy": None,
                "width": None,
                "height": None,
                "advance": None,
                "fontMetrics": None,
            }
        try:
            record = self.get_record(resolved_id)
            font = self._load_font(record)
        except Exception as error:
            return {
                "available": False,
                "reason": str(error),
                "character": character,
                "font": {"id": resolved_id},
                "glyph": None,
                "path": None,
                "bounds": None,
                "designBounds": None,
                "cy": None,
                "width": None,
                "height": None,
                "advance": None,
                "fontMetrics": None,
            }
        upem = int(font["head"].unitsPerEm)
        glyph_set = font.getGlyphSet()
        cmap = font.getBestCmap() or {}
        glyph_name = cmap.get(ord(character)) if len(character) == 1 else None
        public = self._public_descriptor(record)
        public["unitsPerEm"] = upem
        font_metrics = self._font_metrics(font, glyph_set, upem)
        if glyph_name is None:
            return {
                "available": False,
                "reason": "glyph_missing",
                "character": character,
                "font": public,
                "glyph": None,
                "path": None,
                "bounds": None,
                "designBounds": None,
                "cy": None,
                "width": None,
                "height": None,
                "advance": None,
                "fontMetrics": font_metrics,
            }
        advance_units = font["hmtx"][glyph_name][0] if "hmtx" in font else None
        measured = measure_glyph_vector(glyph_set, glyph_name, upem, advance_units)
        return {
            "available": True,
            "reason": None,
            "character": character,
            "font": public,
            "glyph": glyph_name,
            "path": measured["path"],
            "bounds": measured["bounds"],
            "designBounds": measured["designBounds"],
            "cy": measured["cy"],
            "width": measured["width"],
            "height": measured["height"],
            "advance": measured["advance"],
            "advanceUnits": measured["advanceUnits"],
            "fontMetrics": font_metrics,
        }
