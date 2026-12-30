import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder } from '../../src/scanner/builder.js'
import { parseCss, matchCssRules } from '../../src/scanner/css.js'
import { scanFile } from '../../src/scanner/index.js'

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

test('CSS scan keeps parent selectors through grouping rules and skips empty content', async () => {
  const { s } = createScanBuilder()
  const rule = s.css('.btn::before').property('content')
  const hits = await scanFile({
    file: '/w/style.css',
    root: '/w',
    code: `
      .btn, .link {
        @media (min-width: 40em) {
          @supports (display: grid) { &::before { content: "home"; } }
        }
      }
      .btn::before {
        content: none;
        content: n\\6f ne;
        @container (width > 20em) { content: "search"; }
        @layer overrides { content: normal; }
        content: "";
        content: var(--icon);
        content: "bad_icon";
      }
      .other { @media print { .btn::before { content: "delete"; } } }
    `,
    entries: [{ glob: '**/*.css', matcher: () => true, rule }],
    defaultVariant: 'outlined',
  })
  assert.deepEqual(hits.map((hit) => [hit.value, hit.nonStatic]), [
    ['home', false],
    ['search', false],
    ['', true],
    ['bad_icon', false],
  ])
})

test('CSS scan skips empty string content values', async () => {
  const { s } = createScanBuilder()
  const rule = s.css('.card::before').property('content')
  const hits = await scanFile({
    file: '/w/style.css',
    root: '/w',
    code: '.card::before { content: ""; }',
    entries: [{ glob: '**/*.css', matcher: () => true, rule }],
    defaultVariant: 'outlined',
  })
  assert.deepEqual(hits, [])
})

test('CSS scan keeps non-static content values', async () => {
  const { s } = createScanBuilder()
  const rule = s.css('.card::before').property('content')
  const hits = await scanFile({
    file: '/w/style.css',
    root: '/w',
    code: '.card::before { content: var(--icon); }',
    entries: [{ glob: '**/*.css', matcher: () => true, rule }],
    defaultVariant: 'outlined',
  })
  assert.deepEqual(hits.map((hit) => [hit.value, hit.nonStatic]), [['', true]])
})

test('CSS scan keeps empty string values for non-content properties', async () => {
  const { s } = createScanBuilder()
  const rule = s.css('.card').property('background-image')
  const hits = await scanFile({
    file: '/w/style.css',
    root: '/w',
    code: '.card { background-image: ""; }',
    entries: [{ glob: '**/*.css', matcher: () => true, rule }],
    defaultVariant: 'outlined',
  })
  assert.deepEqual(hits.map((hit) => [hit.value, hit.nonStatic]), [['', false]])
})

test('nested CSS selectors preserve escaped class names across grouping rules', () => {
  const { s } = createScanBuilder()
  const root = parseCss(String.raw`.w-1\/2 { @media print { &::before { content: "home"; } } }`)
  const rule = s.css(String.raw`.w-1\/2::before`).property('content')
  const hits = matchCssRules(root, [rule], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home'])
})

test('CSS @scope resolves & and :scope to the scope root', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.card) {
      &::before { content: "home"; }
      :scope::after { content: "search"; }
    }
  `)
  const rule = s.css('.card::before, .card::after').property('content')
  const hits = matchCssRules(root, [rule], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home', 'search'])
})

test('CSS nested @scope resolves scope-start against the ancestor style rule', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    .card {
      @scope (&) { &::before { content: "home"; } }
      @scope (.inner) { &::before { content: "search"; } }
    }
  `)
  const rule = s.css('.card::before, .card .inner::before').property('content')
  const hits = matchCssRules(root, [rule], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home', 'search'])
})

test('CSS @scope expands selector-list scope roots', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.a, .b) { &::before { content: "home"; } }
    .card { @scope (& .x, & .y) { &::before { content: "search"; } } }
  `)
  const topRules = [
    s.css('.a::before').property('content'),
    s.css('.b::before').property('content'),
  ]
  const nestedRules = [
    s.css('.card .x::before').property('content'),
    s.css('.card .y::before').property('content'),
  ]
  assert.deepEqual(matchCssRules(root, topRules, 'outlined').map((hit) => hit.value), ['home', 'home'])
  assert.deepEqual(matchCssRules(root, nestedRules, 'outlined').map((hit) => hit.value), ['search', 'search'])
})

test('CSS @scope parses to () scope limits without losing the scope root', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope ( .card ) to ( .limit ) { &::before { content: "home"; } }
    @scope (.card) to (:scope > .limit) { :scope::after { content: "search"; } }
  `)
  const rule = s.css('.card::before, .card::after').property('content')
  const hits = matchCssRules(root, [rule], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home', 'search'])
})

