import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import {
  makeProject,
  createViteConfig,
  createPluginDriver,
  listDist,
  createTestLogger,
  referenceSubset,
  repoRoot,
} from '../helpers.js'

const iconResolve = async (specifier) =>
  specifier === 'material-symbols-baseline' ? path.join(repoRoot, 'src', 'icon.js') : null
const scanCall = (s) => s.files('**/*.jsx', s.call('material-symbols-baseline', 'icon').arg(0))
const aliasSource = `import 'material-symbols-baseline/outlined.css'\nimport { icon } from 'some-alias'\nexport const a = icon('home')\n`
const jsxSource = `import 'material-symbols-baseline/outlined.css'\nimport { icon } from 'material-symbols-baseline'\nexport const a = icon('home')\nexport function App() { return <Icon id="search" name="bad_one" /> }\n`

test('build scans @scope and nested scope-start CSS selectors', async (t) => {
  const dir = await makeProject(t, {
    files: {
      'src/main.jsx': `import './style.css'\nexport const ready = true\n`,
      'src/style.css': `@import 'material-symbols-baseline/outlined.css';\n@scope (.card) { .title::before { content: "home"; } }\n.card { @scope (& > .item) { &::before { content: "search"; } } }\n.card { @scope (&) { &::before { content: "menu"; } } }\n`,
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
          scan: (s) => s.files('**/*.css', s.css('.card .title::before, .card > .item::before, .card::before').property('content')),
        }),
      ],
    }),
  )
  const files = await listDist(dir)
  const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
  assert.equal(woff.length, 1)
  assert.deepEqual(files[woff[0]], await referenceSubset('outlined', ['home', 'search', 'menu']))
  assert.equal(warnings.length, 0)
  assert.ok(infos.some((line) => line.includes('variant "outlined": 3 icon(s)')))
})

test('a call site seen by both config scan and probe counts once as a fallback', async (t) => {
  const dir = await makeProject(t, { files: { 'src/main.jsx': aliasSource } })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true })
  const main = path.join(dir, 'src', 'main.jsx')
  const missing = path.join(dir, 'src', 'missing-alias.js')
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'info', variants: ['outlined'], scan: scanCall },
    { logger, resolve: async (specifier) => (specifier === 'some-alias' ? missing : null) },
  )
  await driver.buildStart()
  await driver.transform(aliasSource, main)
  await driver.generateBundle({}, { moduleIds: [main] })
  assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s), 1 fallback count(s)')))
  assert.equal(warnings.filter((line) => line.includes('could not resolve call target')).length, 1)
})

test('externalized imports are neither fallbacks nor warnings', async (t) => {
  const dir = await makeProject(t, { files: { 'src/main.jsx': aliasSource } })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true })
  const main = path.join(dir, 'src', 'main.jsx')
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'info', variants: ['outlined'], scan: scanCall },
    { logger, resolve: async (specifier) => (specifier === 'some-alias' ? { id: 'some-alias', external: true } : null) },
  )
  await driver.buildStart()
  await driver.transform(aliasSource, main)
  await driver.generateBundle({}, { moduleIds: [main] })
  assert.ok(infos.some((line) => line.includes('variant "outlined": 0 icon(s), 0 fallback count(s)')))
  assert.equal(warnings.filter((line) => line.includes('could not resolve call target')).length, 0)
})

test('same JSX element icon attributes are counted and diagnosed independently', async (t) => {
  const dir = await makeProject(t, { files: { 'src/main.jsx': jsxSource } })
  const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
  const main = path.join(dir, 'src', 'main.jsx')
  const driver = await createPluginDriver(
    t,
    dir,
    { root: 'src', logLevel: 'info', variants: ['outlined'], scan: (s) => s.files('**/*.jsx', s.jsx('Icon').attr('id'), s.jsx('Icon').attr('name')) },
    { logger, resolve: iconResolve },
  )
  await driver.buildStart()
  await driver.transform(jsxSource, main)
  await driver.generateBundle({}, { moduleIds: [main] })
  assert.equal(warnings.filter((line) => line.includes('"bad_one" is not a known icon name')).length, 1)
  assert.ok(infos.some((line) => line.includes('variant "outlined": 2 icon(s)')))
})

test('config.build.outDir is resolved from config.root when scan root is a subdirectory', async (t) => {
  const runOutDir = async (t, files, overrides = {}) => {
    const dir = await makeProject(t, { files })
    const { logger, infos } = createTestLogger({ info: true, warnOnce: true })
    const driver = await createPluginDriver(
      t,
      dir,
      { root: 'src', logLevel: 'info', variants: ['outlined'], scan: scanCall },
      { logger, resolve: iconResolve, ...overrides },
    )
    await driver.buildStart()
    await driver.generateBundle({})
    return infos
  }
  await t.test('counts files under scan root when outDir is outside it', async (t) => {
    const infos = await runOutDir(t, {
      'src/main.jsx': `import 'material-symbols-baseline/outlined.css'\nexport const App = () => <div />\n`,
      'src/dist/widget.jsx': `import { icon } from 'material-symbols-baseline'\nexport const w = icon('home')\n`,
    })
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s), 0 fallback count(s)')), infos.join('\n'))
  })
  await t.test('excludes files under an outDir inside the scan root', async (t) => {
    const infos = await runOutDir(
      t,
      {
        'src/main.jsx': `import 'material-symbols-baseline/outlined.css'\nexport const App = () => <div />\n`,
        'src/build/ignored.jsx': `import { icon } from 'material-symbols-baseline'\nexport const ignored = icon('delete')\n`,
        'src/other.jsx': `import { icon } from 'material-symbols-baseline'\nexport const other = icon('menu')\n`,
      },
      { build: { outDir: 'src/build' } },
    )
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s), 0 fallback count(s)')), infos.join('\n'))
  })
})
