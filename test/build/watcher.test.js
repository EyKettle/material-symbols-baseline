import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import fontReducer from '../../src/index.js'
import { makeBuildProject, repoRoot, waitFor, createTestLogger, createFakeServer } from '../helpers.js'

test('dev watcher invalidates cached module info without scan rules enabled', async () => {
  const dir = await makeBuildProject()
  try {
    const { loadModuleInfo, clearModuleInfoCache } = await import('../../src/scanner/resolution.js')
    const target = path.join(dir, 'src', 'target.js')
    await writeFile(target, `export const v = 1\n`)
    clearModuleInfoCache()
    const first = await loadModuleInfo(target)
    assert.ok(first.exports.has('v'))
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const prePlugin = plugins[0]
    const { logger } = createTestLogger()
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    const { fakeServer, handlers } = createFakeServer()
    prePlugin.configureServer(fakeServer)
    assert.equal(typeof handlers.unlink, 'function')
    await writeFile(target, `export const w = 2\n`)
    handlers.unlink(target)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = await loadModuleInfo(target)
    assert.ok(second.exports.has('w'))
    assert.ok(!second.exports.has('v'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('async config scan results are discarded after the file is unlinked', async () => {
  const dir = await makeBuildProject()
  try {
    const file = path.join(dir, 'src', 'main.jsx')
    await writeFile(
      file,
      `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
`,
    )
    const { logger, warnings } = createTestLogger({ warn: true })
    const plugins = await fontReducer({
      root: 'src',
      logLevel: 'warn',
      scan: (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0)),
    })
    const [prePlugin] = plugins
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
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
    prePlugin.closeBundle()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dev watcher rescans scanned files when an imported dependency changes', async () => {
  const dir = await makeBuildProject()
  try {
    const app = path.join(dir, 'src', 'App.jsx')
    const props = path.join(dir, 'src', 'props.js')
    await writeFile(props, `export const p = { id: 'bad_one' }\n`)
    await writeFile(
      app,
      `import { p } from './props.js'
export const a = <Icon {...p} />
`,
    )
    const { logger, warnings } = createTestLogger({ warn: true })
    const plugins = await fontReducer({
      root: 'src',
      logLevel: 'warn',
      scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id')),
    })
    const [prePlugin] = plugins
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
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
    prePlugin.closeBundle()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('initial dev scan skips files removed by the watcher and continues with the batch', async () => {
  const dir = await makeBuildProject()
  try {
    const first = path.join(dir, 'src', 'a.jsx')
    const removed = path.join(dir, 'src', 'b.jsx')
    const last = path.join(dir, 'src', 'c.jsx')
    const code = (name) => `import { icon } from 'material-symbols-baseline'\nexport const a = icon('${name}')\n`
    await writeFile(first, code('home'))
    await writeFile(removed, code('bad_b'))
    await writeFile(last, code('bad_c'))
    const { logger, warnings } = createTestLogger({ warn: true })
    const plugins = await fontReducer({
      root: 'src',
      logLevel: 'warn',
      scan: (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0)),
    })
    const [prePlugin] = plugins
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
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
    prePlugin.closeBundle()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
