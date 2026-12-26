import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder, normalizeScanResult, variantOfRule } from '../src/scanner/builder.js'
import { parseModule, staticString, walk } from '../src/scanner/ast.js'
import { matchJsxRules } from '../src/scanner/jsx.js'
import { parseCss, matchCssRules } from '../src/scanner/css.js'
import { analyzeModule } from '../src/scanner/module-info.js'
import { matchCallRules } from '../src/scanner/call.js'
import { setModuleInfoResolver } from '../src/scanner/resolution.js'
import { compileMatchers, resolveGlobFiles, scanFile } from '../src/scanner/index.js'
import { parseRequestId, probeKeyFor, stripQuery } from '../src/scanner/request-id.js'
import { createDiagnostics } from '../src/diagnostics.js'
import { isWithinDir, relativePath, sameFile, toPosixPath } from '../src/paths.js'
import { normalizeOptions } from '../src/options.js'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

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

test('call matching follows namespace bindings through local and star re-exports', async () => {
  const files = {
    '/w/wrap.js': `export * as msb from 'material-symbols-baseline'`,
    '/w/local.js': `import * as icons from 'material-symbols-baseline'; export { icons }`,
    '/w/barrel.js': `export * from './wrap.js'`,
  }
  setModuleInfoResolver(async (file) => {
    if (files[file]) return analyzeModule(parseModule(files[file], file))
    return null
  })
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
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']), [
    ['home', 'hit'],
    ['search', 'hit'],
    ['menu', 'hit'],
    ['info', 'hit'],
  ])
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
    const relative = all.map((file) => relativePath(dir, file)).sort()
    assert.deepEqual(relative, ['dist/c.tsx', 'src/a.tsx'])
    const explicit = await resolveGlobFiles(
      [{ glob: 'node_modules/pkg/*.tsx' }, { glob: 'custom/out/*.tsx' }],
      dir,
      { outDir: 'custom/out' },
    )
    assert.deepEqual(
      explicit.map((file) => relativePath(dir, file)).sort(),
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

test('request ids keep SFC script language suffixes and strip queries', () => {
  assert.deepEqual(parseRequestId('/p/App.vue?vue&type=script&lang.ts'), { file: '/p/App.vue', ext: '.ts' })
  assert.deepEqual(parseRequestId('/p/App.vue?vue&type=script&lang.tsx'), { file: '/p/App.vue', ext: '.tsx' })
  assert.deepEqual(parseRequestId('/p/App.vue?vue&type=script&lang.js'), { file: '/p/App.vue', ext: '.js' })
  assert.deepEqual(parseRequestId('/p/a.ts?commonjs-proxy'), { file: '/p/a.ts', ext: '.ts' })
  assert.deepEqual(parseRequestId('/p/a.mjs?import&v=abc'), { file: '/p/a.mjs', ext: '.mjs' })
  assert.equal(stripQuery('/p/a.ts?v=1&lang.ts'), '/p/a.ts')
  assert.equal(stripQuery('/p/a.ts'), '/p/a.ts')
})

test('probe keys strip cache busting queries and keep SFC sub-request markers', () => {
  const mainFile = toPosixPath(path.resolve('/p/src/main.jsx'))
  const vueFile = toPosixPath(path.resolve('/p/App.vue'))
  const htmlFile = toPosixPath(path.resolve('/p/index.html'))
  assert.equal(probeKeyFor('/p/src/main.jsx'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?v=abc123'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?t=1700000000000'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?import&v=abc'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?direct&t=123'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?v=1&v=2'), mainFile)
  assert.equal(probeKeyFor('/p//src/./main.jsx?v=1'), mainFile)
  assert.equal(
    probeKeyFor('/p/App.vue?vue&type=script&lang.ts&t=123'),
    `${vueFile}?lang.ts&type=script&vue`,
  )
  assert.equal(
    probeKeyFor('/p/App.vue?vue&type=style&index=0&lang.css'),
    `${vueFile}?index=0&lang.css&type=style&vue`,
  )
  assert.equal(
    probeKeyFor('/p/index.html?html-proxy&index=0.js'),
    `${htmlFile}?html-proxy&index=0.js`,
  )
  assert.notEqual(
    probeKeyFor('/p/App.vue?vue&type=script&lang.ts'),
    probeKeyFor('/p/App.vue?vue&type=script&setup=true&lang.ts'),
  )
})

test('diagnostics dedupe by error identity and reset per build session', () => {
  const warnings = []
  const logger = { warn: (message) => warnings.push(String(message)), info: () => {} }
  const diagnostics = createDiagnostics({ logger, logLevel: 'warn', warnings: true })
  const loc = { file: '/p/a.jsx', line: 3, column: 5 }
  const unknown = (name, variant) => `"${name}" is not a known icon name for variant "${variant}"; not counted.`
  diagnostics.warn('unknown-literal', unknown('bad_one', 'outlined'), loc)
  diagnostics.warn('unknown-literal', unknown('bad_one', 'outlined'), loc)
  assert.equal(warnings.length, 1)
  diagnostics.warn('unknown-literal', unknown('bad_two', 'outlined'), loc)
  assert.equal(warnings.length, 2)
  diagnostics.warn('unknown-literal', unknown('bad_one', 'sharp'), loc)
  assert.equal(warnings.length, 3)
  diagnostics.warn('unknown-literal', unknown('bad_two', 'outlined'), { file: '/p/a.jsx', line: 9, column: 1 })
  assert.equal(warnings.length, 4)
  diagnostics.reset()
  diagnostics.warn('unknown-literal', unknown('bad_two', 'outlined'), loc)
  assert.equal(warnings.length, 5)
})

test('path identity follows symlinks and POSIX separators', async () => {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'msb-paths-'))
  try {
    const real = path.join(dir, 'real')
    await mkdir(path.join(real, 'src'), { recursive: true })
    await writeFile(path.join(real, 'src', 'a.js'), 'export const a = 1\n')
    const link = path.join(dir, 'link')
    await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(toPosixPath('a\\b\\c.js'), 'a/b/c.js')
    assert.equal(sameFile(path.join(link, 'src', 'a.js'), path.join(real, 'src', 'a.js')), true)
    assert.equal(isWithinDir(path.join(link, 'src', 'a.js'), real), true)
    assert.equal(isWithinDir(path.join(real, 'src', 'a.js'), real), true)
    assert.equal(isWithinDir(real, real), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('relativePath computes platform-native relative paths in POSIX form', () => {
  const base = path.join(process.cwd(), 'base')
  assert.equal(relativePath(base, base), '')
  assert.equal(relativePath(base, path.join(base, 'child', 'file.js')), 'child/file.js')
  assert.equal(relativePath(path.join(base, 'child'), base), '..')
  assert.equal(relativePath(path.join(base, 'child', 'file.js'), base), '../..')
  assert.equal(relativePath(base, path.join(process.cwd(), 'other', 'x.js')), '../other/x.js')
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
  setModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null))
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
  setModuleInfoResolver(null)
})

test('loop bindings shadow imported calls and JSX props only inside the loop', async () => {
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
  const jsx = await matchJsxRules(ast, [s.jsx('Icon').attr('id')], 'outlined', context)
  assert.deepEqual(jsx.map((hit) => hit.value), ['menu'])
})

test('CJS target modules resolve as a hit without ESM export syntax', async () => {
  const files = {
    '/pkg/index.js': `exports.icon = function (name) { return name }`,
    '/w/main.js': `import { icon } from 'material-symbols-baseline'\nexport const a = icon('home')`,
  }
  setModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null))
  const resolver = async (specifier) => (specifier === 'material-symbols-baseline' ? '/pkg/index.js' : null)
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const ast = parseModule(files['/w/main.js'], '/w/main.js')
  const info = analyzeModule(ast)
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => [hit.value, hit.resolution?.state ?? 'hit']), [['home', 'hit']])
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
  setModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null))
  const resolver = async (specifier) => (specifier === 'material-symbols-baseline' ? '/pkg/index.js' : null)
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const ast = parseModule(files['/w/dec.ts'], '/w/dec.ts')
  const info = analyzeModule(ast)
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/dec.ts', info, resolver })
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => hit.value), ['home'])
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

