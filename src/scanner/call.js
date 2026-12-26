import { locOf, staticString, walk } from './ast.js'
import { variantOfRule } from './builder.js'
import { lookupConst } from './module-info.js'
import { resolveCallTarget } from './resolution.js'

function calleeShape(node, info, scope) {
  if (!node) return null
  if (node.type === 'Identifier') return { type: 'identifier', name: node.name }
  const properties = []
  while (node.type === 'MemberExpression') {
    let property = null
    if (!node.computed && node.property.type === 'Identifier') {
      property = node.property.name
    } else if (node.computed) {
      const literal = staticString(node.property)
      if (literal !== null) property = literal
      else if (node.property.type === 'Identifier') property = lookupConst(info, node.property.name, scope)
    }
    if (property === null || property.includes('.')) return null
    properties.push(property)
    node = node.object
  }
  if (node.type !== 'Identifier') return null
  return { type: 'member', object: node.name, property: properties.reverse().join('.') }
}

/**
 * Match call rules against a parsed module.
 * Rules are grouped by callee shape: identifier rules match direct calls,
 * member rules match namespace/alias member calls. Both shapes are resolved
 * against target module identity via the Vite resolver.
 */
export async function matchCallRules(ast, rules, defaultVariant, context) {
  const callRules = rules.filter((rule) => rule.anchor.type === 'call')
  if (callRules.length === 0) return []

  const byModule = new Map()
  for (const rule of callRules) {
    const key = `${rule.anchor.module}\0${rule.anchor.exportName}`
    if (!byModule.has(key)) byModule.set(key, [])
    byModule.get(key).push(rule)
  }

  const candidates = []
  walk(ast.program, (node) => {
    if (node.type !== 'CallExpression') return
    const scope = context.info.scopeOf?.get(node) ?? null
    const callee = calleeShape(node.callee, context.info, scope)
    if (!callee) return
    candidates.push({ node, callee, scope })
  })
  if (candidates.length === 0) return []

  const hits = []
  for (const { node, callee, scope } of candidates) {
    for (const [key, group] of byModule) {
      const [targetModule, targetExport] = key.split('\0')
      const resolution = await resolveCallTarget({
        resolver: context.resolver,
        file: context.file,
        info: context.info,
        callee,
        scope,
        targetModule,
        targetExport,
      })
      if (resolution.state === 'no') continue
      for (const rule of group) {
        const index = rule.value.index
        const arg = node.arguments[index]
        const variantResult = variantOfRule(rule, { defaultVariant })
        if (!arg || arg.type === 'SpreadElement') {
          hits.push({
            rule,
            value: null,
            nonStatic: true,
            resolution: resolution.state === 'unresolved' ? resolution : undefined,
            variant: variantResult.variant,
            variantWarn: variantResult.warn,
            loc: locOf(node),
          })
          continue
        }
        const value = staticString(arg)
        const nonStatic = value === null
        if (resolution.state === 'unresolved') {
          if (nonStatic) {
            hits.push({
              rule,
              value: null,
              nonStatic: true,
              resolution,
              variant: variantResult.variant,
              variantWarn: variantResult.warn,
              loc: locOf(node),
            })
          } else {
            hits.push({
              rule,
              value,
              nonStatic: false,
              resolution,
              fallback: true,
              variant: variantResult.variant,
              variantWarn: variantResult.warn,
              loc: locOf(node),
            })
          }
          continue
        }
        hits.push({
          rule,
          value,
          nonStatic,
          variant: variantResult.variant,
          variantWarn: variantResult.warn,
          loc: locOf(node),
        })
      }
    }
  }
  return hits
}