test('CSS @scope without prelude uses literal :scope root for scoped selectors', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope {
      .title::before { content: "home"; }
      &::before { content: "search"; }
    }
    .card { @scope { &::before { content: "menu"; } } }
  `)
  const explicitRule = s.css(':scope .title::before').property('content')
  const bareRule = s.css('.title::before').property('content')
  const scopeRule = s.css(':scope::before').property('content')
  const cardRule = s.css('.card::before').property('content')
  assert.deepEqual(matchCssRules(root, [explicitRule], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [bareRule], 'outlined'), [])
  assert.deepEqual(matchCssRules(root, [scopeRule], 'outlined').map((hit) => hit.value), ['search', 'menu'])
  assert.deepEqual(matchCssRules(root, [cardRule], 'outlined'), [])
})

test('CSS @scope direct declarations match the scope root', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.card) { content: "home"; }
    .card { @scope (&) { content: "search"; } }
    @scope (.a, .b) { content: "menu"; }
    @scope (.panel) { @media (min-width: 1px) { content: "settings"; } }
  `)
  const rules = [
    s.css('.card').property('content'),
    s.css('.a').property('content'),
    s.css('.b').property('content'),
    s.css('.panel').property('content'),
  ]
  const hits = matchCssRules(root, rules, 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home', 'search', 'menu', 'menu', 'settings'])
})

test('CSS @scope resolves through grouping at-rules inside and outside', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.card) {
      @media (min-width: 1px) {
        @supports (display: grid) {
          @container (width > 1px) { &::before { content: "home"; } }
        }
      }
      @layer overrides { content: "search"; }
    }
    @media print {
      .card {
        @layer base { @scope (&) { &::after { content: "menu"; } } }
      }
    }
  `)
  const rule = s.css('.card::before, .card::after, .card').property('content')
  const hits = matchCssRules(root, [rule], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home', 'search', 'menu'])
})

test('CSS @scope prefixes plain scoped selectors with the scope root', () => {
  const { s } = createScanBuilder()
  const root = parseCss('@scope (.card) { .title::before { content: "home"; } }')
  const scopedRule = s.css('.card .title::before').property('content')
  const bareRule = s.css('.title::before').property('content')
  const otherRule = s.css('.other .title::before').property('content')
  assert.deepEqual(matchCssRules(root, [scopedRule], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [bareRule], 'outlined'), [])
  assert.deepEqual(matchCssRules(root, [otherRule], 'outlined'), [])
})

test('CSS nested @scope scopes inner scope-start by the outer scope root', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.parent) {
      @scope (:scope > .child) to (:scope .limit) {
        :scope .content { content: "home"; }
      }
    }
    @scope (.outer) {
      @scope (.child) { &::before { content: "search"; } }
    }
  `)
  const rule = s.css('.parent > .child .content, .outer .child::before').property('content')
  const hits = matchCssRules(root, [rule], 'outlined')
  assert.deepEqual(hits.map((hit) => hit.value), ['home', 'search'])
})

test('CSS @scope resolves leading-combinator selectors against the scope root', () => {
  const { s } = createScanBuilder()
  const root = parseCss('@scope (.card) { > .title::before { content: "home"; } }')
  const rule = s.css('.card > .title::before').property('content')
  assert.deepEqual(matchCssRules(root, [rule], 'outlined').map((hit) => hit.value), ['home'])
})

test('CSS @scope resolves :scope and nesting selectors together in nested rules', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.card) {
      main :scope p { content: "home"; }
      .item { :scope > & { content: "search"; } }
    }
  `)
  const rule = s.css('main .card p, .card > .card .item').property('content')
  const oldRule = s.css('.card > .item').property('content')
  assert.deepEqual(matchCssRules(root, [rule], 'outlined').map((hit) => hit.value), ['home', 'search'])
  assert.deepEqual(matchCssRules(root, [oldRule], 'outlined'), [])
})

test('CSS @scope keeps nesting parent for nested :scope selectors', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.card) {
      .item {
        :scope > .child { content: "home"; }
        > :scope .leaf { content: "search"; }
      }
    }
  `)
  const nestedRule = s.css('.card .item .card > .child, .card .item > .card .leaf').property('content')
  const unscopedRule = s.css('.card > .child').property('content')
  const bareItemRule = s.css('.item .card > .child').property('content')
  assert.deepEqual(matchCssRules(root, [nestedRule], 'outlined').map((hit) => hit.value), ['home', 'search'])
  assert.deepEqual(matchCssRules(root, [unscopedRule], 'outlined'), [])
  assert.deepEqual(matchCssRules(root, [bareItemRule], 'outlined'), [])
})

