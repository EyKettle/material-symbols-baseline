#!/usr/bin/env python3
"""Correct Material Symbols metrics so icons align with text."""
import json
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

DX, DY = -80, -135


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

    for name in font.getGlyphOrder():
        if name in skip:
            continue
        glyph = font["glyf"][name]
        # A composite glyph references component coordinates.
        # Translating it here would leave its components unmoved.
        assert glyph.numberOfContours >= 0, f"composite glyph: {name}"
        if glyph.numberOfContours > 0:
            glyph.coordinates.translate((DX, DY))
            glyph.recalcBounds(font["glyf"])
        advance, lsb = font["hmtx"][name]
        if advance == 960:
            font["hmtx"][name] = (800, lsb + DX)

    font["hhea"].ascent = 745
    font["hhea"].descent = -55
    font["hhea"].lineGap = 0
    os2 = font["OS/2"]
    os2.sTypoAscender = 745
    os2.sTypoDescender = -55
    os2.sTypoLineGap = 0
    # usWin is the Windows clipping box.
    # It covers glyphs extending into the padding area
    # (measured extremes 825 / -149).
    os2.usWinAscent = 825
    os2.usWinDescent = 149
    os2.sCapHeight = 690
    # Ink center sits 345 units above the baseline, half of 690,
    # so vertical-align: middle lands on it.
    os2.sxHeight = 690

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
