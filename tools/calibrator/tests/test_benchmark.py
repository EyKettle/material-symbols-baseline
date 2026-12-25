"""Tests for the reproducible quantitative benchmark CLI."""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.calibrator import benchmark
from tools.calibrator.engine import CalibrationEngine
from tools.calibrator.tests.font_fixture import build_test_font_bytes

ASSETS_DIR = ROOT / "assets"
BENCHMARK_PATH = ROOT / "tools" / "calibrator" / "benchmark.py"


class BenchmarkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.engine = CalibrationEngine(ASSETS_DIR)

    def run_cli(self, *args: str) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = benchmark.main(list(args))
        return code, stdout.getvalue(), stderr.getvalue()

    def test_help_runs_as_script(self) -> None:
        result = subprocess.run(
            [sys.executable, str(BENCHMARK_PATH), "--help"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("usage:", result.stdout)
        self.assertIn("--scale", result.stdout)
        self.assertIn("--latin-font", result.stdout)

    def test_vector_presets_custom_and_markdown_output(self) -> None:
        code, stdout, stderr = self.run_cli(
            "--preset",
            "mixed,latin",
            "--scale",
            "1.3",
            "--target-cy",
            "0.39",
            "--icons",
            "home,info",
            "--no-raster",
            "--format",
            "json",
        )
        self.assertEqual(code, 0, stderr)
        report = json.loads(stdout)
        self.assertEqual(report["variant"], "outlined")
        self.assertEqual(
            [candidate["name"] for candidate in report["candidates"]],
            ["mixed", "latin", "custom(1.3, 0.39)"],
        )
        expected_mixed = benchmark._normalise_candidate("mixed", benchmark.PRESETS["mixed"])
        mixed = report["candidates"][0]
        self.assertEqual(mixed["parameters"], expected_mixed["parameters"])
        self.assertEqual(mixed["vector"]["sampleSize"], 2)
        self.assertAlmostEqual(mixed["vector"]["summary"]["cy"]["mean"], 0.377083, places=4)
        custom = report["candidates"][2]
        self.assertEqual(custom["scale"], 1.3)
        self.assertEqual(custom["targetCy"], 0.39)
        self.assertEqual(custom["raster"]["available"], False)
        self.assertEqual(custom["raster"]["reason"], "disabled by --no-raster")
        self.assertEqual(
            report["candidates"][1]["parameters"]["advance"],
            benchmark.linked_parameters(1.0, 345 / 960)["advance"],
        )

        code, stdout, stderr = self.run_cli(
            "--preset",
            "cjk",
            "--icons",
            "home",
            "--no-raster",
            "--format",
            "markdown",
        )
        self.assertEqual(code, 0, stderr)
        self.assertIn("| Candidate | scale | targetCy | effectiveCy |", stdout)
        self.assertIn("| cjk |", stdout)

    def test_upstream_preset_uses_measured_vertical_box(self) -> None:
        candidate = benchmark.build_candidates(["upstream"])[0]
        self.assertEqual(candidate["parameters"]["winAscent"], 1062)
        self.assertEqual(candidate["parameters"]["winDescent"], 91)

    def test_weighted_p90_normalizes_sample_weights(self) -> None:
        samples = [(1.0, 0.0)] * 20 + [(1.0, 5.0)] * 10
        self.assertEqual(benchmark.weighted_p90(samples), 5.0)
        normalized = [(weight / len(samples), value) for weight, value in samples]
        self.assertEqual(benchmark.weighted_p90(normalized), 5.0)
        self.assertEqual(benchmark.weighted_p90([(0.01, 1.0), (0.99, 3.0)]), 3.0)

    def test_latin_sags_more_than_mixed_in_ui_raster(self) -> None:
        if benchmark._raster_available() is not None:
            self.skipTest("Pillow/numpy unavailable")
        report = benchmark.run_benchmark(
            self.engine,
            benchmark.build_candidates(["mixed", "latin"]),
            icons=benchmark.SAMPLE_ICONS,
            raster=True,
            em_px=96,
        )
        mixed_ui = report["candidates"][0]["raster"]["uiRaster"]
        latin_ui = report["candidates"][1]["raster"]["uiRaster"]
        if not mixed_ui["available"] or not latin_ui["available"]:
            self.skipTest("reference fonts unavailable")
        mixed_sag = mixed_ui["aggregate"]["zhSagP90Px"]
        latin_sag = latin_ui["aggregate"]["zhSagP90Px"]
        self.assertIsNotNone(mixed_sag)
        self.assertIsNotNone(latin_sag)
        self.assertGreater(mixed_sag, 0.0)
        self.assertGreater(latin_sag, mixed_sag)

    def test_custom_and_preset_validation_errors(self) -> None:
        code, _, stderr = self.run_cli("--scale", "1.2")
        self.assertEqual(code, 2)
        self.assertIn("--scale and --target-cy", stderr)
        code, _, stderr = self.run_cli("--preset", "bogus")
        self.assertEqual(code, 2)
        self.assertIn("unknown preset", stderr)
        code, _, stderr = self.run_cli("--scale", "0.1", "--target-cy", "0.38")
        self.assertEqual(code, 2)
        self.assertIn("scale", stderr)
        code, _, stderr = self.run_cli("--latin-font", "/does/not/exist.ttf", "--no-raster")
        self.assertEqual(code, 0)  # --no-raster does not load reference fonts.
        code, _, stderr = self.run_cli("--latin-font", "/does/not/exist.ttf")
        self.assertEqual(code, 2)
        self.assertIn("unknown latin reference font", stderr)

    def test_raster_metrics_and_ui_raster_sag(self) -> None:
        if benchmark._raster_available() is not None:
            self.skipTest("Pillow/numpy unavailable")
        report = benchmark.run_benchmark(
            self.engine,
            benchmark.build_candidates(["mixed"]),
            icons=["home", "info"],
            raster=True,
            em_px=96,
        )
        candidate = report["candidates"][0]
        raster = candidate["raster"]
        self.assertTrue(raster["available"])
        self.assertEqual(raster["iconInk"]["visualCy"]["count"], 2)
        self.assertEqual(raster["strokeThickness"]["icons"]["count"], 2)
        self.assertEqual(raster["strokeThickness"]["croftonDirections"], 4)
        self.assertIsNotNone(raster["iconInk"]["visualCy"]["mean"])
        self.assertGreater(raster["strokeThickness"]["icons"]["mean"], 0.01)
        if raster["uiRaster"]["available"]:
            self.assertTrue(raster["uiRaster"]["rows"])
            aggregate = raster["uiRaster"]["aggregate"]
            self.assertIn("downZh", aggregate)
            self.assertIn("zhSagP90Px", aggregate)
            self.assertTrue(raster["uiRaster"]["devicePixelSizes"])
        else:
            self.assertIn("reason", raster["uiRaster"])

    def test_explicit_reference_font_paths_are_used(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "fixture.ttf"
            path.write_bytes(build_test_font_bytes(family="Benchmark Fixture", include_cjk=True))
            report = benchmark.run_benchmark(
                self.engine,
                benchmark.build_candidates(["mixed"]),
                icons=["home"],
                latin_font=str(path),
                chinese_font=str(path),
                raster=True,
                em_px=64,
            )
            self.assertEqual(report["referenceFonts"]["latin"]["family"], "Benchmark Fixture")
            self.assertEqual(report["referenceFonts"]["cjk"]["family"], "Benchmark Fixture")
            self.assertTrue(report["candidates"][0]["raster"]["available"])

    def test_em_px_bounds_and_reference_raster_reuse(self) -> None:
        code, _, stderr = self.run_cli("--em-px", "4096", "--no-raster", "--icons", "home")
        self.assertEqual(code, 2)
        self.assertIn("at most", stderr)
        code, _, stderr = self.run_cli("--em-px", "8", "--no-raster", "--icons", "home")
        self.assertEqual(code, 2)
        self.assertIn("at least", stderr)
        with self.assertRaises(benchmark.BenchmarkError):
            benchmark.run_benchmark(
                self.engine,
                benchmark.build_candidates(["mixed"]),
                icons=["home"],
                raster=False,
                em_px=benchmark.MAX_EM_PX + 1,
            )
        if benchmark._raster_available() is not None:
            self.skipTest("Pillow/numpy unavailable")
        calls = []
        original = benchmark._prepare_reference_raster

        def wrapped(*args, **kwargs):
            calls.append(args)
            return original(*args, **kwargs)

        with mock.patch.object(benchmark, "_prepare_reference_raster", side_effect=wrapped):
            benchmark.run_benchmark(
                self.engine,
                benchmark.build_candidates(["mixed", "latin"]),
                icons=["home"],
                raster=True,
                em_px=64,
            )
        self.assertEqual(len(calls), 1)

    def test_reference_font_pil_instances_are_cached(self) -> None:
        if benchmark._raster_available() is not None:
            self.skipTest("Pillow/numpy unavailable")
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "fixture.ttf"
            path.write_bytes(build_test_font_bytes(family="Benchmark Cache"))
            reference = benchmark.ReferenceFont(family="Benchmark Cache", path=path)
            original = benchmark.ImageFont.truetype
            with mock.patch.object(benchmark.ImageFont, "truetype", side_effect=original) as mocked:
                first = reference.pil_font(24)
                second = reference.pil_font(24)
            self.assertIs(first, second)
            self.assertEqual(mocked.call_count, 1)

    def test_raster_unavailable_degrades_gracefully(self) -> None:
        with mock.patch.object(
            benchmark, "_raster_available", return_value="Pillow and numpy missing"
        ):
            report = benchmark.run_benchmark(
                self.engine,
                benchmark.build_candidates(["mixed"]),
                icons=["home"],
                raster=True,
                em_px=64,
            )
        candidate = report["candidates"][0]
        self.assertFalse(candidate["raster"]["available"])
        self.assertEqual(candidate["raster"]["reason"], "Pillow and numpy missing")
        markdown = benchmark.format_markdown(report)
        self.assertIn("raster unavailable", markdown)

    def test_icon_glyph_names_reuses_engine_state_without_opening_woff2(self) -> None:
        engine = mock.Mock()
        engine.icon_glyph_names.return_value = {"home": "home_base"}
        with mock.patch.object(benchmark, "TTFont", side_effect=AssertionError("unexpected font open")):
            names = benchmark._icon_glyph_names(engine, "outlined", ["home"])
        self.assertEqual(names, {"home": "home_base"})
        engine.icon_glyph_names.assert_called_once_with("outlined", ["home"])

        if benchmark._raster_available() is not None:
            self.skipTest("Pillow/numpy unavailable")
        original = benchmark.TTFont
        opened_paths: list[str] = []

        def tracking(name, *args, **kwargs):
            if isinstance(name, (str, Path)):
                opened_paths.append(str(name))
            return original(name, *args, **kwargs)

        with mock.patch.object(benchmark, "TTFont", side_effect=tracking):
            benchmark.run_benchmark(
                self.engine,
                benchmark.build_candidates(["mixed", "latin"]),
                icons=["home"],
                raster=True,
                em_px=64,
            )
        self.assertEqual(opened_paths, [])


if __name__ == "__main__":
    unittest.main()
