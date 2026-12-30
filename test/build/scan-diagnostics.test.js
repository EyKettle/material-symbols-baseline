import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build, createServer } from 'vite'
import fontReducer from '../../src/index.js'
import {
  makeProject,
  createViteConfig,
  onCleanup,
  createTestLogger,
  drainTasks,
  waitForImmediate,
  waitForTimers,
} from '../helpers.js'

test('unknown icon literals are diagnosed without any in-use variant', async (t) => {
  const dir = await makeProject(t, {
    react: true,
    files: {
      'src/main.jsx': `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_static')
export function App({ v }) {
  return <div><Icon id="bad_dynamic" variant={v} /><Icon id="bad_static_variant" variant="sharp" /></div>
}
`,
    },
  })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  await build(
    createViteConfig(dir, {
      logger,
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
        }),
      ],
    }),
  )
  assert.ok(
    warnings.some((line) =>
      line.includes('"bad_static" is not a known icon name for variant "outlined"'),
    ),
  )
  assert.ok(
    warnings.some((line) =>
      line.includes('"bad_dynamic" is not a known icon name for variant "outlined"'),
    ),
  )
  assert.ok(
    warnings.some((line) =>
      line.includes('"bad_dynamic" is not a known icon name for variant "rounded"'),
    ),
  )
  assert.ok(
    warnings.some((line) =>
      line.includes('"bad_dynamic" is not a known icon name for variant "sharp"'),
    ),
  )
  assert.ok(
    warnings.some((line) =>
      line.includes('"bad_static_variant" is not a known icon name for variant "sharp"'),
    ),
  )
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
  await build(
    createViteConfig(dir, {
      logger,
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) =>
            s.files('**/*.css', s.css('.empty::before, .dynamic::before').property('content')),
        }),
      ],
    }),
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /icon name is not a static string literal/)
  assert.ok(infos.some((line) => line.includes('variant "outlined": 0 icon(s)')))
})

test('dev server reports single-point diagnostics without variant-not-in-use', async (t) => {
  const dir = await makeProject(t, {
    react: true,
    files: {
      'src/main.jsx': `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
export const b = icon('home')
`,
      'src/App.jsx': `export const c = <Icon id="bad_jsx" />\n`,
    },
  })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const server = await createServer(
    createViteConfig(dir, {
      logger,
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'warn',
          scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id')),
        }),
      ],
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
      'src/main.jsx': `import './outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
      'src/lazy.jsx': `import './sharp.css'
export function Lazy() { return <Icon id="settings" variant="sharp" /> }
`,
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
    files: {
      'src/main.jsx': `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
`,
    },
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
  const result = await server.transformRequest('/src/main.jsx')
  assert.ok(result)
  await server.close()
  t.mock.timers.tick(450)
  await drainTasks()
  assert.deepEqual(warnings, [])
})

test('build rounds diagnose the current unknown icon at the same location', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'src/main.jsx': `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
`,
    },
  })
  const main = path.join(dir, 'src', 'main.jsx')
  const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
  const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
  const code = (name) => `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('${name}')
`
  await writeFile(main, code('bad_one'))
  await build(createViteConfig(dir, { logger, plugins }))
  assert.ok(warnings.some((line) => line.includes('"bad_one"')))
  warnings.length = 0
  await writeFile(main, code('bad_two'))
  await build(createViteConfig(dir, { logger, plugins }))
  assert.ok(warnings.some((line) => line.includes('"bad_two"')))
  assert.ok(!warnings.some((line) => line.includes('"bad_one"')))
})
