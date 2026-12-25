#!/usr/bin/env python3
"""Reproducible quantitative benchmark for Material Symbols Baseline metrics.

The CLI measures a fixed icon sample set with the same calibration engine used by
the local workbench: vector bounds, optional raster ink geometry and stroke
thickness, and hinted UI raster statistics across common CSS sizes and DPRs.
"""
from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
from typing import Any, Iterable, Sequence

from fontTools.ttLib import TTFont

try:
    from . import engine as engine_module
    from . import fonts as fonts_module
except ImportError:  # Running as a script from tools/calibrator.
    import engine as engine_module
    import fonts as fonts_module

CalibrationEngine = engine_module.CalibrationEngine
round_half_up = engine_module.round_half_up
ReferenceFontRegistry = fonts_module.ReferenceFontRegistry

try:
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont
except ImportError:  # Optional raster renderer.
    np = None
    Image = None
    ImageDraw = None
    ImageFont = None

SAMPLE_ICONS: tuple[str, ...] = (
    "home",
    "settings",
    "search",
    "info",
    "square",
    "circle",
    "bolt",
    "menu",
    "favorite",
    "download",
    "person",
    "check_circle",
    "cancel",
    "delete",
    "edit",
    "save",
    "add",
    "close",
    "arrow_back",
    "arrow_forward",
    "expand_more",
    "chevron_right",
    "notifications",
    "help",
    "visibility",
    "lock",
    "share",
    "content_copy",
    "filter_list",
    "sort",
)

PRESET_NAMES = ("mixed", "cjk", "latin", "upstream")
PRESETS: dict[str, dict[str, Any]] = {
    "mixed": {"scale": 1.2, "targetCy": 362 / 960},
    "cjk": {"scale": 1.2, "targetCy": 365 / 960},
    "latin": {"scale": 1.0, "targetCy": 345 / 960},
    "upstream": {
        "scale": 1.0,
        "targetCy": 0.5,
        "parameters": {
            "scale": 1.0,
            "dx": 0,
            "dy": 0,
            "advance": 960,
            "ascent": 1056,
            "descent": -96,
            "lineGap": 0,
            "capHeight": 960,
            "xHeight": 960,
            "winAscent": 1062,
            "winDescent": 91,
        },
    },
}

MIN_EM_PX = 16
MAX_EM_PX = 1024

CSS_SIZES: dict[int, float] = {
    12: 0.06,
    13: 0.06,
    14: 0.20,
    15: 0.08,
    16: 0.22,
    18: 0.12,
    20: 0.10,
    22: 0.04,
    24: 0.08,
    28: 0.02,
    32: 0.02,
}
DPR_WEIGHTS: dict[float, float] = {1.0: 0.35, 1.25: 0.20, 1.5: 0.20, 2.0: 0.25}
UI_ZH_WORDS = ("首页", "设置", "搜索", "下载", "用户", "确认", "编辑", "详情")
UI_EN_WORDS = ("Home", "Settings", "Search", "Save", "Edit", "Menu", "Info", "Open")
LATIN_STROKE_CHARS = "IHMNLTU"
CJK_STROKE_CHARS = "十中川口日"


class BenchmarkError(ValueError):
    """Invalid benchmark argument or unavailable requested resource."""


@dataclass(frozen=True)
class ReferenceFont:
    family: str
    path: Path | None = None
    data: bytes | None = None
    index: int = 0
    _pil_cache: dict[int, Any] = field(default_factory=dict, init=False, repr=False, compare=False)

    def describe(self) -> dict[str, Any]:
        result = {"family": self.family, "index": self.index}
        if self.path is not None:
            result["path"] = str(self.path)
        return result

    def pil_font(self, size: int) -> Any:
        cached = self._pil_cache.get(size)
        if cached is not None:
            return cached
        if ImageFont is None:
            raise RuntimeError("Pillow is not installed")
        if self.data is not None:
            font = ImageFont.truetype(BytesIO(self.data), size=size, index=self.index)
        elif self.path is None:
            raise BenchmarkError("reference font has no path or bytes")
        else:
            font = ImageFont.truetype(str(self.path), size=size, index=self.index)
        self._pil_cache[size] = font
        return font


