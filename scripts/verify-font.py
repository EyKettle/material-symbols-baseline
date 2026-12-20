#!/usr/bin/env python3
"""Verify a corrected font against the correction contract."""
import json
import sys
from pathlib import Path

from fontTools.ttLib import TTFont


def check(condition, message):
    if not condition:
        raise SystemExit(f"FAIL: {message}")


def verify(font_path: Path, map_path: Path, variant: str) -> None:
    font = TTFont(font_path)
    family = f"Material Symbols Baseline {variant.capitalize()}"

    check(font["hhea"].ascent == 745, f"hhea ascent {font['hhea'].ascent}")
    check(font["hhea"].descent == -55, f"hhea descent {font['hhea'].descent}")
    os2 = font["OS/2"]
    check((os2.usWinAscent, os2.usWinDescent) == (825, 149), "usWin box")
    check(os2.sCapHeight == 690 and os2.sxHeight == 690, "cap/x height")

    names = {r.nameID: r.toUnicode() for r in font["name"].names if r.platformID == 3}
    check(names.get(1) == family, f"family name {names.get(1)!r}")
    check(names.get(4) == family, f"full name {names.get(4)!r}")
    check(names.get(6) == family.replace(" ", ""), f"postscript name {names.get(6)!r}")
    check(names.get(3, "").endswith(";" + family.replace(" ", "")),
          f"unique ID {names.get(3)!r}")

    axes = {a.axisTag for a in font["fvar"].axes}
    check(axes == {"FILL", "GRAD", "opsz", "wght"}, f"axes {axes}")
    features = {r.FeatureTag for r in font["GSUB"].table.FeatureList.FeatureRecord}
    check({"rlig", "rclt"} <= features, f"features {features}")

    glyph_map = json.loads(map_path.read_text())
    check("home" in glyph_map, "home missing from glyph map")
    info = font["glyf"]["info"]
    check((info.xMin, info.xMax) == (0, 800), f"info x {info.xMin}..{info.xMax}")
    check((info.yMin, info.yMax) == (-55, 745), f"info y {info.yMin}..{info.yMax}")
    check(font["hmtx"]["info"][0] == 800, "info advance")

    print(f"{font_path}: OK, {len(glyph_map)} icons, family {family!r}")


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        print("Usage: verify-font.py <variant> <font.woff2> <glyph-map.json>")
        raise SystemExit(0 if len(sys.argv) > 1 else 2)
    verify(Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[1])