test('CSS @scope prefixes plain scoped selectors through grouping at-rules', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.card) {
      @media (min-width: 1px) {
        .title::before { content: "home"; }
      }
    }
  `)
  const rule = s.css('.card .title::before').property('content')
  assert.deepEqual(matchCssRules(root, [rule], 'outlined').map((hit) => hit.value), ['home'])
})

test('CSS @scope resolves :scope in scope-start to the document root without an outer scope', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    .p { @scope (:scope > .a) { &::before { content: "home"; } } }
    @scope (:scope > .b) { &::before { content: "search"; } }
  `)
  const ruleA = s.css(':root > .a::before').property('content')
  const ruleB = s.css(':root > .b::before').property('content')
  const wrongParent = s.css('.p :root > .a::before').property('content')
  const unresolved = s.css('.p :scope > .a::before').property('content')
  assert.deepEqual(matchCssRules(root, [ruleA], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [ruleB], 'outlined').map((hit) => hit.value), ['search'])
  assert.deepEqual(matchCssRules(root, [wrongParent], 'outlined'), [])
  assert.deepEqual(matchCssRules(root, [unresolved], 'outlined'), [])
})

test('CSS @scope resolves :scope in scope-start to the outer scope root through a style rule', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.o) {
      .p { @scope (:scope > .a) { &::before { content: "home"; } } }
    }
  `)
  const rule = s.css('.o > .a::before').property('content')
  const wrongOrder = s.css('.p .o > .a::before').property('content')
  const wrongParent = s.css('.o .p > .a::before').property('content')
  assert.deepEqual(matchCssRules(root, [rule], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [wrongOrder], 'outlined'), [])
  assert.deepEqual(matchCssRules(root, [wrongParent], 'outlined'), [])
})

test('CSS @scope resolves :scope in scope-start through selector-list outer roots', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.a, .b) {
      .p { @scope (:scope > .inner) { &::before { content: "home"; } } }
    }
  `)
  const ruleA = s.css('.a > .inner::before').property('content')
  const ruleB = s.css('.b > .inner::before').property('content')
  const wrongParent = s.css('.p .a > .inner::before').property('content')
  assert.deepEqual(matchCssRules(root, [ruleA, ruleB], 'outlined').map((hit) => hit.value), ['home', 'home'])
  assert.deepEqual(matchCssRules(root, [wrongParent], 'outlined'), [])
})

test('CSS @scope resolves & in scope-start through the full ancestor chain', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    .wrap {
      .card {
        @scope (& > .x) { &::before { content: "home"; } }
      }
    }
    @scope (.o) {
      .wrap {
        .card {
          @scope (& > .y) { &::before { content: "search"; } }
        }
      }
    }
  `)
  const ruleX = s.css('.wrap .card > .x::before').property('content')
  const ruleY = s.css('.o .wrap .card > .y::before').property('content')
  const bareX = s.css('.card > .x::before').property('content')
  const bareY = s.css('.card > .y::before').property('content')
  assert.deepEqual(matchCssRules(root, [ruleX], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [ruleY], 'outlined').map((hit) => hit.value), ['search'])
  assert.deepEqual(matchCssRules(root, [bareX, bareY], 'outlined'), [])
})

test('CSS @scope resolves relative scope-start selectors through the nesting context', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    .wrap {
      .card {
        @scope (.inner, > .lead) { &::before { content: "home"; } }
      }
    }
    @scope (.outer) {
      @scope (> .child) { &::before { content: "search"; } }
    }
  `)
  const innerRule = s.css('.wrap .card .inner::before').property('content')
  const leadRule = s.css('.wrap .card > .lead::before').property('content')
  const childRule = s.css('.outer > .child::before').property('content')
  const bareInner = s.css('.card .inner::before').property('content')
  const bareLead = s.css('.card > .lead::before').property('content')
  const bareChild = s.css('.outer .child::before').property('content')
  assert.deepEqual(matchCssRules(root, [innerRule, leadRule], 'outlined').map((hit) => hit.value), ['home', 'home'])
  assert.deepEqual(matchCssRules(root, [childRule], 'outlined').map((hit) => hit.value), ['search'])
  assert.deepEqual(matchCssRules(root, [bareInner, bareLead, bareChild], 'outlined'), [])
})