def linked_parameters(scale: float, target_cy: float) -> dict[str, float | int]:
    """Derive engine parameters from a target scale and visual center."""
    scale = float(scale)
    advance = round_half_up(800.0 * scale)
    dx = round_half_up(advance / 2.0 - 480.0 * scale)
    center_units = float(target_cy) * 960.0
    dy = round_half_up(center_units - 480.0 * scale)
    return {
        "scale": scale,
        "dx": dx,
        "dy": dy,
        "advance": advance,
        "ascent": round_half_up(880.0 * scale + dy),
        "descent": round_half_up(80.0 * scale + dy),
        "lineGap": 0,
        "capHeight": round_half_up(center_units * 2.0),
        "xHeight": round_half_up(center_units * 2.0),
        "winAscent": round_half_up(985.0 * scale + dy),
        "winDescent": round_half_up(14.0 * scale - dy),
    }


def _normalise_candidate(name: str, preset: dict[str, Any]) -> dict[str, Any]:
    if "parameters" in preset:
        params = engine_module.normalize_parameters(preset["parameters"])
        scale = float(params["scale"])
        target_cy = float(preset["targetCy"])
    else:
        scale = float(preset["scale"])
        target_cy = float(preset["targetCy"])
        params = engine_module.normalize_parameters(linked_parameters(scale, target_cy))
    effective_cy = (480.0 * float(params["scale"]) + float(params["dy"])) / 960.0
    return {
        "name": name,
        "scale": round(scale, 6),
        "targetCy": round(target_cy, 6),
        "effectiveCy": round(effective_cy, 6),
        "parameters": params,
    }


def build_candidates(
    preset_names: Sequence[str],
    custom_scale: float | None = None,
    custom_target_cy: float | None = None,
) -> list[dict[str, Any]]:
    names = [name.strip() for name in preset_names if name.strip()]
    if not names and custom_scale is None and custom_target_cy is None:
        names = list(PRESET_NAMES)
    if (custom_scale is None) != (custom_target_cy is None):
        raise BenchmarkError("--scale and --target-cy must be provided together")
    candidates = []
    for name in names:
        if name not in PRESETS:
            raise BenchmarkError(
                f"unknown preset {name!r}; choose from {', '.join(PRESET_NAMES)}"
            )
        candidates.append(_normalise_candidate(name, PRESETS[name]))
    if custom_scale is not None and custom_target_cy is not None:
        try:
            params = engine_module.normalize_parameters(
                linked_parameters(custom_scale, custom_target_cy)
            )
        except engine_module.InvalidParameterError as error:
            raise BenchmarkError(str(error)) from error
        candidate = _normalise_candidate(
            f"custom({custom_scale:g}, {custom_target_cy:g})",
            {"scale": custom_scale, "targetCy": custom_target_cy},
        )
        candidate["parameters"] = params
        candidate["effectiveCy"] = round(
            (480.0 * float(params["scale"]) + float(params["dy"])) / 960.0, 6
        )
        candidates.append(candidate)
    return candidates


def summarize(values: Iterable[float], digits: int = 6) -> dict[str, Any] | None:
    clean = sorted(float(value) for value in values if value is not None and math.isfinite(float(value)))
    if not clean:
        return None
    count = len(clean)

    def percentile(fraction: float) -> float:
        index = min(count - 1, max(0, round(fraction * (count - 1))))
        return clean[index]

    return {
        "count": count,
        "mean": round(statistics.fmean(clean), digits),
        "median": round(statistics.median(clean), digits),
        "min": round(clean[0], digits),
        "p10": round(percentile(0.10), digits),
        "p90": round(percentile(0.90), digits),
        "max": round(clean[-1], digits),
    }


