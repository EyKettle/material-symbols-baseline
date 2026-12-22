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

function rewriteCssUrls(code, resolveUrl) {
  const root = parseCss(code)
  let changed = false
  root.walkDecls((decl) => {
    const parsed = valueParser(decl.value)
    let declChanged = false
    parsed.walk((node) => {
      if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return
      const raw = node.nodes.map((child) => child.value).join('').trim()
      const replacement = resolveUrl(raw)
      if (replacement === null) return
      node.nodes = [{ type: 'string', quote: '"', value: replacement }]
      declChanged = true
    })
    if (declChanged) {
      decl.value = parsed.toString()
      changed = true
    }
  })
  return changed ? root.toString() : code
}

export function rewriteCssFontUrl(code, fileName, replacementUrl) {
  return rewriteCssUrls(code, (raw) =>
    raw === `./${fileName}` || raw === fileName ? replacementUrl : null,
  )
}

export function replaceCssPlaceholderUrl(text, placeholderPrefix, resolveReplacement) {
  return rewriteCssUrls(text, (raw) =>
    raw.includes(placeholderPrefix) ? resolveReplacement(raw) : null,
  )
}

export function parseCssImport(params) {
  const parsed = valueParser(params)
  const nodes = parsed.nodes
  let i = 0
  while (i < nodes.length && (nodes[i].type === 'space' || nodes[i].type === 'comment')) i += 1
  const first = nodes[i]
  let specifier = null
  if (first?.type === 'string') {
    specifier = cssUnescape(first.value)
  } else if (first?.type === 'function' && first.value.toLowerCase() === 'url') {
    const inner = first.nodes.find((node) => node.type === 'string' || node.type === 'word')
    specifier = inner ? (inner.type === 'string' ? cssUnescape(inner.value) : inner.value) : null
  }
  if (specifier === null) return null

  let j = i + 1
  const skip = () => {
    while (j < nodes.length && (nodes[j].type === 'space' || nodes[j].type === 'comment')) j += 1
  }
  skip()
  let layer = null
  let supports = null
  const node = nodes[j]
  if (node?.type === 'function' && node.value.toLowerCase() === 'layer') {
    layer = valueParser.stringify(node.nodes).trim()
    j += 1
  } else if (node?.type === 'word' && node.value.toLowerCase() === 'layer') {
    layer = ''
    j += 1
  }
  skip()
  const maybeSupports = nodes[j]
  if (maybeSupports?.type === 'function' && maybeSupports.value.toLowerCase() === 'supports') {
    supports = valueParser.stringify(maybeSupports.nodes).trim()
    j += 1
  }
  const media = nodes
    .slice(j)
    .map((n) => valueParser.stringify(n))
    .join('')
    .trim()
  return { specifier, layer, supports, media }
}

export function wrapCssNodes(nodes, { layer, supports, media }) {
  let wrapped = nodes
  if (media) {
    wrapped = [new postcss.AtRule({ name: 'media', params: media, nodes: wrapped })]
  }
  if (supports) {
    const condition = supports.startsWith('(') ? supports : `(${supports})`
    wrapped = [new postcss.AtRule({ name: 'supports', params: condition, nodes: wrapped })]
  }
  if (layer !== null) {
    const atRule = new postcss.AtRule({ name: 'layer', nodes: wrapped })
    if (layer) atRule.params = layer
    wrapped = [atRule]
  }
  return wrapped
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
  if (significant.length === 1 && significant[0].type === 'word') {
    const word = significant[0].value.toLowerCase()
    if (word === 'none' || word === 'normal') return { text: '', nonStatic: false }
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

function resolveNestedSelectors(rule) {
  const own = canonSelector(rule.selector)
  const parent = rule.parent
  if (!parent || parent.type !== 'rule') return own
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
    if (!decl.parent || decl.parent.type !== 'rule') return
    const ruleSelectors = resolveNestedSelectors(decl.parent)
    let matchedRules = []
    for (const rule of byProperty.get(key)) {
      const anchor = anchorCache.get(rule.anchor.selector)
      if (selectorsMatch(ruleSelectors, anchor)) matchedRules.push(rule)
    }
    if (matchedRules.length === 0) return
    const { text, nonStatic } = parseContentValue(decl.value)
    for (const matchedRule of matchedRules) {
      const variantResult = variantOfRule(matchedRule, { defaultVariant })
      hits.push({
        rule: matchedRule,
        value: text,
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