test('CSS @scope resolves :scope and nesting in scope-start together', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    .p { @scope (& :scope > .a) { &::before { content: "home"; } } }
    @scope (.o) {
      .p { @scope (& :scope > .b) { &::before { content: "search"; } } }
    }
  `)
  const ruleA = s.css('.p :root > .a::before').property('content')
  const ruleB = s.css('.o .p .o > .b::before').property('content')
  const wrongA = s.css('.p > .a::before').property('content')
  const wrongB = s.css('.o .p > .b::before').property('content')
  assert.deepEqual(matchCssRules(root, [ruleA], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [ruleB], 'outlined').map((hit) => hit.value), ['search'])
  assert.deepEqual(matchCssRules(root, [wrongA, wrongB], 'outlined'), [])
})

test('CSS @scope resolves :scope in scope-start through grouping at-rules', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    .p {
      @media print {
        @scope (:scope > .a) { &::before { content: "home"; } }
      }
    }
    @scope (.o) {
      .p {
        @supports (display: grid) {
          @scope (:scope > .b) { &::before { content: "search"; } }
        }
      }
    }
  `)
  const ruleA = s.css(':root > .a::before').property('content')
  const ruleB = s.css('.o > .b::before').property('content')
  assert.deepEqual(matchCssRules(root, [ruleA], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [ruleB], 'outlined').map((hit) => hit.value), ['search'])
})

test('CSS @scope resolves function pseudo-classes in scope-start', () => {
  const { s } = createScanBuilder()
  const root = parseCss('@scope (:is(.a, .b) > .item) { &::before { content: "home"; } }')
  const rule = s.css(':is(.a, .b) > .item::before').property('content')
  const otherRule = s.css('.other > .item::before').property('content')
  assert.deepEqual(matchCssRules(root, [rule], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [otherRule], 'outlined'), [])
})

test('CSS @scope resolves leading-combinator scoped selectors containing :scope', () => {
  const { s } = createScanBuilder()
  const root = parseCss('@scope (.card) { > :scope .item { content: "home"; } }')
  const rule = s.css('.card > .card .item').property('content')
  const shortRule = s.css('.card > .item').property('content')
  assert.deepEqual(matchCssRules(root, [rule], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [shortRule], 'outlined'), [])
})

test('CSS @scope expands scoped selector-list relative selectors', () => {
  const { s } = createScanBuilder()
  const root = parseCss('@scope (.card) { .a::before, > .b::after { content: "home"; } }')
  const firstRule = s.css('.card .a::before').property('content')
  const secondRule = s.css('.card > .b::after').property('content')
  const bare = s.css('.a::before, .b::after').property('content')
  assert.deepEqual(matchCssRules(root, [firstRule, secondRule], 'outlined').map((hit) => hit.value), ['home', 'home'])
  assert.deepEqual(matchCssRules(root, [bare], 'outlined'), [])
})

test('CSS @scope replaces nesting selectors in scoped rule compounds', () => {
  const { s } = createScanBuilder()
  const root = parseCss('@scope (.card) { .item & { content: "home"; } }')
  const rule = s.css('.item .card').property('content')
  const wrong = s.css('.card .item').property('content')
  assert.deepEqual(matchCssRules(root, [rule], 'outlined').map((hit) => hit.value), ['home'])
  assert.deepEqual(matchCssRules(root, [wrong], 'outlined'), [])
})

test('CSS @scope does not match anchors outside its scope root', () => {
  const { s } = createScanBuilder()
  const root = parseCss(`
    @scope (.other) { &::before { content: "home"; } }
    @scope (.card) { &::after { content: "search"; } }
    .card { @scope (.inner) { &::before { content: "menu"; } } }
  `)
  const rules = [
    s.css('.card::before').property('content'),
    s.css('.other::after').property('content'),
  ]
  assert.deepEqual(matchCssRules(root, rules, 'outlined'), [])
})
