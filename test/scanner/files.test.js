import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder } from '../../src/scanner/builder.js'
import { compileMatchers, resolveGlobFiles, scanFile } from '../../src/scanner/index.js'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('resolveGlobFiles excludes node_modules and outDir unless the glob names them explicitly', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'msb-glob-'))
  try {
    await mkdir(path.join(dir, 'src'), { recursive: true })
    await mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(path.join(dir, 'dist'), { recursive: true })
    await mkdir(path.join(dir, 'custom', 'out'), { recursive: true })
    await writeFile(path.join(dir, 'src', 'a.tsx'), '')
    await writeFile(path.join(dir, 'node_modules', 'pkg', 'b.tsx'), '')
    await writeFile(path.join(dir, 'dist', 'c.tsx'), '')
    await writeFile(path.join(dir, 'custom', 'out', 'd.tsx'), '')
    const all = await resolveGlobFiles([{ glob: '**/*.tsx' }], dir, { outDir: 'custom/out' })
    const relative = all.map((file) => path.relative(dir, file).split(path.sep).join('/')).sort()
    assert.deepEqual(relative, ['dist/c.tsx', 'src/a.tsx'])
    const explicit = await resolveGlobFiles(
      [{ glob: 'node_modules/pkg/*.tsx' }, { glob: 'custom/out/*.tsx' }],
      dir,
      { outDir: 'custom/out' },
    )
    assert.deepEqual(
      explicit.map((file) => path.relative(dir, file).split(path.sep).join('/')).sort(),
      ['custom/out/d.tsx', 'node_modules/pkg/b.tsx'],
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('per-file scans apply exclusions separately to broad and explicit globs', async () => {
  const root = '/w'
  const { s } = createScanBuilder()
  const entries = compileMatchers(
    [
      ...s.files('**/*.jsx', s.jsx('Icon').attr('id')),
      ...s.files('build/ui/*.jsx', s.jsx('Icon').attr('name')),
    ],
    root,
    { outDir: 'build/ui' },
  )
  const names = async (file) => {
    const hits = await scanFile({
      file,
      root,
      entries,
      defaultVariant: 'outlined',
      code: '<Icon id="home" name="search" />',
    })
    return hits.map((hit) => hit.value)
  }
  assert.deepEqual(await names('/w/src/a.jsx'), ['home'])
  assert.deepEqual(await names('/w/src/node_modules/pkg/b.jsx'), [])
  assert.deepEqual(await names('/w/build/ui/c.jsx'), ['search'])
  assert.deepEqual(await names('/w/build/ui/deep/d.jsx'), [])
})

test('output directories are literal paths, including glob metacharacters', () => {
  for (const outDir of ['!dist', 'dist(1)']) {
    const [entry] = compileMatchers([{ glob: '**/*.js' }], '/w', { outDir })
    assert.equal(entry.matcher(`${outDir}/a.js`), false)
    assert.equal(entry.matcher('dist1/a.js'), true)
    assert.equal(entry.matcher('src/a.js'), true)
  }
})

test('scanFile shares one parsed module across JSX and call rules', async () => {
  const code = `import { icon } from 'material-symbols-baseline'\nexport const a = <Icon id="home" />\nexport const b = icon('search')\n`
  const { s } = createScanBuilder()
  const entries = [
    { glob: '**/*.jsx', matcher: () => true, rule: s.jsx('Icon').attr('id') },
    { glob: '**/*.jsx', matcher: () => true, rule: s.call('material-symbols-baseline', 'icon').arg(0) },
  ]
  const resolver = async (specifier) =>
    specifier === 'material-symbols-baseline' ? '/repo/node_modules/material-symbols-baseline/index.js' : null
  const hits = await scanFile({
    file: '/w/app.jsx',
    code,
    entries,
    root: '/w',
    defaultVariant: 'outlined',
    resolver,
  })
  assert.deepEqual(hits.map((hit) => hit.value).sort(), ['home', 'search'])
})
