import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build, createServer } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, waitFor, createTestLogger } from '../helpers.js'

test('unknown icon literals are diagnosed without any in-use variant', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_static')
export function App({ v }) {
  return <div><Icon id="bad_dynamic" variant={v} /><Icon id="bad_static_variant" variant="sharp" /></div>
}
`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
    await build({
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
    })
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
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('empty string CSS content emits no warning while dynamic content still warns', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(path.join(dir, 'src', 'main.jsx'), `import './style.css'\nexport const ready = true\n`)
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `@import 'material-symbols-baseline/outlined.css';\n.empty::before { content: ""; }\n.dynamic::before { content: var(--icon); }\n`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) =>
            s.files('**/*.css', s.css('.empty::before, .dynamic::before').property('content')),
        }),
      ],
    })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /icon name is not a static string literal/)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 0 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dev server reports single-point diagnostics without variant-not-in-use', async () => {
  const dir = await makeBuildProject()
  await writeFile(
    path.join(dir, 'src', 'main.jsx'),
    `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
export const b = icon('home')
`,
  )
  await writeFile(path.join(dir, 'src', 'App.jsx'), `export const c = <Icon id="bad_jsx" />\n`)
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    customLogger: logger,
    server: { host: '127.0.0.1', port: 0 },
    plugins: [
      fontReducer({
        root: 'src',
        logLevel: 'warn',
        scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id')),
      }),
    ],
  })
  try {
    await server.listen()
    await waitFor(() => warnings.some((line) => line.includes('"bad_jsx"')))
    assert.ok(!warnings.some((line) => line.includes('is not in use')))
    assert.ok(!infos.some((line) => line.includes('icon(s)')))
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(warnings.filter((line) => line.includes('"bad_jsx"')).length, 1)
    const address = server.httpServer.address()
    const response = await fetch(`http://${address.address}:${address.port}/src/main.jsx`)
    assert.equal(response.status, 200)
    await response.text()
    await waitFor(() => warnings.some((line) => line.includes('"bad_one"')))
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(warnings.filter((line) => line.includes('"bad_one"')).length, 1)
    assert.equal(warnings.filter((line) => line.includes('"bad_jsx"')).length, 1)
    assert.ok(!warnings.some((line) => line.includes('is not in use')))
  } finally {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('dev server reports no variant-not-in-use with slow CSS, disabled pretransform and lazy variants', async () => {
  const dir = await makeBuildProject()
  await writeFile(path.join(dir, 'src', 'outlined.css'), `@import "material-symbols-baseline/outlined.css";\n`)
  await writeFile(path.join(dir, 'src', 'sharp.css'), `@import "material-symbols-baseline/sharp.css";\n`)
  await writeFile(
    path.join(dir, 'src', 'main.jsx'),
    `import './outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
  )
  await writeFile(
    path.join(dir, 'src', 'lazy.jsx'),
    `import './sharp.css'
export function Lazy() { return <Icon id="settings" variant="sharp" /> }
`,
  )
  const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
  const slowCss = {
    name: 'slow-css',
    enforce: 'pre',
    async transform(_code, id) {
      if (id.includes('.css')) await new Promise((resolve) => setTimeout(resolve, 400))
      return null
    },
  }
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    customLogger: logger,
    server: { host: '127.0.0.1', port: 0, preTransformRequests: false },
    plugins: [
      slowCss,
      fontReducer({
        root: 'src',
        logLevel: 'warn',
        scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
      }),
    ],
  })
  try {
    await server.listen()
    const address = server.httpServer.address()
    const base = `http://${address.address}:${address.port}`
    await fetch(`${base}/src/main.jsx`).then((r) => r.text())
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(warnings.length, 0)
    await fetch(`${base}/src/lazy.jsx`).then((r) => r.text())
    await fetch(`${base}/src/outlined.css`).then((r) => r.text())
    await fetch(`${base}/src/sharp.css`).then((r) => r.text())
    await new Promise((resolve) => setTimeout(resolve, 700))
    assert.equal(warnings.length, 0)
  } finally {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('middleware mode server close clears the pending diagnostics flush', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
`,
    )
    const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
    const server = await createServer({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      customLogger: logger,
      server: { middlewareMode: true, hmr: false, watch: null },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const result = await server.transformRequest('/src/main.jsx')
    assert.ok(result)
    await server.close()
    await new Promise((resolve) => setTimeout(resolve, 450))
    assert.deepEqual(warnings, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('build rounds diagnose the current unknown icon at the same location', async () => {
  const dir = await makeBuildProject()
  try {
    const main = path.join(dir, 'src', 'main.jsx')
    const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const code = (name) => `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('${name}')
`
    await writeFile(main, code('bad_one'))
    await build({ root: dir, logLevel: 'silent', customLogger: logger, plugins })
    assert.ok(warnings.some((line) => line.includes('"bad_one"')))
    warnings.length = 0
    await writeFile(main, code('bad_two'))
    await build({ root: dir, logLevel: 'silent', customLogger: logger, plugins })
    assert.ok(warnings.some((line) => line.includes('"bad_two"')))
    assert.ok(!warnings.some((line) => line.includes('"bad_one"')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
