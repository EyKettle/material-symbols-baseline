import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import fontReducer from '../../src/index.js'
import {
  makeProject,
  createViteConfig,
  createPluginDriver,
  onCleanup,
  createTestLogger,
  drainTasks,
  waitForImmediate,
  waitForTimers,
  repoRoot,
} from '../helpers.js'

const iconResolve = async (specifier) =>
  specifier === 'material-symbols-baseline' ? path.join(repoRoot, 'src', 'icon.js') : null
const unknownSource = `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_static')
export function App({ v }) {
  return <div><Icon id="bad_dynamic" variant={v} /><Icon id="bad_static_variant" variant="sharp" /></div>
}
`

test('unknown icon literals are diagnosed without any in-use variant', async (t) => {
  const dir = await makeProject(t, { files: { 'src/main.jsx': unknownSource } })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  const main = path.join(dir, 'src', 'main.jsx')
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'info', scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')) },
    { logger, resolve: iconResolve },
  )
  await driver.buildStart()
  await driver.transform(unknownSource, main)
  await driver.generateBundle({}, { moduleIds: [main] })
  const expected = [
    '"bad_static" is not a known icon name for variant "outlined"',
    '"bad_dynamic" is not a known icon name for variant "outlined"',
    '"bad_dynamic" is not a known icon name for variant "rounded"',
    '"bad_dynamic" is not a known icon name for variant "sharp"',
    '"bad_static_variant" is not a known icon name for variant "sharp"',
  ]
  for (const line of expected) assert.ok(warnings.some((warning) => warning.includes(line)), line)
  assert.ok(warnings.some((line) => line.includes('variant "sharp" is not in use')))
  assert.ok(!infos.some((line) => line.includes('icon(s)')))
})

test('empty string CSS content emits no warning while dynamic content still warns', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'src/main.jsx': `import './style.css'\nexport const ready = true\n`,
      'src/style.css': `@import 'material-symbols-baseline/outlined.css';\n.empty::before { content: ""; }\n.dynamic::before { content: var(--icon); }\n`,
    },
  })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'info', variants: ['outlined'], scan: (s) => s.files('**/*.css', s.css('.empty::before, .dynamic::before').property('content')) },
    { logger },
  )
  await driver.buildStart()
  await driver.generateBundle({})
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /icon name is not a static string literal/)
  assert.ok(infos.some((line) => line.includes('variant "outlined": 0 icon(s)')))
})

