import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, cp, appendFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build, createBuilder } from 'vite'
import fontReducer from '../../src/index.js'
import {
  makeProject,
  createViteConfig,
  createPluginDriver,
  repoRoot,
  listDist,
  readOutputTree,
  createTestLogger,
  referenceSubset,
} from '../helpers.js'

test('plugin does not scan its own package files', async (t) => {
  const { logger, warnings } = createTestLogger({ warn: true })
  const driver = await createPluginDriver(
    t,
    repoRoot,
    { root: 'src', logLevel: 'warn' },
    { logger },
  )
  const id = path.join(repoRoot, 'src', 'self.js')
  const result = await driver.transform(
    `import { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`,
    id,
  )
  assert.equal(result, null)
  assert.deepEqual(warnings, [])
})

test('plugin applies icon scanning to client only and CSS font handling to client and SSR', async () => {
  const plugins = await fontReducer({ root: 'src' })
  const prePlugin = plugins.find((plugin) => plugin.name === 'material-symbols-baseline:font-reducer')
  const cssPlugin = plugins.find((plugin) => plugin.name === 'material-symbols-baseline:font-reducer-css')
  assert.equal(plugins.length, 2)
  assert.equal(prePlugin.applyToEnvironment({ name: 'client' }), true)
  assert.equal(prePlugin.applyToEnvironment({ name: 'ssr' }), false)
  assert.equal(cssPlugin.applyToEnvironment({ name: 'client' }), true)
  assert.equal(cssPlugin.applyToEnvironment({ name: 'ssr' }), true)
})

test('SSR build emits no fonts and ignores server-only icon calls', async (t) => {
  const dir = await makeProject(t, {
    react: true,
    files: {
      'src/main.jsx': `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
export function App() { return <div>hello</div> }
`,
      'src/server.js': `import { icon } from 'material-symbols-baseline'
export const b = icon('search')
`,
    },
  })
  const { logger, warnings } = createTestLogger({ warn: true })
  await build(
    createViteConfig(dir, {
      logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    }),
  )
  const clientFiles = await listDist(dir)
  const clientWoff = Object.keys(clientFiles).filter((name) => name.endsWith('.woff2'))
  assert.equal(clientWoff.length, 1)
  assert.deepEqual(clientFiles[clientWoff[0]], await referenceSubset('outlined', ['home']))
  await build(
    createViteConfig(dir, {
      logger,
      build: { ssr: 'src/server.js', outDir: 'dist-ssr' },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    }),
  )
  const ssrFiles = await readdir(path.join(dir, 'dist-ssr'))
  assert.ok(!ssrFiles.some((name) => name.endsWith('.woff2')))
  assert.equal(warnings.length, 0)
})

test('importing the package in Node does not load the plugin module', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'package.json': JSON.stringify({ name: 'entry', private: true, type: 'module' }),
    },
  })
  await cp(path.join(repoRoot, 'src'), path.join(dir, 'src'), { recursive: true })
  await appendFile(path.join(dir, 'src', 'plugin.js'), "\nconsole.error('PLUGIN_LOADED')\n")
  const { execFile } = await import('node:child_process')
  const { stdout, stderr } = await new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--input-type=module', '-e', `import * as ns from './src/index.js'; console.log(typeof ns.default, ns.icon('home'))`],
      { cwd: dir },
      (error, stdout, stderr) => resolve({ stdout, stderr, error }),
    )
  })
  assert.equal(stdout.trim(), 'function home')
  assert.ok(!stderr.includes('PLUGIN_LOADED'))
})

