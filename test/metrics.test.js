import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build, createServer } from 'vite'
import fontReducer from '../src/index.js'
import { normalizeOptions } from '../src/options.js'
import { applyMetricsToTtf, normalizeMetricsOption } from '../src/metrics.js'
import {
  clearFontDecodeCache,
  fontDecodeCacheSize,
  subsetFont,
  transformFontMetricsToTtf,
} from '../src/subset.js'
import { findGlyphByBounds, parseFont, toTtf } from './font-helpers.js'

const repoRoot = realpathSync.native(path.resolve(import.meta.dirname, '..'))
const tmpRoot = realpathSync.native(os.tmpdir())
const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'

async function makeProject() {
  const dir = await mkdtemp(path.join(tmpRoot, 'msb-metrics-'))
  await mkdir(path.join(dir, 'src'), { recursive: true })
  await mkdir(path.join(dir, 'node_modules'), { recursive: true })
  await symlink(repoRoot, path.join(dir, 'node_modules', 'material-symbols-baseline'), dirLinkType)
  await symlink(path.join(repoRoot, 'node_modules', 'vite'), path.join(dir, 'node_modules', 'vite'), dirLinkType)
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }))
  await writeFile(
    path.join(dir, 'index.html'),
    '<!doctype html><html><body><script type="module" src="/src/main.jsx"></script></body></html>',
  )
  return dir
}

async function listDir(dir) {
  const entries = await readdir(path.join(dir, 'assets'))
  const files = {}
  for (const name of entries) files[name] = await readFile(path.join(dir, 'assets', name))
  return files
}

const EXPECTED = {
  mixed: {
    metrics: 'mixed',
    unitsPerEm: 960,
    bounds: { xMin: 0, yMin: -118, xMax: 960, yMax: 842 },
    hhea: [842, -118, 0],
    os2: [842, -118, 0, 968, 231, 724, 724],
  },
  cjk: {
    metrics: 'cjk',
    unitsPerEm: 960,
    bounds: { xMin: 0, yMin: -115, xMax: 960, yMax: 845 },
    hhea: [845, -115, 0],
    os2: [845, -115, 0, 971, 228, 730, 730],
  },
  latin: {
    metrics: 'latin',
    unitsPerEm: 1152,
    bounds: { xMin: 0, yMin: -66, xMax: 960, yMax: 894 },
    hhea: [894, -66, 0],
    os2: [894, -66, 0, 1020, 179, 828, 828],
  },
  custom: {
    metrics: { scale: 1.5, targetCy: 0.4 },
    unitsPerEm: 768,
    bounds: { xMin: 0, yMin: -173, xMax: 960, yMax: 787 },
    hhea: [787, -173, 0],
    os2: [787, -173, 0, 913, 286, 614, 614],
  },
}

function assertMetrics(font, expected) {
  assert.equal(font.unitsPerEm, expected.unitsPerEm)
  assert.deepEqual(
    [font.hhea.ascent, font.hhea.descent, font.hhea.lineGap],
    expected.hhea,
  )
  assert.deepEqual(
    [
      font.os2.typoAscender,
      font.os2.typoDescender,
      font.os2.typoLineGap,
      font.os2.winAscent,
      font.os2.winDescent,
      font.os2.capHeight,
      font.os2.xHeight,
    ],
    expected.os2,
  )
  const glyph = findGlyphByBounds(font, expected.bounds)
  assert.ok(glyph, `glyph bounds ${JSON.stringify(expected.bounds)} not found`)
  assert.equal(glyph.advance, 960)
  assert.deepEqual(font.axes, ['FILL', 'GRAD', 'opsz', 'wght'])
  assert.ok(font.tables.has('gvar'))
  const gsub = font.tables.get('GSUB')
  assert.ok(gsub)
  assert.ok(gsub.includes(Buffer.from('rlig')))
  assert.ok(gsub.includes(Buffer.from('rclt')))
}

test('metrics option accepts presets and strictly validates custom values', () => {
  assert.deepEqual(normalizeOptions({ root: '.' }).metrics, {
    scale: 1.2,
    targetCy: 362 / 960,
  })
  assert.deepEqual(normalizeOptions({ root: '.', metrics: 'cjk' }).metrics, {
    scale: 1.2,
    targetCy: 365 / 960,
  })
  assert.deepEqual(normalizeOptions({ root: '.', metrics: 'latin' }).metrics, {
    scale: 1,
    targetCy: 345 / 960,
  })
  assert.deepEqual(
    normalizeOptions({ root: '.', metrics: { scale: 1.3, targetCy: 0.39 } }).metrics,
    { scale: 1.3, targetCy: 0.39 },
  )
  const badValues = [
    'bogus',
    123,
    null,
    [],
    { scale: true, targetCy: 0.38 },
    { scale: 1, targetCy: true },
    { scale: Number.NaN, targetCy: 0.38 },
    { scale: 1, targetCy: Number.POSITIVE_INFINITY },
    { scale: '1.2', targetCy: 0.38 },
    { scale: 0.24, targetCy: 0.38 },
    { scale: 4.01, targetCy: 0.38 },
    { scale: 1, targetCy: -0.51 },
    { scale: 1, targetCy: 1.51 },
    {},
  ]
  for (const value of badValues) {
    assert.throws(
      () => normalizeOptions({ root: '.', metrics: value }),
      /metrics|fontReducer/,
      `expected ${JSON.stringify(value)} to be rejected`,
    )
  }
})

