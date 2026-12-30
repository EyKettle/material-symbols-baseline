import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, readFile, rm, symlink, cp } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import fontReducer from '../../src/index.js'
import {
  makeProject,
  createViteConfig,
  onCleanup,
  repoRoot,
  repoRootFsUrl,
  dirLinkType,
  createTestLogger,
  waitForTimers,
  drainTasks,
} from '../helpers.js'

test('dev server serves the full font and rewrites the CSS entry', async (t) => {
  const dir = await makeProject(t)
  const server = await createServer(
    createViteConfig(dir, {
      server: { host: '127.0.0.1', port: 0, middlewareMode: false },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    }),
  )
  onCleanup(t, () => server.close())
  await writeFile(
    path.join(dir, 'src', 'main.jsx'),
    `import 'material-symbols-baseline/outlined.css'
export const a = 1
`,
  )
  await server.listen()
  const address = server.httpServer.address()
  const base = `http://${address.address}:${address.port}`
  const mainResponse = await fetch(`${base}/src/main.jsx`)
  assert.equal(mainResponse.status, 200)
  const cssUrl = new URL(`${repoRootFsUrl}/assets/outlined.css`, base)
  const cssResponse = await fetch(cssUrl)
  assert.equal(cssResponse.status, 200)
  const css = await cssResponse.text()
  assert.match(css, /@msb-font\/material-symbols-outlined\.woff2/)
  const fontResponse = await fetch(`${base}/@msb-font/material-symbols-outlined.woff2`)
  assert.equal(fontResponse.status, 200)
  assert.equal(fontResponse.headers.get('content-type'), 'font/woff2')
  const bytes = await fontResponse.arrayBuffer()
  assert.equal(bytes.byteLength, (await readFile(path.join(repoRoot, 'assets', 'material-symbols-outlined.woff2'))).byteLength)
})

test('dev cold start maps the optimized dep back to its source entry without fallback warnings', async (t) => {
  const dir = await makeProject(t)
  const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
  const server = await createServer(
    createViteConfig(dir, {
      logger,
      server: { host: '127.0.0.1', port: 0, middlewareMode: false },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    }),
  )
  onCleanup(t, () => server.close())
  const pkgDir = path.join(dir, 'node_modules', 'material-symbols-baseline')
  await rm(pkgDir, { recursive: true, force: true })
  await mkdir(pkgDir, { recursive: true })
  await cp(path.join(repoRoot, 'src'), path.join(pkgDir, 'src'), { recursive: true })
  await cp(path.join(repoRoot, 'package.json'), path.join(pkgDir, 'package.json'))
  await symlink(path.join(repoRoot, 'assets'), path.join(pkgDir, 'assets'), dirLinkType)
  await symlink(path.join(repoRoot, 'node_modules'), path.join(pkgDir, 'node_modules'), dirLinkType)
  await writeFile(
    path.join(dir, 'src', 'main.jsx'),
    `import { icon } from 'material-symbols-baseline'
globalThis.x = icon('home')
`,
  )
  await server.listen()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const address = server.httpServer.address()
  const base = `http://${address.address}:${address.port}`
  const response = await fetch(`${base}/src/main.jsx`)
  assert.equal(response.status, 200)
  await response.text()
  let metadata = null
  await waitForTimers(t, () => {
    const optimizer = server.environments.client.depsOptimizer
    const deps = Object.values(optimizer?.metadata?.optimized ?? {})
    if (deps.some((dep) => dep?.id === 'material-symbols-baseline')) {
      metadata = deps
      return true
    }
    return false
  })
  assert.ok(metadata, 'dep optimizer metadata was not populated')
  t.mock.timers.tick(300)
  await drainTasks()
  assert.equal(
    warnings.filter((line) => line.includes('could not resolve call target')).length,
    0,
  )
})
