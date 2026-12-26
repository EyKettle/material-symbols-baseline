# material-symbols-baseline

[![npm version][version-badge]][npm] [![npm downloads][downloads-badge]][npm] [![license][license-badge]][license]

English | [中文](README.zh-Hans.md)

Material Symbols corrected to align with mixed CJK/Latin text and cap height.
No container discipline, no CSS compensation.

[Glyph metrics][glyph-metrics] · [Changelog][changelog]

[version-badge]: https://img.shields.io/npm/v/material-symbols-baseline.svg
[downloads-badge]: https://img.shields.io/npm/dm/material-symbols-baseline.svg
[license-badge]: https://img.shields.io/npm/l/material-symbols-baseline.svg
[npm]: https://www.npmjs.com/package/material-symbols-baseline
[license]: ./LICENSE
[glyph-metrics]: ./docs/en/glyph-metrics.md
[changelog]: ./CHANGELOG.md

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

`scripts/correct-font.py` rewrites the font file itself with fontTools to the default `mixed` calibration (`scale = 1.2`, `targetCy = 362 / 960 ≈ 0.3771em`; see [Glyph metrics][glyph-metrics] for the preset derivations and benchmarks).

- Every icon glyph is scaled by `1.2` (`6/5`, preserving the `20`-unit keyline grid as exact integers) and translated by `(-96, -214)` in `960` UPM.
- The active `800`-unit frame expands to `960` units (`1.0em` circle/badge height, `0.9em` `18dp` square height) with advance width `960` (`1.0em`).
- The visual center sits at `362` units (`0.3771em`) above the baseline, balancing mixed CJK and Latin optical centers without inflating `1.5` line height.
- Metrics match the transformed active frame: ascent `842`, descent `-118`, `sCapHeight` and `sxHeight` `724`.
- `usWinAscent`/`usWinDescent` cover contour extremes across all three variants (`968`/`231`).
- Ligature component glyphs are excluded by reading the GSUB ligature table, not by character set.
  Component glyph names are not characters (`digit_zero`, `underscore`), so character-set exclusion silently shifts digits and underscores below the baseline.

Variable axes (`FILL`, `GRAD`, `opsz`, `wght`) are preserved, with contour variation deltas in `gvar` scaled by `1.2` while keeping the trailing four phantom points unchanged.

## Usage

Corrected fonts and icon data are in `assets/` for the outlined, rounded, and sharp variants.

Without the plugin, the CSS subpaths point to the full corrected font:

```js
import "material-symbols-baseline/outlined.css"
```

```html
<span class="material-symbols-outlined">home</span>
```

With the Vite plugin, fonts are subset at build time to the icons actually referenced:

```js
import fontReducer, { icon } from "material-symbols-baseline"

export default {
  plugins: [
    fontReducer({
      root: "src",
      scan: (s) => [
        ...s.files("**/*.jsx", s.jsx("Icon").attr("id").variantFrom("variant")),
        ...s.files("**/*.css", s.css(".icon::before").property("content")),
      ],
    }),
  ],
}
```

`icon("home")` returns the name unchanged and types its argument as `IconName`, the union of all 4326 ligature names generated from the fonts.
The plugin counts calls that resolve to this package's `icon` export on every module `transform`, so those need no scan rule.

Options:

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `root` | `string` | required | Base directory for scan globs. |
| `logLevel` | `'silent' \| 'error' \| 'warn' \| 'info'` | `'warn'` | Filters warnings and the summary; config errors and missing dependencies always throw. |
| `warnings` | `boolean` | `true` | Suppresses non-fatal warnings; config errors and missing dependencies still throw. |
| `defaultVariant` | `Variant` | `'outlined'` | Variant used when a reference has no variant source. |
| `variants` | `Variant[]` | empty | Variants treated as in use without a CSS import. |
| `scan` | `(s) => Rule[]` | none | Custom scan rules; without it only the built-in `icon` probe collects references. |
| `metrics` | `'mixed' \| 'cjk' \| 'latin' \| { scale: number; targetCy: number }` | `'mixed'` | Target icon scale and vertical visual center (`em` above baseline) applied to build subsets and dev fonts; see [Glyph metrics][glyph-metrics]. |

Scan rules combine an anchor, a value position and a variant source:

- Anchors: `s.jsx(tag)`, `s.css(selector)`, `s.call(module, export)`.
- Value positions: `.attr(name)`, `.text()`, `.property(name)`, `.arg(index)`.
- Variant sources: `.variant(const)`, `.variantFrom(name)`.
- `s.files(glob, ...rules)` binds rules to a glob relative to `root`.

JSX anchors match a `JSXIdentifier` equal to `tag` with an exact attribute name; values must be JS string literals, static template literals or static text children.
A JSX attribute spread resolves statically to an inline object literal, a same-file const object or an imported const object, unwrapping TypeScript assertions (`as`, `satisfies`, non-null); imported objects follow re-exports, `export *` and default exports and are evaluated in their defining module's scope; later attributes and spreads override earlier ones, and other spread expressions are not resolved.
An unresolved spread before the matched attribute makes the attribute value unresolved.
CSS anchors match any selector in the rule's selector list that is AST-equal to the anchor selector; property names compare case-insensitively; nested rules resolve their parent selector before matching; `@scope` resolves scoping per CSS Cascade 6 §2.5.1–§2.5.5, CSS Nesting §3.1/§3.3.1/§4 and Selectors 4 §8.4: scoped style rules prefix plain selectors and selectors starting with a combinator with the scope root, while selectors not starting with a combinator that contain `&` or `:scope` are non-relative and replace those markers with the scope root; `<scope-start>` resolves `&` against the ancestor style rule's full selector and `:scope` against the nearest outer `@scope` root or `:root` otherwise, nested `<scope-start>` relative selectors resolve against the nesting context, and an omitted `<scope-start>` stays the literal `:scope`; `content` takes the string tokens before `/` and decodes CSS escapes, and `none`/`normal` and empty string values yield empty text without a warning.
Call anchors follow imports, named re-exports, `export *`, namespace members, function-local aliases, and computed member calls with a static key to the target export through the Vite resolver.
Type-only imports and exports are ignored, local declarations shadow imports, and calls to CommonJS target modules count as hits.