test('CJS target inside a nested namespace call resolves as a hit', async () => {
  const files = {
    '/pkg/index.cjs': `exports.icon = function (name) { return name }`,
    '/w/main.js': `import * as ns from 'material-symbols-baseline'\nexport const a = ns.icon('home')`,
  }
  setModuleInfoResolver(async (file) => (files[file] ? analyzeModule(parseModule(files[file], file)) : null))
  const resolver = async (specifier) => (specifier === 'material-symbols-baseline' ? '/pkg/index.cjs' : null)
  const { s } = createScanBuilder()
  const rule = s.call('material-symbols-baseline', 'icon').arg(0)
  const ast = parseModule(files['/w/main.js'], '/w/main.js')
  const info = analyzeModule(ast)
  const hits = await matchCallRules(ast, [rule], 'outlined', { file: '/w/main.js', info, resolver })
  setModuleInfoResolver(null)
  assert.deepEqual(hits.map((hit) => hit.value), ['home'])
})

test('aliases and spread objects evaluate in their defining lexical scope', async () => {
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
  const jsxRules = [s.jsx('Icon').attr('id')]
  const spreadAst = parseModule(files['/w/spread.tsx'], '/w/spread.tsx')
  const spreadHits = await matchJsxRules(spreadAst, jsxRules, 'outlined', {
    file: '/w/spread.tsx',
    info: analyzeModule(spreadAst),
  })
  assert.deepEqual(spreadHits.map((hit) => hit.value), ['home', 'home'])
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
    setModuleInfoResolver(async (file) => {
      loaded.push(toPosixPath(file))
      return files[file] ? analyzeModule(parseModule(files[file], file)) : null
    })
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
  } finally {
    setModuleInfoResolver(null)
    await rm(dir, { recursive: true, force: true })
  }
})
