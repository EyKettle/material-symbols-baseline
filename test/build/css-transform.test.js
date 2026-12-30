import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, listDist, createTestLogger } from '../helpers.js'

test('CSS @import parsing ignores comments and strings and preserves conditions', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import './style.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `/* @import 'material-symbols-baseline/outlined.css'; */
@import url(material-symbols-baseline/sharp.css) layer(base) supports(display: grid) screen;
.x::before { content: "@import 'material-symbols-baseline/outlined.css';"; }
`,
    )
    const { logger, warnings } = createTestLogger({ warn: true })
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.match(woff[0], /^material-symbols-sharp-.*\.woff2$/)
    const cssText = Object.entries(files)
      .filter(([name]) => name.endsWith('.css'))
      .map(([, buf]) => buf.toString('utf8'))
      .join('\n')
    assert.match(cssText, /@media screen\s*{\s*@supports \(display:\s*grid\)\s*{\s*@layer base\s*{/)
    assert.ok(warnings.some((line) => line.includes('variant "outlined" is not in use')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the CSS plugin transforms preprocessor requests and skips special queries', async () => {
  const dir = await makeBuildProject()
  try {
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin, cssPlugin] = plugins
    const { logger } = createTestLogger()
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'build' })
    const css = `@font-face { font-family: "Material Symbols Baseline Outlined"; src: url(./material-symbols-outlined.woff2) format("woff2"); }`
    for (const ext of ['scss', 'sass', 'less', 'styl', 'stylus', 'pcss', 'postcss', 'sss']) {
      const result = await cssPlugin.transform.call({}, css, `/p/src/style.${ext}`)
      assert.ok(result && result.code.includes('@msb-font/material-symbols-outlined.woff2'), ext)
    }
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?worker'), null)
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?raw'), null)
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?url'), null)
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?commonjs-proxy'), null)
    const inline = await cssPlugin.transform.call({}, css, '/p/src/style.css?inline')
    assert.ok(inline && inline.code.includes('@msb-font/material-symbols-outlined.woff2'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('?inline CSS imports replace font tokens in JS chunks without corrupting quotes', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import inlineCss from 'material-symbols-baseline/outlined.css?inline'
import { icon } from 'material-symbols-baseline'
globalThis.css = inlineCss
export const a = icon('home')
`,
    )
    const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    const chunk = Object.entries(files).find(([name]) => name.endsWith('.js'))
    assert.ok(chunk)
    const code = chunk[1].toString('utf8')
    assert.ok(code.includes(`/assets/${woff[0]}`))
    assert.ok(!code.includes('@msb-font'))
    assert.ok(!code.includes('material-symbols-baseline.invalid'))
    assert.equal(warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Vite 6 and 7 asset placeholders with short ids are deleted as stale full fonts', async () => {
  const dir = await makeBuildProject()
  try {
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin, cssPlugin] = plugins
    const { logger } = createTestLogger()
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'build' })
    const css = [
      '@font-face { font-family: "Material Symbols Baseline Outlined"; src: url("__VITE_ASSET__2a8f3b1c__") format("woff2"); }',
      '@font-face { font-family: "Material Symbols Baseline Rounded"; src: url("__VITE_ASSET__9d8e7f6a__$_used__") format("woff2"); }',
    ].join('\n')
    const transformed = await cssPlugin.transform.call({}, css, '/p/src/style.css')
    assert.ok(transformed)
    const staleFiles = {
      '2a8f3b1c': 'assets/material-symbols-outlined-full.woff2',
      '9d8e7f6a': 'assets/material-symbols-rounded-full.woff2',
    }
    const bundle = {}
    for (const name of Object.values(staleFiles)) {
      bundle[name] = { type: 'asset', fileName: name, source: Buffer.alloc(4031100) }
    }
    bundle['assets/index.css'] = { type: 'asset', fileName: 'assets/index.css', source: Buffer.from(transformed.code) }
    const emittedFiles = new Map()
    let nextId = 0
    const context = {
      getModuleIds: () => ['/p/src/style.css'],
      getFileName(refId) {
        if (staleFiles[refId]) return staleFiles[refId]
        return emittedFiles.get(refId)
      },
      emitFile(file) {
        const refId = `emitted-${nextId++}`
        const fileName = `assets/${file.name.replace('.woff2', '-subset.woff2')}`
        emittedFiles.set(refId, fileName)
        bundle[fileName] = { type: 'asset', fileName, source: file.source }
        return refId
      },
    }
    await prePlugin.generateBundle.handler.call(context, {}, bundle)
    assert.ok(!bundle['assets/material-symbols-outlined-full.woff2'])
    assert.ok(!bundle['assets/material-symbols-rounded-full.woff2'])
    const subsetWoff = Object.keys(bundle).filter((name) => name.endsWith('-subset.woff2'))
    assert.equal(subsetWoff.length, 2)
    const cssText = bundle['assets/index.css'].source.toString('utf8')
    assert.ok(!cssText.includes('@msb-font'))
    assert.ok(!cssText.includes('material-symbols-baseline.invalid'))
    assert.ok(!cssText.includes('__VITE_ASSET__'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cached style modules that imported package fonts are re-transformed', async () => {
  const dir = await makeBuildProject()
  try {
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin, cssPlugin] = plugins
    const { logger } = createTestLogger()
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'build' })
    const css = `@font-face { font-family: "Material Symbols Baseline Outlined"; src: url("__VITE_ASSET__2a8f3b1c__") format("woff2"); }`
    await cssPlugin.transform.call({}, css, '/p/src/a.css')
    assert.equal(cssPlugin.shouldTransformCachedModule({ id: '/p/src/a.css' }), true)
    assert.equal(cssPlugin.shouldTransformCachedModule({ id: '/p/src/other.css' }), null)
    await cssPlugin.transform.call({}, '.a{color:red}', '/p/src/a.css')
    assert.equal(cssPlugin.shouldTransformCachedModule({ id: '/p/src/a.css' }), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