def measure_vector(engine: CalibrationEngine, variant: str, icons: Sequence[str], params: dict[str, Any]) -> dict[str, Any]:
    measured = engine.measure_icons(variant, icons, params)
    items = measured["icons"]
    return {
        "font": measured["font"],
        "sampleSize": len(items),
        "summary": {
            "height": summarize(item["height"] for item in items),
            "width": summarize(item["width"] for item in items),
            "cy": summarize(item["cy"] for item in items),
            "advance": summarize(item["advance"] for item in items),
        },
        "icons": [
            {
                "name": item["name"],
                "bounds": item["bounds"],
                "height": item["height"],
                "width": item["width"],
                "cy": item["cy"],
                "advance": item["advance"],
            }
            for item in items
        ],
    }


def _icon_glyph_names(engine: CalibrationEngine, variant: str, icons: Sequence[str]) -> dict[str, str]:
    return engine.icon_glyph_names(variant, icons)


def build_pua_font(
    engine: CalibrationEngine,
    variant: str,
    icons: Sequence[str],
    params: dict[str, Any],
) -> tuple[bytes, dict[str, str]]:
    """Build a subset TTF with icon base glyphs mapped to Private Use codepoints."""
    ttf_bytes = engine.transform_ttf(variant, icons, params)
    names = _icon_glyph_names(engine, variant, icons)
    font = TTFont(BytesIO(ttf_bytes), recalcTimestamp=False)
    order = set(font.getGlyphOrder())
    pua: dict[str, str] = {}
    mapping: dict[int, str] = {}
    for index, icon_name in enumerate(icons):
        glyph_name = names.get(icon_name)
        if glyph_name not in order:
            raise BenchmarkError(f"glyph {glyph_name!r} missing from transformed subset")
        codepoint = 0xE000 + index
        pua[icon_name] = chr(codepoint)
        mapping[codepoint] = glyph_name
    for table in font["cmap"].tables:
        if table.isUnicode():
            table.cmap.update(mapping)
    buffer = BytesIO()
    font.save(buffer)
    font.close()
    return buffer.getvalue(), pua


def _raster_available() -> str | None:
    if np is None or Image is None or ImageFont is None or ImageDraw is None:
        return "Pillow and numpy are required for raster metrics"
    return None


def raster_ink_metrics(font: Any, text: str, em_px: int) -> dict[str, float] | None:
    """Measure bbox and alpha-weighted ink centroid in em units with y upward."""
    canvas_w = max(em_px * (len(text) + 2), 128)
    canvas_h = em_px * 3
    x_origin = em_px // 2
    y_base = int(em_px * 1.8)
    image = Image.new("L", (canvas_w, canvas_h), 0)
    draw = ImageDraw.Draw(image)
    draw.text((x_origin, y_base), text, fill=255, font=font, anchor="ls")
    array = np.asarray(image, dtype=np.float64)
    total = float(array.sum())
    if total <= 0:
        return None
    mask = array > 16
    if not mask.any():
        mask = array > 0
    ys, xs = np.where(mask)
    y_top = int(ys.min())
    y_bottom = int(ys.max()) + 1
    x_left = int(xs.min())
    x_right = int(xs.max()) + 1
    y_max = (y_base - y_top) / em_px
    y_min = (y_base - y_bottom) / em_px
    row_weights = array.sum(axis=1)
    row_centers = np.arange(canvas_h, dtype=np.float64) + 0.5
    cy_px = float((row_weights * row_centers).sum() / total)
    return {
        "yMin": float(y_min),
        "yMax": float(y_max),
        "height": float(y_max - y_min),
        "width": float((x_right - x_left) / em_px),
        "bboxCy": float(0.5 * (y_max + y_min)),
        "inkCy": float((y_base - cy_px) / em_px),
        "visualCy": float(0.5 * (0.5 * (y_max + y_min) + (y_base - cy_px) / em_px)),
        "inkArea": float(total / 255.0 / (em_px * em_px) / max(len(text), 1)),
    }


