"""Read-only Material Symbols calibration engine.

The engine loads the corrected fonts from ``assets/``, recovers the upstream
960-UPM coordinates in memory, applies calibration parameters to a cached
micro-subset, and measures icon contours at arbitrary variable-axis locations.
"""
from __future__ import annotations

import json
import math
import threading
from io import BytesIO
from pathlib import Path
from typing import Any, Mapping, Sequence

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

VARIANTS = ("outlined", "rounded", "sharp")
BASE_SCALE = 1.2
BASE_DX = -96
BASE_DY = -214
MAX_ICONS = 64
SUBSET_CACHE_MAX_ICONS = 64

BASELINE_PARAMS: dict[str, float | int] = {
    "scale": BASE_SCALE,
    "dx": BASE_DX,
    "dy": BASE_DY,
    "advance": 960,
    "ascent": 842,
    "descent": -118,
    "lineGap": 0,
    "capHeight": 724,
    "xHeight": 724,
    "winAscent": 968,
    "winDescent": 231,
}

PARAM_LIMITS: dict[str, tuple[float, float]] = {
    "scale": (0.25, 4.0),
    "dx": (-2000.0, 2000.0),
    "dy": (-2000.0, 2000.0),
    "advance": (0.0, 4000.0),
    "ascent": (-1000.0, 4000.0),
    "descent": (-4000.0, 1000.0),
    "lineGap": (-1000.0, 2000.0),
    "capHeight": (0.0, 4000.0),
    "xHeight": (0.0, 4000.0),
    "winAscent": (0.0, 5000.0),
    "winDescent": (0.0, 5000.0),
}

AXIS_INFO: dict[str, dict[str, float]] = {
    "FILL": {"min": 0.0, "max": 1.0, "default": 0.0},
    "GRAD": {"min": -50.0, "max": 200.0, "default": 0.0},
    "opsz": {"min": 20.0, "max": 48.0, "default": 24.0},
    "wght": {"min": 100.0, "max": 700.0, "default": 400.0},
}

FIXED_SKIP_GLYPHS = {".notdef", "CR", "space", "uni00A0", "period"}
DEFAULT_ICON_NAMES = ("square", "info", "home")


class CalibrationError(ValueError):
    """Base error carrying a stable API error code."""

    code = "invalid_request"


class UnknownVariantError(CalibrationError):
    code = "unknown_variant"


class UnknownIconError(CalibrationError):
    code = "unknown_icon"


class InvalidParameterError(CalibrationError):
    code = "invalid_parameter"


class InvalidAxisError(CalibrationError):
    code = "invalid_axis"


class IconLimitError(CalibrationError):
    code = "too_many_icons"


def round_half_up(value: float) -> int:
    """Round a numeric coordinate using the common half-up rule."""
    return int(math.floor(value + 0.5))


def _format_number(value: float) -> str:
    """Format a normalized path coordinate compactly."""
    text = f"{value:.4f}".rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def normalize_parameters(raw: Mapping[str, Any] | None = None) -> dict[str, float | int]:
    """Merge and validate calibration parameters against the baseline."""
    params: dict[str, float | int] = dict(BASELINE_PARAMS)
    if raw:
        for key, value in raw.items():
            if key not in BASELINE_PARAMS:
                raise InvalidParameterError(f"unknown parameter: {key}")
            if isinstance(value, bool):
                raise InvalidParameterError(f"{key} must be a number")
            if not isinstance(value, (int, float)):
                try:
                    value = float(value)
                except (TypeError, ValueError) as error:
                    raise InvalidParameterError(f"{key} must be a number") from error
            if not math.isfinite(float(value)):
                raise InvalidParameterError(f"{key} must be finite")
            low, high = PARAM_LIMITS[key]
            if not low <= float(value) <= high:
                raise InvalidParameterError(f"{key} must be between {low} and {high}")
            if key == "scale":
                params[key] = float(value)
            else:
                params[key] = int(value) if float(value).is_integer() else float(value)
    return params


