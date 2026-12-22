import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm, symlink, cp, appendFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { build, createServer } from 'vite'
import fontReducer from '../src/index.js'

const repoRoot = path.resolve(import.meta.dirname, '..')

async function makeProject() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'msb-plugin-'))
  await mkdir(path.join(dir, 'src'), { recursive: true })
  await mkdir(path.join(dir, 'node_modules', 'react'), { recursive: true })
  await symlink(repoRoot, path.join(dir, 'node_modules', 'material-symbols-baseline'), 'dir')
  await symlink(path.join(repoRoot, 'node_modules', 'vite'), path.join(dir, 'node_modules', 'vite'), 'dir')
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }))
  await writeFile(
    path.join(dir, 'index.html'),
    '<!doctype html><html><body><script type="module" src="/src/main.jsx"></script></body></html>',
  )
  await writeFile(
    path.join(dir, 'node_modules', 'react', 'package.json'),
    JSON.stringify({
      name: 'react',
      version: '0.0.0',
      type: 'module',
      exports: {
        '.': './index.js',
        './jsx-runtime': './jsx-runtime.js',
        './jsx-dev-runtime': './jsx-dev-runtime.js',
      },
    }),
  )
  await writeFile(path.join(dir, 'node_modules', 'react', 'index.js'), 'export default {}\n')
  await writeFile(
    path.join(dir, 'node_modules', 'react', 'jsx-runtime.js'),
    'export function jsx(t, p) { return { t, p } }\nexport const jsxs = jsx\nexport const Fragment = Symbol("Fragment")\n',
  )
  await writeFile(
    path.join(dir, 'node_modules', 'react', 'jsx-dev-runtime.js'),
    'export { jsx, jsxs, Fragment } from "./jsx-runtime.js"\n',
  )
  return dir
}

async function listDist(dir) {
  const assetsDir = path.join(dir, 'dist', 'assets')
  const entries = await readdir(assetsDir)
  const files = {}
  for (const name of entries) {
    files[name] = await readFile(path.join(assetsDir, name))
  }
  return files
}

test('build subsets imported variants and warns on unused variants', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
export const b = icon('search')
export function App() { return <div>hello</div> }
`,
    )
    const warnings = []
    const infos = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: (m) => infos.push(String(m)),
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
    }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'info' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.match(woff[0], /^material-symbols-outlined-.*\.woff2$/)
    assert.ok(files[woff[0]].byteLength > 844)
    const css = Object.entries(files).find(([name]) => name.endsWith('.css'))
    assert.ok(css)
    const cssText = css[1].toString('utf8')
    assert.match(cssText, new RegExp(`/assets/${woff[0]}`))
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 2 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('build emits an empty subset for an in-use variant with no icons', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
export function App() { return <div>hello</div> }
`,
    )
    const logger = { warn: () => {}, info: () => {}, error: () => {} }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    const bytes = files[woff[0]]
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'wOF2')
    assert.ok(bytes.byteLength > 0 && bytes.byteLength < 2000)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('variants option emits stable-name fonts and scan rules count icons', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { Icon } from './icon.jsx'
export function App() {
  return <div><Icon id="settings" variant="sharp" /><Icon id="menu" /></div>
}
`,
    )
    await writeFile(
      path.join(dir, 'src', 'icon.jsx'),
      `export function Icon({ id, variant }) {
  return <span className={\`material-symbols-\${variant ?? 'outlined'}\`}>{id}</span>
}
`,
    )
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: () => {},
      error: () => {},
    }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'warn',
          variants: ['sharp'],
          scan: (s) => [
            ...s.files('**/*.jsx', s.jsx('Icon').attr('id').variantFrom('variant')),
          ],
        }),
      ],
    })
    const files = await listDist(dir)
    assert.ok(Object.hasOwn(files, 'material-symbols-sharp.woff2'))
    const outlined = Object.keys(files).find((name) => /^material-symbols-outlined-.*\.woff2$/.test(name))
    assert.ok(outlined)
    assert.ok(files[outlined].byteLength > 844)
    assert.ok(files['material-symbols-sharp.woff2'].byteLength > 844)
    assert.equal(warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('build subsets icons when the package CSS is loaded through CSS @import', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import './style.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    await writeFile(path.join(dir, 'src', 'style.css'), `@import 'material-symbols-baseline/outlined.css';\n.x{color:red}\n`)
    const warnings = []
    const infos = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: (m) => infos.push(String(m)),
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
      infoOnce: (m) => infos.push(String(m)),
    }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'info' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.ok(files[woff[0]].byteLength > 844 && files[woff[0]].byteLength < 10000)
    const css = Object.entries(files).find(([name]) => name.endsWith('.css'))
    assert.match(css[1].toString('utf8'), new RegExp(`/assets/${woff[0]}`))
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dev server serves the full font and rewrites the CSS entry', async () => {
  const dir = await makeProject()
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    server: { port: 0, middlewareMode: false },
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
    const base = `http://localhost:${address.port}`
    const mainResponse = await fetch(`${base}/src/main.jsx`)
    assert.equal(mainResponse.status, 200)
    const cssUrl = new URL('/@fs' + path.join(repoRoot, 'assets', 'outlined.css'), base)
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

test('CSS @import parsing ignores comments and strings and preserves conditions', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import './style.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `/* @import 'material-symbols-baseline/outlined.css'; */
.x::before { content: "@import 'material-symbols-baseline/outlined.css';"; }
@import url(material-symbols-baseline/sharp.css) layer(base) supports(display: grid) screen;
`,
    )
    const warnings = []
    const logger = { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.match(woff[0], /^material-symbols-sharp-.*\.woff2$/)
    const cssText = Object.entries(files)
      .filter(([name]) => name.endsWith('.css'))
      .map(([, buf]) => buf.toString('utf8'))
      .join('\n')
    assert.match(cssText, /@layer base\s*{\s*@supports \(display:\s*grid\)\s*{\s*@media screen\s*{/)
    assert.ok(warnings.some((line) => line.includes('variant "outlined" is not in use')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a call site seen by both config scan and probe counts once as a fallback', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'some-alias'
export const a = icon('home')
`,
    )
    const infos = []
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: (m) => infos.push(String(m)),
      error: () => {},
    }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      build: { rollupOptions: { external: ['some-alias'] } },
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0)),
        }),
      ],
    })
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s), 1 fallback count(s)')))
    assert.equal(warnings.filter((line) => line.includes('could not resolve call target')).length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('plugin does not scan its own package files', async () => {
  const plugin = await fontReducer({ root: 'src', logLevel: 'warn' })
  const warnings = []
  const logger = { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} }
  plugin.configResolved({ root: process.cwd(), logger })
  const id = path.join(repoRoot, 'src', 'self.js')
  const context = { resolve: async () => null }
  const result = await plugin.transform.call(context, `import { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`, id)
  assert.equal(result, null)
  assert.deepEqual(warnings, [])
})

test('plugin applies only to the client environment', async () => {
  const plugin = await fontReducer({ root: 'src' })
  assert.equal(plugin.applyToEnvironment({ name: 'client' }), true)
  assert.equal(plugin.applyToEnvironment({ name: 'ssr' }), false)
})

test('SSR build emits no fonts and ignores server-only icon calls', async () => {
  const dir = await makeProject()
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
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: () => {},
      error: () => {},
    }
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'msb-entry-'))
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
