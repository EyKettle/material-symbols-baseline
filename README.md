# material-symbols-baseline

English | [中文](README.zh-Hans.md)

[![npm version][version-badge]][npm] [![npm downloads][downloads-badge]][npm] [![license][license-badge]][license]

Align Material Symbols fonts with mixed CJK/Latin text and the cap height.
Inline icons align without a wrapper or CSS compensation.

[Glyph metrics and baseline calibration][glyph-metrics] · [Changelog][changelog]

[glyph-metrics]: ./docs/en/glyph-metrics.md
[changelog]: ./CHANGELOG.md
[version-badge]: https://img.shields.io/npm/v/material-symbols-baseline.svg
[downloads-badge]: https://img.shields.io/npm/dm/material-symbols-baseline.svg
[license-badge]: https://img.shields.io/npm/l/material-symbols-baseline.svg
[npm]: https://www.npmjs.com/package/material-symbols-baseline
[license]: ./LICENSE

## The upstream problem

Upstream Material Symbols centers icon ink in the line box instead of aligning it to the text baseline.
Icons look aligned in a centered flex container but shift when placed inline with text.

At 64px, the top of `info` sits 14.5px above the top of a capital `N`, and its bottom sits 6px above the baseline.

Google's official design guidance recommends shifting the symbol baseline down by about 11.5% of the font size.
Google's own pages align symbols with a flex container using `align-items: center` and `min-height: fit-content`.
That approach does not align icons inline with text.

See [Glyph metrics and baseline calibration][glyph-metrics] for upstream metrics, CSS mechanism analysis, and measured drift.

## The MSB correction

This project uses `fontTools` to adjust icon glyph position and size so icons align with text at the same size.
The corrected fonts can be used like ordinary text, without extra alignment work.

At build time, the Vite plugin derives `cjk`, `latin`, or custom `{ scale, targetCy }` metrics from the bundled fonts without adding font files or re-encoding `gvar` deltas.

See [Glyph metrics and baseline calibration][glyph-metrics] for coordinate formulas, the preset table, GSUB component exclusions, and benchmarks.

## Usage

Install with npm or pnpm:

```sh
npm install material-symbols-baseline
# or
pnpm add material-symbols-baseline
```

> [!NOTE]
> The Vite plugin supports Vite 6, 7, and 8, and requires Node.js 22.12 or later.

The package provides CSS for three corrected font variants and a Vite plugin that subsets the fonts at build time.

### CSS only

Each CSS subpath loads the full corrected font for its variant.

| Variant | CSS subpath | Class |
| --- | --- | --- |
| `outlined` | `material-symbols-baseline/outlined.css` | `material-symbols-outlined` |
| `rounded` | `material-symbols-baseline/rounded.css` | `material-symbols-rounded` |
| `sharp` | `material-symbols-baseline/sharp.css` | `material-symbols-sharp` |

```js
import "material-symbols-baseline/outlined.css"
```

```html
<span class="material-symbols-outlined">home</span>
```

## Vite plugin

The Vite plugin subsets the corrected font at build time to the icons referenced in source files:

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

You can also import `icon` to type-check icon names and have the plugin count its calls automatically:

```ts
import { icon } from "material-symbols-baseline"

icon("home")
```

`icon` returns its argument unchanged and types it as `IconName`, the union of all 4,326 ligature names in the fonts.
The plugin counts calls to this package's `icon` export during each module `transform`, so you do not need a scan rule for them.

> [!TIP]
> The `IconName` union type used by the `icon` function can be imported via `import { IconName } from "material-symbols-baseline"`, which is helpful for component development.

### Options

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `root` | `string` | required | Base directory for scan globs. |
| `logLevel` | `'silent' \| 'error' \| 'warn' \| 'info'` | `'warn'` | Filters warnings and the build summary; config errors and missing dependencies always throw. |
| `warnings` | `boolean` | `true` | Emits non-fatal warnings; set to `false` to suppress them. Config errors and missing dependencies still throw. |
| `defaultVariant` | `Variant` | `'outlined'` | Variant used when a reference has no variant source. |
| `variants` | `Variant[]` | empty | Variants treated as in use without a CSS import. |
| `scan` | `(s) => ScanEntry[] \| void` | none | Custom scan rules; without it, only the built-in `icon` probe collects references. |
| `metrics` | `'mixed' \| 'cjk' \| 'latin' \| { scale: number; targetCy: number }` | `'mixed'` | Icon scale and vertical visual center (`em` above the baseline) used for build subsets and dev fonts; see [Glyph metrics and baseline calibration][glyph-metrics]. |