test('metrics presets and custom values transform subset bounds, UPM and metrics', async () => {
  const raw = await readFile(path.join(repoRoot, 'assets', 'material-symbols-outlined.woff2'))
  const iconData = JSON.parse(
    await readFile(path.join(repoRoot, 'assets', 'icon-data-outlined.json'), 'utf8'),
  )
  const identityMetrics = normalizeMetricsOption('mixed')
  const identityBytes = await subsetFont(raw, iconData, ['info'], identityMetrics)
  const identityFont = parseFont(await toTtf(identityBytes))
  const identityTables = identityFont.tables
  for (const expected of Object.values(EXPECTED)) {
    const metrics = normalizeMetricsOption(expected.metrics)
    const bytes = await subsetFont(raw, iconData, ['info'], metrics)
    const font = parseFont(await toTtf(bytes))
    assertMetrics(font, expected)
    for (const tag of ['fvar', 'gvar', 'GSUB', 'HVAR', 'STAT']) {
      assert.ok(font.tables.has(tag), `missing table ${tag}`)
    }
    for (const tag of ['GSUB', 'fvar', 'gvar', 'HVAR', 'STAT']) {
      assert.deepEqual(font.tables.get(tag), identityTables.get(tag))
    }
  }
  const customFont = parseFont(await toTtf(
    await subsetFont(raw, iconData, ['info'], normalizeMetricsOption({ scale: 1.5, targetCy: 0.4 })),
  ))
  assertMetrics(customFont, EXPECTED.custom)
})

test('subsetFont reuses decoded source bytes and frees WASM buffers across repeated and concurrent calls', { timeout: 30000 }, async () => {
  const raw = await readFile(path.join(repoRoot, 'assets', 'material-symbols-outlined.woff2'))
  const iconData = JSON.parse(
    await readFile(path.join(repoRoot, 'assets', 'icon-data-outlined.json'), 'utf8'),
  )
  clearFontDecodeCache()
  assert.equal(fontDecodeCacheSize(), 0)
  for (let index = 0; index < 40; index += 1) {
    const bytes = await subsetFont(raw, iconData, ['info'])
    assert.ok(bytes.length > 0)
  }
  assert.equal(fontDecodeCacheSize(), 1)
  const names = Object.keys(iconData).slice(0, 80)
  const concurrent = await Promise.all([
    subsetFont(raw, iconData, names),
    subsetFont(raw, iconData, names),
    subsetFont(raw, iconData, names),
  ])
  assert.ok(concurrent.every((bytes) => bytes.equals(concurrent[0])))
  assert.equal(fontDecodeCacheSize(), 1)
  clearFontDecodeCache()
  assert.equal(fontDecodeCacheSize(), 0)
})

test('metrics identity is an exact shortcut and preserves static bytes', async () => {
  const raw = await readFile(path.join(repoRoot, 'assets', 'material-symbols-outlined.woff2'))
  const ttf = await toTtf(raw)
  const metrics = normalizeMetricsOption({ scale: 1.2, targetCy: 0.377 })
  const input = new Uint8Array(ttf)
  assert.equal(applyMetricsToTtf(input, metrics), input)
  const transformed = await transformFontMetricsToTtf(raw, metrics)
  assert.equal(transformed, raw)
})

