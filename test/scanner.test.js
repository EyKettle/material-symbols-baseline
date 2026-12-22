import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder, normalizeScanResult, variantOfRule } from '../src/scanner/builder.js'
import { parseModule, staticString, walk } from '../src/scanner/ast.js'
import { matchJsxRules } from '../src/scanner/jsx.js'
import { parseCss, matchCssRules } from '../src/scanner/css.js'
import { analyzeModule } from '../src/scanner/module-info.js'
import { matchCallRules } from '../src/scanner/call.js'
import { setModuleInfoResolver } from '../src/scanner/resolution.js'
import { normalizeOptions } from '../src/options.js'

test('builder validates rules and rejects malformed ones', () => {
  const { s } = createScanBuilder()
  const rule = s.jsx('Icon').attr('id').variantFrom('variant')
  const entries = s.files('**/*.jsx', rule)
  assert.equal(normalizeScanResult(entries, { entries }).length, 1)
  assert.throws(() => normalizeScanResult([{ glob: '*.jsx', rule: s.jsx('Icon') }], { entries: [] }), /jsx anchor needs/)
  assert.throws(() => normalizeScanResult([{ glob: '*.jsx', rule: s.css('.x') }], { entries: [] }), /css anchor needs/)
  assert.throws(() => normalizeScanResult([{ glob: '*.jsx', rule: s.call('m', 'icon').arg(0).variantFrom('v') }], { entries: [] }), /requires a jsx anchor/)
})

test('variant resolution: default, const, invalid, dynamic', () => {
  const { s } = createScanBuilder()
  assert.equal(variantOfRule(s.jsx('I').attr('id'), { defaultVariant: 'outlined' }).variant, 'outlined')
  assert.equal(variantOfRule(s.jsx('I').attr('id').variant('sharp'), { defaultVariant: 'outlined' }).variant, 'sharp')
  const invalid = variantOfRule(s.jsx('I').attr('id').variant('fancy'), { defaultVariant: 'outlined' })
  assert.equal(invalid.variant, null)
  assert.equal(invalid.warn.category, 'invalid-variant')
  const dynamic = variantOfRule(s.jsx('I').attr('id').variantFrom('v'), {
    defaultVariant: 'outlined',
    attr: () => ({ present: true, nonStatic: true, value: null }),
  })
  assert.equal(dynamic.variant, 'all')
  assert.equal(dynamic.warn.category, 'non-static-value')
})

test('JSX matching: literal attr, static text, dynamic values', async () => {
  const code = `
    export function A() {
      return <div>
        <Icon id="home" variant="sharp" />
        <Icon id={name} />
        <Icon id={\`menu\`} />
        <span className="material-symbols-outlined">search</span>
        <span>home{ dyn }</span>
      </div>
    }
  `
  const ast = parseModule(code, 'a.jsx')
  const { s } = createScanBuilder()
  const rules = [
    s.jsx('Icon').attr('id').variantFrom('variant'),
    s.jsx('span').text().variant('outlined'),
  ]
  const hits = await matchJsxRules(ast, rules, 'outlined')
  assert.deepEqual(
    hits.map((hit) => [hit.value, hit.nonStatic, hit.variant]),
    [
      ['home', false, 'sharp'],
      [null, true, 'outlined'],
      ['menu', false, 'outlined'],
      ['search', false, 'outlined'],
      ['home', true, 'outlined'],
    ],
  )
})

test('CSS matching: selector semantics, content parsing, dynamic values', () => {
  const code = `
    .btn::before { content: "delete"; }
    .x, .material-symbols-sharp { color: red; }
    .y>.z { content: "home" / 1; }
    .var { content: var(--x); }
  `
  const root = parseCss(code)
  const { s } = createScanBuilder()
  const rules = [
    s.css('.btn::before').property('content').variant('sharp'),
    s.css('.material-symbols-sharp').property('content'),
    s.css('.y > .z').property('content'),
    s.css('.var').property('content'),
  ]
  const hits = matchCssRules(root, rules, 'outlined')
  assert.deepEqual(
    hits.map((hit) => [hit.value, hit.nonStatic, hit.variant]),
    [
      ['delete', false, 'sharp'],
      ['home', false, 'outlined'],
      ['', true, 'outlined'],
    ],
  )
})

