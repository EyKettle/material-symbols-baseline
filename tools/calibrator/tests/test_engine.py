"""Tests for the offline calibration engine and font transforms."""

from __future__ import annotations

import json
import sys
import time
import unittest
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont

from tools.calibrator.engine import (
    BASELINE_PARAMS,
    BASE_SCALE,
    SUBSET_CACHE_MAX_ICONS,
    CalibrationEngine,
    IconLimitError,
    InvalidAxisError,
    InvalidParameterError,
    UnknownIconError,
    UnknownVariantError,
    measure_glyph_vector,
    normalize_axes,
    normalize_parameters,
    round_half_up,
)

ASSETS_DIR = ROOT / "assets"


def load_font(data: bytes) -> TTFont:
    return TTFont(BytesIO(data), recalcTimestamp=False)


def pen_bounds(font: TTFont, glyph_name: str, location=None):
    glyph_set = font.getGlyphSet(location=location) if location else font.getGlyphSet()
    pen = BoundsPen(glyph_set)
    glyph_set[glyph_name].draw(pen)
    return pen.bounds


class CalibrationEngineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.engine = CalibrationEngine(ASSETS_DIR)
        cls.original = TTFont(ASSETS_DIR / "material-symbols-outlined.woff2", recalcTimestamp=False)

    def test_baseline_round_trip_matches_assets(self) -> None:
        icons = ["home", "square", "info", "search"]
        data = self.engine.transform_ttf("outlined", icons, BASELINE_PARAMS)
        self.assertLess(len(data), 100_000)
        font = load_font(data)

        hhea = font["hhea"]
        os2 = font["OS/2"]
        self.assertEqual(
            (hhea.ascent, hhea.descent, hhea.lineGap),
            (842, -118, 0),
        )
        self.assertEqual((os2.sTypoAscender, os2.sTypoDescender, os2.sTypoLineGap), (842, -118, 0))
        self.assertEqual((os2.usWinAscent, os2.usWinDescent), (968, 231))
        self.assertEqual((os2.sCapHeight, os2.sxHeight), (724, 724))

        original_names = set(self.original.getGlyphOrder())
        output_names = font.getGlyphOrder()
        self.assertIn("home", output_names)
        self.assertIn("home.fill", output_names)
        for name in output_names:
            self.assertIn(name, original_names)
            self.assertEqual(
                pen_bounds(font, name),
                pen_bounds(self.original, name),
                f"glyph bounds mismatch for {name}",
            )
            self.assertEqual(font["hmtx"][name], self.original["hmtx"][name], name)

        for glyph_name in ("home", "home.fill", "square"):
            actual = [
                list(v.coordinates) if v.coordinates is not None else None
                for v in font["gvar"].variations[glyph_name]
            ]
            expected = [
                list(v.coordinates) if v.coordinates is not None else None
                for v in self.original["gvar"].variations[glyph_name]
            ]
            self.assertEqual(actual, expected)

    def test_upstream_origin_recovers_raw_coordinates(self) -> None:
        params = {
            **BASELINE_PARAMS,
            "scale": 1.0,
            "dx": 0,
            "dy": 0,
            "advance": 960,
        }
        data = self.engine.transform_ttf("outlined", ["home", "square", "info"], params)
        font = load_font(data)
        self.assertEqual(pen_bounds(font, "info"), (80, 80, 880, 880))
        self.assertEqual(pen_bounds(font, "home"), (160, 120, 800, 840))
        self.assertEqual(font["hmtx"]["info"], (960, 80))
        self.assertEqual(font["hmtx"]["home"], (960, 160))
        for glyph_name in ("home", "home.fill", "square"):
            original_glyph = self.original["glyf"][glyph_name]
            shifted = font["glyf"][glyph_name]
            self.assertEqual(
                (shifted.xMin, shifted.yMin, shifted.xMax, shifted.yMax),
                tuple(
                    round_half_up((value + offset) / BASE_SCALE)
                    for value, offset in zip(
                        (original_glyph.xMin, original_glyph.yMin, original_glyph.xMax, original_glyph.yMax),
                        (96, 214, 96, 214),
                        strict=True,
                    )
                ),
            )

        self.assertEqual(pen_bounds(font, ".notdef"), pen_bounds(self.original, ".notdef"))
        self.assertEqual(pen_bounds(font, "space"), pen_bounds(self.original, "space"))
        self.assertEqual(font["hmtx"]["space"], self.original["hmtx"]["space"])

    def test_scale_updates_glyf_gvar_and_metrics(self) -> None:
        params = {
            **BASELINE_PARAMS,
            "scale": 1.5,
            "dx": -100,
            "dy": -200,
            "advance": 1000,
            "ascent": 900,
            "descent": -150,
            "lineGap": 0,
            "capHeight": 800,
            "xHeight": 750,
            "winAscent": 1000,
            "winDescent": 220,
        }
        data = self.engine.transform_ttf("outlined", ["home", "square"], params)
        font = load_font(data)

        sq_bounds = pen_bounds(font, "square")
        self.assertEqual(sq_bounds, (80, -20, 1160, 1060))
        original_lsb = self.original["hmtx"]["square"][1]
        expected_lsb = round_half_up((original_lsb + 96) / BASE_SCALE * 1.5 - 100)
        self.assertEqual(font["hmtx"]["square"], (1000, expected_lsb))
        hhea = font["hhea"]
        os2 = font["OS/2"]
        self.assertEqual((hhea.ascent, hhea.descent, hhea.lineGap), (900, -150, 0))
        self.assertEqual((os2.usWinAscent, os2.usWinDescent), (1000, 220))
        self.assertEqual((os2.sCapHeight, os2.sxHeight), (800, 750))

        for original_var, scaled_var in zip(
            self.original["gvar"].variations["home"],
            font["gvar"].variations["home"],
            strict=True,
        ):
            original_coords = original_var.coordinates
            scaled_coords = scaled_var.coordinates
            self.assertEqual(len(original_coords), len(scaled_coords))
            contour_count = len(original_coords) - 4
            for index in range(contour_count):
                delta = original_coords[index]
                if delta is None:
                    self.assertIsNone(scaled_coords[index])
                else:
                    self.assertEqual(
                        scaled_coords[index],
                        (
                            round_half_up(delta[0] / BASE_SCALE * 1.5),
                            round_half_up(delta[1] / BASE_SCALE * 1.5),
                        ),
                    )
            self.assertEqual(list(original_coords[-4:]), list(scaled_coords[-4:]))
            self.assertNotEqual(scaled_coords, original_coords)

    def test_fill_axis_selects_fill_glyph_and_arbitrary_axes(self) -> None:
        base_response = self.engine.measure_icons(
            "outlined", ["home", "square"], BASELINE_PARAMS, {"FILL": 0}
        )
        base_home = base_response["icons"][0]
        self.assertFalse(base_home["fill"])
        self.assertEqual(base_home["glyph"], base_home["baseGlyph"])
        self.assertEqual(base_home["bounds"]["height"], 0.9)

        below_threshold = self.engine.measure_icons(
            "outlined", ["home"], BASELINE_PARAMS, {"FILL": 0.98}
        )["icons"][0]
        self.assertFalse(below_threshold["fill"])
        self.assertEqual(below_threshold["glyph"], below_threshold["baseGlyph"])

        fill_response = self.engine.measure_icons(
            "outlined", ["home"], BASELINE_PARAMS, {"FILL": 0.99}
        )
        fill_home = fill_response["icons"][0]
        self.assertTrue(fill_home["fill"])
        self.assertEqual(fill_home["glyph"], fill_home["fillGlyph"])
        self.assertNotEqual(fill_home["path"], base_home["path"])
        self.assertEqual(fill_home["bounds"], base_home["bounds"])

        icon_data = json.loads((ASSETS_DIR / "icon-data-outlined.json").read_text(encoding="utf-8"))
        no_fill_icon = next(name for name, entry in icon_data.items() if entry[1] is None)
        no_fill = self.engine.measure_icons(
            "outlined", [no_fill_icon], BASELINE_PARAMS, {"FILL": 1}
        )["icons"][0]
        self.assertFalse(no_fill["fill"])
        self.assertEqual(no_fill["glyph"], no_fill["baseGlyph"])

        axes = {"FILL": 1, "GRAD": 200, "wght": 700, "opsz": 48}
        response = self.engine.measure_icons("outlined", ["home"], BASELINE_PARAMS, axes)
        item = response["icons"][0]
        font = load_font(self.engine.transform_ttf("outlined", ["home"], BASELINE_PARAMS))
        glyph_set = font.getGlyphSet(location=normalize_axes(axes))
        expected = measure_glyph_vector(
            glyph_set, "home.fill", int(font["head"].unitsPerEm), font["hmtx"]["home.fill"][0]
        )
        self.assertEqual(item["path"], expected["path"])
        self.assertEqual(item["bounds"], expected["bounds"])
        self.assertEqual(item["advance"], expected["advance"])
        self.assertEqual(response["axes"], {"FILL": 1, "GRAD": 200, "opsz": 48, "wght": 700})
        self.assertAlmostEqual(
            response["font"]["normalized"]["halfXHeight"],
            362 / 960,
            places=6,
        )

    def test_dynamic_icon_addition_and_cached_transform_speed(self) -> None:
        first = self.engine.transform_ttf("outlined", ["home"], BASELINE_PARAMS)
        self.assertIn("home", load_font(first).getGlyphOrder())
        second = self.engine.transform_ttf("outlined", ["menu"], BASELINE_PARAMS)
        second_font = load_font(second)
        self.assertIn("menu", second_font.getGlyphOrder())
        self.assertIn("home", second_font.getGlyphOrder())

        self.engine.transform_ttf("outlined", ["home"], BASELINE_PARAMS)
        durations = []
        for _ in range(3):
            start = time.perf_counter()
            self.engine.transform_ttf("outlined", ["home"], BASELINE_PARAMS)
            durations.append(time.perf_counter() - start)
        self.assertLess(max(durations), 0.1, f"cached transforms took {durations}")

    def test_parameters_reject_booleans_and_subset_cache_is_bounded(self) -> None:
        with self.assertRaises(InvalidParameterError):
            normalize_parameters({"scale": True})
        with self.assertRaises(InvalidParameterError):
            normalize_parameters({"dy": False})
        state = self.engine._state("outlined")
        state._subset_icons = set()
        state._subset_bytes = None
        names = self.engine.icon_names("outlined")
        first = names[:SUBSET_CACHE_MAX_ICONS]
        second = names[SUBSET_CACHE_MAX_ICONS : SUBSET_CACHE_MAX_ICONS * 2]
        self.engine.transform_ttf("outlined", first, BASELINE_PARAMS)
        self.assertEqual(len(state._subset_icons), SUBSET_CACHE_MAX_ICONS)
        self.engine.transform_ttf("outlined", second, BASELINE_PARAMS)
        self.assertEqual(state._subset_icons, set(second))
        self.assertLessEqual(len(state._subset_icons), SUBSET_CACHE_MAX_ICONS)

    def test_validation_errors_and_search(self) -> None:
        meta = self.engine.metadata()
        self.assertEqual(meta["variants"], ["outlined", "rounded", "sharp"])
        self.assertEqual(meta["iconCount"], 4326)
        self.assertEqual(len(meta["icons"]), 4326)
        self.assertEqual(meta["defaults"]["parameters"], BASELINE_PARAMS)

        with self.assertRaises(UnknownVariantError):
            self.engine.transform_ttf("bogus", ["home"])
        with self.assertRaises(UnknownIconError):
            self.engine.transform_ttf("outlined", ["definitely_missing_icon"])
        with self.assertRaises(IconLimitError):
            self.engine.transform_ttf("outlined", list(self.engine.icon_names("outlined")[:65]))
        self.assertEqual(
            self.engine.validate_icons("outlined", ["home", "home", " ", "square"]),
            ["home", "square"],
        )
        with self.assertRaises(InvalidParameterError):
            normalize_parameters({"scale": 0})
        with self.assertRaises(InvalidParameterError):
            normalize_parameters({"scale": float("nan")})
        with self.assertRaises(InvalidParameterError):
            normalize_parameters({"unknown": 1})
        with self.assertRaises(InvalidAxisError):
            normalize_axes({"wght": 50})
        with self.assertRaises(InvalidAxisError):
            normalize_axes({"FOO": 1})

        results = self.engine.search_icons("home", 10)
        self.assertEqual(results["icons"][0], "home")
        self.assertGreater(results["total"], 1)


if __name__ == "__main__":
    unittest.main()
