import selectorParser from 'postcss-selector-parser'
import { VARIANTS } from '../constants.js'

function makeRule(anchor) {
  return {
    anchor,
    value: null,
    variantSource: null,
    attr(name) {
      return { ...this, value: { type: 'attr', name } }
    },
    text() {
      return { ...this, value: { type: 'text' } }
    },
    property(name) {
      return { ...this, value: { type: 'property', name } }
    },
    arg(index) {
      return { ...this, value: { type: 'arg', index } }
    },
    variant(value) {
      return { ...this, variantSource: { type: 'const', value } }
    },
    variantFrom(name) {
      return { ...this, variantSource: { type: 'from', name } }
    },
  }
}

export function createScanBuilder() {
  const entries = []
  const s = {
    jsx(tag) {
      return makeRule({ type: 'jsx', tag })
    },
    css(selector) {
      return makeRule({ type: 'css', selector })
    },
    call(module, exportName) {
      return makeRule({ type: 'call', module, exportName })
    },
    files(glob, ...rules) {
      const bound = rules.map((rule) => ({ glob, rule }))
      entries.push(...bound)
      return bound
    },
  }
  return { s, entries }
}

function fail(message) {
  throw new Error(`fontReducer: invalid scan rule: ${message}`)
}

function validateRule(rule, where) {
  if (!rule || typeof rule !== 'object') fail(`${where}: rule must be an object`)
  const { anchor, value, variantSource } = rule
  if (!anchor || typeof anchor !== 'object') fail(`${where}: missing anchor`)
  if (anchor.type === 'jsx') {
    if (typeof anchor.tag !== 'string' || !anchor.tag) fail(`${where}: jsx tag must be a non-empty string`)
    if (!value || !['attr', 'text'].includes(value.type)) fail(`${where}: jsx anchor needs .attr(name) or .text()`)
    if (value.type === 'attr' && (typeof value.name !== 'string' || !value.name)) fail(`${where}: attr name must be a non-empty string`)
  } else if (anchor.type === 'css') {
    if (typeof anchor.selector !== 'string' || !anchor.selector) fail(`${where}: css selector must be a non-empty string`)
    try {
      selectorParser().astSync(anchor.selector)
    } catch (error) {
      fail(`${where}: invalid css selector "${anchor.selector}": ${error.message.split('\n')[0]}`)
    }
    if (!value || value.type !== 'property') fail(`${where}: css anchor needs .property(name)`)
    if (typeof value.name !== 'string' || !value.name) fail(`${where}: property name must be a non-empty string`)
  } else if (anchor.type === 'call') {
    if (typeof anchor.module !== 'string' || !anchor.module) fail(`${where}: call module must be a non-empty string`)
    if (typeof anchor.exportName !== 'string' || !anchor.exportName) fail(`${where}: call export name must be a non-empty string`)
    if (!value || value.type !== 'arg') fail(`${where}: call anchor needs .arg(index)`)
    if (!Number.isInteger(value.index) || value.index < 0) fail(`${where}: arg index must be a non-negative integer`)
  } else {
    fail(`${where}: unknown anchor type ${String(anchor.type)}`)
  }
  if (variantSource !== null && variantSource !== undefined) {
    if (!variantSource || typeof variantSource !== 'object') fail(`${where}: invalid variant source`)
    if (variantSource.type === 'const') {
      if (typeof variantSource.value !== 'string') fail(`${where}: variant constant must be a string`)
    } else if (variantSource.type === 'from') {
      if (anchor.type !== 'jsx') fail(`${where}: .variantFrom(name) requires a jsx anchor`)
      if (typeof variantSource.name !== 'string' || !variantSource.name) fail(`${where}: variantFrom name must be a non-empty string`)
    } else {
      fail(`${where}: unknown variant source ${String(variantSource.type)}`)
    }
  }
}

export function normalizeScanResult(result, builder) {
  const entries = result == null ? builder.entries : result
  if (!Array.isArray(entries)) {
    throw new Error('fontReducer: scan(s) must return an array of rules')
  }
  return entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || typeof entry.glob !== 'string' || !entry.glob) {
      fail(`entry ${index}: must come from s.files(glob, ...rules)`)
    }
    validateRule(entry.rule, `entry ${index}`)
    return entry
  })
}

export function variantOfRule(rule, context) {
  // context: { attr(name) => {present, value, nonStatic} | null, defaultVariant }
  const source = rule.variantSource
  if (!source) return { variant: context.defaultVariant, warn: null }
  if (source.type === 'const') {
    if (!VARIANTS.includes(source.value)) {
      return { variant: null, warn: { category: 'invalid-variant', detail: `variant "${source.value}" is not one of ${VARIANTS.join(', ')}` } }
    }
    return { variant: source.value, warn: null }
  }
  const attr = context.attr ? context.attr(source.name) : null
  if (!attr || !attr.present) return { variant: context.defaultVariant, warn: null }
  if (attr.nonStatic) {
    return { variant: 'all', warn: { category: 'non-static-value', detail: `variant attribute "${source.name}" is not a static string` } }
  }
  if (!VARIANTS.includes(attr.value)) {
    return { variant: null, warn: { category: 'invalid-variant', detail: `variant "${attr.value}" is not one of ${VARIANTS.join(', ')}` } }
  }
  return { variant: attr.value, warn: null }
}
