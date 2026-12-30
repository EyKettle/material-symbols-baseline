import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder } from '../../src/scanner/builder.js'
import { parseModule } from '../../src/scanner/ast.js'
import { matchJsxRules } from '../../src/scanner/jsx.js'
import { analyzeModule } from '../../src/scanner/module-info.js'
import { withModuleInfoResolver } from './helpers.js'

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

test('JSX multiline text collapses to single spaces', async () => {
  const code = `const a = <span>home\n  icon</span>; const b = <span>10\nk</span>`
  const ast = parseModule(code, 'a.jsx')
  const { s } = createScanBuilder()
  const hits = await matchJsxRules(ast, [s.jsx('span').text()], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home icon', '10 k'])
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
  await withModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  }, async () => {
    const resolver = async (specifier) => (specifier === './props.js' ? '/w/props.js' : null)
    const ast = parseModule(files['/w/main.jsx'], '/w/main.jsx')
    const info = analyzeModule(ast)
    const hits = await matchJsxRules(ast, rules, 'outlined', {
      file: '/w/main.jsx',
      info,
      resolver,
      loadModuleInfo: async (file) => analyzeModule(parseModule(files[file], file)),
    })
    assert.deepEqual(hits.map((hit) => [hit.value, hit.variant]), [['search', 'outlined']])
  })
})

test('only const bindings fold into static props and unresolved nested spreads invalidate keys', async () => {
  const code = `
    let mutableProps = { id: 'home' }
    var legacyProps = { id: 'home' }
    const stableProps = { id: 'search' }
    export const a = <Icon {...mutableProps} />
    export const b = <Icon {...legacyProps} />
    export const c = <Icon {...stableProps} />
    export const d = <Icon id="home" {...{ ...getProps() }} />
    export const e = <Icon id="home" {...{ id: 'menu', ...getProps() }} />
  `
  const ast = parseModule(code, '/w/static.jsx')
  const { s } = createScanBuilder()
  const hits = await matchJsxRules(ast, [s.jsx('Icon').attr('id')], 'outlined', {
    file: '/w/static.jsx',
    info: analyzeModule(ast),
  })
  assert.deepEqual(
    hits.map((hit) => [hit.value, hit.nonStatic]),
    [
      ['search', false],
      [null, true],
      [null, true],
    ],
  )
})

test('JSX spreads unwrap TypeScript assertions in inline and const objects', async () => {
  const { s } = createScanBuilder()
  const rules = [s.jsx('Icon').attr('id')]
  const cases = [
    ['const object as const', `const p = { id: 'home' } as const\nexport const a = <Icon {...p} />`, 'home'],
    ['const object satisfies', `const p = ({ id: 'search' } satisfies Record<string, string>)\nexport const a = <Icon {...p} />`, 'search'],
    ['const object non-null', `const p = { id: 'menu' }!\nexport const a = <Icon {...p} />`, 'menu'],
    ['inline object satisfies', `export const a = <Icon {...({ id: 'settings' } satisfies object)} />`, 'settings'],
    ['spread argument as const', `const p = { id: 'delete' } as const\nexport const a = <Icon {...(p as const)} />`, 'delete'],
  ]
  for (const [label, code, expected] of cases) {
    const ast = parseModule(code, 'a.tsx')
    const info = analyzeModule(ast)
    const hits = await matchJsxRules(ast, rules, 'outlined', { file: 'a.tsx', info })
    assert.deepEqual(hits.map((hit) => hit.value), [expected], label)
  }
})

test('JSX spreads follow barrels, re-exports and default exports with defining scope', async () => {
  const files = {
    '/w/inner.js': `export const p = { id: 'menu' }`,
    '/w/barrel.js': `export * from './inner.js'`,
    '/w/reexport.js': `export { p as props } from './inner.js'`,
    '/w/default.js': `const p = { id: 'settings' }\nexport default p`,
    '/w/outer.js': `export const p = { id: 'outer' }`,
    '/w/props.js': `import { p } from './outer.js'\nexport const q = { ...p }`,
    '/w/main.jsx': `
      import { props } from './reexport.js'
      import { p as barrelP } from './barrel.js'
      import def from './default.js'
      import { q } from './props.js'
      const p = { id: 'shadow' }
      export const a = <Icon {...props} />
      export const b = <Icon {...barrelP} />
      export const c = <Icon {...def} />
      export const d = <Icon {...q} />
      export const e = <Icon {...p} />
    `,
  }
  const resolver = async (specifier) => {
    if (specifier === './reexport.js') return '/w/reexport.js?v=123'
    if (specifier === './barrel.js') return '/w/barrel.js'
    if (specifier === './inner.js') return '/w/inner.js'
    if (specifier === './default.js') return '/w/default.js'
    if (specifier === './outer.js') return '/w/outer.js'
    if (specifier === './props.js') return '/w/props.js'
    if (specifier === './virtual.js') return '\0virtual.js'
    return null
  }
  const loadModuleInfo = async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null)
  const { s } = createScanBuilder()
  const rules = [s.jsx('Icon').attr('id')]
  const ast = parseModule(files['/w/main.jsx'], '/w/main.jsx')
  const info = analyzeModule(ast)
  const hits = await matchJsxRules(ast, rules, 'outlined', { file: '/w/main.jsx', info, resolver, loadModuleInfo })
  assert.deepEqual(
    hits.map((hit) => hit.value),
    ['menu', 'menu', 'settings', 'outer', 'shadow'],
  )
})

