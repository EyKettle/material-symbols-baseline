# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Automated patch releases that only refresh upstream Google Fonts assets are omitted; this file records versions that change package behavior.

## [Unreleased]

## [0.2.3] - 2026-12-30

### Fixed

- Stop emitting package fonts into SSR build outputs when SSR asset emission is enabled (`ssrEmitAssets` or `environments.ssr.build.emitAssets`): SSR CSS now omits Material Symbols Baseline `@font-face` rules while keeping icon class rules, and the referenced full-font WOFF2 assets are removed from the SSR bundle.
  This prevents downstream SSR asset movers (such as `@cloudflare/vite-plugin`) from moving the ~4 MB full fonts into public client assets; client font subsetting and client icon scanning are unchanged.

## [0.2.2] - 2026-12-27

### Fixed

- Keep loop-scoped bindings from hiding outer icon calls or leaking JSX props into loops.
  Follow namespace members through local exports and `export *` chains.
- Resolve nested CSS selectors across grouping rules, preserve escaped class names, and skip diagnostics for `content: none` and `content: normal`.
- Resolve CSS `@scope` rules per CSS Cascade 6 and CSS Nesting: prefix plain and leading-combinator scoped selectors with the scope root, replace `&` and `:scope` markers, resolve `<scope-start>` `&` and `:scope` against ancestor style rules, outer scopes, or `:root`, and resolve nested relative `<scope-start>` selectors against the nesting context.
- Skip diagnostics for empty string CSS `content: ""` values, matching `content: none` and `content: normal`.
- Apply each scan glob's `node_modules` and output directory exclusions during file changes and initial scans, including output paths containing glob metacharacters.

## [0.2.1] - 2026-12-25

### Changed

- Split the calibrator workbench frontend into native ES modules and reuse candidate-independent reference font rasterization across benchmark candidates; `--em-px` is now bounded to `16`–`1024`.

### Fixed

- Release HarfBuzz WASM objects and buffers deterministically during font subsetting, reject null WASM allocations, serialize concurrent subset calls, and reuse decoded source font bytes, eliminating repeated WOFF2 decoding and WASM out-of-memory failures during repeated 300-icon subsetting.
- Add a fast path for SFNT metric rewriting that avoids re-encoding unchanged simple glyph contours during constant vertical translation, and serve dev font responses with deterministic `ETag`/`If-None-Match` `304` negotiation and immediate cache invalidation on server restart.
- Prune scanner resolution to local bindings that can reference the target package, bound module-info and export-trace memoization, skip unrelated `node_modules` traversal, treat externalized and virtual modules as definite non-targets, exclude `node_modules` and build output from default scan globs, fold only `const` bindings into static props, invalidate overridden JSX spread keys, and remove the unused `src/options.js` import.
- Bound calibrator upload/export caches and engine subset cache, enforce request timeouts, request body limits and concurrent request limits in the calibrator server, reject boolean numeric parameters, fix icon search races and listener/timer/resource leaks, and batch overlay geometry reads before writes.
- Correct the documented `latin` preset `usWin` metric value (`(850, 149)` at `960`-UPM equivalent, `(1020, 179)` at runtime `1152` UPM).

## [0.2.0] - 2026-12-25

### Added

- Add the `metrics` option (`'mixed' | 'cjk' | 'latin' | { scale, targetCy }`, default `'mixed'`) to `fontReducer`, rewriting TrueType `unitsPerEm`, vertical metrics, and non-component simple glyph Y coordinates in build subsets and dev-server font responses without extra runtime dependencies or `gvar` re-encoding.

### Changed

- Upgrade the default static font calibration in `assets/` from the single-script Latin cap baseline (`scale = 1.0`, offset `(-80, -135)`, advance `800`) to the mixed CJK/Latin `mixed` baseline (`scale = 1.2`, offset `(-96, -214)`, advance `960`, `ascent = 842`, `descent = -118`, `sCapHeight = sxHeight = 724`, `usWinAscent = 968`, `usWinDescent = 231`, with `gvar` contour deltas scaled by `1.2`); pass `metrics: 'latin'` to `fontReducer` to restore the `0.1.x` Latin metrics.

