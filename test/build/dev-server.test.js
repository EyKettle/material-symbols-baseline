import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, readFile, rm, symlink, cp } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, repoRoot, repoRootFsUrl, dirLinkType, createTestLogger } from '../helpers.js'

test('dev server serves the full font and rewrites the CSS entry', async () => {
  const dir = await makeBuildProject()
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, middlewareMode: false },
    plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
  })
  try {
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
  } finally {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('dev cold start maps the optimized dep back to its source entry without fallback warnings', async () => {
  const dir = await makeBuildProject()
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, middlewareMode: false },
    plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
  })
  try {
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
    const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
    server.config.logger = logger
    await server.listen()
    const address = server.httpServer.address()
    const base = `http://${address.address}:${address.port}`
    const response = await fetch(`${base}/src/main.jsx`)
    assert.equal(response.status, 200)
    await response.text()
    let metadata = null
    for (let i = 0; i < 50; i += 1) {
      const optimizer = server.environments.client.depsOptimizer
      const deps = [
        ...Object.values(optimizer?.metadata?.optimized ?? {}),
        ...Object.values(optimizer?.metadata?.discovered ?? {}),
      ]
      if (deps.some((dep) => dep?.id === 'material-symbols-baseline')) {
        metadata = deps
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.ok(metadata, 'dep optimizer metadata was not populated')
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(
      warnings.filter((line) => line.includes('could not resolve call target')).length,
      0,
    )
  } finally {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
