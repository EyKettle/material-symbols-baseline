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

test('call matching: direct, alias, namespace, re-export, fallback', async () => {
  const files = {
    '/w/wrapper.js': `export { icon as makeIcon } from 'material-symbols-baseline'`,
    '/w/main.js': `
      import { icon as aliasIcon } from 'material-symbols-baseline'
      import * as msb from 'material-symbols-baseline'
      import { makeIcon } from './wrapper.js'
      import { icon } from 'some-other-package'
      const a = aliasIcon('home')
      const b = msb.icon('search')
      const c = makeIcon('menu')
      const d = icon('delete')
    `,
  }
  await withModuleInfoResolver(async (file) => {
    if (file === '/w/wrapper.js') return analyzeModule(parseModule(files['/w/wrapper.js'], file))
    return null
  }, async () => {
    const resolver = async (specifier) => {
      if (specifier === './wrapper.js') return '/w/wrapper.js'
      return null
    }
    const ast = parseModule(files['/w/main.js'], '/w/main.js')
    const info = analyzeModule(ast)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(
      hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']),
      [
        ['home', 'hit'],
        ['search', 'hit'],
        ['menu', 'hit'],
        ['delete', 'unresolved'],
      ],
    )
  })
})

test('call matching ignores same-named export defined outside the target package', async () => {
  const files = {
    '/w/fake.js': `export function icon(name) { return name }`,
    '/w/wrap.js': `export { icon } from '/w/fake.js'`,
    '/pkg/index.js': `export { icon } from './icon.js'`,
    '/pkg/icon.js': `export function icon(name) { return name }`,
  }
  await withModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  }, async () => {
    const resolver = async (specifier, importer) => {
      if (specifier === './wrap.js') return '/w/wrap.js'
      if (specifier === 'material-symbols-baseline') return '/pkg/index.js'
      if (specifier === './icon.js' && importer === '/pkg/index.js') return '/pkg/icon.js'
      if (specifier === '/w/fake.js') return '/w/fake.js'
      return null
    }
    const code = `import { icon as w } from './wrap.js'\nimport { icon } from 'material-symbols-baseline'\nw('home'); icon('search')`
    const ast = parseModule(code, '/w/main.js')
    const info = analyzeModule(ast)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']), [['search', 'hit']])
  })
})

test('call matching follows namespace bindings through local and star re-exports', async () => {
  const files = {
    '/w/wrap.js': `export * as msb from 'material-symbols-baseline'`,
    '/w/local.js': `import * as icons from 'material-symbols-baseline'; export { icons }`,
    '/w/barrel.js': `export * from './wrap.js'`,
  }
  await withModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  }, async () => {
    const resolver = async (specifier) => {
      if (specifier.startsWith('./')) return `/w/${specifier.slice(2)}`
      return null
    }
    const code = `
      import { msb } from './wrap.js'
      import { icons } from './local.js'
      import { msb as fromBarrel } from './barrel.js'
      import * as barrel from './barrel.js'
      msb.icon('home')
      icons.icon('search')
      fromBarrel.icon('menu')
      barrel.msb['icon']('info')
      barrel['msb.icon']('add')
      icons('delete')
      fromBarrel.other('settings')
    `
    const ast = parseModule(code, '/w/main.js')
    const info = analyzeModule(ast)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']), [
      ['home', 'hit'],
      ['search', 'hit'],
      ['menu', 'hit'],
      ['info', 'hit'],
    ])
  })
})

test('call matching does not hit other exports of the target package', async () => {
  const files = {
    '/pkg/index.js': `export { icon } from './icon.js'\nexport function other(name) { return name }`,
    '/pkg/icon.js': `export function icon(name) { return name }`,
  }
  await withModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  }, async () => {
    const resolver = async (specifier, importer) => {
      if (specifier === 'material-symbols-baseline') return '/pkg/index.js'
      if (specifier === './icon.js' && importer === '/pkg/index.js') return '/pkg/icon.js'
      return null
    }
    const code = `import { other, icon } from 'material-symbols-baseline'\nother('home'); icon('search')`
    const ast = parseModule(code, '/w/main.js')
    const info = analyzeModule(ast)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(hits.map((hit) => hit.value), ['search'])
  })
})

test('call matching does not hit a namespace object called directly', async () => {
  const files = {
    '/pkg/index.js': `export function icon(name) { return name }`,
    '/w/wrap.js': `export * as icon from 'material-symbols-baseline'`,
  }
  await withModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  }, async () => {
    const resolver = async (specifier, importer) => {
      if (specifier === './wrap.js') return '/w/wrap.js'
      if (specifier === 'material-symbols-baseline' && importer === '/w/wrap.js') return '/pkg/index.js'
      return null
    }
    const code = `import { icon } from './wrap.js'\nicon('home')`
    const ast = parseModule(code, '/w/main.js')
    const info = analyzeModule(ast)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(hits, [])
  })
})