### Scan rules

Scan rules combine an anchor, a value position, and a variant source:

- Anchors: `s.jsx(tag)`, `s.css(selector)`, `s.call(module, exportName)`.
- Value positions: `.attr(name)`, `.text()`, `.property(name)`, `.arg(index)`.
- Variant sources: `.variant(const)`, `.variantFrom(name)`.
- `s.files(glob, ...rules)` binds rules to a glob relative to `root`.

All references are deduplicated based on `(variant, name)`.

#### JSX anchors

JSX anchors match elements whose tag is a `JSXIdentifier` equal to `tag` and whose attribute name matches exactly.

Values must be JavaScript string literals, static template literals, or static text children.

A spread resolves statically to an inline object literal, a same-file `const` object, or an imported `const` object; TypeScript assertions (`as`, `satisfies`, and non-null assertions) are unwrapped.

Imported objects follow named re-exports, `export *`, and default exports, and are evaluated in the scope of the module where they are defined.

Later attributes and spreads override earlier values; other spread expressions are not resolved.
An unresolved spread after the matched attribute makes its value unresolved unless a later attribute overrides it.

#### CSS anchors

CSS anchors match any selector in a rule's selector list that is AST-equal to the anchor selector.

Property names are matched case-insensitively, and nested rules resolve their parent selector before matching.

##### `@scope` resolution

`@scope` follows CSS Cascade 6 §2.5.1–§2.5.5, CSS Nesting §3.1/§3.3.1/§4, and Selectors 4 §8.4.

Inside `@scope`, plain selectors and selectors that start with a combinator are prefixed with the scope root.
Selectors that do not start with a combinator but contain `&` or `:scope` are non-relative; those markers are replaced with the scope root.

In `<scope-start>`, `&` resolves against the full selector of the nearest ancestor style rule.
`:scope` resolves to the nearest outer `@scope` root, or to `:root` when there is no outer scope.

Relative selectors in nested `<scope-start>` clauses resolve against the nesting context.
When `<scope-start>` is omitted, the literal `:scope` is retained.

