import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder } from '../../src/scanner/builder.js'
import { parseCss, matchCssRules } from '../../src/scanner/css.js'
import { scanFile } from '../../src/scanner/index.js'

const matchCases = [
  ['CSS matching: selector semantics, content parsing, dynamic values', `
    .btn::before { content: "delete"; }
    .x, .material-symbols-sharp { color: red; }
    .y>.z { content: "home" / 1; }
    .var { content: var(--x); }
  `, [
    [[['.btn::before', 'sharp'], '.material-symbols-sharp', '.y > .z', '.var'], [['delete', false, 'sharp'], ['home', false, 'outlined'], ['', true, 'outlined']]],
  ]],
  ['CSS matching follows CSS semantics for lists, case, nesting and keywords', `
    .a { content: "home"; }
    .b { CONTENT: "search"; }
    .wrap { .a { content: "menu"; } }
    .n { content: none; }
    .multi { content: "delete"; }
  `, [
    [[['.a, .b', 'outlined'], ['.wrap .a', 'sharp'], '.n', ['.multi', 'outlined'], ['.multi', 'sharp']], [['home', false, 'outlined'], ['search', false, 'outlined'], ['menu', false, 'sharp'], ['', false, 'outlined'], ['delete', false, 'outlined'], ['delete', false, 'sharp']]],
  ]],
  ['nested CSS selectors preserve escaped class names across grouping rules', String.raw`.w-1\/2 { @media print { &::before { content: "home"; } } }`, [
    [[String.raw`.w-1\/2::before`], [['home', false, 'outlined']]],
  ]],
  ['CSS @scope resolves & and :scope to the scope root', `
    @scope (.card) {
      &::before { content: "home"; }
      :scope::after { content: "search"; }
    }
  `, [
    [['.card::before, .card::after'], [['home', false, 'outlined'], ['search', false, 'outlined']]],
  ]],
  ['CSS nested @scope resolves scope-start against the ancestor style rule', `
    .card {
      @scope (&) { &::before { content: "home"; } }
      @scope (.inner) { &::before { content: "search"; } }
    }
  `, [
    [['.card::before, .card .inner::before'], [['home', false, 'outlined'], ['search', false, 'outlined']]],
  ]],
  ['CSS @scope expands selector-list scope roots', `
    @scope (.a, .b) { &::before { content: "home"; } }
    .card { @scope (& .x, & .y) { &::before { content: "search"; } } }
  `, [
    [['.a::before', '.b::before'], [['home', false, 'outlined'], ['home', false, 'outlined']]],
    [['.card .x::before', '.card .y::before'], [['search', false, 'outlined'], ['search', false, 'outlined']]],
  ]],
  ['CSS @scope parses to () scope limits without losing the scope root', `
    @scope ( .card ) to ( .limit ) { &::before { content: "home"; } }
    @scope (.card) to (:scope > .limit) { :scope::after { content: "search"; } }
  `, [
    [['.card::before, .card::after'], [['home', false, 'outlined'], ['search', false, 'outlined']]],
  ]],
  ['CSS @scope without prelude uses literal :scope root for scoped selectors', `
    @scope {
      .title::before { content: "home"; }
      &::before { content: "search"; }
    }
    .card { @scope { &::before { content: "menu"; } } }
  `, [
    [[':scope .title::before'], [['home', false, 'outlined']]],
    [['.title::before'], []],
    [[':scope::before'], [['search', false, 'outlined'], ['menu', false, 'outlined']]],
    [['.card::before'], []],
  ]],
  ['CSS @scope direct declarations match the scope root', `
    @scope (.card) { content: "home"; }
    .card { @scope (&) { content: "search"; } }
    @scope (.a, .b) { content: "menu"; }
    @scope (.panel) { @media (min-width: 1px) { content: "settings"; } }
  `, [
    [['.card', '.a', '.b', '.panel'], [['home', false, 'outlined'], ['search', false, 'outlined'], ['menu', false, 'outlined'], ['menu', false, 'outlined'], ['settings', false, 'outlined']]],
  ]],
  ['CSS @scope resolves through grouping at-rules inside and outside', `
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
  `, [
    [['.card::before, .card::after, .card'], [['home', false, 'outlined'], ['search', false, 'outlined'], ['menu', false, 'outlined']]],
  ]],
  ['CSS @scope prefixes plain scoped selectors with the scope root', '@scope (.card) { .title::before { content: "home"; } }', [
    [['.card .title::before'], [['home', false, 'outlined']]],
    [['.title::before'], []],
    [['.other .title::before'], []],
  ]],
  ['CSS nested @scope scopes inner scope-start by the outer scope root', `
    @scope (.parent) {
      @scope (:scope > .child) to (:scope .limit) {
        :scope .content { content: "home"; }
      }
    }
    @scope (.outer) {
      @scope (.child) { &::before { content: "search"; } }
    }
  `, [
    [['.parent > .child .content, .outer .child::before'], [['home', false, 'outlined'], ['search', false, 'outlined']]],
  ]],
  ['CSS @scope resolves leading-combinator selectors against the scope root', '@scope (.card) { > .title::before { content: "home"; } }', [
    [['.card > .title::before'], [['home', false, 'outlined']]],
  ]],
  ['CSS @scope resolves :scope and nesting selectors together in nested rules', `
    @scope (.card) {
      main :scope p { content: "home"; }
      .item { :scope > & { content: "search"; } }
    }
  `, [
    [['main .card p, .card > .card .item'], [['home', false, 'outlined'], ['search', false, 'outlined']]],
    [['.card > .item'], []],
  ]],
  ['CSS @scope keeps nesting parent for nested :scope selectors', `
    @scope (.card) {
      .item {
        :scope > .child { content: "home"; }
        > :scope .leaf { content: "search"; }
      }
    }
  `, [
    [['.card .item .card > .child, .card .item > .card .leaf'], [['home', false, 'outlined'], ['search', false, 'outlined']]],
    [['.card > .child'], []],
    [['.item .card > .child'], []],
  ]],
  ['CSS @scope prefixes plain scoped selectors through grouping at-rules', `
    @scope (.card) {
      @media (min-width: 1px) {
        .title::before { content: "home"; }
      }
    }
  `, [
    [['.card .title::before'], [['home', false, 'outlined']]],
  ]],
  ['CSS @scope resolves :scope in scope-start to the document root without an outer scope', `
    .p { @scope (:scope > .a) { &::before { content: "home"; } } }
    @scope (:scope > .b) { &::before { content: "search"; } }
  `, [
    [[':root > .a::before'], [['home', false, 'outlined']]],
    [[':root > .b::before'], [['search', false, 'outlined']]],
    [['.p :root > .a::before'], []],
    [['.p :scope > .a::before'], []],
  ]],
  ['CSS @scope resolves :scope in scope-start to the outer scope root through a style rule', `
    @scope (.o) {
      .p { @scope (:scope > .a) { &::before { content: "home"; } } }
    }
  `, [
    [['.o > .a::before'], [['home', false, 'outlined']]],
    [['.p .o > .a::before'], []],
    [['.o .p > .a::before'], []],
  ]],
  ['CSS @scope resolves :scope in scope-start through selector-list outer roots', `
    @scope (.a, .b) {
      .p { @scope (:scope > .inner) { &::before { content: "home"; } } }
    }
  `, [
    [['.a > .inner::before', '.b > .inner::before'], [['home', false, 'outlined'], ['home', false, 'outlined']]],
    [['.p .a > .inner::before'], []],
  ]],
  ['CSS @scope resolves & in scope-start through the full ancestor chain', `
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
  `, [
    [['.wrap .card > .x::before'], [['home', false, 'outlined']]],
    [['.o .wrap .card > .y::before'], [['search', false, 'outlined']]],
    [['.card > .x::before', '.card > .y::before'], []],
  ]],
  ['CSS @scope resolves relative scope-start selectors through the nesting context', `
    .wrap {
      .card {
        @scope (.inner, > .lead) { &::before { content: "home"; } }
      }
    }
    @scope (.outer) {
      @scope (> .child) { &::before { content: "search"; } }
    }
  `, [
    [['.wrap .card .inner::before', '.wrap .card > .lead::before'], [['home', false, 'outlined'], ['home', false, 'outlined']]],
    [['.outer > .child::before'], [['search', false, 'outlined']]],
    [['.card .inner::before', '.card > .lead::before', '.outer .child::before'], []],
  ]],
  ['CSS @scope resolves :scope and nesting in scope-start together', `
    .p { @scope (& :scope > .a) { &::before { content: "home"; } } }
    @scope (.o) {
      .p { @scope (& :scope > .b) { &::before { content: "search"; } } }
    }
  `, [
    [['.p :root > .a::before'], [['home', false, 'outlined']]],
    [['.o .p .o > .b::before'], [['search', false, 'outlined']]],
    [['.p > .a::before', '.o .p > .b::before'], []],
  ]],
  ['CSS @scope resolves :scope in scope-start through grouping at-rules', `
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
  `, [
    [[':root > .a::before'], [['home', false, 'outlined']]],
    [['.o > .b::before'], [['search', false, 'outlined']]],
  ]],
  ['CSS @scope resolves function pseudo-classes in scope-start', '@scope (:is(.a, .b) > .item) { &::before { content: "home"; } }', [
    [[':is(.a, .b) > .item::before'], [['home', false, 'outlined']]],
    [['.other > .item::before'], []],
  ]],
  ['CSS @scope resolves leading-combinator scoped selectors containing :scope', '@scope (.card) { > :scope .item { content: "home"; } }', [
    [['.card > .card .item'], [['home', false, 'outlined']]],
    [['.card > .item'], []],
  ]],
  ['CSS @scope expands scoped selector-list relative selectors', '@scope (.card) { .a::before, > .b::after { content: "home"; } }', [
    [['.card .a::before', '.card > .b::after'], [['home', false, 'outlined'], ['home', false, 'outlined']]],
    [['.a::before, .b::after'], []],
  ]],
  ['CSS @scope replaces nesting selectors in scoped rule compounds', '@scope (.card) { .item & { content: "home"; } }', [
    [['.item .card'], [['home', false, 'outlined']]],
    [['.card .item'], []],
  ]],
  ['CSS @scope does not match anchors outside its scope root', `
    @scope (.other) { &::before { content: "home"; } }
    @scope (.card) { &::after { content: "search"; } }
    .card { @scope (.inner) { &::before { content: "menu"; } } }
  `, [
    [['.card::before', '.other::after'], []],
  ]],
]