test('JSX spreads handle diamond references without false cycles', async () => {
  const { s } = createScanBuilder()
  const rules = [s.jsx('Icon').attr('id').variantFrom('variant')]
  const l2 = `
    const base = { id: 'home', variant: 'sharp' }
    const left = { ...base }
    const right = { ...base, id: 'menu' }
    const merged = { ...left, ...right }
    const reversed = { ...right, ...left }
    export const a = <Icon {...merged} />
    export const b = <Icon {...reversed} />
  `
  const l2Ast = parseModule(l2, 'a.jsx')
  const l2Hits = await matchJsxRules(l2Ast, rules, 'outlined', {
    file: 'a.jsx',
    info: analyzeModule(l2Ast),
  })
  assert.deepEqual(
    l2Hits.map((hit) => [hit.value, hit.variant]),
    [
      ['menu', 'sharp'],
      ['home', 'sharp'],
    ],
  )

  const files = {
    '/w/base.js': `export const base = { id: 'home', variant: 'sharp' }`,
    '/w/derived.js': `
      import { base } from './base.js'
      export const left = { ...base }
      export const right = { ...base, id: 'menu' }
    `,
    '/w/merged.js': `
      import { left, right } from './derived.js'
      export const merged = { ...left, ...right }
    `,
    '/w/main.jsx': `
      import { merged } from './merged.js'
      export const a = <Icon {...merged} />
    `,
  }
  const resolver = async (specifier) => {
    if (specifier === './base.js') return '/w/base.js'
    if (specifier === './derived.js') return '/w/derived.js'
    if (specifier === './merged.js') return '/w/merged.js'
    return null
  }
  const loadModuleInfo = async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null)
  const l3Ast = parseModule(files['/w/main.jsx'], '/w/main.jsx')
  const l3Hits = await matchJsxRules(l3Ast, rules, 'outlined', {
    file: '/w/main.jsx',
    info: analyzeModule(l3Ast),
    resolver,
    loadModuleInfo,
  })
  assert.deepEqual(
    l3Hits.map((hit) => [hit.value, hit.variant]),
    [['menu', 'sharp']],
  )

  const cyclic = `
    const a = { ...b }
    const b = { ...a }
    const self = { ...self }
    export const c = <Icon {...a} />
    export const d = <Icon {...self} />
  `
  const cyclicAst = parseModule(cyclic, 'c.jsx')
  const cyclicHits = await matchJsxRules(cyclicAst, rules, 'outlined', {
    file: 'c.jsx',
    info: analyzeModule(cyclicAst),
  })
  assert.deepEqual(cyclicHits, [])
})

test('loop bindings shadow JSX props only inside the loop', async () => {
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
  const jsx = await matchJsxRules(ast, [s.jsx('Icon').attr('id')], 'outlined', context)
  assert.deepEqual(jsx.map((hit) => hit.value), ['menu'])
})

test('spread objects evaluate in their defining lexical scope', async () => {
  const files = {
    '/w/spread.tsx': `
      const base = { id: 'home' }
      const cardProps = { ...base }
      export function Card(base: { id: string }) { return <Icon {...cardProps} /> }
      export function Card2() {
        const base = { id: 'wrong' }
        return <Icon {...cardProps} />
      }
    `,
  }
  const { s } = createScanBuilder()
  const jsxRules = [s.jsx('Icon').attr('id')]
  const spreadAst = parseModule(files['/w/spread.tsx'], '/w/spread.tsx')
  const spreadHits = await matchJsxRules(spreadAst, jsxRules, 'outlined', {
    file: '/w/spread.tsx',
    info: analyzeModule(spreadAst),
  })
  assert.deepEqual(spreadHits.map((hit) => hit.value), ['home', 'home'])
})
