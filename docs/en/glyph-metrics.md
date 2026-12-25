# Glyph Metrics and Baseline Calibration

English | [中文][zh-doc]

Material Symbols Baseline ships static WOFF2 fonts calibrated to the `mixed` preset (`scale = 1.2`, `targetCy = 362 / 960 ≈ 0.3771 em`) so inline icons share a visual center and optical weight with mixed Chinese and Latin text without wrapper elements or CSS offsets.
Consumers targeting single-script layouts or custom typography select `'cjk'`, `'latin'`, or `{ scale, targetCy }` through the Vite plugin `metrics` option, which derives the target font metrics in binary TrueType tables without re-encoding `gvar` variation deltas or bundling extra font files.

- [ Package overview ][readme]

[readme]: ../../README.md
[zh-doc]: ../zh-Hans/glyph-metrics.md
[ot-baselinetags]: https://learn.microsoft.com/en-us/typography/OpenType/spec/baselinetags
[ot-recom]: https://learn.microsoft.com/en-us/typography/OpenType/spec/recom
[gf-cjk-metrics]: https://googlefonts.github.io/gf-guide/metrics.html
[w3c-clreq]: https://www.w3.org/TR/clreq/
[w3c-css-inline]: https://www.w3.org/TR/css-inline-3/
[apple-sf-symbols]: https://developer.apple.com/design/human-interface-guidelines/sf-symbols

## Coordinate System and Static Transformation

Upstream Material Symbols variable fonts draw every icon on a `960` `unitsPerEm` (`UPM`) canvas corresponding to a `24dp` design grid (`1dp = 40` font units, `0.5dp = 20` font units).
The active icon frame occupies `[80, 880]` on both axes (`800 × 800` units, geometric center `(480, 480)`): `20dp` circular and badge glyphs (`info`, `circle`) span `800` units (`0.8333 em` at `scale = 1.0`), `18dp` square glyphs (`square`, `home`) span `[120, 840]` (`720` units, `0.7500 em`), and upstream global vertical metrics sit at `ascent = 1056`, `descent = -96`, `capHeight = 960`.

`scripts/correct-font.py` transforms non-component icon glyphs in `960` UPM from a target scale $s$ and vertical visual center $c_y$ (in `em` above the alphabetic baseline $y = 0$):

$$\text{advance} = \text{round}(800 s), \quad d_x = \text{round}\!\left(\frac{\text{advance}}{2} - 480 s\right), \quad d_y = \text{round}(960 c_y - 480 s)$$

$$(x', y') = (\text{round}(s x + d_x), \; \text{round}(s y + d_y))$$

Four structural invariants govern the static build:

- **GSUB component exclusion:** The 42 control and ligature-input glyphs (`.notdef`, `CR`, `space`, `uni00A0`, `period`, and every input glyph referenced by `GSUB` ligature subtables such as `a`–`z`, `digit_zero`–`digit_nine`, and `underscore`) remain untransformed.
  Excluding by `GSUB` coverage rather than Unicode character lookup preserves glyphs whose postscript names differ from single characters.
- **`gvar` delta scaling:** When $s \neq 1.0$, contour variation deltas in `gvar` scale by $s$ while the trailing four OpenType phantom points remain untouched, preserving `FILL`, `GRAD`, `opsz`, and `wght` interpolation across all 6,651 icon glyphs.
- **Vertical metric coherence:** `hhea` and `OS/2` typographic metrics track the transformed active frame (`ascent = round(880s + dy)`, `descent = round(80s + dy)`, `lineGap = 0`).
  `sCapHeight` and `sxHeight` are set to $2 \times (480s + d_y)$ so half of `x-height` coincides with the transformed icon center.
  `usWinAscent` and `usWinDescent` enclose the measured contour extremes across `outlined`, `rounded`, and `sharp` (`y ∈ [-14, 985]` upstream $\rightarrow$ `[-231, 968]` at `mixed`) so acute corners never clip on Windows GDI/DirectWrite.
- **Deterministic binary output:** `TTFont(..., recalcTimestamp=False)` preserves the upstream `head.modified` timestamp so identical upstream fonts produce byte-identical WOFF2 assets.

## Reference Script Baselines and CSS Constraints

Latin and CJK scripts establish distinct vertical centers and ink heights above the alphabetic baseline $y = 0$:

| Script baseline | Reference specification | Vertical ink span (`em`) | Visual center $c_y$ (`em`) | Mean stroke thickness (`em` at `wght = 400`) |
| --- | --- | --- | --- | --- |
| Latin uppercase (`A`, `H`) | [OpenType `OS/2.sCapHeight`][ot-recom] (`Noto Sans`) | `[0.000, +0.717]` (`0.717 em`) | `+0.3585` | `0.088` |
| Latin lowercase (`x`) | [OpenType `OS/2.sxHeight`][ot-recom] (`Noto Sans`) | `[0.000, +0.536]` (`0.536 em`) | `+0.2680` | `0.084` |
| CJK ideographic em-box | [OpenType `ideo`..`idtp`][ot-baselinetags] · [Google Fonts CJK][gf-cjk-metrics] | `[-0.120, +0.880]` (`1.000 em`) | `+0.3800` | — |
| CJK character face (`icfb`..`icft`) | [W3C `clreq`][w3c-clreq] · `Noto Sans CJK SC` (747 common chars) | `[-0.076, +0.836]` (median `0.918 em`, mean `0.903 em`) | `+0.3800` | `0.068` |

Pure CSS mechanisms cannot reconcile upstream or single-preset icon coordinates across scripts without side effects:

- **`vertical-align: middle`:** Per [W3C CSS Inline Layout][w3c-css-inline], `middle` aligns the inline box's vertical midpoint with the parent's baseline plus half its Latin `x-height` (`≈ +0.268 em`), placing icons `0.11 em` below the CJK central baseline (`+0.380 em`) and `0.09 em` below the Latin cap center (`+0.359 em`).
- **`@font-face` metric overrides:** `ascent-override` and `descent-override` resize the line box without shifting glyph contour coordinates relative to $y = 0$.
  `size-adjust` scales glyph outlines around the baseline origin $y = 0$, so `size-adjust: 120%` inflates a `+0.359 em` center to `+0.431 em` (`+0.051 em` too high).
- **Inline `font-size` scaling:** Setting `font-size: 1.2em; line-height: 0; vertical-align: ...` on icon elements alters the `opsz` optical-size axis input selected by the browser and requires compensating rules on every consumer selector.

Baking the coordinates into the font tables keeps inline usage at `font-size: 1em` with zero container or CSS compensation.

## Calibration Presets and Constraints

Three named presets correspond to the script targets above (parallel to [Apple SF Symbols][apple-sf-symbols] `Medium` and `Small` scales):

| Preset | `scale` | Target $c_y$ (`em`) | Effective $c_y$ (`em`) | `960`-UPM `(dx, dy, advance)` | `18dp` square (`em`) | `20dp` circle (`em`) | `hhea` / typo `(ascent, descent)` | `usWin` `(ascent, descent)` | Target layout |
| --- | ---: | ---: | ---: | --- | ---: | ---: | --- | --- | --- |
| `mixed` (default) | `1.2` | `0.3771` (`362/960`) | `0.377083` | `(-96, -214, 960)` | `0.900` | `1.000` | `(842, -118)` | `(968, 231)` | Mixed Chinese/English UI and general prose |
| `cjk` | `1.2` | `0.3802` (`365/960`) | `0.380208` | `(-96, -211, 960)` | `0.900` | `1.000` | `(845, -115)` | `(971, 228)` | Dense CJK-only typography aligned to `+0.380 em` |
| `latin` | `1.0` | `0.3594` (`345/960`) | `0.359375` | `(-80, -135, 800)` | `0.750` | `0.833` | `(745, -55)` | `(850, 149)` | Compact Latin-only UI aligned to cap center (`0.1.x` baseline) |

Vertical metric columns are normalized to `960` UPM; at `latin`'s runtime `unitsPerEm = 1152`, the emitted tables contain `hhea`/typo `(894, -66)` and `usWin` `(1020, 179)`.

Four constraints fix `mixed` (`scale = 1.2`, `dy = -214`) over neighbouring continuous ratios:

1. **Exact `6/5` keyline grid preservation:** Upstream Material Symbols places straight stems and keylines on multiples of `20` units (`0.5dp`) in `960` UPM.
   Multiplying by $1.2 = 6/5$ maps every `20`-unit grid step to an exact `24`-unit integer (`80u` padding $\rightarrow$ `96u`, `40u` stroke $\rightarrow$ `48u`, `800u` active advance $\rightarrow$ `960u = 1.000 em`), avoiding fractional rounding jitter on parallel stems and matching Chromium Skia edge sharpness (`0.536` vs `0.537` at `scale = 1.0`, compared with `0.504`–`0.515` at non-grid ratios such as `1.155` or `1.188`).