def normalize_axes(raw: Mapping[str, Any] | None = None) -> dict[str, float | int]:
    """Merge and validate variable-axis coordinates."""
    axes: dict[str, float | int] = {
        tag: info["default"] for tag, info in AXIS_INFO.items()
    }
    if raw:
        for key, value in raw.items():
            if key not in AXIS_INFO:
                raise InvalidAxisError(f"unknown axis: {key}")
            if isinstance(value, bool):
                raise InvalidAxisError(f"{key} must be a number")
            try:
                number = float(value)
            except (TypeError, ValueError) as error:
                raise InvalidAxisError(f"{key} must be a number") from error
            if not math.isfinite(number):
                raise InvalidAxisError(f"{key} must be finite")
            info = AXIS_INFO[key]
            if not info["min"] <= number <= info["max"]:
                raise InvalidAxisError(
                    f"{key} must be between {info['min']} and {info['max']}"
                )
            axes[key] = int(number) if number.is_integer() else number
    return axes


def ligature_components(font: TTFont) -> set[str]:
    """Collect glyph names used as inputs to GSUB ligature substitutions."""
    components: set[str] = set()
    if "GSUB" not in font:
        return components
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for subtable in lookup.SubTable:
            extended = getattr(subtable, "ExtSubTable", subtable)
            ligatures = getattr(extended, "ligatures", None)
            if not ligatures:
                continue
            for first, entries in ligatures.items():
                components.add(first)
                for ligature in entries:
                    components.update(ligature.Component)
    return components


def measure_glyph_vector(
    glyph_set: Any,
    glyph_name: str,
    units_per_em: int,
    advance_units: float | None = None,
) -> dict[str, Any]:
    """Return normalized and design-unit outlines and bounds for one glyph."""
    glyph = glyph_set[glyph_name]
    bounds_pen = BoundsPen(glyph_set)
    glyph.draw(bounds_pen)
    raw_bounds = bounds_pen.bounds

    scale = 1.0 / units_per_em
    path_pen = SVGPathPen(glyph_set, ntos=_format_number)
    glyph.draw(TransformPen(path_pen, (scale, 0, 0, scale, 0, 0)))
    path = path_pen.getCommands()

    advance = advance_units if advance_units is not None else glyph.width
    result: dict[str, Any] = {
        "glyph": glyph_name,
        "unitsPerEm": units_per_em,
        "advance": round(advance * scale, 6),
        "advanceUnits": advance,
        "path": path,
    }
    if raw_bounds is None:
        result.update(
            {
                "bounds": None,
                "designBounds": None,
                "cy": None,
                "width": None,
                "height": None,
            }
        )
        return result

    x_min, y_min, x_max, y_max = raw_bounds
    design_bounds = {
        "xMin": x_min,
        "yMin": y_min,
        "xMax": x_max,
        "yMax": y_max,
    }
    normalized = {
        "xMin": round(x_min * scale, 6),
        "yMin": round(y_min * scale, 6),
        "xMax": round(x_max * scale, 6),
        "yMax": round(y_max * scale, 6),
    }
    width = normalized["xMax"] - normalized["xMin"]
    height = normalized["yMax"] - normalized["yMin"]
    center_y = (normalized["yMin"] + normalized["yMax"]) / 2
    result.update(
        {
            "bounds": {
                **normalized,
                "width": round(width, 6),
                "height": round(height, 6),
                "cy": round(center_y, 6),
            },
            "designBounds": design_bounds,
            "cy": round(center_y, 6),
            "width": round(width, 6),
            "height": round(height, 6),
        }
    )
    return result


def _is_baseline_parameters(params: Mapping[str, Any]) -> bool:
    """Return whether normalized parameters already match the static assets."""
    return all(
        float(params.get(key, BASELINE_PARAMS[key])) == float(value)
        for key, value in BASELINE_PARAMS.items()
    )


