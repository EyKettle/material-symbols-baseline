import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, cp, appendFile } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import {
  makeProject,
  createViteConfig,
  createPluginDriver,
  repoRoot,
  listDist,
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

test('plugin applies only to the client environment', async () => {
  const plugins = await fontReducer({ root: 'src' })
  assert.equal(plugins.length, 2)
  for (const plugin of plugins) {
    assert.equal(plugin.applyToEnvironment({ name: 'client' }), true)
    assert.equal(plugin.applyToEnvironment({ name: 'ssr' }), false)
  }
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
