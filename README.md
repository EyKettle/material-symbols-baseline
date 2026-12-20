# material-symbols-baseline

English | [中文](README.zh-Hans.md)

Material Symbols corrected to align with text baseline and cap height.
No container discipline, no CSS compensation.

## The problem

Material Symbols glyphs are drawn in the center of a 960 unitsPerEm canvas.
The live area is the middle 800x800, with 80 units of padding on each side.
Ink height is 83.3% of the font size, and the ink bottom floats 80 units above the baseline.
Font metrics are ascent 1056, descent -96, cap-height 960.

The ink is centered in the line box, not on the baseline.
Inside a flex container that centers the line box, icons look aligned.
Inline with text, they drift: at 64px, the `info` ink top sits 14.5px above the cap top of `N`, and its bottom floats 6px above the baseline.
The official design guidance tells designers to shift the symbol baseline down by about 11.5% of the type size.
Google's own pages rely on container discipline: a flex wrapper, `align-items: center`, and `min-height: fit-content` so the box grows to line-box height.
That works in most cases, but not inline with text.

## The correction

`scripts/correct-font.py` rewrites the font file itself with fontTools.

- Every icon glyph is translated by (-80, -135), with no scaling.
- Ink keeps its 800-unit height, slightly larger than cap height.
- The visual center of the ink coincides with the cap center.
- Advance width goes from 960 to 800.
- Metrics are set to the real ink: ascent 745, descent -55, cap-height 690.
- `usWinAscent`/`usWinDescent` cover glyphs that extend into the padding area (825/149).
- Ligature component glyphs are excluded by reading the GSUB ligature table, not by character set.
  Component glyph names are not characters (`digit_zero`, `underscore`), so character-set exclusion silently shifts digits and underscores below the baseline.

Variable axes (FILL, GRAD, opsz, wght) are preserved.
At scale 1.0, gvar deltas need no adjustment.

Measured at 64px against a system-font capital A (ink 46px, on the baseline):
`info` ink is 50px above and 4px below the baseline, center 23px above it, matching A.
`article` ink is 47px above and 1px below, same center.

## Usage

Corrected fonts and glyph maps are in `assets/` for the outlined, rounded, and sharp variants.

CSS needs no alignment compensation:

```css
@font-face {
  font-family: "Material Symbols Baseline Outlined";
  font-weight: 100 700;
  font-display: block;
  src: url("/assets/icon-font.woff2") format("woff2");
}

span.icon {
  font-size: 1em;
  font-weight: inherit;
}
span.icon::before {
  content: attr(data-icon);
  font-family: "Material Symbols Baseline Outlined";
}
```

> [!WARNING]
> Do not copy the official class verbatim.
> Its `font-size: 24px` breaks the size relationship with text, and its `font-weight: normal` blocks weight inheritance, so icons next to bold text stay thin.

## Subsetting

`scripts/vite-plugin.mjs` subsets the corrected font at build time by glyph ID, using harfbuzzjs.
Dependencies: `harfbuzzjs`, `fontverter`.

Two facts make naive subsetting fail:

- Material Symbols ligatures live in the `rlig` and `rclt` features, not `liga`.
  Keeping only `liga` deletes every ligature rule and icons degrade to stretched letters.
- Text-based subsetting with layout closure drags in every icon composed of the same letters (2.2MB for a handful of icons).
  Without closure, ligature glyphs are dropped.
  Subsetting by glyph ID with `NO_LAYOUT_CLOSURE` avoids both.

Measured: 9 icons subset to 9836 bytes, 33 glyphs, all four variable axes intact.
Dev mode serves the full corrected font at the same URL, so any icon can be tried without registering usage first.

```js
import { iconFont } from "./scripts/vite-plugin.mjs"

export default {
  plugins: [
    iconFont({
      srcDir: "./src",
      fontPath: "./assets/material-symbols-outlined.woff2",
      glyphMapPath: "./assets/icon-glyphs-outlined.json",
    }),
  ],
}
```

The plugin scans source files for `<Icon id="...">` by default.
Pass a custom `pattern` if your usage shape differs.

## Regenerating

```sh
pip install fonttools brotli
python3 scripts/fetch-upstream.py /tmp/upstream
python3 scripts/correct-font.py outlined /tmp/upstream/outlined.woff2 assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/verify-font.py outlined assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
```

Repeat per variant (`rounded`, `sharp`).
The fetch prints the upstream gstatic version per variant; record it with the release.

## License

Material Symbols is licensed under Apache 2.0 by Google.
The corrected fonts in `assets/` are modified versions; copyright notices are retained in the font name tables.
Scripts in this repository are Apache 2.0 as well.
