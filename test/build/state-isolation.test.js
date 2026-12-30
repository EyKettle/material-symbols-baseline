import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import {
  makeProject,
  createViteConfig,
  createPluginDriver,
  onCleanup,
  repoRoot,
  listDist,
  drainTasks,
  createTestLogger,
  createFakeServer,
  referenceSubset,
} from '../helpers.js'

const variantFiles = {
  'src/outlined.css': `@import "material-symbols-baseline/outlined.css";\n`,
  'src/sharp.css': `@import "material-symbols-baseline/sharp.css";\n`,
  'src/extra.jsx': `import './sharp.css'\nexport function Extra() { return <Icon id="settings" variant="sharp" /> }\n`,
  'src/main.jsx': `import './outlined.css'\nimport './extra.jsx'\nimport { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`,
}
const outlinedOnlyMain = `import './outlined.css'\nimport { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`

test('watch rebuild drops removed modules, files and variants', async (t) => {
  const dir = await makeProject(t, { react: true, files: variantFiles })
  const main = path.join(dir, 'src', 'main.jsx')
  const extra = path.join(dir, 'src', 'extra.jsx')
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
  let watcher
  onCleanup(t, async () => {
    if (watcher) await watcher.close()
  })
  watcher = await build(
    createViteConfig(dir, {
      logger,
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
        }),
      ],
      build: { watch: { buildDelay: 150 } },
    }),
  )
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
  const firstOutlined = firstWoff.find((name) => name.startsWith('material-symbols-outlined-'))
  const firstSharp = firstWoff.find((name) => name.startsWith('material-symbols-sharp-'))
  assert.ok(firstOutlined && firstSharp)
  assert.deepEqual(firstFiles[firstOutlined], await referenceSubset('outlined', ['home']))
  assert.deepEqual(firstFiles[firstSharp], await referenceSubset('sharp', ['settings']))
  const infoStart = infos.length
  const beforeChange = endCount
  await writeFile(main, outlinedOnlyMain)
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
      assert.deepEqual(files[woff[0]], await referenceSubset('outlined', ['home']))
      break
    }
  }
  assert.ok(converged, 'watch rebuild did not converge to the outlined-only output')
  assert.ok(!infos.slice(infoStart).some((line) => line.includes('variant "sharp"')))
  assert.equal(warnings.length, 0)
})

test('reusing the plugin array across builds isolates each round', async (t) => {
  const dir = await makeProject(t, { react: true, files: variantFiles })
  const main = path.join(dir, 'src', 'main.jsx')
  const extra = path.join(dir, 'src', 'extra.jsx')
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  const plugins = await fontReducer({
    root: 'src',
    logLevel: 'info',
    scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
  })
  const config = createViteConfig(dir, { logger, plugins })
  await build(config)
  const firstFiles = await listDist(dir)
  const firstWoff = Object.keys(firstFiles).filter((name) => name.endsWith('.woff2'))
  assert.equal(firstWoff.length, 2)
  const firstOutlined = firstWoff.find((name) => name.startsWith('material-symbols-outlined-'))
  const firstSharp = firstWoff.find((name) => name.startsWith('material-symbols-sharp-'))
  assert.ok(firstOutlined && firstSharp)
  assert.deepEqual(firstFiles[firstOutlined], await referenceSubset('outlined', ['home']))
  assert.deepEqual(firstFiles[firstSharp], await referenceSubset('sharp', ['settings']))
  warnings.length = 0
  infos.length = 0
  await writeFile(main, outlinedOnlyMain)
  await rm(extra)
  await rm(path.join(dir, 'src', 'sharp.css'))
  await build(config)
  const files = await listDist(dir)
  const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
  assert.equal(woff.length, 1)
  assert.ok(woff[0].includes('outlined'))
  assert.deepEqual(files[woff[0]], await referenceSubset('outlined', ['home']))
  assert.ok(!infos.some((line) => line.includes('variant "sharp"')))
  assert.equal(warnings.length, 0)
})

test('probe hits replace cache-busted keys and diagnose same-location icon changes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dir = await makeProject(t)
  const file = path.join(dir, 'src', 'main.jsx')
  const { logger, warnings } = createTestLogger({ warn: true })
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'warn' },
    {
      command: 'serve',
      logger,
      resolve: async (specifier) =>
        specifier === 'material-symbols-baseline' ? path.join(repoRoot, 'src', 'icon.js') : null,
    },
  )
  const code = (name) => `import { icon } from 'material-symbols-baseline'\nexport const a = icon('${name}')\n`
  await driver.transform(code('bad_one'), `${file}?v=1`)
  await drainTasks()
  assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 0)
  t.mock.timers.tick(299)
  await drainTasks()
  assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 0)
  t.mock.timers.tick(1)
  await drainTasks()
  assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
  await driver.transform(code('bad_one'), `${file}?t=1234567890123`)
  await drainTasks()
  t.mock.timers.tick(300)
  await drainTasks()
  assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
  await driver.transform(code('bad_two'), `${file}?v=2`)
  await drainTasks()
  t.mock.timers.tick(300)
  await drainTasks()
  assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
  assert.equal(warnings.filter((line) => line.includes('"bad_two"')).length, 1)
})

test('concurrent SFC sub-request probes keep independent hits and parent changes invalidate them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dir = await makeProject(t, {
    files: {
      'src/App.vue': `<template><div /></template>\n`,
    },
  })
  const file = path.join(dir, 'src', 'App.vue')
  const { logger, warnings } = createTestLogger({ warn: true })
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'warn' },
    { command: 'serve', logger },
  )
  const { prePlugin } = driver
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
  await drainTasks()
  assert.equal(warnings.length, 0)
  t.mock.timers.tick(300)
  await drainTasks()
  assert.ok(warnings.some((line) => line.includes('"bad_script"')))
  assert.ok(warnings.some((line) => line.includes('"bad_setup"')))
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
  await drainTasks()
  t.mock.timers.tick(300)
  await drainTasks()
  assert.ok(!warnings.some((line) => line.includes('"bad_after_change"')))
})
