import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder } from '../../src/scanner/builder.js'
import { parseModule } from '../../src/scanner/ast.js'
import { analyzeModule } from '../../src/scanner/module-info.js'
import { matchCallRules } from '../../src/scanner/call.js'
import { withModuleInfoResolver } from './helpers.js'
import { toPosixPath } from '../../src/paths.js'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const typeShadowFiles = {
  '/pkg/index.js': `export function icon(name) { return name }`,
  '/w/type-import.ts': `import type { icon } from 'material-symbols-baseline'\nexport const a = icon('home')`,
  '/w/type-reexport.ts': `export type { icon } from 'material-symbols-baseline'`,
  '/w/type-main.ts': `import { icon } from './type-reexport.ts'\nexport const a = icon('home')`,
  '/w/local-shadow.ts': `import { icon } from 'material-symbols-baseline'\nconst icon = (name: string) => name\nexport const a = icon('home')`,
  '/w/param-shadow.ts': `import { icon } from 'material-symbols-baseline'\nexport function f(icon: (name: string) => string) { return icon('delete') }\nexport function g() { return icon('search') }`,
  '/w/catch-shadow.ts': `import { icon } from 'material-symbols-baseline'\nexport function f() { try { throw 1 } catch (icon) { return icon('menu') } }`,
  '/w/fn-shadow.ts': `import { icon } from 'material-symbols-baseline'\nexport function f() { function icon(name) { return name } return icon('settings') }`,
}

const typeShadowResolverMap = {
  'material-symbols-baseline': '/pkg/index.js',
  './type-reexport.ts': '/w/type-reexport.ts',
}