function assertSsrOutputContract(tree, warnings) {
  const entries = Object.entries(tree)
  const cssFiles = entries.filter(([name]) => name.endsWith('.css'))
  assert.ok(cssFiles.length > 0, 'SSR output contains no CSS assets')
  assert.ok(entries.some(([name]) => name.endsWith('.js')), 'SSR output contains no JavaScript chunk')
  const combinedCss = cssFiles.map(([, bytes]) => bytes.toString('utf8')).join('\n')
  assert.ok(combinedCss.includes('.material-symbols-outlined'), 'SSR CSS lost material-symbols-baseline class rules')
  assert.deepEqual(warnings, [])
  const fontFiles = entries.filter(([name]) => name.endsWith('.woff2') || name.endsWith('.ttf'))
  const fontNames = fontFiles.map(([name]) => name)
  const fontSummary = fontFiles.map(([name, bytes]) => `${name} (${bytes.length}B)`)
  const cssViolations = cssFiles.flatMap(([name, bytes]) => {
    const css = bytes.toString('utf8')
    return ['.woff2', '@msb-font/', 'material-symbols-baseline.invalid']
      .filter((token) => css.includes(token))
      .map((token) => `${name} contains ${token}`)
  })
  assert.deepEqual(
    fontNames,
    [],
    `SSR output contains font binaries or CSS references: ${[...fontSummary, ...cssViolations].join(', ')}`,
  )
  for (const [name, bytes] of cssFiles) {
    const css = bytes.toString('utf8')
    assert.ok(!css.includes('.woff2'), `${name} contains .woff2`)
    assert.ok(!css.includes('@msb-font/'), `${name} contains @msb-font/`)
    assert.ok(!css.includes('material-symbols-baseline.invalid'), `${name} contains material-symbols-baseline.invalid`)
  }
}

test('SSR builds omit font assets and references when SSR assets are emitted', async (t) => {
  const cases = [
    {
      name: 'direct package CSS import',
      files: {
        'src/server.js': `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const iconName = icon('search')
`,
      },
    },
    {
      name: 'indirect package CSS import',
      files: {
        'src/style.css': `@import 'material-symbols-baseline/outlined.css';\n`,
        'src/server.js': `import './style.css'
import { icon } from 'material-symbols-baseline'
export const iconName = icon('search')
`,
      },
    },
  ]
  for (const item of cases) {
    await t.test(item.name, async (t) => {
      const dir = await makeProject(t, { files: item.files })
      const { logger, warnings } = createTestLogger({ warn: true })
      await build(
        createViteConfig(dir, {
          logger,
          build: { ssr: 'src/server.js', outDir: 'dist-ssr', ssrEmitAssets: true },
          plugins: [await fontReducer({ root: 'src', logLevel: 'warn' })],
        }),
      )
      assertSsrOutputContract(await readOutputTree(path.join(dir, 'dist-ssr')), warnings)
    })
  }
})

test('multi-environment client and SSR builds keep SSR font-free and client subsets intact', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'index.html': '<!doctype html><html><body><script type="module" src="/src/main.js"></script></body></html>',
      'src/style.css': `@import 'material-symbols-baseline/outlined.css';\n`,
      'src/main.js': `import './style.css'
import { icon } from 'material-symbols-baseline'
export const iconName = icon('home')
`,
      'src/server.js': `import './style.css'
import { icon } from 'material-symbols-baseline'
export function render() { return icon('search') }
`,
    },
  })
  const { logger, warnings } = createTestLogger({ warn: true })
  const builder = await createBuilder(
    createViteConfig(dir, {
      logger,
      environments: {
        client: { build: { outDir: 'dist/client' } },
        ssr: { build: { ssr: 'src/server.js', outDir: 'dist/ssr', emitAssets: true } },
      },
      plugins: [await fontReducer({ root: 'src', logLevel: 'warn' })],
    }),
  )
  await builder.build(builder.environments.client)
  await builder.build(builder.environments.ssr)
  const ssrTree = await readOutputTree(path.join(dir, 'dist/ssr'))
  const clientTree = await readOutputTree(path.join(dir, 'dist/client'))
  const clientWoff = Object.keys(clientTree).filter((name) => name.endsWith('.woff2'))
  assert.equal(clientWoff.length, 1, `client output contains ${clientWoff.length} woff2 files`)
  assert.deepEqual(clientTree[clientWoff[0]], await referenceSubset('outlined', ['home']))
  const serverEntry = path.join(dir, 'dist/ssr', 'server.js')
  const mod = await import(pathToFileURL(serverEntry).href)
  assert.equal(typeof mod.render, 'function')
  assert.equal(mod.render(), 'search')
  assertSsrOutputContract(ssrTree, warnings)
})