All references are merged by `(variant, name)`.

### Variants

The in-use variants come from `@font-face` rules for the package font families in the CSS Vite compiles (direct imports, nested `@import` chains and style exports, preprocessor sources, HTML `<style>` blocks, SFC `<style>` blocks and `?inline` imports) and from the `variants` option.
Build emits a content-hashed font per imported variant and a stable `assets/material-symbols-<variant>.woff2` for a variant only listed in `variants`; the full font is not emitted and each `@font-face` source points to the subset font.
In builds, a reference to a variant that is not in use is not counted and produces a warning.
An in-use variant with no references emits a valid empty subset (`.notdef` only, four axes preserved) without warning.

Dev mode rewrites the `@font-face` source to a middleware endpoint that serves the full corrected font (static WOFF2 for the default `mixed` metrics, or a cached on-demand TrueType font with `format("truetype")` when `metrics` is customized).
It reports single-point diagnostics only, emits no `variant-not-in-use` warning and no per-variant count summary, and rescans matched files and scanned files whose static imports changed on watcher events.

### Subsetting

`src/subset.js` subsets the corrected font by glyph ID with harfbuzzjs, preserving `rlig`/`rclt`, `NO_LAYOUT_CLOSURE`, all four variable axes and `FeatureVariations`, so the `FILL` axis can switch from the base glyph to the fill glyph.

Two facts make naive subsetting fail:

- Material Symbols ligatures live in the `rlig` and `rclt` features, not `liga`.
  Keeping only `liga` deletes every ligature rule and icons degrade to stretched letters.
- Text-based subsetting with layout closure drags in every icon composed of the same letters (2.2MB for a handful of icons).
  Without closure, ligature glyphs are dropped.
  Subsetting by glyph ID with `NO_LAYOUT_CLOSURE` avoids both.

The plugin reads `assets/icon-data-<variant>.json` only: a name absent from that table is an unknown icon.
Warnings are printed through the Vite logger with `file:line:column`, cause and suggestion; each distinct error behaviour (category, location and message, so a different icon ID or variant at the same location is reported separately) is reported once per session and a repeated transform of the same error does not repeat it; in builds a per-variant count summary is printed at the end based on the complete module graph; warnings never fail the build.
Known uncovered scenarios: non-literal expressions (variables, function results, conditional expressions), unresolved JSX spreads (conditional expressions, function results, parameters), non-exact CSS selectors and CSS-in-JS, non-JSX template output, and component wrappers or aliases that hide the target tag.

The plugin applies to the client environment only: SSR builds emit no fonts and server-only icon calls are ignored.
Importing the package in Node loads only `icon`; the plugin module is loaded when Vite calls the default export.

## Regenerating and releasing

`.github/workflows/release.yml` runs daily and on manual dispatch.
It fetches the three upstream Google Fonts stylesheets, compares their gstatic version numbers with `upstream-versions.json`, and when any version changed regenerates the fonts, icon data and type union with the scripts below, bumps the patch version, runs the tests, commits the result and publishes to npm through trusted publishing.
When the current package version is not on npm yet, it publishes that version without bumping; when nothing changed, the run stops after the version check.
Automated font-sync releases advance the patch version without creating Git tags or adding entries to the [changelog][changelog]; Git tags and [changelog][changelog] entries are kept only for releases that change package behavior.
To regenerate locally:

```sh
pip install -r scripts/requirements.txt
python3 scripts/fetch-upstream.py /tmp/upstream
python3 scripts/correct-font.py outlined /tmp/upstream/outlined.woff2 assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/verify-font.py outlined assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/generate-icon-data.py assets src/types/icon-names.d.ts
```

Repeat per variant (`rounded`, `sharp`), then record the printed upstream versions in `upstream-versions.json`.
The correction script keeps the upstream `head.modified` timestamp, so the same upstream font always produces the same WOFF2 bytes.

For interactive calibration of glyph size and alignment, run `pnpm calibrate` (`python3 tools/calibrator/server.py`).
It serves a local workbench at `http://127.0.0.1:4173/` with a normalized `1em` vector microscope, a mixed Chinese/English browser sandbox, live parameter linking, and exportable settings; pass `--port 0` to pick a free port.
The interface is available in Chinese (`zh-CN`) and English (`en`), switchable at the top of the page; the initial language follows `?lang=`, the `lang` field in `?state=` JSON, `localStorage`, or the browser language, and exported state JSON includes the current `lang`.
The calibrator and reproducible quantitative benchmark (`pnpm benchmark`, `python3 tools/calibrator/benchmark.py`) live in `tools/calibrator/`, are repository debugging aids only, and are not included in the npm package (`files` lists only `src`, `assets`, and `NOTICE`).

## License

Material Symbols is licensed under Apache 2.0 by Google.
The corrected fonts in `assets/` are modified versions; copyright notices are retained in the font name tables.
Scripts in this repository are Apache 2.0 as well.
