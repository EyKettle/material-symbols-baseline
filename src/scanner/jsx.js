import { findJsxAttribute, jsxAttributeValue, jsxChildrenText, locOf, walk } from './ast.js'
import { variantOfRule } from './builder.js'

export function matchJsxRules(ast, rules, defaultVariant) {
  const hits = []
  const byTag = new Map()
  for (const rule of rules) {
    if (rule.anchor.type !== 'jsx') continue
    if (!byTag.has(rule.anchor.tag)) byTag.set(rule.anchor.tag, [])
    byTag.get(rule.anchor.tag).push(rule)
  }
  if (byTag.size === 0) return hits

  walk(ast.program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = node.openingElement.name
    if (name.type !== 'JSXIdentifier' || !byTag.has(name.name)) return
    const element = node
    for (const rule of byTag.get(name.name)) {
      const valuePosition = rule.value
      let value = null
      let nonStatic = false
      if (valuePosition.type === 'attr') {
        const attr = findJsxAttribute(element, valuePosition.name)
        if (!attr) continue
        const result = jsxAttributeValue(attr)
        value = result.value
        nonStatic = result.nonStatic
      } else {
        if (element.children.length === 0) continue
        const result = jsxChildrenText(element.children)
        if (result.text === '' && !result.nonStatic) continue
        value = result.text
        nonStatic = result.nonStatic
      }
      const variantResult = variantOfRule(rule, {
        defaultVariant,
        attr: (attrName) => {
          const attr = findJsxAttribute(element, attrName)
          if (!attr) return null
          return jsxAttributeValue(attr)
        },
      })
      hits.push({
        rule,
        value,
        nonStatic,
        variant: variantResult.variant,
        variantWarn: variantResult.warn,
        loc: locOf(element),
      })
    }
  })
  return hits
}
