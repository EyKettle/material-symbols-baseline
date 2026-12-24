#!/usr/bin/env python3
"""Correct Material Symbols metrics so icons align with text."""
import json
import math
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

SCALE = 1.2
DX, DY = -96, -214
ADVANCE = 960


def round_half_up(value: float) -> int:
    return int(math.floor(value + 0.5))


def ligature_components(font):
    components = set()
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for subtable in lookup.SubTable:
            ext = getattr(subtable, "ExtSubTable", subtable)
            ligatures = getattr(ext, "ligatures", None)
            if ligatures:
                for first, lst in ligatures.items():
                    components.add(first)
                    for lig in lst:
                        components.update(lig.Component)
    return components


def rename(font, variant: str) -> None:
    family = f"Material Symbols Baseline {variant.capitalize()}"
    postscript = family.replace(" ", "")
    name = font["name"]
    for record in name.names:
        if record.nameID == 1:
            record.string = family
        elif record.nameID == 4:
            record.string = family
        elif record.nameID == 3:
            # Unique ID is "version;vendor;postscript-name".
            # Its last segment must follow the rename,
            # or both fonts claim one ID.
            record.string = record.toUnicode().rsplit(";", 1)[0] + ";" + postscript
        elif record.nameID == 6:
            record.string = postscript
        elif record.nameID == 16:
            record.string = family


def correct(src: Path, dst: Path, map_dst: Path, variant: str) -> None:
    # Keep the upstream head.modified so identical inputs produce identical
    # WOFF2 bytes; otherwise every run changes the timestamp and checksum.
    font = TTFont(src, recalcTimestamp=False)
    skip = ligature_components(font) | {".notdef", "CR", "space", "uni00A0", "period"}

    gvar = font.get("gvar")
    for name in font.getGlyphOrder():
        if name in skip:
            continue
        glyph = font["glyf"][name]
        # A composite glyph references component coordinates.
        # Translating it here would leave its components unmoved.
        assert glyph.numberOfContours >= 0, f"composite glyph: {name}"
        if glyph.numberOfContours > 0:
            coordinates = glyph.coordinates
            for index in range(len(coordinates)):
                x, y = coordinates[index]
                coordinates[index] = (
                    round_half_up(x * SCALE + DX),
                    round_half_up(y * SCALE + DY),
                )
            glyph.recalcBounds(font["glyf"])

        _, lsb = font["hmtx"][name]
        font["hmtx"][name] = (ADVANCE, round_half_up(lsb * SCALE + DX))

        if gvar is not None and name in gvar.variations:
            for variation in gvar.variations[name]:
                coordinates = variation.coordinates
                if not coordinates:
                    continue
                # The trailing four phantom points keep their original values.
                contour_count = max(0, len(coordinates) - 4)
                updated = list(coordinates)
                changed = False
                for index in range(contour_count):
                    delta = coordinates[index]
                    if delta is None:
                        continue
                    scaled = (
                        round_half_up(delta[0] * SCALE),
                        round_half_up(delta[1] * SCALE),
                    )
                    if scaled != delta:
                        updated[index] = scaled
                        changed = True
                if changed:
                    variation.coordinates = updated

    font["hhea"].ascent = 842
    font["hhea"].descent = -118
    font["hhea"].lineGap = 0
    os2 = font["OS/2"]
    os2.sTypoAscender = 842
    os2.sTypoDescender = -118
    os2.sTypoLineGap = 0
    # usWin is the Windows clipping box over the measured glyph extremes.
    os2.usWinAscent = 968
    os2.usWinDescent = 231
    os2.sCapHeight = 724
    # Ink center sits 362 units above the baseline, half of 724,
    # so vertical-align: middle lands on it.
    os2.sxHeight = 724

    rename(font, variant)

    font.flavor = "woff2"
    dst.parent.mkdir(parents=True, exist_ok=True)
    font.save(dst)

    order = font.getGlyphOrder()
    glyph_map = {name: i for i, name in enumerate(order) if name not in skip}
    map_dst.write_text(json.dumps(glyph_map))
    print(f"{dst}: {len(glyph_map)} icons")


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        print("Usage: correct-font.py <variant> <input.woff2> <output.woff2> <glyph-map.json>")
        raise SystemExit(0 if len(sys.argv) > 1 else 2)
    correct(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]), sys.argv[1])