def _apply_parameters(font: TTFont, skip_glyphs: set[str], params: Mapping[str, Any]) -> None:
    """Transform non-component glyphs and metrics in place."""
    if _is_baseline_parameters(params):
        return
    scale = float(params["scale"])
    dx = float(params["dx"])
    dy = float(params["dy"])
    advance = round_half_up(float(params["advance"]))

    glyf = font["glyf"]
    hmtx = font["hmtx"]
    gvar = font.get("gvar")

    for name in font.getGlyphOrder():
        if name in skip_glyphs:
            continue
        glyph = glyf[name]
        if glyph.numberOfContours > 0 and getattr(glyph, "coordinates", None) is not None:
            coordinates = glyph.coordinates
            for index in range(len(coordinates)):
                x, y = coordinates[index]
                raw_x = (x - BASE_DX) / BASE_SCALE
                raw_y = (y - BASE_DY) / BASE_SCALE
                coordinates[index] = (
                    round_half_up(raw_x * scale + dx),
                    round_half_up(raw_y * scale + dy),
                )
            glyph.recalcBounds(glyf)

        _, stored_lsb = hmtx[name]
        raw_lsb = (stored_lsb - BASE_DX) / BASE_SCALE
        new_lsb = round_half_up(raw_lsb * scale + dx)
        hmtx[name] = (advance, new_lsb)

        if gvar is not None and scale != 1.0 and name in gvar.variations:
            for variation in gvar.variations[name]:
                coordinates = variation.coordinates
                if not coordinates:
                    continue
                contour_count = max(0, len(coordinates) - 4)
                updated = list(coordinates)
                changed = False
                for index in range(contour_count):
                    delta = coordinates[index]
                    if delta is None:
                        continue
                    scaled = (
                        round_half_up(delta[0] / BASE_SCALE * scale),
                        round_half_up(delta[1] / BASE_SCALE * scale),
                    )
                    if scaled != delta:
                        updated[index] = scaled
                        changed = True
                if changed:
                    variation.coordinates = updated

    hhea = font["hhea"]
    hhea.ascent = round_half_up(float(params["ascent"]))
    hhea.descent = round_half_up(float(params["descent"]))
    hhea.lineGap = round_half_up(float(params["lineGap"]))

    os2 = font["OS/2"]
    os2.sTypoAscender = hhea.ascent
    os2.sTypoDescender = hhea.descent
    os2.sTypoLineGap = hhea.lineGap
    os2.usWinAscent = round_half_up(float(params["winAscent"]))
    os2.usWinDescent = round_half_up(float(params["winDescent"]))
    os2.sCapHeight = round_half_up(float(params["capHeight"]))
    os2.sxHeight = round_half_up(float(params["xHeight"]))