const scanCases = [
  ['CSS scan keeps parent selectors through grouping rules and skips empty content', '.btn::before', 'content', `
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
    `, [['home', false, 'outlined'], ['search', false, 'outlined'], ['', true, 'outlined'], ['bad_icon', false, 'outlined']]],
  ['CSS scan skips empty string content values', '.card::before', 'content', '.card::before { content: ""; }', []],
  ['CSS scan keeps non-static content values', '.card::before', 'content', '.card::before { content: var(--icon); }', [['', true, 'outlined']]],
  ['CSS scan keeps empty string values for non-content properties', '.card', 'background-image', '.card { background-image: ""; }', [['', false, 'outlined']]],
]

function summarizeHits(hits) {
  return hits.map((hit) => [hit.value, hit.nonStatic, hit.variant])
}

function buildRule(s, rule) {
  const [selector, variant] = Array.isArray(rule) ? rule : [rule, undefined]
  const builder = s.css(selector).property('content')
  return variant ? builder.variant(variant) : builder
}

test('CSS matching and @scope resolution', async (t) => {
  for (const [name, code, checks] of matchCases) {
    await t.test(name, () => {
      const root = parseCss(code)
      const { s } = createScanBuilder()
      for (const [ruleSpecs, expected] of checks) {
        const rules = ruleSpecs.map((rule) => buildRule(s, rule))
        assert.deepEqual(summarizeHits(matchCssRules(root, rules, 'outlined')), expected, name)
      }
    })
  }
})

test('CSS scan content filtering and nested selectors', async (t) => {
  for (const [name, selector, property, code, expected] of scanCases) {
    await t.test(name, async () => {
      const { s } = createScanBuilder()
      const rule = s.css(selector).property(property)
      const hits = await scanFile({
        file: '/w/style.css',
        root: '/w',
        code,
        entries: [{ glob: '**/*.css', matcher: () => true, rule }],
        defaultVariant: 'outlined',
      })
      assert.deepEqual(summarizeHits(hits), expected, name)
    })
  }
})
