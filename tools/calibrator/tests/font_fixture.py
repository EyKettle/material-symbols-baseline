"""Small synthetic TrueType fonts used by the calibrator test suite."""

from __future__ import annotations

from io import BytesIO

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTCollection, TTFont


def _box_glyph(x_min: int, y_min: int, x_max: int, y_max: int):
    pen = TTGlyphPen(None)
    pen.moveTo((x_min, y_min))
    pen.lineTo((x_min, y_max))
    pen.lineTo((x_max, y_max))
    pen.lineTo((x_max, y_min))
    pen.closePath()
    return pen.glyph()


def build_test_font_bytes(
    *,
    family: str = "Calibrator Fixture",
    include_cjk: bool = False,
    flavor: str | None = None,
    a_advance: int = 660,
) -> bytes:
    upem = 1000
    glyph_order = [".notdef", "space", "A", "H", "x"]
    glyphs = {
        ".notdef": _box_glyph(50, 0, 450, 700),
        "space": _box_glyph(0, 0, 0, 0),
        "A": _box_glyph(20, 0, 600, 717),
        "H": _box_glyph(30, 0, 610, 714),
        "x": _box_glyph(40, 0, 500, 536),
    }
    metrics = {
        ".notdef": (500, 50),
        "space": (250, 0),
        "A": (a_advance, 20),
        "H": (668, 30),
        "x": (560, 40),
    }
    cmap = {32: "space", 65: "A", 72: "H", 120: "x"}
    if include_cjk:
        glyph_order.append("guo")
        glyphs["guo"] = _box_glyph(86, -80, 914, 795)
        metrics["guo"] = (1000, 86)
        cmap[0x56FD] = "guo"

    builder = FontBuilder(upem, isTTF=True)
    builder.setupGlyphOrder(glyph_order)
    builder.setupCharacterMap(cmap)
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics(metrics)
    builder.setupHorizontalHeader(ascent=1069, descent=-293, lineGap=0)
    builder.setupNameTable({"familyName": family, "styleName": "Regular"})
    builder.setupOS2(
        version=4,
        sTypoAscender=1069,
        sTypoDescender=-293,
        sTypoLineGap=0,
        usWinAscent=1069,
        usWinDescent=293,
        sxHeight=536,
        sCapHeight=714,
    )
    builder.setupPost()
    font = builder.font
    if flavor:
        font.flavor = flavor
    output = BytesIO()
    font.save(output)
    return output.getvalue()


def build_dual_ttc_bytes() -> bytes:
    """Build a two-face TTC whose faces differ in the A advance width."""
    first = build_test_font_bytes(family="Dual Face Zero", a_advance=400)
    second = build_test_font_bytes(family="Dual Face One", a_advance=1800)
    collection = TTCollection()
    collection.fonts = [
        TTFont(BytesIO(first), recalcTimestamp=False),
        TTFont(BytesIO(second), recalcTimestamp=False),
    ]
    output = BytesIO()
    collection.save(output)
    return output.getvalue()