def morphological_stroke_width(font: Any, text: str, em_px: int = 480) -> float | None:
    """Mean stroke thickness in em via t = 2 * Area / Crofton 4-direction perimeter."""
    width_px = max(em_px * (len(text) + 2), 256)
    height_px = em_px * 3
    image = Image.new("L", (width_px, height_px), 0)
    draw = ImageDraw.Draw(image)
    draw.text((em_px // 2, int(em_px * 1.8)), text, fill=255, font=font, anchor="ls")
    array = np.asarray(image, dtype=np.float64) / 255.0
    area = float(array.sum())
    if area < 10.0:
        return None
    binary = (array >= 0.5).astype(np.int8)
    n_hv = float(np.abs(np.diff(binary, axis=0)).sum() + np.abs(np.diff(binary, axis=1)).sum())
    n_d1 = float(np.abs(binary[1:, 1:] - binary[:-1, :-1]).sum())
    n_d2 = float(np.abs(binary[1:, :-1] - binary[:-1, 1:]).sum())
    perimeter = (math.pi / 8.0) * (n_hv + (n_d1 + n_d2) / math.sqrt(2.0))
    if perimeter <= 0:
        return None
    return float((2.0 * area / perimeter) / float(em_px))


def _resolve_reference_font(
    registry: ReferenceFontRegistry,
    language: str,
    spec: str | None,
) -> ReferenceFont | None:
    if spec:
        path = Path(spec).expanduser()
        if path.is_file():
            try:
                font = TTFont(path, fontNumber=0, lazy=True, recalcTimestamp=False)
                try:
                    family = font["name"].getDebugName(1) or path.stem
                finally:
                    font.close()
            except Exception as error:
                raise BenchmarkError(f"invalid {language} reference font {spec!r}: {error}") from error
            return ReferenceFont(family=family, path=path.resolve(), index=0)
        try:
            record = registry.get_record(spec)
        except Exception:
            record = None
        if record is None:
            needle = spec.strip().lower()
            for descriptor in registry.list_fonts()[language]:
                if descriptor.get("id") == spec or str(descriptor.get("family", "")).lower() == needle:
                    record = registry.get_record(descriptor["id"])
                    break
        if record is None:
            raise BenchmarkError(f"unknown {language} reference font: {spec!r}")
    else:
        record_id = registry.default_font_id(language)
        if record_id is None:
            return None
        record = registry.get_record(record_id)
    public = record.get("public", {})
    family = public.get("family") or record.get("family") or record.get("id")
    if record.get("bytes") is not None:
        return ReferenceFont(family=family, data=bytes(record["bytes"]), index=int(record.get("index", 0)))
    path = record.get("path")
    if path is None:
        return None
    return ReferenceFont(
        family=family,
        path=Path(path).resolve(),
        index=int(record.get("index", 0)),
    )


def _reference_visuals(reference: ReferenceFont, words: Sequence[str], px: int) -> dict[str, float] | None:
    try:
        font = reference.pil_font(px)
    except Exception:
        return None
    measured = [raster_ink_metrics(font, word, px) for word in words]
    clean = [item for item in measured if item]
    if not clean:
        return None
    return {
        "yMin": statistics.fmean(item["yMin"] for item in clean),
        "yMax": statistics.fmean(item["yMax"] for item in clean),
        "bboxCy": statistics.fmean(item["bboxCy"] for item in clean),
        "inkCy": statistics.fmean(item["inkCy"] for item in clean),
        "visualCy": statistics.fmean(item["visualCy"] for item in clean),
    }


def _pixel_weight_map() -> dict[int, float]:
    weights: dict[int, float] = {}
    for css_size, size_weight in CSS_SIZES.items():
        for dpr, dpr_weight in DPR_WEIGHTS.items():
            px = round(css_size * dpr)
            weights[px] = weights.get(px, 0.0) + size_weight * dpr_weight
    total = sum(weights.values()) or 1.0
    return {px: weight / total for px, weight in sorted(weights.items())}


def weighted_p90(samples: Sequence[tuple[float, float]]) -> float | None:
    """Return the weighted 90th percentile, normalizing sample weights."""
    if not samples:
        return None
    ordered = sorted(samples, key=lambda pair: pair[1])
    total = sum(weight for weight, _ in ordered)
    if total <= 0:
        return round(ordered[-1][1], 4)
    threshold = 0.9 * total
    cumulative = 0.0
    for weight, value in ordered:
        cumulative += weight
        if cumulative + 1e-12 >= threshold:
            return round(value, 4)
    return round(ordered[-1][1], 4)


def _prepare_reference_raster(
    latin_ref: ReferenceFont | None,
    chinese_ref: ReferenceFont | None,
    em_px: int,
) -> dict[str, Any]:
    reference_strokes: dict[str, Any] = {"latin": None, "cjk": None}
    if latin_ref is not None:
        try:
            ref_font = latin_ref.pil_font(em_px)
            reference_strokes["latin"] = summarize(
                value
                for char in LATIN_STROKE_CHARS
                if (value := morphological_stroke_width(ref_font, char, em_px)) is not None
            )
        except Exception:
            reference_strokes["latin"] = None
    if chinese_ref is not None:
        try:
            ref_font = chinese_ref.pil_font(em_px)
            reference_strokes["cjk"] = summarize(
                value
                for char in CJK_STROKE_CHARS
                if (value := morphological_stroke_width(ref_font, char, em_px)) is not None
            )
        except Exception:
            reference_strokes["cjk"] = None

    px_weights = _pixel_weight_map()
    ref_cache: dict[int, dict[str, dict[str, float] | None]] = {}
    for px in px_weights:
        ref_cache[px] = {
            "zh": _reference_visuals(chinese_ref, UI_ZH_WORDS, px) if chinese_ref else None,
            "en": _reference_visuals(latin_ref, UI_EN_WORDS, px) if latin_ref else None,
        }
    return {"strokes": reference_strokes, "pxWeights": px_weights, "refCache": ref_cache}


def measure_raster(
    engine: CalibrationEngine,
    variant: str,
    icons: Sequence[str],
    params: dict[str, Any],
    latin_ref: ReferenceFont | None,
    chinese_ref: ReferenceFont | None,
    em_px: int,
    include_raster: bool,
    reference_raster: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if not include_raster:
        return {"available": False, "reason": "disabled by --no-raster"}
    reason = _raster_available()
    if reason:
        return {"available": False, "reason": reason}
    pua_bytes, pua = build_pua_font(engine, variant, icons, params)
    high_font = ImageFont.truetype(BytesIO(pua_bytes), size=em_px)
    icon_ink = []
    icon_stroke = []
    for name in icons:
        text = pua[name]
        ink = raster_ink_metrics(high_font, text, em_px)
        if ink:
            icon_ink.append({"name": name, **ink})
        stroke = morphological_stroke_width(high_font, text, em_px)
        if stroke is not None:
            icon_stroke.append(stroke)

    prepared = reference_raster or _prepare_reference_raster(latin_ref, chinese_ref, em_px)
    strokes: dict[str, Any] = {
        "icons": summarize(icon_stroke),
        "latin": prepared["strokes"]["latin"],
        "cjk": prepared["strokes"]["cjk"],
        "croftonDirections": 4,
    }
    px_weights = prepared["pxWeights"]
    ref_cache = prepared["refCache"]

    rows = []
    weighted = {
        "downZh": 0.0,
        "upZh": 0.0,
        "downEn": 0.0,
        "upEn": 0.0,
        "topOverZh": 0.0,
        "bottomUnderZh": 0.0,
    }
    sag_zh_px: list[tuple[float, float]] = []
    sag_en_px: list[tuple[float, float]] = []
    has_zh = any(entry["zh"] is not None for entry in ref_cache.values())
    has_en = any(entry["en"] is not None for entry in ref_cache.values())
    for px, weight in px_weights.items():
        try:
            icon_font = ImageFont.truetype(BytesIO(pua_bytes), size=px)
        except Exception:
            break
        icon_measurements = []
        for name in icons:
            item = raster_ink_metrics(icon_font, pua[name], px)
            if item:
                icon_measurements.append(item)
        if not icon_measurements:
            continue
        icon_mean = {
            key: statistics.fmean(item[key] for item in icon_measurements)
            for key in ("yMin", "yMax", "bboxCy", "inkCy", "visualCy")
        }
        ref_zh = ref_cache[px]["zh"]
        ref_en = ref_cache[px]["en"]
        if ref_zh is not None:
            for item in icon_measurements:
                delta = item["visualCy"] - ref_zh["visualCy"]
                if delta < 0:
                    weighted["downZh"] += weight * delta * delta / len(icon_measurements)
                else:
                    weighted["upZh"] += weight * delta * delta / len(icon_measurements)
                sag = max(0.0, -delta * px)
                sag_zh_px.append((weight / len(icon_measurements), sag))
                weighted["topOverZh"] += weight * max(0.0, item["yMax"] - ref_zh["yMax"]) ** 2 / len(icon_measurements)
                weighted["bottomUnderZh"] += weight * max(0.0, ref_zh["yMin"] - item["yMin"]) ** 2 / len(icon_measurements)
        if ref_en is not None:
            for item in icon_measurements:
                delta = item["visualCy"] - ref_en["visualCy"]
                if delta < 0:
                    weighted["downEn"] += weight * delta * delta / len(icon_measurements)
                else:
                    weighted["upEn"] += weight * delta * delta / len(icon_measurements)
                sag_en_px.append((weight / len(icon_measurements), max(0.0, -delta * px)))
        for css_size in CSS_SIZES:
            for dpr in DPR_WEIGHTS:
                if round(css_size * dpr) != px:
                    continue
                rows.append(
                    {
                        "cssSize": css_size,
                        "dpr": dpr,
                        "devicePx": px,
                        "weight": round(CSS_SIZES[css_size] * DPR_WEIGHTS[dpr], 6),
                        "iconVisualCy": round(icon_mean["visualCy"], 6),
                        "iconBboxCy": round(icon_mean["bboxCy"], 6),
                        "iconInkCy": round(icon_mean["inkCy"], 6),
                        "zhVisualCy": round(ref_zh["visualCy"], 6) if ref_zh else None,
                        "enVisualCy": round(ref_en["visualCy"], 6) if ref_en else None,
                        "zhSagEm": round(icon_mean["visualCy"] - ref_zh["visualCy"], 6) if ref_zh else None,
                        "enSagEm": round(icon_mean["visualCy"] - ref_en["visualCy"], 6) if ref_en else None,
                    }
                )

    ui_raster_available = has_zh or has_en
    ui_raster = {
        "available": ui_raster_available,
        "reason": None if ui_raster_available else "no reference fonts discovered or provided",
        "cssSizes": dict(CSS_SIZES),
        "dprs": dict(DPR_WEIGHTS),
        "devicePixelSizes": [
            {"devicePx": px, "weight": round(weight, 6)}
            for px, weight in px_weights.items()
        ],
        "aggregate": {
            "downZh": round(weighted["downZh"], 8) if has_zh else None,
            "upZh": round(weighted["upZh"], 8) if has_zh else None,
            "downEn": round(weighted["downEn"], 8) if has_en else None,
            "upEn": round(weighted["upEn"], 8) if has_en else None,
            "topOverZh": round(weighted["topOverZh"], 8) if has_zh else None,
            "bottomUnderZh": round(weighted["bottomUnderZh"], 8) if has_zh else None,
            "zhSagP90Px": weighted_p90(sag_zh_px),
            "enSagP90Px": weighted_p90(sag_en_px),
        },
        "rows": rows,
    }
    return {
        "available": True,
        "emPx": em_px,
        "iconInk": {
            "visualCy": summarize(item["visualCy"] for item in icon_ink),
            "bboxCy": summarize(item["bboxCy"] for item in icon_ink),
            "inkCy": summarize(item["inkCy"] for item in icon_ink),
            "yMin": summarize(item["yMin"] for item in icon_ink),
            "yMax": summarize(item["yMax"] for item in icon_ink),
        },
        "strokeThickness": strokes,
        "uiRaster": ui_raster,
    }


def run_benchmark(
    engine: CalibrationEngine,
    candidates: Sequence[dict[str, Any]],
    icons: Sequence[str] = SAMPLE_ICONS,
    variant: str = "outlined",
    latin_font: str | None = None,
    chinese_font: str | None = None,
    raster: bool = True,
    em_px: int = 480,
    require_raster: bool = False,
) -> dict[str, Any]:
    if em_px < MIN_EM_PX:
        raise BenchmarkError(f"--em-px must be at least {MIN_EM_PX}")
    if em_px > MAX_EM_PX:
        raise BenchmarkError(f"--em-px must be at most {MAX_EM_PX}")
    icons = list(icons)
    engine.validate_icons(variant, icons)
    latin_ref = None
    chinese_ref = None
    reference_raster = None
    if raster:
        registry = ReferenceFontRegistry()
        latin_ref = _resolve_reference_font(registry, "latin", latin_font)
        chinese_ref = _resolve_reference_font(registry, "cjk", chinese_font)
        if require_raster:
            reason = _raster_available()
            if reason:
                raise BenchmarkError(reason)
            if latin_ref is None or chinese_ref is None:
                missing = [
                    language
                    for language, reference in (("latin", latin_ref), ("cjk", chinese_ref))
                    if reference is None
                ]
                raise BenchmarkError(
                    f"--require-raster needs reference fonts; missing: {', '.join(missing)}"
                )
        if _raster_available() is None:
            reference_raster = _prepare_reference_raster(latin_ref, chinese_ref, em_px)
    results = []
    for candidate in candidates:
        params = candidate["parameters"]
        vector = measure_vector(engine, variant, icons, params)
        raster_result = measure_raster(
            engine,
            variant,
            icons,
            params,
            latin_ref,
            chinese_ref,
            em_px,
            raster,
            reference_raster,
        )
        results.append(
            {
                **candidate,
                "vector": vector,
                "raster": raster_result,
            }
        )
    return {
        "tool": "material-symbols-baseline-benchmark",
        "variant": variant,
        "sampleIcons": icons,
        "referenceFonts": {
            "latin": latin_ref.describe() if latin_ref else None,
            "cjk": chinese_ref.describe() if chinese_ref else None,
        },
        "rasterRenderer": {
            "available": _raster_available() is None,
            "reason": _raster_available(),
        },
        "candidates": results,
    }


def _fmt(value: Any, digits: int = 4) -> str:
    if value is None:
        return "n/a"
    if isinstance(value, float):
        return f"{value:.{digits}f}".rstrip("0").rstrip(".")
    return str(value)


def format_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Material Symbols Baseline Benchmark",
        "",
        f"- Variant: `{report['variant']}`",
        f"- Sample icons: {len(report['sampleIcons'])}",
        f"- Raster renderer: {report['rasterRenderer']['available']}",
    ]
    for language in ("latin", "cjk"):
        reference = report["referenceFonts"].get(language)
        lines.append(
            f"- Reference {language}: "
            + (f"{reference['family']}" if reference else "not available")
        )
    if report["rasterRenderer"]["reason"]:
        lines.append(f"- Raster note: {report['rasterRenderer']['reason']}")
    lines.extend(
        [
            "",
            "| Candidate | scale | targetCy | effectiveCy | height mean (em) | width mean (em) | ink cy mean | stroke mean (em) | zh sag p90 (px) | en sag p90 (px) |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for candidate in report["candidates"]:
        vector_summary = candidate["vector"]["summary"]
        raster = candidate["raster"]
        ink_cy = None
        stroke = None
        zh_sag = None
        en_sag = None
        if raster.get("available"):
            ink = raster.get("iconInk", {}).get("visualCy")
            ink_cy = ink["mean"] if ink else None
            stroke_summary = raster.get("strokeThickness", {}).get("icons")
            stroke = stroke_summary["mean"] if stroke_summary else None
            aggregate = raster.get("uiRaster", {}).get("aggregate", {})
            zh_sag = aggregate.get("zhSagP90Px")
            en_sag = aggregate.get("enSagP90Px")
        lines.append(
            "| "
            + " | ".join(
                [
                    str(candidate["name"]),
                    _fmt(candidate["scale"]),
                    _fmt(candidate["targetCy"], 6),
                    _fmt(candidate["effectiveCy"], 6),
                    _fmt(vector_summary["height"]["mean"] if vector_summary["height"] else None),
                    _fmt(vector_summary["width"]["mean"] if vector_summary["width"] else None),
                    _fmt(ink_cy),
                    _fmt(stroke),
                    _fmt(zh_sag),
                    _fmt(en_sag),
                ]
            )
            + " |"
        )
    for candidate in report["candidates"]:
        raster = candidate["raster"]
        if raster.get("available"):
            ui = raster.get("uiRaster", {})
            if not ui.get("available"):
                lines.extend(
                    [
                        "",
                        f"{candidate['name']}: UI raster comparison unavailable ({ui.get('reason')})",
                    ]
                )
        elif raster.get("reason") and raster.get("reason") != "disabled by --no-raster":
            lines.extend(
                [
                    "",
                    f"{candidate['name']}: raster unavailable ({raster.get('reason')})",
                ]
            )
    return "\n".join(lines) + "\n"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--preset",
        action="append",
        default=[],
        help="benchmark preset(s): mixed, cjk, latin, upstream (repeatable or comma-separated)",
    )
    parser.add_argument("--scale", type=float, help="custom candidate scale")
    parser.add_argument("--target-cy", type=float, help="custom candidate targetCy")
    parser.add_argument("--variant", default="outlined", help="font variant (default: outlined)")
    parser.add_argument(
        "--icons",
        default="",
        help="comma-separated icon names (default: fixed 30-icon UI sample)",
    )
    parser.add_argument("--latin-font", help="reference Latin font path, id, or family")
    parser.add_argument("--chinese-font", help="reference CJK font path, id, or family")
    parser.add_argument("--em-px", type=int, default=480, help="high-resolution raster em size")
    parser.add_argument("--no-raster", action="store_true", help="vector measurements only")
    parser.add_argument(
        "--require-raster",
        action="store_true",
        help="fail instead of degrading when raster renderer or reference fonts are unavailable",
    )
    parser.add_argument(
        "--format",
        choices=("markdown", "json"),
        default="markdown",
        help="output format (default: markdown)",
    )
    parser.add_argument("--output", help="write output to a file instead of stdout")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    preset_names: list[str] = []
    for raw in args.preset:
        preset_names.extend(part.strip() for part in raw.split(",") if part.strip())
    try:
        candidates = build_candidates(preset_names, args.scale, args.target_cy)
        icons = (
            [name.strip() for name in args.icons.split(",") if name.strip()]
            if args.icons
            else list(SAMPLE_ICONS)
        )
        if args.em_px < MIN_EM_PX:
            raise BenchmarkError(f"--em-px must be at least {MIN_EM_PX}")
        if args.em_px > MAX_EM_PX:
            raise BenchmarkError(f"--em-px must be at most {MAX_EM_PX}")
        repo_root = Path(__file__).resolve().parents[2]
        engine = CalibrationEngine(repo_root / "assets")
        report = run_benchmark(
            engine,
            candidates,
            icons=icons,
            variant=args.variant,
            latin_font=args.latin_font,
            chinese_font=args.chinese_font,
            raster=not args.no_raster,
            em_px=args.em_px,
            require_raster=args.require_raster,
        )
    except (BenchmarkError, engine_module.CalibrationError, fonts_module.FontError) as error:
        print(f"benchmark: {error}", file=sys.stderr)
        return 2
    text = (
        json.dumps(report, indent=2, ensure_ascii=False) + "\n"
        if args.format == "json"
        else format_markdown(report)
    )
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
