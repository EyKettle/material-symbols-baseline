import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, repoRoot, listDist, waitFor, createTestLogger, createFakeServer } from '../helpers.js'

test('watch rebuild drops removed modules, files and variants', async () => {
  const dir = await makeBuildProject()
  let watcher
  try {
    const main = path.join(dir, 'src', 'main.jsx')
    const extra = path.join(dir, 'src', 'extra.jsx')
    await writeFile(path.join(dir, 'src', 'outlined.css'), `@import "material-symbols-baseline/outlined.css";\n`)
    await writeFile(path.join(dir, 'src', 'sharp.css'), `@import "material-symbols-baseline/sharp.css";\n`)
    await writeFile(
      extra,
      `import './sharp.css'
export function Extra() { return <Icon id="settings" variant="sharp" /> }
`,
    )
    await writeFile(
      main,
      `import './outlined.css'
import './extra.jsx'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
    let endCount = 0
    const waiters = []
    const waitForEnd = (timeout = 15000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for watch build')), timeout)
        waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    const waitForNextEnd = (after, timeout) => {
      if (endCount > after) return Promise.resolve()
      return waitForEnd(timeout)
    }
    watcher = await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
        }),
      ],
      build: { watch: { buildDelay: 150 } },
    })
    watcher.on('event', (event) => {
      if (event.code === 'END') {
        endCount += 1
        const pending = waiters.splice(0)
        for (const resolve of pending) resolve()
      }
    })
    await waitForNextEnd(0)
    const firstFiles = await listDist(dir)
    const firstWoff = Object.keys(firstFiles).filter((name) => name.endsWith('.woff2'))
    assert.equal(firstWoff.length, 2)
    const infoStart = infos.length
    const beforeChange = endCount
    await writeFile(
      main,
      `import './outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    await rm(extra)
    await rm(path.join(dir, 'src', 'sharp.css'))
    let seenEnd = beforeChange
    let converged = false
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await waitForNextEnd(seenEnd)
      seenEnd = endCount
      let files
      try {
        files = await listDist(dir)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        throw error
      }
      const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
      if (woff.length === 1 && woff[0].includes('outlined')) {
        converged = true
        for (const [name, bytes] of Object.entries(files)) {
          assert.ok(bytes.byteLength < 100000, `${name} is unexpectedly large`)
        }
        break
      }
    }
    assert.ok(converged, 'watch rebuild did not converge to the outlined-only output')
    assert.ok(!infos.slice(infoStart).some((line) => line.includes('variant "sharp"')))
    assert.equal(warnings.length, 0)
  } finally {
    if (watcher) await watcher.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('reusing the plugin array across builds isolates each round', async () => {
  const dir = await makeBuildProject()
  try {
    const main = path.join(dir, 'src', 'main.jsx')
    const extra = path.join(dir, 'src', 'extra.jsx')
    await writeFile(path.join(dir, 'src', 'outlined.css'), `@import "material-symbols-baseline/outlined.css";\n`)
    await writeFile(path.join(dir, 'src', 'sharp.css'), `@import "material-symbols-baseline/sharp.css";\n`)
    await writeFile(
      extra,
      `import './sharp.css'
export function Extra() { return <Icon id="settings" variant="sharp" /> }
`,
    )
    await writeFile(
      main,
      `import './outlined.css'
import './extra.jsx'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
    const plugins = await fontReducer({
      root: 'src',
      logLevel: 'info',
      scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
    })
    const config = {
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins,
    }
    await build(config)
    const firstWoff = Object.keys(await listDist(dir)).filter((name) => name.endsWith('.woff2'))
    assert.equal(firstWoff.length, 2)
    warnings.length = 0
    infos.length = 0
    await writeFile(
      main,
      `import './outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    await rm(extra)
    await rm(path.join(dir, 'src', 'sharp.css'))
    await build(config)
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.ok(woff[0].includes('outlined'))
    for (const [name, bytes] of Object.entries(files)) {
      assert.ok(bytes.byteLength < 100000, `${name} is unexpectedly large`)
    }
    assert.ok(!infos.some((line) => line.includes('variant "sharp"')))
    assert.equal(warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('probe hits replace cache-busted keys and diagnose same-location icon changes', async () => {
  const dir = await makeBuildProject()
  try {
    const file = path.join(dir, 'src', 'main.jsx')
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin] = plugins
    const { logger, warnings } = createTestLogger({ warn: true })
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    const context = {
      resolve: async (specifier) =>
        specifier === 'material-symbols-baseline' ? path.join(repoRoot, 'src', 'icon.js') : null,
    }
    const code = (name) => `import { icon } from 'material-symbols-baseline'\nexport const a = icon('${name}')\n`
    await prePlugin.transform.call(context, code('bad_one'), `${file}?v=1`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
    await prePlugin.transform.call(context, code('bad_one'), `${file}?t=1234567890123`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
    await prePlugin.transform.call(context, code('bad_two'), `${file}?v=2`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
    assert.equal(warnings.filter((line) => line.includes('"bad_two"')).length, 1)
    prePlugin.closeBundle()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('concurrent SFC sub-request probes keep independent hits and parent changes invalidate them', async () => {
  const dir = await makeBuildProject()
  try {
    const file = path.join(dir, 'src', 'App.vue')
    await writeFile(file, `<template><div /></template>\n`)
    const { logger, warnings } = createTestLogger({ warn: true })
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin] = plugins
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    let release
    let gate = new Promise((resolve) => { release = resolve })
    const { fakeServer, handlers } = createFakeServer(async (specifier) => {
      if (specifier !== 'material-symbols-baseline') return null
      await gate
      return { id: path.join(repoRoot, 'src', 'icon.js') }
    })
    prePlugin.configureServer(fakeServer)
    const code = (name) => `import { icon } from 'material-symbols-baseline'\nexport const a = icon('${name}')\n`
    const script = prePlugin.transform.call({}, code('bad_script'), `${file}?vue&type=script&lang.ts`)
    const setup = prePlugin.transform.call(
      {},
      code('bad_setup'),
      `${file}?vue&type=script&setup=true&lang.ts`,
    )
    release()
    await Promise.all([script, setup])
    await waitFor(() => warnings.some((line) => line.includes('"bad_script"')))
    await waitFor(() => warnings.some((line) => line.includes('"bad_setup"')))
    assert.equal(warnings.filter((line) => line.includes('"bad_script"')).length, 1)
    assert.equal(warnings.filter((line) => line.includes('"bad_setup"')).length, 1)
    gate = new Promise((resolve) => { release = resolve })
    const afterChange = prePlugin.transform.call(
      {},
      code('bad_after_change'),
      `${file}?vue&type=script&lang.ts&v=2`,
    )
    handlers.change(file)
    release()
    await afterChange
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.ok(!warnings.some((line) => line.includes('"bad_after_change"')))
    prePlugin.closeBundle()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