See [Known limitations](#known-limitations) for unmodeled `@scope` constraints.

##### CSS `content` values

CSS `content` uses the string tokens before `/` and decodes CSS escapes.
`none`, `normal`, and empty-string values produce empty text without a warning.

#### Call anchors

Call anchors follow imports, named re-exports, `export *`, namespace members, function-local aliases, and computed member calls with a static key through the Vite resolver to the target export.

Type-only imports and exports are ignored, local declarations shadow imports, and calls to CommonJS target modules count as hits.

All references are merged by `(variant, name)`.

## Font variants

In-use variants come from two sources:

- `@font-face` rules for the package's font families in CSS compiled by Vite (direct imports, nested `@import` chains and style exports, preprocessor sources, HTML `<style>` blocks, SFC `<style>` blocks, and `?inline` imports)
- the `variants` option

Builds emit a content-hashed font for each imported variant and a stable `assets/material-symbols-<variant>.woff2` for each variant listed only in `variants`.

That is, with the Vite plugin enabled, the full font is not emitted, and each `@font-face` source points to the subset font.

Build references to variants that are not in use are ignored and produce a warning.
An in-use variant with no references emits a valid empty subset (only `.notdef`, with all four axes preserved) without a warning.

## Dev server

In dev mode, the plugin rewrites the `@font-face` source to a middleware endpoint that serves the full corrected font: static WOFF2 for the default `mixed` metrics, or a cached, on-demand TrueType font with `format("truetype")` for custom non-identity `metrics`.

Dev mode reports only single-point diagnostics.
It does not emit a `variant-not-in-use` warning or a per-variant count summary.
On watcher events, it rescans matched files and scanned files whose static imports changed.

## Diagnostics

The plugin resolves icon names only against `assets/icon-data-<variant>.json`; a name missing from that table is unknown.

Warnings go through the Vite logger with `file:line:column` and the cause.
Each distinct error behavior (category, location, and message; different icon IDs or variants at one location are reported separately) is reported once per session.
Repeating the same error during a transform does not print it again.

With `logLevel: 'info'`, builds print a per-variant count summary at the end, based on the complete module graph.

Warnings do not fail the build.

## Known limitations

The scanner cannot resolve:

- Non-literal expressions (variables, function results, and conditional expressions).
- Unresolved JSX spreads (conditional expressions, function results, and parameters).
- Non-exact CSS selectors, CSS-in-JS, non-JSX template output, or component wrappers and aliases that hide the target tag.

`@scope` matching does not model `<scope-end>` (`to (...)`) limits or whether a subject is a DOM member inside the scope.
`lightningcss 1.33.0` (verified 2026-12-27) rejects declarations directly inside `@scope` blocks; keep declarations inside style rules.

## SSR and Node imports

The plugin applies only to the client environment: SSR builds emit no fonts, and server-only icon calls are ignored.

Importing the package in Node loads only `icon`; Vite loads the plugin module when it calls the default export.

## Subsetting

`src/subset.js` subsets corrected fonts by glyph ID with harfbuzzjs, keeping `rlig`/`rclt`, all four variable axes, and `FeatureVariations`.
It sets `NO_LAYOUT_CLOSURE` so the `FILL` axis can switch from the base glyph to the filled glyph.

Two things make naive subsetting fail:

- Material Symbols ligatures are in the `rlig` and `rclt` features, not `liga`.
  Keeping only `liga` deletes every ligature rule, and icons degrade into stretched letters.
- Text-based subsetting with layout closure includes every icon made from the same letters (2.2 MB for a handful of icons).
  Without closure, ligature glyphs are dropped.
  Subsetting by glyph ID with `NO_LAYOUT_CLOSURE` avoids both problems.

## Development

### Regenerate fonts and data

To regenerate locally:

```sh
pip install -r scripts/requirements.txt
python3 scripts/fetch-upstream.py /tmp/upstream
python3 scripts/correct-font.py outlined /tmp/upstream/outlined.woff2 assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/verify-font.py outlined assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/generate-icon-data.py assets src/types/icon-names.d.ts
```

Repeat for `rounded` and `sharp`, then record the printed upstream versions in `upstream-versions.json`.

The correction script preserves the upstream `head.modified` timestamp, so the same upstream font always produces the same WOFF2 bytes.

### Automatic releases

`.github/workflows/release.yml` runs daily and can be triggered manually.

It fetches the three upstream Google Fonts stylesheets and compares their gstatic version numbers with `upstream-versions.json`.
When any version changes, it regenerates the fonts, icon data, and type union, bumps the patch version, runs tests, commits the result, and publishes to npm through trusted publishing.

If the current package version is not on npm yet, the workflow publishes it without bumping the version.
If nothing changed, it stops after checking the versions.

Automated font-sync releases only bump the patch version; they do not create Git tags or changelog entries.
Git tags and [changelog][changelog] entries are reserved for releases that change package behavior.

### Calibration and benchmark tools

For interactive calibration of glyph size and alignment, run `pnpm calibrate` (`python3 tools/calibrator/server.py`).

It serves a local workbench at `http://127.0.0.1:4173/` with a normalized `1em` vector microscope, a browser sandbox for mixed CJK/Latin text, live parameter linking, and exportable settings.
Pass `--port 0` to select an available port.

The interface is available in Chinese (`zh-CN`) and English (`en`), with a switch at the top of the page.
Its initial language follows `?lang=`, the `lang` field in `?state=` JSON, `localStorage`, or the browser language, in that order.
Exported state JSON includes the current `lang`.

The workbench and reproducible quantitative benchmark (`pnpm benchmark`, `python3 tools/calibrator/benchmark.py`) are in `tools/calibrator/`.
They are repository debugging tools only and are not included in the npm package (`files` lists only `src`, `assets`, and `NOTICE`).

## License

Google licenses Material Symbols under Apache 2.0.
The corrected fonts in `assets/` are modified versions; their copyright notices remain in the font name tables.
The repository scripts are also licensed under Apache 2.0.