class _VariantState:
    """Lazy asset state and micro-subset cache for one font variant."""

    def __init__(self, assets_dir: Path, variant: str) -> None:
        self.asset_path = assets_dir / f"material-symbols-{variant}.woff2"
        self.icon_data_path = assets_dir / f"icon-data-{variant}.json"
        self._icon_gid_map: dict[str, list[int | None]] | None = None
        self._icon_names: tuple[str, ...] | None = None
        self._glyph_order: list[str] | None = None
        self._icon_glyphs: dict[str, tuple[str, str | None]] | None = None
        self._skip_glyphs: set[str] | None = None
        self._full_ttf_bytes: bytes | None = None
        self._subset_icons: set[str] = set()
        self._subset_bytes: bytes | None = None
        self.lock = threading.RLock()

    @property
    def icon_gid_map(self) -> dict[str, list[int | None]]:
        if self._icon_gid_map is None:
            raw = json.loads(self.icon_data_path.read_text(encoding="utf-8"))
            self._icon_gid_map = {name: list(entry) for name, entry in raw.items()}
        return self._icon_gid_map

    @property
    def icon_names(self) -> tuple[str, ...]:
        if self._icon_names is None:
            self._icon_names = tuple(sorted(self.icon_gid_map))
        return self._icon_names

    def _load_full_assets(self) -> None:
        if self._full_ttf_bytes is not None:
            return
        if not self.asset_path.is_file():
            raise FileNotFoundError(f"missing font asset: {self.asset_path}")
        font = TTFont(self.asset_path, recalcTimestamp=False)
        self._glyph_order = font.getGlyphOrder()
        self._skip_glyphs = ligature_components(font) | set(FIXED_SKIP_GLYPHS)
        glyph_map: dict[str, tuple[str, str | None]] = {}
        for name, entry in self.icon_gid_map.items():
            base_gid = entry[0]
            fill_gid = entry[1] if len(entry) > 1 else None
            if base_gid is None or not 0 <= base_gid < len(self._glyph_order):
                raise ValueError(f"invalid base glyph id for icon {name!r}")
            base_name = self._glyph_order[base_gid]
            fill_name = None
            if fill_gid is not None:
                if not 0 <= fill_gid < len(self._glyph_order):
                    raise ValueError(f"invalid fill glyph id for icon {name!r}")
                fill_name = self._glyph_order[fill_gid]
            glyph_map[name] = (base_name, fill_name)
        self._icon_glyphs = glyph_map
        font.flavor = None
        buffer = BytesIO()
        font.save(buffer)
        self._full_ttf_bytes = buffer.getvalue()

    def icon_glyphs(self, icon_name: str) -> tuple[str, str | None]:
        self._load_full_assets()
        assert self._icon_glyphs is not None
        return self._icon_glyphs[icon_name]

    def ensure_subset(self, requested_icons: Sequence[str]) -> bytes:
        with self.lock:
            self._load_full_assets()
            assert self._full_ttf_bytes is not None
            assert self._icon_glyphs is not None
            wanted = set(requested_icons)
            if self._subset_bytes is not None and wanted <= self._subset_icons:
                return self._subset_bytes
            combined_icons = self._subset_icons | wanted
            if len(combined_icons) > SUBSET_CACHE_MAX_ICONS:
                combined_icons = wanted

            glyph_names: set[str] = set(self._skip_glyphs or set())
            for icon_name in combined_icons:
                base_name, fill_name = self._icon_glyphs[icon_name]
                glyph_names.add(base_name)
                if fill_name is not None:
                    glyph_names.add(fill_name)

            font = TTFont(BytesIO(self._full_ttf_bytes), recalcTimestamp=False)
            options = Options(
                layout_features=["rlig", "rclt"],
                layout_closure=False,
                glyph_names=True,
                notdef_outline=True,
            )
            subsetter = Subsetter(options=options)
            subsetter.populate(glyphs=glyph_names)
            subsetter.subset(font)
            font.flavor = None
            buffer = BytesIO()
            font.save(buffer)
            self._subset_bytes = buffer.getvalue()
            self._subset_icons = combined_icons
            return self._subset_bytes

    def build_transformed_font(
        self, icons: Sequence[str], params: Mapping[str, Any]
    ) -> TTFont:
        subset_bytes = self.ensure_subset(icons)
        font = TTFont(BytesIO(subset_bytes), recalcTimestamp=False)
        _apply_parameters(font, self._skip_glyphs or set(), params)
        return font

    def transformed_bytes(self, icons: Sequence[str], params: Mapping[str, Any]) -> bytes:
        font = self.build_transformed_font(icons, params)
        font.flavor = None
        buffer = BytesIO()
        font.save(buffer)
        return buffer.getvalue()