test('dev server reports single-point diagnostics without variant-not-in-use', async (t) => {
  const dir = await makeProject(t, {
    react: true,
    files: {
      'src/main.jsx': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('bad_one')\nexport const b = icon('home')\n`,
      'src/App.jsx': `export const c = <Icon id="bad_jsx" />\n`,
    },
  })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const server = await createServer(
    createViteConfig(dir, {
      logger,
      server: { host: '127.0.0.1', port: 0 },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn', scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id')) })],
    }),
  )
  onCleanup(t, () => server.close())
  await server.listen()
  await waitForTimers(t, () => warnings.some((line) => line.includes('"bad_jsx"')))
  assert.ok(!warnings.some((line) => line.includes('is not in use')))
  assert.ok(!infos.some((line) => line.includes('icon(s)')))
  t.mock.timers.tick(600)
  await drainTasks()
  assert.equal(warnings.filter((line) => line.includes('"bad_jsx"')).length, 1)
  const address = server.httpServer.address()
  const response = await fetch(`http://${address.address}:${address.port}/src/main.jsx`)
  assert.equal(response.status, 200)
  await response.text()
  await waitForTimers(t, () => warnings.some((line) => line.includes('"bad_one"')))
  t.mock.timers.tick(600)
  await drainTasks()
  assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
  assert.equal(warnings.filter((line) => line.includes('"bad_jsx"')).length, 1)
  assert.ok(!warnings.some((line) => line.includes('is not in use')))
})

test('dev server reports no variant-not-in-use with slow CSS, disabled pretransform and lazy variants', async (t) => {
  const dir = await makeProject(t, {
    react: true,
    files: {
      'src/outlined.css': `@import "material-symbols-baseline/outlined.css";\n`,
      'src/sharp.css': `@import "material-symbols-baseline/sharp.css";\n`,
      'src/main.jsx': `import './outlined.css'\nimport { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`,
      'src/lazy.jsx': `import './sharp.css'\nexport function Lazy() { return <Icon id="settings" variant="sharp" /> }\n`,
    },
  })
  const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
  const cssWaiters = []
  const slowCss = {
    name: 'slow-css',
    enforce: 'pre',
    async transform(_code, id) {
      if (id.includes('.css')) await new Promise((resolve) => cssWaiters.push(resolve))
      return null
    },
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const server = await createServer(
    createViteConfig(dir, {
      logger,
      server: { host: '127.0.0.1', port: 0, preTransformRequests: false },
      plugins: [
        slowCss,
        fontReducer({
          root: 'src',
          logLevel: 'warn',
          scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
        }),
      ],
    }),
  )
  onCleanup(t, () => server.close())
  await server.listen()
  const address = server.httpServer.address()
  const base = `http://${address.address}:${address.port}`
  await fetch(`${base}/src/main.jsx`).then((r) => r.text())
  t.mock.timers.tick(600)
  await drainTasks()
  assert.equal(warnings.length, 0)
  await fetch(`${base}/src/lazy.jsx`).then((r) => r.text())
  const outlined = fetch(`${base}/src/outlined.css`)
  const sharp = fetch(`${base}/src/sharp.css`)
  await waitForImmediate(() => cssWaiters.length >= 2)
  t.mock.timers.tick(300)
  await drainTasks()
  assert.equal(warnings.length, 0)
  for (const resolve of cssWaiters.splice(0)) resolve()
  const [outlinedResponse, sharpResponse] = await Promise.all([outlined, sharp])
  assert.equal(outlinedResponse.status, 200)
  assert.equal(sharpResponse.status, 200)
  await Promise.all([outlinedResponse.text(), sharpResponse.text()])
  t.mock.timers.tick(700)
  await drainTasks()
  assert.equal(warnings.length, 0)
})

test('middleware mode server close clears the pending diagnostics flush', async (t) => {
  const dir = await makeProject(t, {
    files: { 'src/main.jsx': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('bad_one')\n` },
  })
  const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
  const server = await createServer(
    createViteConfig(dir, {
      logger,
      server: { middlewareMode: true, hmr: false, watch: null },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    }),
  )
  onCleanup(t, () => server.close())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  assert.ok(await server.transformRequest('/src/main.jsx'))
  await server.close()
  t.mock.timers.tick(450)
  await drainTasks()
  assert.deepEqual(warnings, [])
})

test('build rounds diagnose the current unknown icon at the same location', async (t) => {
  const code = (name) => `import 'material-symbols-baseline/outlined.css'\nimport { icon } from 'material-symbols-baseline'\nexport const a = icon('${name}')\n`
  const dir = await makeProject(t, { files: { 'src/main.jsx': code('bad_one') } })
  const main = path.join(dir, 'src', 'main.jsx')
  const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'warn', variants: ['outlined'] },
    { logger, resolve: iconResolve },
  )
  const runRound = async (source) => {
    await driver.buildStart()
    await driver.transform(source, main)
    await driver.generateBundle({}, { moduleIds: [main] })
  }
  await writeFile(main, code('bad_one'))
  await runRound(code('bad_one'))
  assert.ok(warnings.some((line) => line.includes('"bad_one"')))
  warnings.length = 0
  await writeFile(main, code('bad_two'))
  await runRound(code('bad_two'))
  assert.ok(warnings.some((line) => line.includes('"bad_two"')))
  assert.ok(!warnings.some((line) => line.includes('"bad_one"')))
})
