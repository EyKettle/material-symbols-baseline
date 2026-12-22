#!/usr/bin/env python3
"""Generate icon name data and TypeScript union from corrected fonts."""
import json
import sys
from collections import defaultdict
from pathlib import Path

from fontTools.ttLib import TTFont

VARIANTS = ("outlined", "rounded", "sharp")


def ligature_data(font: TTFont, glyph_map: dict) -> dict:
    cmap = font.getBestCmap()
    glyph_chars = defaultdict(list)
    for codepoint, glyph in cmap.items():
        glyph_chars[glyph].append(chr(codepoint))

    def component_char(glyph: str) -> str:
        chars = glyph_chars.get(glyph, [])
        for char in chars:
            if char.islower():
                return char
        return chars[0] if chars else "?"

    ligature_texts = defaultdict(list)
    fill_map = {}
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for subtable in lookup.SubTable:
            ext = getattr(subtable, "ExtSubTable", subtable)
            ligatures = getattr(ext, "ligatures", None)
            if ligatures:
                for first, entries in ligatures.items():
                    for ligature in entries:
                        components = (first,) + tuple(ligature.Component)
                        text = "".join(component_char(g) for g in components)
                        ligature_texts[ligature.LigGlyph].append(text)
            mapping = getattr(ext, "mapping", None)
            if mapping and isinstance(mapping, dict):
                for base, replacement in mapping.items():
                    if replacement.endswith(".fill"):
                        fill_map[base] = replacement

    data = {}
    for glyph, texts in ligature_texts.items():
        base = glyph_map[glyph]
        fill_glyph = fill_map.get(glyph)
        fill = glyph_map.get(fill_glyph) if fill_glyph else None
        for text in texts:
            data[text] = [base, fill]
    return dict(sorted(data.items()))


def main(assets: Path, types_out: Path) -> None:
    names = None
    for variant in VARIANTS:
        font = TTFont(assets / f"material-symbols-{variant}.woff2")
        glyph_map = json.loads((assets / f"icon-glyphs-{variant}.json").read_text())
        data = ligature_data(font, glyph_map)
        if names is None:
            names = set(data)
        elif names != set(data):
            raise SystemExit(f"icon names differ for {variant}")
        (assets / f"icon-data-{variant}.json").write_text(
            json.dumps(data, separators=(",", ":"), ensure_ascii=False)
        )
        print(f"{variant}: {len(data)} names")

    quoted = " |\n  ".join(f"'{name}'" for name in sorted(names))
    types_out.write_text(f"export type IconName =\n  {quoted};\n")
    print(f"{types_out}: {len(names)} names")


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        print("Usage: generate-icon-data.py <assets-dir> <icon-names.d.ts>")
        raise SystemExit(0 if len(sys.argv) > 2 else 2)
    main(Path(sys.argv[1]), Path(sys.argv[2]))