class CalibrationEngine:
    """Access to all variants without writing to repository assets."""

    def __init__(self, assets_dir: str | Path | None = None) -> None:
        if assets_dir is None:
            repo_root = Path(__file__).resolve().parents[2]
            assets_dir = repo_root / "assets"
        self.assets_dir = Path(assets_dir)
        self._variants: dict[str, _VariantState] = {}
        self._lock = threading.RLock()

    def _state(self, variant: str) -> _VariantState:
        if variant not in VARIANTS:
            raise UnknownVariantError(
                f"unknown variant {variant!r}; expected one of {', '.join(VARIANTS)}"
            )
        with self._lock:
            state = self._variants.get(variant)
            if state is None:
                state = _VariantState(self.assets_dir, variant)
                self._variants[variant] = state
            return state

    def icon_names(self, variant: str = "outlined") -> tuple[str, ...]:
        return self._state(variant).icon_names

    def icon_glyph_names(self, variant: str, icons: Sequence[str]) -> dict[str, str]:
        state = self._state(variant)
        return {name: state.icon_glyphs(name)[0] for name in icons}

    def validate_icons(self, variant: str, icons: Sequence[str]) -> list[str]:
        state = self._state(variant)
        cleaned: list[str] = []
        seen: set[str] = set()
        for raw_name in icons:
            name = str(raw_name).strip()
            if not name or name in seen:
                continue
            seen.add(name)
            cleaned.append(name)
        if not cleaned:
            raise UnknownIconError("at least one icon name is required")
        if len(cleaned) > MAX_ICONS:
            raise IconLimitError(f"at most {MAX_ICONS} icons are supported per request")
        known = set(state.icon_names)
        unknown = [name for name in cleaned if name not in known]
        if unknown:
            preview = ", ".join(unknown[:8])
            raise UnknownIconError(f"unknown icon name(s): {preview}")
        return cleaned

    def search_icons(
        self, query: str = "", limit: int = 50, variant: str = "outlined"
    ) -> dict[str, Any]:
        names = self.icon_names(variant)
        needle = query.strip().lower()
        if needle:
            matches = [name for name in names if needle in name]
            matches.sort(
                key=lambda name: (
                    0 if name == needle else 1 if name.startswith(needle) else 2,
                    name,
                )
            )
        else:
            matches = list(names)
        safe_limit = max(1, min(int(limit), 200))
        return {
            "query": query,
            "total": len(matches),
            "icons": matches[:safe_limit],
        }

    def axis_info(self) -> dict[str, dict[str, float]]:
        return {tag: dict(info) for tag, info in AXIS_INFO.items()}

    def defaults(self) -> dict[str, Any]:
        return {
            "variant": "outlined",
            "icons": list(DEFAULT_ICON_NAMES),
            "parameters": dict(BASELINE_PARAMS),
            "axes": {tag: info["default"] for tag, info in AXIS_INFO.items()},
            "latin": "A",
            "chinese": "国",
            "fontSize": 64,
        }

    def metadata(self) -> dict[str, Any]:
        names = self.icon_names("outlined")
        return {
            "variants": list(VARIANTS),
            "icons": list(names),
            "iconCount": len(names),
            "axes": self.axis_info(),
            "defaults": self.defaults(),
        }

    def transform_ttf(
        self,
        variant: str,
        icons: Sequence[str],
        parameters: Mapping[str, Any] | None = None,
    ) -> bytes:
        state = self._state(variant)
        clean_icons = self.validate_icons(variant, icons)
        params = normalize_parameters(parameters)
        return state.transformed_bytes(clean_icons, params)

    def measure_icons(
        self,
        variant: str,
        icons: Sequence[str],
        parameters: Mapping[str, Any] | None = None,
        axes: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        state = self._state(variant)
        clean_icons = self.validate_icons(variant, icons)
        params = normalize_parameters(parameters)
        normalized_axes = normalize_axes(axes)
        font = state.build_transformed_font(clean_icons, params)
        upem = int(font["head"].unitsPerEm)

        glyph_set = font.getGlyphSet(location=normalized_axes)
        hmtx = font["hmtx"]
        icon_items: list[dict[str, Any]] = []
        for icon_name in clean_icons:
            base_name, fill_name = state.icon_glyphs(icon_name)
            use_fill = normalized_axes["FILL"] >= 0.99 and fill_name is not None
            glyph_name = fill_name if use_fill else base_name
            measured = measure_glyph_vector(
                glyph_set,
                glyph_name,
                upem,
                hmtx[glyph_name][0],
            )
            measured.update(
                {
                    "name": icon_name,
                    "baseGlyph": base_name,
                    "fillGlyph": fill_name,
                    "fill": use_fill,
                }
            )
            icon_items.append(measured)

        hhea = font["hhea"]
        os2 = font["OS/2"]
        design_metrics = {
            "ascent": int(hhea.ascent),
            "descent": int(hhea.descent),
            "lineGap": int(hhea.lineGap),
            "capHeight": int(os2.sCapHeight),
            "xHeight": int(os2.sxHeight),
            "winAscent": int(os2.usWinAscent),
            "winDescent": int(os2.usWinDescent),
        }
        scale = 1.0 / upem
        normalized_metrics = {
            "ascent": round(design_metrics["ascent"] * scale, 6),
            "descent": round(design_metrics["descent"] * scale, 6),
            "lineGap": round(design_metrics["lineGap"] * scale, 6),
            "capHeight": round(design_metrics["capHeight"] * scale, 6),
            "xHeight": round(design_metrics["xHeight"] * scale, 6),
            "halfXHeight": round(design_metrics["xHeight"] * scale / 2, 6),
            "winAscent": round(design_metrics["winAscent"] * scale, 6),
            "winDescent": round(design_metrics["winDescent"] * scale, 6),
        }
        return {
            "variant": variant,
            "axes": normalized_axes,
            "parameters": params,
            "font": {
                "unitsPerEm": upem,
                "metrics": design_metrics,
                "normalized": normalized_metrics,
            },
            "icons": icon_items,
        }
