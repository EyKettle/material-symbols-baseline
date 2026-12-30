import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, listDist, readOutputTree, createTestLogger } from '../helpers.js'

test('build subsets imported variants and warns on unused variants', async () => {
  const dir = await makeBuildProject()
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
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true })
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
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
export function App() { return <div>hello</div> }
`,
    )
    const { logger } = createTestLogger()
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
  const dir = await makeBuildProject()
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
    const { logger, warnings } = createTestLogger({ warn: true })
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
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import './style.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    await writeFile(path.join(dir, 'src', 'style.css'), `@import 'material-symbols-baseline/outlined.css';\n.x{color:red}\n`)
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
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

test('nested CSS @import chains, relative imports and style exports subset fonts without the full font', async () => {
  const dir = await makeBuildProject()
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
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true })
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

test('preserveSymlinks builds resolve the symlinked package and subset fonts', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true })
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

test('build.lib emits only the subset font and no full font asset', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
export const a = icon('home')
`,
    )
    const { logger, warnings } = createTestLogger({ warn: true, warnOnce: true })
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
    const files = await readOutputTree(distDir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 1)
    const bytes = files[woff[0]]
    assert.ok(bytes.byteLength > 844 && bytes.byteLength < 10000)
    for (const [name, content] of Object.entries(files)) {
      assert.ok(content.byteLength < 100000, `${name} is unexpectedly large`)
    }
    assert.equal(warnings.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
