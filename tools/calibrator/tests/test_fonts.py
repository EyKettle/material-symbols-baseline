"""Tests for reference font discovery, upload handling and glyph metrics."""

from __future__ import annotations

import shutil
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
TESTS_DIR = Path(__file__).resolve().parent
for entry in (ROOT, TESTS_DIR):
    if str(entry) not in sys.path:
        sys.path.insert(0, str(entry))

from fontTools.ttLib import TTCollection, TTFont

from font_fixture import build_dual_ttc_bytes, build_test_font_bytes
from tools.calibrator import fonts as fonts_module
from tools.calibrator.fonts import (
    FontTooLargeError,
    InvalidFontError,
    InvalidFontIndexError,
    ReferenceFontRegistry,
    UnknownFontError,
    _parse_fc_list,
    _scan_font_directories,
)


class ReferenceFontTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.registry = ReferenceFontRegistry()

    def test_discovers_latin_and_cjk_system_fonts(self) -> None:
        fonts = self.registry.list_fonts()
        self.assertTrue(fonts["latin"])
        self.assertTrue(fonts["cjk"])
        self.assertTrue(all("id" in item and "family" in item for item in fonts["latin"]))
        self.assertTrue(any(item["source"] == "system" for item in fonts["latin"]))
        latin_id = self.registry.default_font_id("latin")
        cjk_id = self.registry.default_font_id("cjk")
        self.assertIsNotNone(latin_id)
        self.assertIsNotNone(cjk_id)

        latin = self.registry.measure_character(latin_id, "A", "latin")
        self.assertTrue(latin["available"])
        self.assertEqual(latin["character"], "A")
        self.assertGreater(latin["height"], 0.55)
        self.assertLess(latin["height"], 0.9)
        self.assertTrue(latin["path"])
        self.assertIn("halfXHeight", latin["fontMetrics"])
        self.assertAlmostEqual(
            latin["fontMetrics"]["halfXHeight"],
            latin["fontMetrics"]["xHeight"] / 2,
            places=5,
        )

        chinese = self.registry.measure_character(cjk_id, "国", "cjk")
        self.assertTrue(chinese["available"])
        self.assertGreater(chinese["height"], 0.75)
        self.assertLess(chinese["height"], 1.05)
        self.assertTrue(chinese["path"])
        self.assertIsNotNone(chinese["cy"])

    def test_ttc_face_index_keeps_sc_family_identity(self) -> None:
        fonts = self.registry.list_fonts()
        sc = next((item for item in fonts["cjk"] if item["family"] == "Noto Sans CJK SC"), None)
        if sc is None:
            self.skipTest("Noto Sans CJK SC is not installed in this environment")
        record = self.registry.get_record(sc["id"])
        self.assertEqual(record["path"].name, "NotoSansCJK-Regular.ttc")
        self.assertEqual(record["index"], 2)
        measured = self.registry.measure_character(sc["id"], "国", "cjk")
        self.assertTrue(measured["available"])
        self.assertEqual(measured["font"]["family"], "Noto Sans CJK SC")
        self.assertAlmostEqual(measured["height"], 0.875, places=3)
        self.assertAlmostEqual(measured["cy"], 0.3575, places=3)
        self.assertEqual(measured["fontMetrics"]["xHeight"], 0.543)
        self.assertIsNone(self.registry.measure_character(sc["id"], "A", "latin").get("reason"))

    def test_upload_ttf_woff2_cjk_and_invalid_fonts(self) -> None:
        registry = ReferenceFontRegistry(discover=False)
        latin_bytes = build_test_font_bytes(family="Fixture Latin")
        latin = registry.register_upload(latin_bytes, "fixture.ttf")
        self.assertEqual(latin["id"].split("-")[0], "upload")
        self.assertEqual(latin["family"], "Fixture Latin")
        self.assertTrue(latin["hasLatin"])
        self.assertFalse(latin["hasCjk"])
        data, content_type = registry.file_bytes(latin["id"])
        self.assertEqual(data, latin_bytes)
        self.assertEqual(content_type, "font/ttf")
        self.assertIn(latin["id"], [item["id"] for item in registry.list_fonts()["latin"]])
        self.assertEqual(registry.default_font_id("latin"), latin["id"])
        measured = registry.measure_character(latin["id"], "A", "latin")
        self.assertTrue(measured["available"])
        self.assertAlmostEqual(measured["height"], 0.717)
        self.assertAlmostEqual(measured["cy"], 0.3585)
        self.assertAlmostEqual(measured["advance"], 0.66)
        self.assertAlmostEqual(measured["fontMetrics"]["capHeight"], 0.714)
        self.assertAlmostEqual(measured["fontMetrics"]["xHeight"], 0.536)
        missing = registry.measure_character(latin["id"], "国", "latin")
        self.assertFalse(missing["available"])
        self.assertEqual(missing["reason"], "glyph_missing")

        woff2_bytes = build_test_font_bytes(family="Fixture CJK", include_cjk=True, flavor="woff2")
        cjk = registry.register_upload(woff2_bytes, "fixture-cjk.woff2", name="Fixture CJK Custom")
        self.assertEqual(cjk["family"], "Fixture CJK Custom")
        self.assertTrue(cjk["hasLatin"])
        self.assertTrue(cjk["hasCjk"])
        cjk_bytes, cjk_type = registry.file_bytes(cjk["id"])
        self.assertEqual(cjk_bytes, woff2_bytes)
        self.assertEqual(cjk_type, "font/woff2")
        measured_cjk = registry.measure_character(cjk["id"], "国", "cjk")
        self.assertTrue(measured_cjk["available"])
        self.assertAlmostEqual(measured_cjk["height"], 0.875)
        self.assertAlmostEqual(measured_cjk["cy"], 0.3575)

        with self.assertRaises(InvalidFontError):
            registry.register_upload(b"", "empty.ttf")
        with self.assertRaises(InvalidFontError):
            registry.register_upload(b"not a font", "bad.ttf")
        with self.assertRaises(InvalidFontIndexError):
            registry.register_upload(latin_bytes, "fixture.ttf", face_index=-1)
        with self.assertRaises(InvalidFontIndexError):
            registry.register_upload(latin_bytes, "fixture.ttf", face_index=70000)
        with self.assertRaises(UnknownFontError):
            registry.get_record("missing")
        with mock.patch("tools.calibrator.fonts.MAX_UPLOAD_BYTES", 10):
            with self.assertRaises(FontTooLargeError):
                registry.register_upload(latin_bytes, "big.ttf")

    def test_upload_and_export_caches_are_bounded(self) -> None:
        latin_bytes = build_test_font_bytes(family="Cache Fixture")
        registry = ReferenceFontRegistry(discover=False)
        with mock.patch.object(fonts_module, "MAX_UPLOADED_FONTS", 2), mock.patch.object(
            fonts_module, "MAX_UPLOADED_BYTES", 10_000_000
        ):
            first = registry.register_upload(latin_bytes, "one.ttf")
            second = registry.register_upload(latin_bytes, "two.ttf")
            third = registry.register_upload(latin_bytes, "three.ttf")
            ids = [item["id"] for item in registry.list_fonts()["latin"]]
            self.assertNotIn(first["id"], ids)
            self.assertIn(second["id"], ids)
            self.assertIn(third["id"], ids)
            with self.assertRaises(UnknownFontError):
                registry.get_record(first["id"])
        with mock.patch.object(fonts_module, "EXPORT_CACHE_MAX_ENTRIES", 2), mock.patch.object(
            fonts_module, "EXPORT_CACHE_MAX_BYTES", 10_000_000
        ):
            export_registry = ReferenceFontRegistry(discover=False)
            first = export_registry.register_upload(latin_bytes, "a.ttf")
            second = export_registry.register_upload(latin_bytes, "b.ttf")
            third = export_registry.register_upload(latin_bytes, "c.ttf")
            export_registry.file_bytes(first["id"])
            export_registry.file_bytes(second["id"])
            export_registry.file_bytes(third["id"])
            self.assertLessEqual(len(export_registry._export_cache), 2)
            self.assertNotIn(first["id"], export_registry._export_cache)
            self.assertIn(third["id"], export_registry._export_cache)

    def test_upload_ttc_exports_selected_face_as_single_sfnt(self) -> None:
        registry = ReferenceFontRegistry(discover=False)
        collection_bytes = build_dual_ttc_bytes()
        self.assertTrue(collection_bytes.startswith(b"ttcf"))

        face_one = registry.register_upload(collection_bytes, "dual.ttc", face_index=1)
        self.assertEqual(face_one["family"], "Dual Face One")
        measured = registry.measure_character(face_one["id"], "A", "latin")
        self.assertTrue(measured["available"])
        self.assertAlmostEqual(measured["advance"], 1.8)
        self.assertEqual(measured["font"]["family"], "Dual Face One")

        exported, content_type = registry.file_bytes(face_one["id"])
        self.assertEqual(content_type, "font/ttf")
        self.assertTrue(exported.startswith(b"\x00\x01\x00\x00"))
        self.assertNotEqual(exported[:4], b"ttcf")
        exported_font = TTFont(BytesIO(exported), recalcTimestamp=False)
        self.assertEqual(exported_font["hmtx"]["A"], (1800, 20))
        self.assertEqual(exported_font["name"].getDebugName(1), "Dual Face One")
        cached, cached_type = registry.file_bytes(face_one["id"])
        self.assertIs(cached, exported)
        self.assertEqual(cached_type, content_type)
        self.assertAlmostEqual(
            registry.measure_character(face_one["id"], "A", "latin")["advance"], 1.8
        )

        face_zero = registry.register_upload(collection_bytes, "dual.ttc", face_index=0)
        zero_bytes, zero_type = registry.file_bytes(face_zero["id"])
        self.assertEqual(zero_type, "font/ttf")
        zero_font = TTFont(BytesIO(zero_bytes), recalcTimestamp=False)
        self.assertEqual(zero_font["hmtx"]["A"], (400, 20))
        self.assertEqual(zero_font["name"].getDebugName(1), "Dual Face Zero")

    def test_fc_list_and_directory_fallback_with_ttc_indices(self) -> None:
        if shutil.which("fc-list"):
            entries = _parse_fc_list()
            self.assertTrue(entries)
            self.assertTrue(any(entry["family"] for entry in entries))
            self.assertTrue(all(isinstance(entry["index"], int) for entry in entries))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first_bytes = build_test_font_bytes(family="Fixture TTC SC", include_cjk=True)
            second_bytes = build_test_font_bytes(family="Fixture TTC JP", include_cjk=True)
            collection = TTCollection()
            collection.fonts = [
                TTFont(BytesIO(first_bytes), recalcTimestamp=False),
                TTFont(BytesIO(second_bytes), recalcTimestamp=False),
            ]
            ttc_path = root / "fixture.ttc"
            collection.save(ttc_path)
            single_path = root / "fixture.ttf"
            single_path.write_bytes(build_test_font_bytes(family="Fixture Single"))

            with mock.patch("tools.calibrator.fonts._system_font_directories", return_value=[root]):
                scanned = _scan_font_directories()
            families = {(entry["family"], entry["index"]) for entry in scanned}
            self.assertIn(("Fixture TTC SC", 0), families)
            self.assertIn(("Fixture TTC JP", 1), families)
            self.assertIn(("Fixture Single", 0), families)
            self.assertTrue(all(entry["path"].exists() for entry in scanned))


if __name__ == "__main__":
    unittest.main()
