import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readdir, rm, cp, appendFile } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, repoRoot, tmpRoot, listDist, createTestLogger } from '../helpers.js'

test('plugin does not scan its own package files', async () => {
  const [plugin] = await fontReducer({ root: 'src', logLevel: 'warn' })
  const { logger, warnings } = createTestLogger({ warn: true })
  plugin.configResolved({ root: process.cwd(), logger })
  const id = path.join(repoRoot, 'src', 'self.js')
  const context = { resolve: async () => null }
  const result = await plugin.transform.call(context, `import { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`, id)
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

test('SSR build emits no fonts and ignores server-only icon calls', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
export function App() { return <div>hello</div> }
`,
    )
    await writeFile(
      path.join(dir, 'src', 'server.js'),
      `import { icon } from 'material-symbols-baseline'
export const b = icon('search')
`,
    )
    const { logger, warnings } = createTestLogger({ warn: true })
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const clientWoff = Object.keys(await listDist(dir)).filter((name) => name.endsWith('.woff2'))
    assert.equal(clientWoff.length, 1)
    assert.ok((await listDist(dir))[clientWoff[0]].byteLength > 844)
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      build: { ssr: 'src/server.js', outDir: 'dist-ssr' },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const ssrFiles = await readdir(path.join(dir, 'dist-ssr'))
    assert.ok(!ssrFiles.some((name) => name.endsWith('.woff2')))
    assert.equal(warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('importing the package in Node does not load the plugin module', async () => {
  const dir = await mkdtemp(path.join(tmpRoot, 'msb-entry-'))
  try {
    await cp(path.join(repoRoot, 'src'), path.join(dir, 'src'), { recursive: true })
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'entry', private: true, type: 'module' }))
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
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
