import test from 'node:test'
import assert from 'node:assert/strict'
import { createScanBuilder, normalizeScanResult, variantOfRule } from '../../src/scanner/builder.js'
import { normalizeOptions } from '../../src/options.js'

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

test('options: required root and defaults', () => {
  assert.throws(() => normalizeOptions({}), /root/)
  const normalized = normalizeOptions({ root: '.' })
  assert.equal(normalized.logLevel, 'warn')
  assert.equal(normalized.warnings, true)
  assert.equal(normalized.defaultVariant, 'outlined')
  assert.deepEqual(normalized.variants, [])
})

test('builder rejects an invalid CSS anchor selector at configuration time', () => {
  const { s } = createScanBuilder()
  assert.throws(
    () => normalizeScanResult(s.files('**/*.css', s.css('.foo[').property('content')), { entries: [] }),
    /invalid css selector/,
  )
})
