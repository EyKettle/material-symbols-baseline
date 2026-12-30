import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import {
  makeProject,
  createPluginDriver,
  repoRoot,
  waitFor,
  createTestLogger,
  createFakeServer,
} from '../helpers.js'

test('dev watcher invalidates cached module info without scan rules enabled', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'src/target.js': `export const v = 1\n`,
    },
  })
  const { loadModuleInfo, clearModuleInfoCache } = await import('../../src/scanner/resolution.js')
  const target = path.join(dir, 'src', 'target.js')
  clearModuleInfoCache()
  const first = await loadModuleInfo(target)
  assert.ok(first.exports.has('v'))
  const { logger } = createTestLogger()
  const driver = await createPluginDriver(t, dir, { root: 'src', logLevel: 'warn' }, { command: 'serve', logger })
  const { fakeServer, handlers } = createFakeServer()
  driver.prePlugin.configureServer(fakeServer)
  assert.equal(typeof handlers.unlink, 'function')
  await writeFile(target, `export const w = 2\n`)
  handlers.unlink(target)
  await new Promise((resolve) => setTimeout(resolve, 20))
  const second = await loadModuleInfo(target)
  assert.ok(second.exports.has('w'))
  assert.ok(!second.exports.has('v'))
})

test('async config scan results are discarded after the file is unlinked', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'src/main.jsx': `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
`,
    },
  })
  const file = path.join(dir, 'src', 'main.jsx')
  const { logger, warnings } = createTestLogger({ warn: true })
  const driver = await createPluginDriver(
    t,
    dir,
    {
      root: 'src',
      logLevel: 'warn',
      scan: (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0)),
    },
    { command: 'serve', logger },
  )
  const { prePlugin } = driver
  let releaseResolve
  const gate = new Promise((resolve) => { releaseResolve = resolve })
  let markCalled
  const called = new Promise((resolve) => { markCalled = resolve })
  const { fakeServer, handlers } = createFakeServer(async (specifier) => {
    if (specifier !== 'material-symbols-baseline') return null
    markCalled()
    await gate
    return { id: path.join(dir, 'node_modules', 'material-symbols-baseline', 'src', 'index.js') }
  })
  prePlugin.configureServer(fakeServer)
  await called
  await rm(file)
  handlers.unlink(file)
  releaseResolve()
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.ok(!warnings.some((line) => line.includes('bad_one')))
})

test('dev watcher rescans scanned files when an imported dependency changes', async (t) => {
  const dir = await makeProject(t, {
    react: true,
    files: {
      'src/props.js': `export const p = { id: 'bad_one' }\n`,
      'src/App.jsx': `import { p } from './props.js'
export const a = <Icon {...p} />
`,
    },
  })
  const props = path.join(dir, 'src', 'props.js')
  const { logger, warnings } = createTestLogger({ warn: true })
  const driver = await createPluginDriver(
    t,
    dir,
    {
      root: 'src',
      logLevel: 'warn',
      scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id')),
    },
    { command: 'serve', logger },
  )
  const { prePlugin } = driver
  const { fakeServer, handlers } = createFakeServer(async (specifier, importer) => {
    if (specifier !== './props.js') return null
    return { id: path.join(path.dirname(importer), 'props.js') }
  })
  prePlugin.configureServer(fakeServer)
  await waitFor(() => warnings.some((line) => line.includes('"bad_one"')))
  assert.ok(
    warnings.some((line) =>
      line.includes('"bad_one" is not a known icon name for variant "outlined"'),
    ),
  )
  warnings.length = 0
  await writeFile(props, `export const p = { id: 'bad_two' }\n`)
  handlers.change(props)
  await waitFor(() => warnings.some((line) => line.includes('"bad_two"')))
  assert.ok(
    warnings.some((line) =>
      line.includes('"bad_two" is not a known icon name for variant "outlined"'),
    ),
  )
  warnings.length = 0
  await rm(props)
  handlers.unlink(props)
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.ok(!warnings.some((line) => line.includes('"bad_two"')))
})

test('initial dev scan skips files removed by the watcher and continues with the batch', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'src/a.jsx': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`,
      'src/b.jsx': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('bad_b')\n`,
      'src/c.jsx': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('bad_c')\n`,
    },
  })
  const removed = path.join(dir, 'src', 'b.jsx')
  const { logger, warnings } = createTestLogger({ warn: true })
  const driver = await createPluginDriver(
    t,
    dir,
    {
      root: 'src',
      logLevel: 'warn',
      scan: (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0)),
    },
    { command: 'serve', logger },
  )
  const { prePlugin } = driver
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let markCalled
  const called = new Promise((resolve) => { markCalled = resolve })
  const { fakeServer, handlers } = createFakeServer(async (specifier) => {
    if (specifier !== 'material-symbols-baseline') return null
    markCalled()
    await gate
    return { id: path.join(repoRoot, 'src', 'icon.js') }
  })
  prePlugin.configureServer(fakeServer)
  await called
  await rm(removed)
  handlers.unlink(removed)
  release()
  await waitFor(() => warnings.some((line) => line.includes('"bad_c"')))
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(!warnings.some((line) => line.includes('ENOENT')))
  assert.ok(!warnings.some((line) => line.includes('failed to scan configured files')))
  assert.ok(!warnings.some((line) => line.includes('"bad_b"')))
})