test('CSS matching follows CSS semantics for lists, case, nesting and keywords', () => {
  const code = `
    .a { content: "home"; }
    .b { CONTENT: "search"; }
    .wrap { .a { content: "menu"; } }
    .n { content: none; }
    .multi { content: "delete"; }
  `
  const root = parseCss(code)
  const { s } = createScanBuilder()
  const rules = [
    s.css('.a, .b').property('content').variant('outlined'),
    s.css('.wrap .a').property('content').variant('sharp'),
    s.css('.n').property('content'),
    s.css('.multi').property('content').variant('outlined'),
    s.css('.multi').property('content').variant('sharp'),
  ]
  const hits = matchCssRules(root, rules, 'outlined')
  assert.deepEqual(
    hits.map((hit) => [hit.value, hit.nonStatic, hit.variant]),
    [
      ['home', false, 'outlined'],
      ['search', false, 'outlined'],
      ['menu', false, 'sharp'],
      ['', false, 'outlined'],
      ['delete', false, 'outlined'],
      ['delete', false, 'sharp'],
    ],
  )
})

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
  setModuleInfoResolver(async (file) => {
    if (file === '/w/wrapper.js') return analyzeModule(parseModule(files['/w/wrapper.js'], file))
    return null
  })
  const resolver = async (specifier) => {
    if (specifier === './wrapper.js') return '/w/wrapper.js'
    return null
  }
  const ast = parseModule(files['/w/main.js'], '/w/main.js')
  const info = analyzeModule(ast)
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
  setModuleInfoResolver(null)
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

test('options: required root and defaults', () => {
  assert.throws(() => normalizeOptions({}), /root/)
  const normalized = normalizeOptions({ root: '.' })
  assert.equal(normalized.logLevel, 'warn')
  assert.equal(normalized.warnings, true)
  assert.equal(normalized.defaultVariant, 'outlined')
  assert.deepEqual(normalized.variants, [])
})

test('JSX multiline text collapses to single spaces', async () => {
  const code = `const a = <span>home\n  icon</span>; const b = <span>10\nk</span>`
  const ast = parseModule(code, 'a.jsx')
  const { s } = createScanBuilder()
  const hits = await matchJsxRules(ast, [s.jsx('span').text()], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home icon', '10 k'])
})

test('call matching ignores same-named export defined outside the target package', async () => {
  const files = {
    '/w/fake.js': `export function icon(name) { return name }`,
    '/w/wrap.js': `export { icon } from '/w/fake.js'`,
    '/pkg/index.js': `export { icon } from './icon.js'`,
    '/pkg/icon.js': `export function icon(name) { return name }`,
  }
  setModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  })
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
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']), [['search', 'hit']])
})

test('call matching follows export * as namespace re-exports', async () => {
  const files = {
    '/w/wrap.js': `export * as msb from 'material-symbols-baseline'`,
  }
  setModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  })
  const resolver = async (specifier) => {
    if (specifier === './wrap.js') return '/w/wrap.js'
    return null
  }
  const code = `import { msb } from './wrap.js'\nmsb.icon('home')`
  const ast = parseModule(code, '/w/main.js')
  const info = analyzeModule(ast)
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']), [['home', 'hit']])
})

test('builder rejects an invalid CSS anchor selector at configuration time', () => {
  const { s } = createScanBuilder()
  assert.throws(
    () => normalizeScanResult(s.files('**/*.css', s.css('.foo[').property('content')), { entries: [] }),
    /invalid css selector/,
  )
})

test('call matching does not hit other exports of the target package', async () => {
  const files = {
    '/pkg/index.js': `export { icon } from './icon.js'\nexport function other(name) { return name }`,
    '/pkg/icon.js': `export function icon(name) { return name }`,
  }
  setModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  })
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
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => hit.value), ['search'])
})