test('unresolved call with a missing argument still reports nonStatic', async () => {
  const code = `import { icon } from 'some-alias'\nicon()`
  const ast = parseModule(code, '/w/main.js')
  const info = analyzeModule(ast)
  const resolver = async () => null
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].nonStatic, true)
  assert.equal(hits[0].resolution?.state, 'unresolved')
})

test('call matching counts function-local aliases and computed member calls', async () => {
  const code = `
    import { icon } from 'material-symbols-baseline'
    import * as msb from 'material-symbols-baseline'
    export function A() {
      const g = icon
      return g('home')
    }
    export function B() {
      const key = 'icon'
      return msb['search']('search') + msb[key]('menu')
    }
    export function C(dynamic) {
      return msb[dynamic]('delete')
    }
  `
  const ast = parseModule(code, '/w/main.js')
  const info = analyzeModule(ast)
  const resolver = async (specifier) => (specifier === 'material-symbols-baseline' ? '/pkg/index.js' : null)
  await withModuleInfoResolver(async (file) => {
    if (file === '/pkg/index.js') {
      return analyzeModule(parseModule(`export function icon(name) { return name }`, file))
    }
    return null
  }, async () => {
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(hits.map((hit) => hit.value), ['home', 'menu'])
  })
})

test('call resolution resolves target modules only for bindings that can reference them', async () => {
  const code = `
    function icon() {}
    icon('home')
    import unrelated from 'other-pkg'
    unrelated('search')
  `
  const ast = parseModule(code, '/w/local.js')
  const calls = []
  const resolver = async (specifier) => {
    calls.push(specifier)
    if (specifier === 'other-pkg') return '/repo/node_modules/other-pkg/index.js'
    if (specifier === 'material-symbols-baseline') {
      return '/repo/node_modules/material-symbols-baseline/index.js'
    }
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

test('external and virtual call targets are definite non-targets without fallback warnings', async () => {
  const code = `
    import { icon } from 'external-lib'
    import { icon as virtualIcon } from 'virtual-mod'
    icon('home')
    virtualIcon('search')
  `
  const ast = parseModule(code, '/w/ext.js')
  const resolver = async (specifier) => {
    if (specifier === 'external-lib') return { id: 'external-lib', external: true }
    if (specifier === 'virtual-mod') return '\0virtual-mod'
    if (specifier === 'material-symbols-baseline') {
      return '/repo/node_modules/material-symbols-baseline/index.js'
    }
    return null
  }
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const hits = await matchCallRules(ast, [rule], 'outlined', {
    file: '/w/ext.js',
    info: analyzeModule(ast),
    resolver,
  })
  assert.deepEqual(hits, [])
})

test('type-only imports and exports are ignored and local declarations shadow imports', async () => {
  const files = {
    '/pkg/index.js': `export function icon(name) { return name }`,
    '/w/type-import.ts': `
      import type { icon } from 'material-symbols-baseline'
      export const a = icon('home')
    `,
    '/w/type-reexport.ts': `export type { icon } from 'material-symbols-baseline'`,
    '/w/type-main.ts': `
      import { icon } from './type-reexport.ts'
      export const a = icon('home')
    `,
    '/w/local-shadow.ts': `
      import { icon } from 'material-symbols-baseline'
      const icon = (name: string) => name
      export const a = icon('home')
    `,
    '/w/param-shadow.ts': `
      import { icon } from 'material-symbols-baseline'
      export function f(icon: (name: string) => string) { return icon('delete') }
      export function g() { return icon('search') }
    `,
    '/w/catch-shadow.ts': `
      import { icon } from 'material-symbols-baseline'
      export function f() {
        try { throw 1 } catch (icon) { return icon('menu') }
      }
    `,
    '/w/fn-shadow.ts': `
      import { icon } from 'material-symbols-baseline'
      export function f() {
        function icon(name) { return name }
        return icon('settings')
      }
    `,
  }
  await withModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null), async () => {
    const resolver = async (specifier) => {
      if (specifier === 'material-symbols-baseline') return '/pkg/index.js'
      if (specifier === './type-reexport.ts') return '/w/type-reexport.ts'
      return null
    }
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const cases = [
      ['/w/type-import.ts', []],
      ['/w/type-main.ts', []],
      ['/w/local-shadow.ts', []],
      ['/w/param-shadow.ts', ['search']],
      ['/w/catch-shadow.ts', []],
      ['/w/fn-shadow.ts', []],
    ]
    for (const [file, expected] of cases) {
      const ast = parseModule(files[file], file)
      const info = analyzeModule(ast)
      const hits = await matchCallRules(ast, [rule], 'outlined', { file, info, resolver })
      assert.deepEqual(hits.map((hit) => hit.value), expected, file)
    }
  })
})

test('loop bindings shadow imported calls only inside the loop', async () => {
  const file = '/w/loops.jsx'
  const ast = parseModule(`
    import { icon } from 'material-symbols-baseline'
    const props = { id: 'menu' }
    function render(items) {
      icon('home')
      for (const icon of items) icon('delete')
      for (let icon in items) console.log(icon)
      for (let icon = 0; icon < items.length; icon++) console.log(icon)
      for (const props of items) renderItem(<Icon {...props} />)
      icon('search')
      return <Icon {...props} />
    }
    function withVar(items) {
      for (var icon of items) console.log(icon)
      icon('settings')
    }
  `, file)
  const { s } = createScanBuilder()
  const context = { file, info: analyzeModule(ast) }
  const calls = await matchCallRules(ast, [s.call('material-symbols-baseline', 'icon').arg(0)], 'outlined', context)
  assert.deepEqual(calls.map((hit) => hit.value), ['home', 'search'])
})

test('CJS target modules resolve as a hit without ESM export syntax', async () => {
  const files = {
    '/pkg/index.js': `exports.icon = function (name) { return name }`,
    '/w/main.js': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('home')`,
  }
  await withModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null), async () => {
    const resolver = async (specifier) => (specifier === 'material-symbols-baseline' ? '/pkg/index.js' : null)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const ast = parseModule(files['/w/main.js'], '/w/main.js')
    const info = analyzeModule(ast)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']), [['home', 'hit']])
  })
})

test('decorators parse and decorated modules still match icon calls', async () => {
  const files = {
    '/pkg/index.js': `export function icon(name) { return name }`,
    '/w/dec.ts': `
      import { icon } from 'material-symbols-baseline'
      function dec(t) { return t }
      @dec
      class El {}
      export const a = icon('home')
      export { El }
    `,
  }
  await withModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null), async () => {
    const resolver = async (specifier) => (specifier === 'material-symbols-baseline' ? '/pkg/index.js' : null)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const ast = parseModule(files['/w/dec.ts'], '/w/dec.ts')
    const info = analyzeModule(ast)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/dec.ts', info, resolver })
    assert.deepEqual(hits.map((hit) => hit.value), ['home'])
  })
})

test('CJS target inside a nested namespace call resolves as a hit', async () => {
  const files = {
    '/pkg/index.cjs': `exports.icon = function (name) { return name }`,
    '/w/main.js': `import * as ns from 'material-symbols-baseline'\nexport const a = ns.icon('home')`,
  }
  await withModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null), async () => {
    const resolver = async (specifier) => (specifier === 'material-symbols-baseline' ? '/pkg/index.cjs' : null)
    const { s } = createScanBuilder()
    const rule = s.call('material-symbols-baseline', 'icon').arg(0)
    const ast = parseModule(files['/w/main.js'], '/w/main.js')
    const info = analyzeModule(ast)
    const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
    assert.deepEqual(hits.map((hit) => hit.value), ['home'])
  })
})

test('call aliases evaluate in their defining lexical scope', async () => {
  const files = {
    '/pkg/index.js': `export function icon(name) { return name }`,
    '/w/alias.ts': `
      import { icon } from 'material-symbols-baseline'
      const topIcon = icon
      export function render(icon: string) { return topIcon('home') }
      export function other() {
        const icon = (name: string) => name
        return topIcon('search') + icon('menu')
      }
    `,
  }
  const resolver = async (specifier) => {
    if (specifier === 'material-symbols-baseline') return '/pkg/index.js'
    return null
  }
  const { s } = createScanBuilder()
  const callRule = s.call('material-symbols-baseline', 'icon').arg(0)
  const aliasAst = parseModule(files['/w/alias.ts'], '/w/alias.ts')
  const aliasHits = await matchCallRules(aliasAst, [callRule], 'outlined', {
    file: '/w/alias.ts',
    info: analyzeModule(aliasAst),
    resolver,
  })
  assert.deepEqual(aliasHits.map((hit) => hit.value), ['home', 'search'])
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
    await writeFile(
      path.join(unrelatedDir, 'package.json'),
      JSON.stringify({ name: '@myorg/unrelated-pkg', version: '1.0.0' }),
    )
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
      const mainCode = `
        import { icon } from '@company/design-system'
        import { x as unrelated } from '@myorg/unrelated-pkg'
        export const a = icon('home')
        export const b = unrelated()
      `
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
