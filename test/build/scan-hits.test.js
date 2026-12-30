import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, listDist, createTestLogger } from '../helpers.js'

test('build scans icons inside plain scoped selectors and nested @scope scope-start', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(path.join(dir, 'src', 'main.jsx'), `import './style.css'\nexport const ready = true\n`)
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `@import 'material-symbols-baseline/outlined.css';\n@scope (.card) { .title::before { content: "home"; } }\n.card { @scope (& > .item) { &::before { content: "search"; } } }\n`,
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
  const dir = await makeBuildProject()
  try {
    await writeFile(path.join(dir, 'src', 'main.jsx'), `import './style.css'\nexport const ready = true\n`)
    await writeFile(
      path.join(dir, 'src', 'style.css'),
      `@import 'material-symbols-baseline/outlined.css';\n.card { @scope (&) { &::before { content: "home"; } } }\n`,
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

test('a call site seen by both config scan and probe counts once as a fallback', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'some-alias'
export const a = icon('home')
`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true })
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
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import { icon } from 'some-alias'
export const a = icon('home')
`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true })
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

test('same JSX element icon attributes are counted and diagnosed independently', async () => {
  const dir = await makeBuildProject()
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
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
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

test('config.build.outDir is resolved from config.root when scan root is a subdirectory', async () => {
  const firstDir = await makeBuildProject()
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
    const { logger, infos } = createTestLogger({ info: true, warnOnce: true })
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

  const secondDir = await makeBuildProject()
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
    const { logger, infos } = createTestLogger({ info: true, warnOnce: true })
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