### Fixed

- Stop emitting premature `variant-not-in-use` warnings in `vite` dev when stylesheets load asynchronously or through lazy routes; dev mode now reports single-site diagnostics immediately without waiting for CSS, while whole-graph variant warnings and count summaries run only during builds.
- Deduplicate diagnostics by concrete error identity (category, location, and message) and include value-position slots in hit keys so distinct unknown icon names, variants, or attributes at the same source location are each reported and counted.
- Reset per-build module state and filter hits against active module IDs so `vite build --watch` rebuilds and repeated `build()` calls reusing a plugin instance drop removed variants, icons, and fonts.
- Separate file-level watcher generations from normalized sub-request probe generations so multiple inline `<script type="module">` blocks in HTML and concurrent SFC `<script>` / `<script setup>` blocks keep independent icon hits while stripping cache-busting queries (`?v=`, `?t=`).
- Rescan matched files when their static imports change in dev, skip watcher-handled or deleted files cleanly during the initial dev scan, and clear pending diagnostic timers on `closeBundle` (including `middlewareMode` servers).

## [0.1.1] - 2026-12-23

### Changed

- `fontReducer()` now resolves to `Promise<Plugin[]>` (a pre-stage scanner plugin and a normal-stage CSS plugin) instead of `Promise<Plugin>`.

### Fixed

- Detect in-use variants and rewrite `@font-face` sources after `vite:css` compilation so nested CSS `@import` chains, package `style` exports, Sass/Less/Stylus preprocessors, HTML `<style>` blocks, SFC `<style>` blocks, `?inline` CSS imports, `build.lib`, and Vite 6/7/8 asset placeholders subset fonts without leaking the full font or breaking JS chunks.
- Map Vite's optimized `.vite/deps` entry back to its source module on dev cold start and avoid caching transient read failures, eliminating false `import-resolution-failure` fallback warnings on `icon()` calls.
- Support SFC `<script lang="ts">` queries, decorators, TypeScript assertions (`as`, `satisfies`, non-null) in strings, aliases, and JSX spreads, barrel and default re-exports evaluated in their defining lexical scope, diamond JSX spread references, CommonJS call targets, and type-only imports/exports or local bindings shadowing imports.
- Normalize path identity across symlinks (`resolve.preserveSymlinks`) and Windows paths (drive-letter case, junctions, and `/@fs/` URLs).

## [0.1.0] - 2026-12-22

### Added

- Corrected Material Symbols variable WOFF2 fonts (`outlined`, `rounded`, `sharp`) aligned to text baseline and cap height while preserving the `FILL`, `GRAD`, `opsz`, and `wght` axes, exposed via `./outlined.css`, `./rounded.css`, and `./sharp.css`.
- Identity helper `icon(name)` typed with the generated `IconName` union of 4,326 ligature names, usable in browser and SSR runtimes without loading build-time dependencies.
- Vite build-time font-subsetting plugin (`fontReducer`) for client environments (Vite 6, 7, and 8 on Node `>=22.12.0`), subsetting in-use variants by glyph ID with HarfBuzz (`rlig`/`rclt`, `NO_LAYOUT_CLOSURE`, and `FeatureVariations` preserved for `FILL`) and serving full corrected fonts in dev mode.
- Built-in transform probe for calls resolving to `material-symbols-baseline`'s `icon` export, custom `scan` rules (`s.jsx`, `s.css`, `s.call`) with static JSX spread resolution up to imported `const` objects, structured Vite logger diagnostics, and automated daily upstream font sync.

[Unreleased]: https://github.com/EyKettle/material-symbols-baseline/compare/v0.2.3...HEAD
[0.2.3]: https://github.com/EyKettle/material-symbols-baseline/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/EyKettle/material-symbols-baseline/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/EyKettle/material-symbols-baseline/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/EyKettle/material-symbols-baseline/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/EyKettle/material-symbols-baseline/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/EyKettle/material-symbols-baseline/releases/tag/v0.1.0