test('call matching does not hit a namespace object called directly', async () => {
  const files = {
    '/pkg/index.js': `export function icon(name) { return name }`,
    '/w/wrap.js': `export * as icon from 'material-symbols-baseline'`,
  }
  setModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  })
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
  setModuleInfoResolver(null)
  assert.deepEqual(hits, [])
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

test('staticString unwraps TypeScript assertions', async () => {
  const code = `
    export const a = 'home' as const
    export const b = 'search'!
    export const c = 'menu' satisfies string
    export const d = <string>'settings'
    export const e = ('delete')
    export const f = 'x' as string
  `
  const ast = parseModule(code, 'a.ts')
  const { s } = createScanBuilder()
  const hits = await matchJsxRules(ast, [], 'outlined')
  assert.deepEqual(hits, [])
  const values = []
  walk(ast.program, (node) => {
    if (node.type === 'VariableDeclarator' && node.init) {
      values.push(staticString(node.init))
    }
  })
  assert.deepEqual(values, ['home', 'search', 'menu', 'settings', 'delete', 'x'])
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
  setModuleInfoResolver(async (file) => {
    if (file === '/pkg/index.js') {
      return analyzeModule(parseModule(`export function icon(name) { return name }`, file))
    }
    return null
  })
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => hit.value), ['home', 'menu'])
})

test('JSX attribute spread resolves inline objects, same-file consts and imported consts up to L3', async () => {
  const { s } = createScanBuilder()
  const rules = [s.jsx('Icon').attr('id').variantFrom('variant')]
  const cases = [
    ['L1 inline object', `export const a = <Icon {...{ id: "home" }} />`, 'home', false],
    ['L1 inline then attr overrides', `export const a = <Icon {...{ id: "home" }} id="search" />`, 'search', false],
    ['L2 same-file const', `const p = { id: "menu" }\nexport const a = <Icon {...p} />`, 'menu', false],
    ['L2 attr then spread overrides', `const p = { id: "settings" }\nexport const a = <Icon id="home" {...p} />`, 'settings', false],
    ['L2 nested spread', `const b = { id: "delete" }\nconst p = { ...b, x: 1 }\nexport const a = <Icon {...p} />`, 'delete', false],
    ['L2 spread carries variant', `const p = { id: "home", variant: "sharp" }\nexport const a = <Icon {...p} />`, 'home', false],
    ['L4 ternary is unresolved', `export const a = <Icon {...(cond ? { id: "home" } : { id: "search" })} />`, undefined, false],
    ['L5 call is unresolved', `export const a = <Icon {...getProps()} />`, undefined, false],
    ['L5 unresolved spread after attr makes it non-static', `export const a = <Icon id="home" {...getProps()} />`, null, false],
    ['L5 attr after unresolved spread overrides', `export const a = <Icon {...getProps()} id="search" />`, 'search', false],
  ]
  for (const [label, code, expected, _] of cases) {
    const ast = parseModule(code, 'a.jsx')
    const info = analyzeModule(ast)
    const hits = await matchJsxRules(ast, rules, 'outlined', { file: 'a.jsx', info })
    assert.deepEqual(
      hits.map((hit) => [hit.value, hit.variant]),
      expected === undefined ? [] : [[expected, label.includes('variant') ? 'sharp' : 'outlined']],
      label,
    )
  }

  const files = {
    '/w/props.js': `export const p = { id: "search" }`,
    '/w/main.jsx': `import { p } from './props.js'\nexport const a = <Icon {...p} />`,
  }
  setModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  })
  const resolver = async (specifier) => (specifier === './props.js' ? '/w/props.js' : null)
  const ast = parseModule(files['/w/main.jsx'], '/w/main.jsx')
  const info = analyzeModule(ast)
  const hits = await matchJsxRules(ast, rules, 'outlined', {
    file: '/w/main.jsx',
    info,
    resolver,
    loadModuleInfo: async (file) => analyzeModule(parseModule(files[file], file)),
  })
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => [hit.value, hit.variant]), [['search', 'outlined']])
})