test('build output applies metrics presets and custom values including empty subsets', async () => {
  const dir = await makeProject()
  try {
    for (const [label, expected] of Object.entries(EXPECTED)) {
      const main = `import 'material-symbols-baseline/outlined.css'\nimport { icon } from 'material-symbols-baseline'\nexport const a = icon('info')\n`
      await writeFile(path.join(dir, 'src', 'main.jsx'), main)
      const warnings = []
      const logger = {
        warn: (message) => warnings.push(String(message)),
        info: () => {},
        error: () => {},
        warnOnce: (message) => warnings.push(String(message)),
      }
      const outDir = path.join(dir, `dist-${label}`)
      await build({
        root: dir,
        logLevel: 'silent',
        customLogger: logger,
        build: { outDir, emptyOutDir: true },
        plugins: [fontReducer({ root: 'src', logLevel: 'warn', metrics: expected.metrics })],
      })
      const files = await listDir(outDir)
      const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
      assert.equal(woff.length, 1)
      const font = parseFont(await toTtf(files[woff[0]]))
      assertMetrics(font, expected)
      assert.equal(warnings.length, 0)
    }

    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'\nexport const a = 1\n`,
    )
    const outDir = path.join(dir, 'dist-empty')
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: { warn: () => {}, info: () => {}, error: () => {} },
      build: { outDir, emptyOutDir: true },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn', metrics: 'latin' })],
    })
    const files = await listDir(outDir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    const font = parseFont(await toTtf(files[woff[0]]))
    assert.equal(font.unitsPerEm, 1152)
    assert.deepEqual(
      [font.hhea.ascent, font.hhea.descent, font.hhea.lineGap],
      [894, -66, 0],
    )
    assert.deepEqual(font.axes, ['FILL', 'GRAD', 'opsz', 'wght'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dev server serves metrics-transformed TTF quickly and rewrites CSS format', { timeout: 30000 }, async () => {
  const dir = await makeProject()
  try {
    const logger = { warn: () => {}, info: () => {}, error: () => {}, warnOnce: () => {} }
    const [prePlugin, cssPlugin] = await fontReducer({ root: 'src', logLevel: 'warn', metrics: 'latin' })
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    const css = `@font-face { font-family: "Material Symbols Baseline Outlined"; src: url(./material-symbols-outlined.woff2) format("woff2"); }`
    const rewritten = await cssPlugin.transform.call({}, css, '/p/src/style.css')
    assert.ok(rewritten && rewritten.code.includes('/@msb-font/material-symbols-outlined.ttf'))
    assert.ok(rewritten.code.includes('format("truetype")'))
    assert.ok(!rewritten.code.includes('format("woff2")'))
    const unquoted = `@font-face { font-family: "Material Symbols Baseline Outlined"; src: url(./material-symbols-outlined.woff2) format(woff2); }`
    const rewrittenUnquoted = await cssPlugin.transform.call({}, unquoted, '/p/src/style.css')
    assert.ok(rewrittenUnquoted && rewrittenUnquoted.code.includes('format("truetype")'))

    const [identityPre, identityCss] = await fontReducer({ root: 'src', logLevel: 'warn' })
    identityPre.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    const identity = await identityCss.transform.call({}, css, '/p/src/style.css')
    assert.ok(identity && identity.code.includes('/@msb-font/material-symbols-outlined.woff2'))
    assert.ok(identity.code.includes('format("woff2")'))

    const server = await createServer({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, middlewareMode: false, fs: { allow: [dir, repoRoot] } },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn', metrics: 'latin' })],
    })
    try {
      await writeFile(
        path.join(dir, 'src', 'main.jsx'),
        `import 'material-symbols-baseline/outlined.css'\nexport const a = 1\n`,
      )
      await server.listen()
      const address = server.httpServer.address()
      const base = `http://${address.address}:${address.port}`
      const url = `${base}/@msb-font/material-symbols-outlined.ttf`
      const started = Date.now()
      const first = await fetch(url)
      const firstElapsed = Date.now() - started
      assert.equal(first.status, 200)
      assert.equal(first.headers.get('content-type'), 'font/ttf')
      assert.ok(firstElapsed < 5000, `first dev font response took ${firstElapsed}ms`)
      const firstBytes = Buffer.from(await first.arrayBuffer())
      assert.equal(firstBytes.toString('latin1', 0, 4), '\x00\x01\x00\x00')
      const font = parseFont(firstBytes)
      assertMetrics(font, EXPECTED.latin)
      const second = await fetch(url)
      assert.equal(second.status, 200)
      const secondBytes = Buffer.from(await second.arrayBuffer())
      assert.deepEqual(secondBytes, firstBytes)
      const etag = first.headers.get('etag')
      assert.ok(etag && etag.startsWith('"'))
      assert.equal(second.headers.get('etag'), etag)
      assert.equal(first.headers.get('cache-control'), 'no-cache')
      assert.equal(first.headers.get('content-length'), String(firstBytes.length))
      const notModified = await fetch(url, { headers: { 'If-None-Match': etag } })
      assert.equal(notModified.status, 304)
      assert.equal(notModified.headers.get('etag'), etag)
      assert.equal((await notModified.arrayBuffer()).byteLength, 0)
      const weakMatch = await fetch(url, { headers: { 'If-None-Match': `W/${etag}` } })
      assert.equal(weakMatch.status, 304)
      const head = await fetch(url, { method: 'HEAD' })
      assert.equal(head.status, 200)
      assert.equal(head.headers.get('content-length'), String(firstBytes.length))
      assert.equal((await head.arrayBuffer()).byteLength, 0)
      const cssUrl = new URL(path.posix.join('/@fs', repoRoot.replaceAll('\\', '/'), 'assets/outlined.css'), base)
      const cssResponse = await fetch(cssUrl)
      assert.equal(cssResponse.status, 200)
      const cssModule = await cssResponse.text()
      assert.match(cssModule, /material-symbols-outlined\.ttf/)
      assert.match(cssModule, /format\((?:\\?")truetype(?:\\?")\)/)
    } finally {
      await server.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
