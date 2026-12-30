import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder } from '../../src/scanner/builder.js'
import { parseModule } from '../../src/scanner/ast.js'
import { matchJsxRules } from '../../src/scanner/jsx.js'
import { analyzeModule } from '../../src/scanner/module-info.js'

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

test('JSX attribute spread resolves inline objects, same-file consts and imported consts up to L3', async (t) => {
  const { s } = createScanBuilder()
  const rules = [s.jsx('Icon').attr('id').variantFrom('variant')]
  const cases = [
    {
      name: 'L1 inline object',
      code: `export const a = <Icon {...{ id: "home" }} />`,
      expected: [['home', 'outlined']],
    },
    {
      name: 'L1 inline then attr overrides',
      code: `export const a = <Icon {...{ id: "home" }} id="search" />`,
      expected: [['search', 'outlined']],
    },
    {
      name: 'L2 same-file const',
      code: `const p = { id: "menu" }\nexport const a = <Icon {...p} />`,
      expected: [['menu', 'outlined']],
    },
    {
      name: 'L2 attr then spread overrides',
      code: `const p = { id: "settings" }\nexport const a = <Icon id="home" {...p} />`,
      expected: [['settings', 'outlined']],
    },
    {
      name: 'L2 nested spread',
      code: `const b = { id: "delete" }\nconst p = { ...b, x: 1 }\nexport const a = <Icon {...p} />`,
      expected: [['delete', 'outlined']],
    },
    {
      name: 'L2 spread carries variant',
      code: `const p = { id: "home", variant: "sharp" }\nexport const a = <Icon {...p} />`,
      expected: [['home', 'sharp']],
    },
    {
      name: 'L4 ternary is unresolved',
      code: `export const a = <Icon {...(cond ? { id: "home" } : { id: "search" })} />`,
      expected: [],
    },
    {
      name: 'L5 call is unresolved',
      code: `export const a = <Icon {...getProps()} />`,
      expected: [],
    },
    {
      name: 'L5 unresolved spread after attr makes it non-static',
      code: `export const a = <Icon id="home" {...getProps()} />`,
      expected: [[null, 'outlined']],
    },
    {
      name: 'L5 attr after unresolved spread overrides',
      code: `export const a = <Icon {...getProps()} id="search" />`,
      expected: [['search', 'outlined']],
    },
  ]
  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const ast = parseModule(testCase.code, 'a.jsx')
      const hits = await matchJsxRules(ast, rules, 'outlined', {
        file: 'a.jsx',
        info: analyzeModule(ast),
      })
      assert.deepEqual(
        hits.map((hit) => [hit.value, hit.variant]),
        testCase.expected,
        testCase.name,
      )
    })
  }

  await t.test('imported const resolves through module resolver', async () => {
    const files = {
      '/w/props.js': `export const p = { id: "search" }`,
      '/w/main.jsx': `import { p } from './props.js'\nexport const a = <Icon {...p} />`,
    }
    const resolver = async (specifier) => (specifier === './props.js' ? '/w/props.js' : null)
    const loadModuleInfo = async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null)
    const ast = parseModule(files['/w/main.jsx'], '/w/main.jsx')
    const hits = await matchJsxRules(ast, rules, 'outlined', {
      file: '/w/main.jsx',
      info: analyzeModule(ast),
      resolver,
      loadModuleInfo,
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

test('JSX spreads unwrap TypeScript assertions in inline and const objects', async (t) => {
  const { s } = createScanBuilder()
  const rules = [s.jsx('Icon').attr('id')]
  const cases = [
    {
      name: 'const object as const',
      code: `const p = { id: 'home' } as const\nexport const a = <Icon {...p} />`,
      expected: 'home',
    },
    {
      name: 'const object satisfies',
      code: `const p = ({ id: 'search' } satisfies Record<string, string>)\nexport const a = <Icon {...p} />`,
      expected: 'search',
    },
    {
      name: 'const object non-null',
      code: `const p = { id: 'menu' }!\nexport const a = <Icon {...p} />`,
      expected: 'menu',
    },
    {
      name: 'inline object satisfies',
      code: `export const a = <Icon {...({ id: 'settings' } satisfies object)} />`,
      expected: 'settings',
    },
    {
      name: 'spread argument as const',
      code: `const p = { id: 'delete' } as const\nexport const a = <Icon {...(p as const)} />`,
      expected: 'delete',
    },
  ]
  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const ast = parseModule(testCase.code, 'a.tsx')
      const hits = await matchJsxRules(ast, rules, 'outlined', {
        file: 'a.tsx',
        info: analyzeModule(ast),
      })
      assert.deepEqual(hits.map((hit) => hit.value), [testCase.expected], testCase.name)
    })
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
  const hits = await matchJsxRules(ast, rules, 'outlined', {
    file: '/w/main.jsx',
    info: analyzeModule(ast),
    resolver,
    loadModuleInfo,
  })
  assert.deepEqual(hits.map((hit) => hit.value), ['menu', 'menu', 'settings', 'outer', 'shadow'])
})

test('JSX spreads handle diamond references without false cycles', async (t) => {
  const { s } = createScanBuilder()
  const rules = [s.jsx('Icon').attr('id').variantFrom('variant')]

  await t.test('same-file diamond references preserve spread order', async () => {
    const l2 = `
      const base = { id: 'home', variant: 'sharp' }
      const left = { ...base }
      const right = { ...base, id: 'menu' }
      const merged = { ...left, ...right }
      const reversed = { ...right, ...left }
      export const a = <Icon {...merged} />
      export const b = <Icon {...reversed} />
    `
    const ast = parseModule(l2, 'a.jsx')
    const hits = await matchJsxRules(ast, rules, 'outlined', {
      file: 'a.jsx',
      info: analyzeModule(ast),
    })
    assert.deepEqual(
      hits.map((hit) => [hit.value, hit.variant]),
      [
        ['menu', 'sharp'],
        ['home', 'sharp'],
      ],
    )
  })

  await t.test('cross-module diamond references resolve through imported spreads', async () => {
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
    const ast = parseModule(files['/w/main.jsx'], '/w/main.jsx')
    const hits = await matchJsxRules(ast, rules, 'outlined', {
      file: '/w/main.jsx',
      info: analyzeModule(ast),
      resolver,
      loadModuleInfo,
    })
    assert.deepEqual(hits.map((hit) => [hit.value, hit.variant]), [['menu', 'sharp']])
  })

  await t.test('cyclic spreads resolve to no hits', async () => {
    const cyclic = `
      const a = { ...b }
      const b = { ...a }
      const self = { ...self }
      export const c = <Icon {...a} />
      export const d = <Icon {...self} />
    `
    const ast = parseModule(cyclic, 'c.jsx')
    const hits = await matchJsxRules(ast, rules, 'outlined', {
      file: 'c.jsx',
      info: analyzeModule(ast),
    })
    assert.deepEqual(hits, [])
  })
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
