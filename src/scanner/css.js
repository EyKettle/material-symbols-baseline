import postcss from 'postcss'
import selectorParser from 'postcss-selector-parser'
import valueParser from 'postcss-value-parser'
import { variantOfRule } from './builder.js'

function canonNode(node, replacements) {
  switch (node.type) {
    case 'selector': {
      const parts = []
      for (const child of node.nodes) {
        if (child.type === 'combinator') {
          const value = child.value.trim() || ' '
          parts.push(value === ' ' ? ' ' : ` ${value} `)
        } else {
          parts.push(canonNode(child, replacements))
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
      if (replacements?.scope && isScopePseudo(node)) return replacements.scope
      const value = node.value.startsWith(':') ? node.value : `:${node.value}`
      if (!node.nodes || node.nodes.length === 0) return value
      return `${value}(${node.nodes.map((child) => canonNode(child, replacements)).join(',')})`
    }
    case 'nesting':
      if (replacements?.nesting) return replacements.nesting
      return node.value ?? ''
    case 'string':
      return JSON.stringify(node.value)
    case 'comment':
      return ''
    default:
      return node.value ?? ''
  }
}

function isScopePseudo(node) {
  return node.value.toLowerCase() === ':scope' && (!node.nodes || node.nodes.length === 0)
}

function canonSelector(selector) {
  const ast = selectorParser().astSync(selector)
  return ast.nodes.map((node) => canonNode(node))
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

function isScopeAtRule(node) {
  return node?.type === 'atrule' && node.name.toLowerCase() === 'scope'
}

function parentStyleRule(node) {
  let parent = node.parent
  while (parent?.type === 'atrule' && GROUPING_AT_RULES.has(parent.name.toLowerCase())) {
    parent = parent.parent
  }
  return parent?.type === 'rule' ? parent : null
}

function nearestScopeAncestor(node) {
  let parent = node.parent
  while (parent) {
    if (isScopeAtRule(parent)) return parent
    parent = parent.parent
  }
  return null
}

function parseScopeStart(params) {
  const nodes = valueParser(params).nodes.filter((node) => node.type !== 'space' && node.type !== 'comment')
  const first = nodes[0]
  if (first?.type !== 'function' || first.value !== '') return null
  const selector = valueParser.stringify(first.nodes).trim()
  return selector || null
}

function scopeContext(scopeAtRule) {
  let parent = scopeAtRule.parent
  while (parent?.type === 'atrule' && GROUPING_AT_RULES.has(parent.name.toLowerCase())) {
    parent = parent.parent
  }
  if (parent?.type === 'rule') return { rule: parent, outerScope: nearestScopeAncestor(scopeAtRule) }
  if (isScopeAtRule(parent)) return { outerScope: parent }
  return null
}

function resolveScopeRoot(scopeAtRule) {
  const scopeStart = parseScopeStart(scopeAtRule.params ?? '')
  if (!scopeStart) return [':scope']
  const selectors = selectorParser().astSync(scopeStart).nodes
  const context = scopeContext(scopeAtRule)
  const parentSelectors = context?.rule ? resolveRuleSelectors(context.rule) : null
  const outerRoots = context?.outerScope ? resolveScopeRoot(context.outerScope) : null
  return resolveScopeStartSelectors(selectors, {
    parentSelectors,
    outerRoots: outerRoots ?? [':root'],
    prefixPlainByOuterRoot: Boolean(context?.outerScope && !context?.rule),
  })
}

function selectorHasNesting(selector) {
  let found = false
  selector.walkNesting(() => {
    found = true
  })
  return found
}

function selectorHasScope(selector) {
  let found = false
  selector.walk((node) => {
    if (node.type === 'pseudo' && isScopePseudo(node)) found = true
  })
  return found
}

function startsWithCombinator(selector) {
  const first = selector.nodes.find((node) => node.type !== 'comment')
  return first?.type === 'combinator'
}

function resolveScopeStartSelectors(selectors, { parentSelectors, outerRoots, prefixPlainByOuterRoot }) {
  const out = []
  for (const selector of selectors) {
    const hasNesting = selectorHasNesting(selector)
    const hasScope = selectorHasScope(selector)
    const relative = startsWithCombinator(selector)
    if (parentSelectors) {
      if (!hasNesting && hasScope && !relative) {
        for (const outerRoot of outerRoots) {
          out.push(canonNode(selector, { scope: outerRoot }))
        }
        continue
      }
      if (hasNesting || hasScope) {
        const scopeRoots = hasScope ? outerRoots : [undefined]
        for (const parentSelector of parentSelectors) {
          for (const scopeRoot of scopeRoots) {
            const rendered = canonNode(selector, {
              nesting: hasNesting ? parentSelector : undefined,
              scope: hasScope ? scopeRoot : undefined,
            })
            out.push(relative ? `${parentSelector} ${rendered}`.trim() : rendered)
          }
        }
        continue
      }
      for (const parentSelector of parentSelectors) {
        out.push(combineNested(parentSelector, selector))
      }
      continue
    }
    if (hasNesting || hasScope) {
      for (const outerRoot of outerRoots) {
        const rendered = canonNode(selector, {
          nesting: hasNesting ? outerRoot : undefined,
          scope: hasScope ? outerRoot : undefined,
        })
        out.push(relative ? `${outerRoot} ${rendered}`.trim() : rendered)
      }
      continue
    }
    if (prefixPlainByOuterRoot || relative) {
      for (const outerRoot of outerRoots) {
        out.push(combineNested(outerRoot, selector))
      }
      continue
    }
    out.push(canonNode(selector))
  }
  return out
}

function resolveScopedRuleSelectors(selectors, scopeRoots) {
  const out = []
  for (const selector of selectors) {
    const hasNesting = selectorHasNesting(selector)
    const hasScope = selectorHasScope(selector)
    const relative = startsWithCombinator(selector)
    for (const scopeRoot of scopeRoots) {
      const replacements = {
        nesting: hasNesting ? scopeRoot : undefined,
        scope: hasScope ? scopeRoot : undefined,
      }
      if (relative) {
        out.push(`${scopeRoot} ${canonNode(selector, replacements)}`.trim())
      } else if (hasNesting || hasScope) {
        out.push(canonNode(selector, replacements))
      } else {
        out.push(`${scopeRoot} ${canonNode(selector)}`.trim())
      }
    }
  }
  return out
}

function resolveNestedRuleSelectors(selectors, parentSelectors, scopeRoots) {
  const out = []
  for (const selector of selectors) {
    const hasNesting = selectorHasNesting(selector)
    const hasScope = selectorHasScope(selector)
    const relative = startsWithCombinator(selector)
    if (scopeRoots && hasScope) {
      for (const parentSelector of parentSelectors) {
        for (const scopeRoot of scopeRoots) {
          const rendered = canonNode(selector, {
            nesting: hasNesting ? parentSelector : undefined,
            scope: scopeRoot,
          })
          out.push(hasNesting && !relative ? rendered : `${parentSelector} ${rendered}`.trim())
        }
      }
      continue
    }
    if (scopeRoots && relative && hasNesting) {
      for (const parentSelector of parentSelectors) {
        out.push(`${parentSelector} ${canonNode(selector, { nesting: parentSelector })}`.trim())
      }
      continue
    }
    for (const parentSelector of parentSelectors) {
      out.push(combineNested(parentSelector, selector))
    }
  }
  return out
}

function resolveRuleSelectors(rule) {
  const selectors = selectorParser().astSync(rule.selector).nodes
  const parent = parentStyleRule(rule)
  const scope = nearestScopeAncestor(rule)
  const scopeRoots = scope ? resolveScopeRoot(scope) : null
  if (parent) {
    return resolveNestedRuleSelectors(selectors, resolveRuleSelectors(parent), scopeRoots)
  }
  if (scopeRoots) return resolveScopedRuleSelectors(selectors, scopeRoots)
  return selectors.map((selector) => canonNode(selector))
}

function resolveDeclarationSelectors(decl) {
  let parent = decl.parent
  while (parent?.type === 'atrule' && GROUPING_AT_RULES.has(parent.name.toLowerCase())) {
    parent = parent.parent
  }
  if (parent?.type === 'rule') return resolveRuleSelectors(parent)
  if (isScopeAtRule(parent)) return resolveScopeRoot(parent)
  return null
}

function combineNested(parentCanon, child) {
  // Canonical values have already been unescaped and cannot be parsed as CSS again.
  const selector = child.clone()
  let hasNesting = false
  selector.walkNesting((node) => {
    node.value = parentCanon
    hasNesting = true
  })
  const value = canonNode(selector)
  return hasNesting ? value : `${parentCanon} ${value}`.trim()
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
    const ruleSelectors = resolveDeclarationSelectors(decl)
    if (!ruleSelectors) return
    let matchedRules = []
    for (const rule of byProperty.get(key)) {
      const anchor = anchorCache.get(rule.anchor.selector)
      if (selectorsMatch(ruleSelectors, anchor)) matchedRules.push(rule)
    }
    if (matchedRules.length === 0) return
    const { text, nonStatic, emptyKeyword = false } = parseContentValue(decl.value)
    const emptyContent = key === 'content' && !nonStatic && (emptyKeyword || text === '')
    for (const matchedRule of matchedRules) {
      const variantResult = variantOfRule(matchedRule, { defaultVariant })
      hits.push({
        rule: matchedRule,
        value: text,
        emptyContent,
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
