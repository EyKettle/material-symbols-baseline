import { staticString } from './ast.js'
import { lookupObject } from './module-info.js'

/**
 * Resolve the effective JSX attribute map of an element for static analysis.
 *
 * Attributes are evaluated in source order, so a later attribute or spread
 * overrides an earlier one, matching JSX runtime semantics. A spread resolves
 * to an object expression through:
 *   L1: an inline object literal   {...{ id: "home" }}
 *   L2: a same-file constant object {...props}
 *   L3: an imported constant object {...props}
 * Anything else (call results, parameters, conditional expressions) yields an
 * unresolved spread.
 *
 * `resolveImported(name)` may return an ObjectExpression for an imported
 * binding (L3), or null. Returns { props, spreads } where props maps attribute
 * name -> { value, nonStatic } and spreads lists unresolved spread attributes.
 */
export async function resolveJsxProps(element, context) {
  const props = new Map()
  const spreads = []
  for (const attr of element.openingElement.attributes) {
    if (attr.type === 'JSXAttribute') {
      if (attr.name.type !== 'JSXIdentifier') {
        props.set(String(attr.name.name ?? ''), { value: null, nonStatic: true })
        continue
      }
      props.set(attr.name.name, jsxAttributeResult(attr))
    } else if (attr.type === 'JSXSpreadAttribute') {
      const resolved = await resolveSpread(attr.argument, context, new Set())
      if (resolved === null) {
        spreads.push(attr)
        for (const [name] of props) {
          props.set(name, { value: null, nonStatic: true })
        }
        continue
      }
      for (const [name, result] of resolved) {
        props.set(name, result)
      }
    }
  }
  return { props, spreads }
}

function jsxAttributeResult(attr) {
  if (attr.value === null) return { value: null, nonStatic: true }
  if (attr.value.type === 'StringLiteral') return { value: attr.value.value, nonStatic: false }
  if (attr.value.type === 'JSXExpressionContainer') {
    const value = staticString(attr.value.expression)
    if (value === null) return { value: null, nonStatic: true }
    return { value, nonStatic: false }
  }
  return { value: null, nonStatic: true }
}

async function resolveSpread(argument, context, seen) {
  if (!argument) return null
  if (argument.type === 'ObjectExpression') {
    return objectProps(argument, context, seen)
  }
  if (argument.type === 'Identifier') {
    if (seen.has(argument.name)) return null
    seen.add(argument.name)
    const info = context.info
    const local = info ? lookupObject(info, argument.name, context.scope ?? null) : null
    if (local) return objectProps(local, context, seen)
    const imported = context.resolveImported ? await context.resolveImported(argument.name) : null
    if (imported) return objectProps(imported, context, seen)
  }
  return null
}

async function objectProps(node, context, seen) {
  if (!node || node.type !== 'ObjectExpression') return null
  const result = new Map()
  for (const prop of node.properties) {
    if (prop.type === 'SpreadElement') {
      const inner = await resolveSpread(prop.argument, context, seen)
      if (inner) {
        for (const [name, value] of inner) result.set(name, value)
      }
      continue
    }
    if (prop.type !== 'ObjectProperty') continue
    let name = null
    if (!prop.computed && prop.key.type === 'Identifier') name = prop.key.name
    else if (prop.key.type === 'StringLiteral') name = prop.key.value
    if (name === null) continue
    const value = staticString(prop.value)
    result.set(name, { value, nonStatic: value === null })
  }
  return result
}

/**
 * Resolve an imported binding to the object expression it names in the
 * imported module, or null when it is not a constant object.
 */
export async function resolveImportedObject(info, name, file, resolver, loadModuleInfo) {
  const binding = info?.imports?.get?.(name)
  if (!binding) return null
  const resolved = await resolver(binding.source, file)
  if (!resolved) return null
  const importedFile = typeof resolved === 'string' ? resolved : resolved.id
  if (!importedFile) return null
  const importedInfo = await loadModuleInfo(importedFile)
  if (!importedInfo) return null
  const exported = binding.imported
  if (exported === 'default') return importedInfo.defaultObject ?? null
  const entry = importedInfo.exports?.get?.(exported)
  if (entry?.type === 'local') {
    return lookupObject(importedInfo, entry.local, importedInfo.moduleScope)
  }
  if (entry?.type === 'definition') {
    return lookupObject(importedInfo, exported, importedInfo.moduleScope)
  }
  return null
}