const callCases = [
  ['call matching: direct, alias, namespace, re-export, fallback', {
    files: {
      '/w/wrapper.js': `export { icon as makeIcon } from 'material-symbols-baseline'`,
      '/w/main.js': `import { icon as aliasIcon } from 'material-symbols-baseline'\nimport * as msb from 'material-symbols-baseline'\nimport { makeIcon } from './wrapper.js'\nimport { icon } from 'some-other-package'\nconst a = aliasIcon('home')\nconst b = msb.icon('search')\nconst c = makeIcon('menu')\nconst d = icon('delete')`,
    },
    file: '/w/main.js',
    resolverMap: { './wrapper.js': '/w/wrapper.js' },
    expected: [['home', false, 'outlined', 'hit'], ['search', false, 'outlined', 'hit'], ['menu', false, 'outlined', 'hit'], ['delete', false, 'outlined', 'unresolved']],
  }],
  ['call matching ignores same-named export defined outside the target package', {
    files: {
      '/w/fake.js': `export function icon(name) { return name }`,
      '/w/wrap.js': `export { icon } from '/w/fake.js'`,
      '/pkg/index.js': `export { icon } from './icon.js'`,
      '/pkg/icon.js': `export function icon(name) { return name }`,
    },
    file: '/w/main.js',
    code: `import { icon as w } from './wrap.js'\nimport { icon } from 'material-symbols-baseline'\nw('home'); icon('search')`,
    resolverMap: {
      './wrap.js': '/w/wrap.js',
      'material-symbols-baseline': '/pkg/index.js',
      './icon.js\0/pkg/index.js': '/pkg/icon.js',
      '/w/fake.js': '/w/fake.js',
    },
    expected: [['search', false, 'outlined', 'hit']],
  }],
  ['call matching follows namespace bindings through local and star re-exports', {
    files: {
      '/w/wrap.js': `export * as msb from 'material-symbols-baseline'`,
      '/w/local.js': `import * as icons from 'material-symbols-baseline'; export { icons }`,
      '/w/barrel.js': `export * from './wrap.js'`,
    },
    file: '/w/main.js',
    code: `import { msb } from './wrap.js'\nimport { icons } from './local.js'\nimport { msb as fromBarrel } from './barrel.js'\nimport * as barrel from './barrel.js'\nmsb.icon('home')\nicons.icon('search')\nfromBarrel.icon('menu')\nbarrel.msb['icon']('info')\nbarrel['msb.icon']('add')\nicons('delete')\nfromBarrel.other('settings')`,
    resolver: async (specifier) => (specifier.startsWith('./') ? `/w/${specifier.slice(2)}` : null),
    expected: [['home', false, 'outlined', 'hit'], ['search', false, 'outlined', 'hit'], ['menu', false, 'outlined', 'hit'], ['info', false, 'outlined', 'hit']],
  }],
  ['call matching does not hit other exports of the target package', {
    files: {
      '/pkg/index.js': `export { icon } from './icon.js'\nexport function other(name) { return name }`,
      '/pkg/icon.js': `export function icon(name) { return name }`,
    },
    file: '/w/main.js',
    code: `import { other, icon } from 'material-symbols-baseline'\nother('home'); icon('search')`,
    resolverMap: { 'material-symbols-baseline': '/pkg/index.js', './icon.js\0/pkg/index.js': '/pkg/icon.js' },
    expected: [['search', false, 'outlined', 'hit']],
  }],
  ['call matching does not hit a namespace object called directly', {
    files: {
      '/pkg/index.js': `export function icon(name) { return name }`,
      '/w/wrap.js': `export * as icon from 'material-symbols-baseline'`,
    },
    file: '/w/main.js',
    code: `import { icon } from './wrap.js'\nicon('home')`,
    resolverMap: { './wrap.js': '/w/wrap.js', 'material-symbols-baseline\0/w/wrap.js': '/pkg/index.js' },
    expected: [],
  }],
  ['unresolved call with a missing argument still reports nonStatic', {
    file: '/w/main.js',
    code: `import { icon } from 'some-alias'\nicon()`,
    resolver: async () => null,
    expected: [[null, true, 'outlined', 'unresolved']],
  }],
  ['call matching counts function-local aliases and computed member calls', {
    files: { '/pkg/index.js': `export function icon(name) { return name }` },
    file: '/w/main.js',
    code: `import { icon } from 'material-symbols-baseline'\nimport * as msb from 'material-symbols-baseline'\nexport function A() { const g = icon; return g('home') }\nexport function B() { const key = 'icon'; return msb['search']('search') + msb[key]('menu') }\nexport function C(dynamic) { return msb[dynamic]('delete') }`,
    resolverMap: { 'material-symbols-baseline': '/pkg/index.js' },
    expected: [['home', false, 'outlined', 'hit'], ['menu', false, 'outlined', 'hit']],
  }],
  ['external and virtual call targets are definite non-targets without fallback warnings', {
    file: '/w/ext.js',
    code: `import { icon } from 'external-lib'\nimport { icon as virtualIcon } from 'virtual-mod'\nicon('home')\nvirtualIcon('search')`,
    resolver: async (specifier) => {
      if (specifier === 'external-lib') return { id: 'external-lib', external: true }
      if (specifier === 'virtual-mod') return '\0virtual-mod'
      if (specifier === 'material-symbols-baseline') return '/repo/node_modules/material-symbols-baseline/index.js'
      return null
    },
    expected: [],
  }],
  ['type-only imports are ignored', { files: typeShadowFiles, file: '/w/type-import.ts', resolverMap: typeShadowResolverMap, expected: [] }],
  ['type-only re-exports are ignored', { files: typeShadowFiles, file: '/w/type-main.ts', resolverMap: typeShadowResolverMap, expected: [] }],
  ['local declarations shadow imported calls', { files: typeShadowFiles, file: '/w/local-shadow.ts', resolverMap: typeShadowResolverMap, expected: [] }],
  ['parameter declarations shadow imported calls only in their function', { files: typeShadowFiles, file: '/w/param-shadow.ts', resolverMap: typeShadowResolverMap, expected: [['search', false, 'outlined', 'hit']] }],
  ['catch declarations shadow imported calls only in the catch block', { files: typeShadowFiles, file: '/w/catch-shadow.ts', resolverMap: typeShadowResolverMap, expected: [] }],
  ['function declarations shadow imported calls only in their function', { files: typeShadowFiles, file: '/w/fn-shadow.ts', resolverMap: typeShadowResolverMap, expected: [] }],
  ['loop bindings shadow imported calls only inside the loop', {
    file: '/w/loops.jsx',
    code: `import { icon } from 'material-symbols-baseline'\nconst props = { id: 'menu' }\nfunction render(items) {\n  icon('home')\n  for (const icon of items) icon('delete')\n  for (let icon in items) console.log(icon)\n  for (let icon = 0; icon < items.length; icon++) console.log(icon)\n  for (const props of items) renderItem(<Icon {...props} />)\n  icon('search')\n  return <Icon {...props} />\n}\nfunction withVar(items) {\n  for (var icon of items) console.log(icon)\n  icon('settings')\n}`,
    expected: [['home', false, 'outlined', 'hit'], ['search', false, 'outlined', 'hit']],
  }],
  ['CJS target modules resolve as a hit without ESM export syntax', {
    files: {
      '/pkg/index.js': `exports.icon = function (name) { return name }`,
      '/w/main.js': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('home')`,
    },
    file: '/w/main.js',
    resolverMap: { 'material-symbols-baseline': '/pkg/index.js' },
    expected: [['home', false, 'outlined', 'hit']],
  }],
  ['decorators parse and decorated modules still match icon calls', {
    files: {
      '/pkg/index.js': `export function icon(name) { return name }`,
      '/w/dec.ts': `import { icon } from 'material-symbols-baseline'\nfunction dec(t) { return t }\n@dec\nclass El {}\nexport const a = icon('home')\nexport { El }`,
    },
    file: '/w/dec.ts',
    resolverMap: { 'material-symbols-baseline': '/pkg/index.js' },
    expected: [['home', false, 'outlined', 'hit']],
  }],
  ['CJS target inside a nested namespace call resolves as a hit', {
    files: {
      '/pkg/index.cjs': `exports.icon = function (name) { return name }`,
      '/w/main.js': `import * as ns from 'material-symbols-baseline'\nexport const a = ns.icon('home')`,
    },
    file: '/w/main.js',
    resolverMap: { 'material-symbols-baseline': '/pkg/index.cjs' },
    expected: [['home', false, 'outlined', 'hit']],
  }],
  ['call aliases evaluate in their defining lexical scope', {
    files: { '/pkg/index.js': `export function icon(name) { return name }` },
    file: '/w/alias.ts',
    code: `import { icon } from 'material-symbols-baseline'\nconst topIcon = icon\nexport function render(icon: string) { return topIcon('home') }\nexport function other() { const icon = (name: string) => name; return topIcon('search') + icon('menu') }`,
    resolverMap: { 'material-symbols-baseline': '/pkg/index.js' },
    expected: [['home', false, 'outlined', 'hit'], ['search', false, 'outlined', 'hit']],
  }],
]

function resolverFromMap(map) {
  return async (specifier, importer) => {
    const keyed = map[`${specifier}\0${importer}`]
    if (keyed !== undefined) return keyed
    return map[specifier] ?? null
  }
}

function summarizeCalls(hits) {
  return hits.map((hit) => [hit.value, hit.nonStatic, hit.variant, hit.resolution?.state ?? 'hit'])
}

async function runCallCase(testCase) {
  const source = testCase.code ?? testCase.files[testCase.file]
  const ast = parseModule(source, testCase.file)
  const info = analyzeModule(ast)
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const resolver = testCase.resolver
    ? (...args) => testCase.resolver(...args)
    : testCase.resolverMap ? resolverFromMap(testCase.resolverMap) : undefined
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: testCase.file, info, resolver })
  assert.deepEqual(summarizeCalls(hits), testCase.expected, testCase.name)
}

test('call matching resolves module bindings and fallbacks', async (t) => {
  for (const [name, testCase] of callCases) {
    await t.test(name, async () => {
      const run = () => runCallCase({ ...testCase, name })
      if (!testCase.files) {
        await run()
        return
      }
      await withModuleInfoResolver(
        async (file) => {
          const code = testCase.files[file]
          return code ? analyzeModule(parseModule(code, file)) : null
        },
        run,
      )
    })
  }
})

test('call resolution resolves target modules only for bindings that can reference them', async () => {
  const ast = parseModule(`function icon() {}\nicon('home')\nimport unrelated from 'other-pkg'\nunrelated('search')`, '/w/local.js')
  const calls = []
  const resolver = async (specifier) => {
    calls.push(specifier)
    if (specifier === 'other-pkg') return '/repo/node_modules/other-pkg/index.js'
    if (specifier === 'material-symbols-baseline') return '/repo/node_modules/material-symbols-baseline/index.js'
    return null
  }
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const hits = await matchCallRules(ast, [rule], 'outlined', {
    file: '/w/local.js',
    info: analyzeModule(ast),
    resolver,
  })
  assert.deepEqual(hits, [])
  assert.deepEqual(calls, ['other-pkg', 'material-symbols-baseline'])
})

test('node_modules pruning respects scoped packages and follows wrapper re-exports', async () => {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'msb-node-modules-'))
  try {
    const targetDir = path.join(dir, 'node_modules', '@myorg', 'target-pkg')
    const wrapperDir = path.join(dir, 'node_modules', '@company', 'design-system')
    const unrelatedDir = path.join(dir, 'node_modules', '@myorg', 'unrelated-pkg')
    await mkdir(targetDir, { recursive: true })
    await mkdir(wrapperDir, { recursive: true })
    await mkdir(unrelatedDir, { recursive: true })
    await writeFile(path.join(unrelatedDir, 'package.json'), JSON.stringify({ name: '@myorg/unrelated-pkg', version: '1.0.0' }))
    const targetFile = path.join(targetDir, 'index.js')
    const wrapperFile = path.join(wrapperDir, 'index.js')
    const unrelatedFile = path.join(unrelatedDir, 'index.js')
    const deepFile = path.join(unrelatedDir, 'deep.js')
    const files = {
      [toPosixPath(targetFile)]: `export function icon(name) { return name }`,
      [toPosixPath(wrapperFile)]: `export { icon } from '@myorg/target-pkg'`,
      [toPosixPath(unrelatedFile)]: `export * from './deep.js'`,
      [toPosixPath(deepFile)]: `export const x = 1`,
    }
    const loaded = []
    await withModuleInfoResolver(async (file) => {
      loaded.push(toPosixPath(file))
      return files[file] ? analyzeModule(parseModule(files[file], file)) : null
    }, async () => {
      const resolver = async (specifier) => {
        if (specifier === '@myorg/target-pkg') return toPosixPath(targetFile)
        if (specifier === '@company/design-system') return toPosixPath(wrapperFile)
        if (specifier === '@myorg/unrelated-pkg') return toPosixPath(unrelatedFile)
        return null
      }
      const { s } = createScanBuilder()
      const rule = s.call('@myorg/target-pkg', 'icon').arg(0)
      const mainCode = `import { icon } from '@company/design-system'\nimport { x as unrelated } from '@myorg/unrelated-pkg'\nexport const a = icon('home')\nexport const b = unrelated()`
      const mainFile = path.join(dir, 'src', 'main.js')
      const ast = parseModule(mainCode, mainFile)
      const hits = await matchCallRules(ast, [rule], 'outlined', {
        file: toPosixPath(mainFile),
        info: analyzeModule(ast),
        resolver,
      })
      assert.deepEqual(hits.map((hit) => hit.value), ['home'])
      assert.ok(loaded.includes(toPosixPath(wrapperFile)))
      assert.ok(!loaded.includes(toPosixPath(deepFile)))
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