2. **Optical centroid and hinting anti-sag compensation:** Across the 30-icon UI benchmark set, vector bounding boxes are centered on the canvas (`0.500`), whereas alpha-weighted ink mass is slightly bottom-heavy (`0.497` of canvas height due to pedestals, roofs, and baselines in icons such as `home`, `download`, and `notifications`).
   At integer CSS pixel sizes (`12px`–`32px` across `1.0x`–`2.0x` DPR), raster grid snapping also creates asymmetric downward sag sensitivity when icons sit below CJK ink centers.
   Setting `dy = -214` (`effectiveCy = 362 / 960 = 0.377083 em`, `3` units below `cjk`'s `365 / 960`) balances mixed CJK/Latin optical centroids while keeping 90th-percentile CJK raster sag sub-pixel (`0.738 px` vs `1.190 px` at `latin`).
   Calibrating to a single enclosed character such as `'国'` (`height = 0.875 em`, `cy = 0.3575 em`, which sits at the 10th percentile of common CJK character centers) is avoided because 90% of CJK glyphs sit higher.
3. **Zero line-box inflation:** At `mixed`, the font's typographic span `[-118, +842]` (`[-0.1229 em, +0.8771 em]`, total `1.000 em`) stays inside both the CJK ideographic em-box `[-0.120 em, +0.880 em]` (within `0.003 em`) and standard `line-height: 1.5` half-leading, adding `0 px` to paragraph line height.
4. **Full-width `1em` advance:** `advance = 960` (`1.000 em`) gives icons a natural square em cell in CJK runs and uniform alignment in vertical icon stacks.

## Runtime Metric Rewriting

Shipping separate full WOFF2 sets per preset would add `~13 MB` per preset to the package.
Instead, `assets/` stores only the `mixed` WOFF2 fonts (`UPM = 960`, `baseScale = 1.2`, `baseCenterY = 362`), and `src/metrics.js` derives any target `{ scale, targetCy }` directly on TrueType bytes:

$$\text{newUpm} = \text{round}\!\left(\frac{960 \times 1.2}{\text{scale}}\right) = \text{round}\!\left(\frac{1152}{\text{scale}}\right)$$

$$\text{targetCenterUnits} = \text{round}(\text{targetCy} \times \text{newUpm}), \quad \Delta y = \text{targetCenterUnits} - 362$$

Changing `head.unitsPerEm` scales every glyph outline, horizontal advance, left side bearing, and `gvar` variation delta uniformly in `em` units without parsing or re-encoding `gvar` (for `'latin'`, `newUpm = 1152` and `deltaY = +52`, reproducing `advance = 960 / 1152 = 5/6 em` and `square = 864 / 1152 = 0.75 em` exactly, with `<= 0.001 em` contour difference across extreme variable-axis locations).
Because `gvar` stores relative displacement deltas rather than absolute baseline coordinates, a vertical translation $\Delta y$ on base `glyf` contours is orthogonal to `gvar`.

`normalizeMetricsOption` and `applyMetricsToTtf` handle every input class at the configuration and binary boundaries:

| Input class | Form | Handling and boundary behavior |
| --- | --- | --- |
| Known | `'mixed'`, `'cjk'`, `'latin'`, or `{ scale, targetCy }` with `scale ∈ [0.25, 4]`, `targetCy ∈ [-0.5, 1.5]`, `newUpm ∈ [16, 16384]` | Normalized in `normalizeOptions`. When `newUpm === 960 && deltaY === 0`, `applyMetricsToTtf` short-circuits and returns the static bytes unchanged. Otherwise `head`, `hhea`, `OS/2`, and non-skip simple `glyf`/`loca` records are rewritten and SFNT checksums recomputed. |
| Unknown | Unrecognized preset string (e.g. `'compact'`) or extra properties on `{ scale, targetCy }` | Unrecognized preset string throws a configuration `Error` in `normalizeOptions`; extra properties on a valid `{ scale, targetCy }` object are ignored during normalization, storing only `{ scale, targetCy }`. |
| Invalid | Non-string/non-object (`null`, array, number, boolean), non-finite or out-of-range `scale` / `targetCy`, or a TTF buffer missing required tables (`head`, `hhea`, `OS/2`, `maxp`, `loca`, `glyf`, `cmap`) | Throws a synchronous `Error` (`fontReducer: ...`) during Vite config resolution or font transformation; never emits partial font bytes. |
| Empty | `metrics: undefined` or omitted, or an in-use variant with zero matched icon names | Omitted `metrics` defaults to `'mixed'` (identity short-circuit). An empty icon set still receives `head`, `hhea`, and `OS/2` metric rewriting on its `.notdef`-only subset so font-level vertical metrics remain consistent. |

Three implementation rules protect binary correctness and dev-server latency:

- **Skip-glyph identification in subset TTFs:** In `assets/*.woff2`, non-icon skip glyphs share the same `960` advance width as `mixed` icon glyphs, so advance width cannot distinguish them.
  All 42 non-icon glyphs satisfy `gid === 0` (`.notdef`) or map from a `cmap` codepoint `<= 0xA0`, whereas all icon codepoints reside in `U+E000..U+FFFFD` (and `.fill` glyphs carry no `cmap` entry).
  `parseSkipGlyphIds` reads `cmap` Format 4 and Format 12 subtables and skips `gid === 0` and `cp <= 0xA0`, shifting every icon base and `.fill` contour while leaving ligature-input ASCII glyphs untouched.
- **Build versus dev transport:** Production builds run `applyMetricsToTtf` inside `subsetFont` on the small subset TTF before encoding WOFF2 once.
  In `vite` dev mode, recompressing a full 6,693-glyph TTF back to WOFF2 with single-threaded WASM Brotli would stall the first font request for over 30 seconds; therefore, when `metrics` is non-identity, dev mode rewrites the `@font-face` source to `/@msb-font/material-symbols-<variant>.ttf` with `format("truetype")` and serves the cached transformed TTF directly in under `0.3 s` (identity `mixed` serves the static `.woff2` unchanged).
- **CSS-only fallback (variant for consumers without Vite):** Projects importing `material-symbols-baseline/<variant>.css` without the Vite plugin receive the static `mixed` WOFF2 font.
  When such a project needs `latin` sizing without build tooling, apply inline CSS scaling—note that changing `font-size` also scales the browser's automatic `opsz` axis value unless `font-variation-settings: 'opsz' 24` is pinned:

```css
.icon-latin-fallback {
  font-size: calc(1em / 1.2);
  line-height: 0;
  vertical-align: -0.021em;
  font-variation-settings: "opsz" 24;
}
```

## Reproducible Measurement

`tools/calibrator/benchmark.py` (`pnpm benchmark`) reproduces the vector and raster benchmarks across the fixed 30-icon UI sample set (`home`, `settings`, `search`, `info`, `square`, `circle`, `bolt`, `menu`, `favorite`, `download`, `person`, `check_circle`, `cancel`, `delete`, `edit`, `save`, `add`, `close`, `arrow_back`, `arrow_forward`, `expand_more`, `chevron_right`, `notifications`, `help`, `visibility`, `lock`, `share`, `content_copy`, `filter_list`, `sort`), measuring `1em` vector bounds, high-resolution alpha-weighted ink centroids, 4-direction Crofton morphological stroke thickness, and weighted 90th-percentile UI raster sag across `12px`–`32px` CSS sizes and `1.0x`–`2.0x` DPRs:

```sh
pnpm benchmark --preset mixed,cjk,latin,upstream --variant outlined --format markdown
pnpm benchmark --scale 1.2 --target-cy 0.377 --format json
```

Reference values measured on `outlined` against `Noto Sans` and `Noto Sans CJK SC`:

| Candidate | `scale` | `targetCy` | `effectiveCy` | Mean height (`em`) | Mean width (`em`) | Mean optical `cy` (`em`) | Mean stroke (`em`) | CJK sag P90 (`px`) | Latin sag P90 (`px`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mixed` | `1.2` | `0.377083` | `0.377083` | `0.8496` | `0.8575` | `0.3786` | `0.1009` | `0.7380` | `0` |
| `cjk` | `1.2` | `0.380208` | `0.380208` | `0.8496` | `0.8575` | `0.3826` | `0.1009` | `0.6078` | `0` |
| `latin` | `1.0` | `0.359375` | `0.359375` | `0.7080` | `0.7146` | `0.3615` | `0.0841` | `1.1897` | `0` |
| `upstream` | `1.0` | `0.500000` | `0.500000` | `0.7080` | `0.7146` | `0.5012` | `0.0841` | `0` | `0` |

For interactive visual inspection with a `1em` vector microscope and live mixed-script DOM overlays, run `pnpm calibrate` (`python3 tools/calibrator/server.py`).
