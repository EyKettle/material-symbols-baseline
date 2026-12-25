import postcss from 'postcss'
import selectorParser from 'postcss-selector-parser'
import valueParser from 'postcss-value-parser'
import { variantOfRule } from './builder.js'

function canonNode(node) {
  switch (node.type) {
    case 'selector': {
      const parts = []
      for (const child of node.nodes) {
        if (child.type === 'combinator') {
          const value = child.value.trim() || ' '
          parts.push(value === ' ' ? ' ' : ` ${value} `)
        } else {
          parts.push(canonNode(child))
        }
      }
      return parts.join('').replace(/\s+/g, ' ').trim()
    }
    case 'class':
      return `.${node.value}`
    case 'id':
      return `#${node.value}`
    case 'tag':
      return node.value.toLowerCase()
    case 'universal':
      return '*'
    case 'attribute': {
      let out = `[${node.namespace ? `${node.namespace}|` : ''}${node.attribute}`
      if (node.operator) out += node.operator
      if (node.value !== undefined) out += JSON.stringify(node.value)
      if (node.insensitive) out += ' i'
      out += ']'
      return out
    }
    case 'pseudo': {
      const value = node.value.startsWith(':') ? node.value : `:${node.value}`
      if (!node.nodes || node.nodes.length === 0) return value
      return `${value}(${node.nodes.map(canonNode).join(',')})`
    }
    case 'string':
      return JSON.stringify(node.value)
    case 'comment':
      return ''
    default:
      return node.value ?? ''
  }
}

function canonSelector(selector) {
  const ast = selectorParser().astSync(selector)
  return ast.nodes.map(canonNode)
}

function canonicalAnchor(selector) {
  return canonSelector(selector)
}

export function parseCss(code) {
  return postcss.parse(code)
}

function cssUnescape(text) {
  return text.replace(/\\(?:([0-9a-fA-F]{1,6})\s?|(\r\n|[\n\r\f])|(.))/g, (match, hex, newline, char) => {
    if (hex) {
      const cp = parseInt(hex, 16)
      if (cp === 0 || cp > 0x10ffff) return '\ufffd'
      return String.fromCodePoint(cp)
    }
    if (newline) return ''
    return char
  })
}

function parseContentValue(value) {
  const parsed = valueParser(value)
  const nodes = []
  for (const node of parsed.nodes) {
    if (node.type === 'div' && node.value === '/') break
    nodes.push(node)
  }
  const significant = nodes.filter((node) => node.type !== 'space' && node.type !== 'comment')
  if (significant[0]?.type === 'word') {
    // A space terminating a hex escape can split one CSS keyword into multiple tokens.
    const raw = significant.length === 1 ? significant[0].value : valueParser.stringify(nodes).trim()
    const word = cssUnescape(raw).toLowerCase()
    if (word === 'none' || word === 'normal') return { text: '', nonStatic: false, emptyKeyword: true }
  }
  let text = ''
  let nonStatic = false
  for (const node of significant) {
    if (node.type === 'string') {
      text += cssUnescape(node.value)
    } else if (node.type === 'div' && node.value === ',') {
      continue
    } else {
      nonStatic = true
    }
  }
  return { text, nonStatic }
}

const GROUPING_AT_RULES = new Set(['media', 'supports', 'container', 'layer', 'starting-style'])

function parentStyleRule(node) {
  let parent = node.parent
  while (parent?.type === 'atrule' && GROUPING_AT_RULES.has(parent.name.toLowerCase())) {
    parent = parent.parent
  }
  return parent?.type === 'rule' ? parent : null
}

function resolveNestedSelectors(rule) {
  const own = canonSelector(rule.selector)
  const parent = parentStyleRule(rule)
  if (!parent) return own
  const parents = resolveNestedSelectors(parent)
  const out = []
  for (const child of own) {
    for (const parentSelector of parents) {
      out.push(combineNested(parentSelector, child))
    }
  }
  return out
}

function combineNested(parentCanon, childCanon) {
  const ast = selectorParser().astSync(childCanon)
  const selector = ast.nodes[0]
  const hasNesting = selector.nodes.some((node) => node.type === 'nesting')
  if (!hasNesting) return `${parentCanon} ${childCanon}`.trim()
  const parentNodes = selectorParser().astSync(parentCanon).nodes[0].nodes
  const nodes = []
  for (const node of selector.nodes) {
    if (node.type === 'nesting') {
      for (const parentNode of parentNodes) nodes.push(parentNode.clone())
    } else {
      nodes.push(node.clone())
    }
  }
  return selectorParser.selector({ nodes }).toString().trim()
}

function selectorsMatch(ruleSelectors, anchorSelectors) {
  return anchorSelectors.some((anchor) => ruleSelectors.includes(anchor))
}

export function matchCssRules(root, rules, defaultVariant) {
  const hits = []
  const byProperty = new Map()
  const anchorCache = new Map()
  for (const rule of rules) {
    if (rule.anchor.type !== 'css') continue
    const key = rule.value.name.toLowerCase()
    if (!byProperty.has(key)) byProperty.set(key, [])
    if (!anchorCache.has(rule.anchor.selector)) {
      anchorCache.set(rule.anchor.selector, canonicalAnchor(rule.anchor.selector))
    }
    byProperty.get(key).push(rule)
  }
  if (byProperty.size === 0) return hits

  root.walkDecls((decl) => {
    const key = decl.prop.toLowerCase()
    if (!byProperty.has(key)) return
    const parent = parentStyleRule(decl)
    if (!parent) return
    const ruleSelectors = resolveNestedSelectors(parent)
    let matchedRules = []
    for (const rule of byProperty.get(key)) {
      const anchor = anchorCache.get(rule.anchor.selector)
      if (selectorsMatch(ruleSelectors, anchor)) matchedRules.push(rule)
    }
    if (matchedRules.length === 0) return
    const { text, nonStatic, emptyKeyword = false } = parseContentValue(decl.value)
    for (const matchedRule of matchedRules) {
      const variantResult = variantOfRule(matchedRule, { defaultVariant })
      hits.push({
        rule: matchedRule,
        value: text,
        emptyContent: key === 'content' && emptyKeyword,
        nonStatic,
        variant: variantResult.variant,
        variantWarn: variantResult.warn,
        loc: {
          line: decl.source?.start?.line ?? 1,
          column: decl.source?.start?.column ?? 1,
        },
      })
    }
  })
  return hits
}
