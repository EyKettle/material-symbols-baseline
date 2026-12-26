import test from 'node:test'
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm, symlink, cp, appendFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { build, createServer } from 'vite'
import fontReducer from '../src/index.js'

const repoRoot = realpathSync.native(path.resolve(import.meta.dirname, '..'))
const tmpRoot = realpathSync.native(os.tmpdir())
const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
const repoRootPosix = repoRoot.replace(/\\/g, '/')
const repoRootFsUrl = repoRootPosix.startsWith('/') ? `/@fs${repoRootPosix}` : `/@fs/${repoRootPosix}`

async function makeProject() {
  const dir = await mkdtemp(path.join(tmpRoot, 'msb-plugin-'))
  await mkdir(path.join(dir, 'src'), { recursive: true })
  await mkdir(path.join(dir, 'node_modules', 'react'), { recursive: true })
  await symlink(repoRoot, path.join(dir, 'node_modules', 'material-symbols-baseline'), dirLinkType)
  await symlink(path.join(repoRoot, 'node_modules', 'vite'), path.join(dir, 'node_modules', 'vite'), dirLinkType)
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

test('build scans icons inside plain scoped selectors and nested @scope scope-start', async () => {
  const dir = await makeProject()
  try {
    await writeFile(path.join(dir, 'src', 'main.jsx'), `import './style.css'\nexport const ready = true\n`)
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `@import 'material-symbols-baseline/outlined.css';\n@scope (.card) { .title::before { content: "home"; } }\n.card { @scope (& > .item) { &::before { content: "search"; } } }\n`,
    )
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
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) =>
            s.files(
              '**/*.css',
              s.css('.card .title::before, .card > .item::before').property('content'),
            ),
        }),
      ],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.ok(files[woff[0]].byteLength > 1000)
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 2 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('build scans icons inside CSS @scope rules', async () => {
  const dir = await makeProject()
  try {
    await writeFile(path.join(dir, 'src', 'main.jsx'), `import './style.css'\nexport const ready = true\n`)
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `@import 'material-symbols-baseline/outlined.css';\n.card { @scope (&) { &::before { content: "home"; } } }\n`,
    )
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
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) => s.files('**/*.css', s.css('.card::before').property('content')),
        }),
      ],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.ok(files[woff[0]].byteLength > 1000)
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
@import url(material-symbols-baseline/sharp.css) layer(base) supports(display: grid) screen;
.x::before { content: "@import 'material-symbols-baseline/outlined.css';"; }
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
    assert.match(cssText, /@media screen\s*{\s*@supports \(display:\s*grid\)\s*{\s*@layer base\s*{/)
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
    const missing = path.join(dir, 'src', 'missing-alias.js')
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [
        {
          name: 'missing-alias',
          enforce: 'pre',
          resolveId(id) {
            if (id === 'some-alias') return missing
            return null
          },
          load(id) {
            if (id === missing) return 'export const icon = () => {}\n'
            return null
          },
        },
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

test('externalized imports are neither fallbacks nor warnings', async () => {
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
    assert.ok(infos.some((line) => line.includes('variant "outlined": 0 icon(s), 0 fallback count(s)')))
    assert.equal(warnings.filter((line) => line.includes('could not resolve call target')).length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('plugin does not scan its own package files', async () => {
  const [plugin] = await fontReducer({ root: 'src', logLevel: 'warn' })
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
  const plugins = await fontReducer({ root: 'src' })
  assert.equal(plugins.length, 2)
  for (const plugin of plugins) {
    assert.equal(plugin.applyToEnvironment({ name: 'client' }), true)
    assert.equal(plugin.applyToEnvironment({ name: 'ssr' }), false)
  }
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
  const dir = await mkdtemp(path.join(tmpRoot, 'msb-entry-'))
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

test('nested CSS @import chains, relative imports and style exports subset fonts without the full font', async () => {
  const dir = await makeProject()
  try {
    await mkdir(path.join(dir, 'node_modules', 'style-pkg'), { recursive: true })
    await writeFile(
      path.join(dir, 'node_modules', 'style-pkg', 'package.json'),
      JSON.stringify({ name: 'style-pkg', version: '1.0.0', exports: { '.': { style: './s.css' } } }),
    )
    await writeFile(
      path.join(dir, 'node_modules', 'style-pkg', 's.css'),
      '@font-face { font-family: "Material Symbols Baseline Sharp"; src: url("data:font/woff2;base64,AAAA"); }\n',
    )
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import './a.css'\nimport { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\n`,
    )
    await writeFile(path.join(dir, 'src', 'a.css'), `@import "b.css";\n.a{color:red}\n`)
    await writeFile(
      path.join(dir, 'src', 'b.css'),
      `@import "style-pkg";\n@import "material-symbols-baseline/outlined.css";\n.b{color:blue}\n`,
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
    assert.equal(woff.length, 2)
    const outlined = woff.find((name) => name.startsWith('material-symbols-outlined-'))
    const sharp = woff.find((name) => name.startsWith('material-symbols-sharp-'))
    assert.ok(outlined && sharp)
    assert.ok(files[outlined].byteLength > 844 && files[outlined].byteLength < 10000)
    assert.ok(files[sharp].byteLength > 0 && files[sharp].byteLength < 2000)
    for (const [name, bytes] of Object.entries(files)) {
      assert.ok(bytes.byteLength < 100000, `${name} is unexpectedly large`)
    }
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s)')))
    assert.ok(infos.some((line) => line.includes('variant "sharp": 0 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HTML style blocks and SFC style and script queries are rewritten and scanned', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'index.html'),
      '<!doctype html><html><head><style>@import "material-symbols-baseline/rounded.css";</style></head><body><script type="module" src="/src/main.jsx"></script></body></html>',
    )
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import './App.vue?vue&type=style&index=0&lang.css'
import script from './App.vue?vue&type=script&lang.ts'
export const a = script
`,
    )
    const sfcPlugin = {
      name: 'fake-sfc',
      resolveId(source) {
        if (!source.includes('App.vue')) return null
        const query = source.includes('?') ? source.slice(source.indexOf('?')) : ''
        return path.join(dir, 'src', 'App.vue') + query
      },
      load(id) {
        if (id.includes('type=style')) return `@import "material-symbols-baseline/outlined.css";\n.vue{color:red}`
        if (id.includes('type=script')) {
          return `import { icon } from 'material-symbols-baseline'\nexport default icon('home')`
        }
        return null
      },
    }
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
      plugins: [sfcPlugin, fontReducer({ root: 'src', logLevel: 'info' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 2)
    const outlined = woff.find((name) => name.startsWith('material-symbols-outlined-'))
    const rounded = woff.find((name) => name.startsWith('material-symbols-rounded-'))
    assert.ok(outlined && rounded)
    assert.ok(files[outlined].byteLength > 844 && files[outlined].byteLength < 10000)
    assert.ok(files[rounded].byteLength > 0 && files[rounded].byteLength < 2000)
    const html = await readFile(path.join(dir, 'dist', 'index.html'), 'utf8')
    assert.match(html, new RegExp(`/assets/${rounded}`))
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the CSS plugin transforms preprocessor requests and skips special queries', async () => {
  const dir = await makeProject()
  try {
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin, cssPlugin] = plugins
    const logger = { warn: () => {}, info: () => {}, error: () => {} }
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'build' })
    const css = `@font-face { font-family: "Material Symbols Baseline Outlined"; src: url(./material-symbols-outlined.woff2) format("woff2"); }`
    for (const ext of ['scss', 'sass', 'less', 'styl', 'stylus', 'pcss', 'postcss', 'sss']) {
      const result = await cssPlugin.transform.call({}, css, `/p/src/style.${ext}`)
      assert.ok(result && result.code.includes('@msb-font/material-symbols-outlined.woff2'), ext)
    }
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?worker'), null)
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?raw'), null)
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?url'), null)
    assert.equal(await cssPlugin.transform.call({}, css, '/p/src/style.css?commonjs-proxy'), null)
    const inline = await cssPlugin.transform.call({}, css, '/p/src/style.css?inline')
    assert.ok(inline && inline.code.includes('@msb-font/material-symbols-outlined.woff2'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('?inline CSS imports replace font tokens in JS chunks without corrupting quotes', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import inlineCss from 'material-symbols-baseline/outlined.css?inline'
import { icon } from 'material-symbols-baseline'
globalThis.css = inlineCss
export const a = icon('home')
`,
    )
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: () => {},
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
    }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    const chunk = Object.entries(files).find(([name]) => name.endsWith('.js'))
    assert.ok(chunk)
    const code = chunk[1].toString('utf8')
    assert.ok(code.includes(`/assets/${woff[0]}`))
    assert.ok(!code.includes('@msb-font'))
    assert.ok(!code.includes('material-symbols-baseline.invalid'))
    assert.equal(warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('preserveSymlinks builds resolve the symlinked package and subset fonts', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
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
      resolve: { preserveSymlinks: true },
      plugins: [fontReducer({ root: 'src', logLevel: 'info' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    assert.ok(files[woff[0]].byteLength > 844 && files[woff[0]].byteLength < 10000)
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dev cold start maps the optimized dep back to its source entry without fallback warnings', async () => {
  const dir = await makeProject()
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
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: () => {},
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
    }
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

test('dev watcher invalidates cached module info without scan rules enabled', async () => {
  const dir = await makeProject()
  try {
    const { loadModuleInfo, clearModuleInfoCache } = await import('../src/scanner/resolution.js')
    const target = path.join(dir, 'src', 'target.js')
    await writeFile(target, `export const v = 1\n`)
    clearModuleInfoCache()
    const first = await loadModuleInfo(target)
    assert.ok(first.exports.has('v'))
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const prePlugin = plugins[0]
    const logger = { warn: () => {}, info: () => {}, error: () => {} }
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    const handlers = {}
    const fakeServer = {
      middlewares: { use: () => {} },
      watcher: { on: (event, fn) => { handlers[event] = fn } },
      httpServer: { on: () => {} },
      environments: { client: { pluginContainer: { resolveId: async () => null } } },
    }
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

test('build.lib emits only the subset font and no full font asset', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: () => {},
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
    }
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      build: {
        lib: { entry: path.join(dir, 'src', 'main.jsx'), formats: ['es'], fileName: 'index' },
      },
      plugins: [fontReducer({ root: 'src', logLevel: 'warn' })],
    })
    const distDir = path.join(dir, 'dist')
    const entries = await readdir(distDir, { recursive: true })
    const woff = entries.filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    const bytes = await readFile(path.join(distDir, woff[0]))
    assert.ok(bytes.byteLength > 844 && bytes.byteLength < 10000)
    for (const name of entries) {
      const full = path.join(distDir, name)
      const stat = await readFile(full).catch(() => null)
      if (stat) assert.ok(stat.byteLength < 100000, `${name} is unexpectedly large`)
    }
    assert.equal(warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Vite 6 and 7 asset placeholders with short ids are deleted as stale full fonts', async () => {
  const dir = await makeProject()
  try {
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin, cssPlugin] = plugins
    const logger = { warn: () => {}, info: () => {}, error: () => {} }
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'build' })
    const css = [
      '@font-face { font-family: "Material Symbols Baseline Outlined"; src: url("__VITE_ASSET__2a8f3b1c__") format("woff2"); }',
      '@font-face { font-family: "Material Symbols Baseline Rounded"; src: url("__VITE_ASSET__9d8e7f6a__$_used__") format("woff2"); }',
    ].join('\n')
    const transformed = await cssPlugin.transform.call({}, css, '/p/src/style.css')
    assert.ok(transformed)
    const staleFiles = {
      '2a8f3b1c': 'assets/material-symbols-outlined-full.woff2',
      '9d8e7f6a': 'assets/material-symbols-rounded-full.woff2',
    }
    const bundle = {}
    for (const name of Object.values(staleFiles)) {
      bundle[name] = { type: 'asset', fileName: name, source: Buffer.alloc(4031100) }
    }
    bundle['assets/index.css'] = { type: 'asset', fileName: 'assets/index.css', source: Buffer.from(transformed.code) }
    const emittedFiles = new Map()
    let nextId = 0
    const context = {
      getModuleIds: () => ['/p/src/style.css'],
      getFileName(refId) {
        if (staleFiles[refId]) return staleFiles[refId]
        return emittedFiles.get(refId)
      },
      emitFile(file) {
        const refId = `emitted-${nextId++}`
        const fileName = `assets/${file.name.replace('.woff2', '-subset.woff2')}`
        emittedFiles.set(refId, fileName)
        bundle[fileName] = { type: 'asset', fileName, source: file.source }
        return refId
      },
    }
    await prePlugin.generateBundle.handler.call(context, {}, bundle)
    assert.ok(!bundle['assets/material-symbols-outlined-full.woff2'])
    assert.ok(!bundle['assets/material-symbols-rounded-full.woff2'])
    const subsetWoff = Object.keys(bundle).filter((name) => name.endsWith('-subset.woff2'))
    assert.equal(subsetWoff.length, 2)
    const cssText = bundle['assets/index.css'].source.toString('utf8')
    assert.ok(!cssText.includes('@msb-font'))
    assert.ok(!cssText.includes('material-symbols-baseline.invalid'))
    assert.ok(!cssText.includes('__VITE_ASSET__'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function waitFor(predicate, timeout = 5000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

test('same JSX element icon attributes are counted and diagnosed independently', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
export function App() {
  return <Icon id="search" name="bad_one" />
}
`,
    )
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
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id'), s.jsx('Icon').attr('name')),
        }),
      ],
    })
    const unknown = warnings.filter((line) => line.includes('"bad_one" is not a known icon name'))
    assert.equal(unknown.length, 1)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 2 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('unknown icon literals are diagnosed without any in-use variant', async () => {
  const dir = await makeProject()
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
  const dir = await makeProject()
  try {
    await writeFile(path.join(dir, 'src', 'main.jsx'), `import './style.css'\nexport const ready = true\n`)
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `@import 'material-symbols-baseline/outlined.css';\n.empty::before { content: ""; }\n.dynamic::before { content: var(--icon); }\n`,
    )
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

test('watch rebuild drops removed modules, files and variants', async () => {
  const dir = await makeProject()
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
    const warnings = []
    const infos = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: (m) => infos.push(String(m)),
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
      infoOnce: (m) => infos.push(String(m)),
    }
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
  const dir = await makeProject()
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
    const warnings = []
    const infos = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: (m) => infos.push(String(m)),
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
      infoOnce: (m) => infos.push(String(m)),
    }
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

test('dev server reports single-point diagnostics without variant-not-in-use', async () => {
  const dir = await makeProject()
  await writeFile(
    path.join(dir, 'src', 'main.jsx'),
    `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
export const b = icon('home')
`,
  )
  await writeFile(path.join(dir, 'src', 'App.jsx'), `export const c = <Icon id="bad_jsx" />\n`)
  const warnings = []
  const infos = []
  const logger = {
    warn: (m) => warnings.push(String(m)),
    info: (m) => infos.push(String(m)),
    error: () => {},
    warnOnce: (m) => warnings.push(String(m)),
    infoOnce: (m) => infos.push(String(m)),
  }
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
  const dir = await makeProject()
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
  const warnings = []
  const logger = {
    warn: (m) => warnings.push(String(m)),
    info: () => {},
    error: () => {},
    warnOnce: (m) => warnings.push(String(m)),
  }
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

test('async config scan results are discarded after the file is unlinked', async () => {
  const dir = await makeProject()
  try {
    const file = path.join(dir, 'src', 'main.jsx')
    await writeFile(
      file,
      `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
`,
    )
    const warnings = []
    const logger = { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} }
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
    const handlers = {}
    const fakeServer = {
      middlewares: { use: () => {} },
      watcher: { on: (event, fn) => { handlers[event] = fn } },
      httpServer: { on: () => {} },
      environments: {
        client: {
          pluginContainer: {
            resolveId: async (specifier) => {
              if (specifier !== 'material-symbols-baseline') return null
              markCalled()
              await gate
              return { id: path.join(dir, 'node_modules', 'material-symbols-baseline', 'src', 'index.js') }
            },
          },
        },
      },
    }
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

test('probe hits replace cache-busted keys and diagnose same-location icon changes', async () => {
  const dir = await makeProject()
  try {
    const file = path.join(dir, 'src', 'main.jsx')
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin] = plugins
    const warnings = []
    const logger = { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} }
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

test('dev watcher rescans scanned files when an imported dependency changes', async () => {
  const dir = await makeProject()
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
    const warnings = []
    const logger = { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} }
    const plugins = await fontReducer({
      root: 'src',
      logLevel: 'warn',
      scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id')),
    })
    const [prePlugin] = plugins
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    const handlers = {}
    const fakeServer = {
      middlewares: { use: () => {} },
      watcher: { on: (event, fn) => { handlers[event] = fn } },
      httpServer: { on: () => {} },
      environments: {
        client: {
          pluginContainer: {
            resolveId: async (specifier, importer) => {
              if (specifier !== './props.js') return null
              return { id: path.join(path.dirname(importer), 'props.js') }
            },
          },
        },
      },
    }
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

test('middleware mode server close clears the pending diagnostics flush', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import { icon } from 'material-symbols-baseline'
export const a = icon('bad_one')
`,
    )
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: () => {},
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
    }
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

test('cached style modules that imported package fonts are re-transformed', async () => {
  const dir = await makeProject()
  try {
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin, cssPlugin] = plugins
    const logger = { warn: () => {}, info: () => {}, error: () => {} }
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'build' })
    const css = `@font-face { font-family: "Material Symbols Baseline Outlined"; src: url("__VITE_ASSET__2a8f3b1c__") format("woff2"); }`
    await cssPlugin.transform.call({}, css, '/p/src/a.css')
    assert.equal(cssPlugin.shouldTransformCachedModule({ id: '/p/src/a.css' }), true)
    assert.equal(cssPlugin.shouldTransformCachedModule({ id: '/p/src/other.css' }), null)
    await cssPlugin.transform.call({}, '.a{color:red}', '/p/src/a.css')
    assert.equal(cssPlugin.shouldTransformCachedModule({ id: '/p/src/a.css' }), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('build rounds diagnose the current unknown icon at the same location', async () => {
  const dir = await makeProject()
  try {
    const main = path.join(dir, 'src', 'main.jsx')
    const warnings = []
    const logger = {
      warn: (m) => warnings.push(String(m)),
      info: () => {},
      error: () => {},
      warnOnce: (m) => warnings.push(String(m)),
    }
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

test('build counts icons from every inline module script in HTML', async () => {
  const dir = await makeProject()
  try {
    await writeFile(
      path.join(dir, 'index.html'),
      `<!doctype html><html><body>
<script type="module">
import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
globalThis.a = icon('home')
</script>
<script type="module">
import { icon } from 'material-symbols-baseline'
globalThis.b = icon('search')
</script>
</body></html>
`,
    )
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
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 2 icon(s), 0 fallback count(s).')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('concurrent SFC sub-request probes keep independent hits and parent changes invalidate them', async () => {
  const dir = await makeProject()
  try {
    const file = path.join(dir, 'src', 'App.vue')
    await writeFile(file, `<template><div /></template>\n`)
    const warnings = []
    const logger = { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} }
    const plugins = await fontReducer({ root: 'src', logLevel: 'warn' })
    const [prePlugin] = plugins
    prePlugin.configResolved({ root: dir, logger, base: '/', command: 'serve' })
    let release
    let gate = new Promise((resolve) => { release = resolve })
    const handlers = {}
    const fakeServer = {
      middlewares: { use: () => {} },
      watcher: { on: (event, fn) => { handlers[event] = fn } },
      httpServer: { on: () => {} },
      environments: {
        client: {
          pluginContainer: {
            resolveId: async (specifier) => {
              if (specifier !== 'material-symbols-baseline') return null
              await gate
              return { id: path.join(repoRoot, 'src', 'icon.js') }
            },
          },
        },
      },
    }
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

test('initial dev scan skips files removed by the watcher and continues with the batch', async () => {
  const dir = await makeProject()
  try {
    const first = path.join(dir, 'src', 'a.jsx')
    const removed = path.join(dir, 'src', 'b.jsx')
    const last = path.join(dir, 'src', 'c.jsx')
    const code = (name) => `import { icon } from 'material-symbols-baseline'\nexport const a = icon('${name}')\n`
    await writeFile(first, code('home'))
    await writeFile(removed, code('bad_b'))
    await writeFile(last, code('bad_c'))
    const warnings = []
    const logger = { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} }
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
    const handlers = {}
    const fakeServer = {
      middlewares: { use: () => {} },
      watcher: { on: (event, fn) => { handlers[event] = fn } },
      httpServer: { on: () => {} },
      environments: {
        client: {
          pluginContainer: {
            resolveId: async (specifier) => {
              if (specifier !== 'material-symbols-baseline') return null
              markCalled()
              await gate
              return { id: path.join(repoRoot, 'src', 'icon.js') }
            },
          },
        },
      },
    }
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

test('config.build.outDir is resolved from config.root when scan root is a subdirectory', async () => {
  const firstDir = await makeProject()
  try {
    await writeFile(
      path.join(firstDir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'\nexport const App = () => <div />\n`,
    )
    await mkdir(path.join(firstDir, 'src', 'dist'), { recursive: true })
    await writeFile(
      path.join(firstDir, 'src', 'dist', 'widget.jsx'),
      `import { icon } from 'material-symbols-baseline'\nexport const w = icon('home')\n`,
    )
    const infos = []
    const logger = {
      warn: () => {},
      info: (m) => infos.push(String(m)),
      error: () => {},
      warnOnce: () => {},
    }
    await build({
      root: firstDir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          variants: ['outlined'],
          scan: (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0)),
        }),
      ],
    })
    assert.ok(
      infos.some((line) => line.includes('variant "outlined": 1 icon(s), 0 fallback count(s)')),
      infos.join('\n'),
    )
  } finally {
    await rm(firstDir, { recursive: true, force: true })
  }

  const secondDir = await makeProject()
  try {
    await writeFile(
      path.join(secondDir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'\nexport const App = () => <div />\n`,
    )
    await mkdir(path.join(secondDir, 'src', 'build'), { recursive: true })
    await writeFile(
      path.join(secondDir, 'src', 'build', 'ignored.jsx'),
      `import { icon } from 'material-symbols-baseline'\nexport const ignored = icon('delete')\n`,
    )
    await writeFile(
      path.join(secondDir, 'src', 'other.jsx'),
      `import { icon } from 'material-symbols-baseline'\nexport const other = icon('menu')\n`,
    )
    const infos = []
    const logger = {
      warn: () => {},
      info: (m) => infos.push(String(m)),
      error: () => {},
      warnOnce: () => {},
    }
    await build({
      root: secondDir,
      logLevel: 'silent',
      customLogger: logger,
      build: { outDir: 'src/build', emptyOutDir: false },
      plugins: [
        fontReducer({
          root: 'src',
          logLevel: 'info',
          variants: ['outlined'],
          scan: (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0)),
        }),
      ],
    })
    assert.ok(
      infos.some((line) => line.includes('variant "outlined": 1 icon(s), 0 fallback count(s)')),
      infos.join('\n'),
    )
  } finally {
    await rm(secondDir, { recursive: true, force: true })
  }
})
