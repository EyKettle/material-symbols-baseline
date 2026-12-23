import { jsxChildrenText, locOf, walk } from './ast.js'
import { variantOfRule } from './builder.js'
import { resolveImportedObject, resolveJsxProps } from './jsx-props.js'

export async function matchJsxRules(ast, rules, defaultVariant, context = {}) {
  const hits = []
  const byTag = new Map()
  for (const rule of rules) {
    if (rule.anchor.type !== 'jsx') continue
    if (!byTag.has(rule.anchor.tag)) byTag.set(rule.anchor.tag, [])
    byTag.get(rule.anchor.tag).push(rule)
  }
  if (byTag.size === 0) return hits

  const info = context.info ?? null
  const resolver = context.resolver ?? null
  const loadModuleInfo = context.loadModuleInfo ?? null

  const resolveProps = async (element) => {
    const scope = info?.scopeOf?.get(element) ?? null
    const resolveImported =
      info && resolver && loadModuleInfo
        ? (name) => resolveImportedObject(info, name, context.file, resolver, loadModuleInfo)
        : null
    return resolveJsxProps(element, {
      info,
      scope,
      file: context.file,
      resolver,
      loadModuleInfo,
      resolveImported,
    })
  }

  const elements = []
  walk(ast.program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = node.openingElement.name
    if (name.type !== 'JSXIdentifier' || !byTag.has(name.name)) return
    elements.push(node)
  })

  for (const element of elements) {
    const name = element.openingElement.name
    const { props } = await resolveProps(element)
    for (const rule of byTag.get(name.name)) {
      const valuePosition = rule.value
      let value = null
      let nonStatic = false
      if (valuePosition.type === 'attr') {
        const result = props.get(valuePosition.name)
        if (!result) continue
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
          const result = props.get(attrName)
          if (!result) return null
          return { present: true, value: result.value, nonStatic: result.nonStatic }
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
  }
  return hits
}
