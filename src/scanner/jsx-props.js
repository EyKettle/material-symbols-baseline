import { staticString, unwrapExpression } from './ast.js'
import { isLocallyDeclared, lookupObject } from './module-info.js'
import { resolveSpecifier } from './resolution.js'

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
 * `resolveImported(name)` may return `{ node, info, scope, file, resolveImported }`
 * for an imported binding (L3), or null. Returns { props, spreads } where props
 * maps attribute name -> { value, nonStatic } and spreads lists unresolved
 * spread attributes.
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
      if (resolved.unknown) {
        for (const [name] of props) {
          props.set(name, { value: null, nonStatic: true })
        }
      }
      for (const [name, result] of resolved.props) {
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

const scopeIds = new WeakMap()
let nextScopeId = 0

function scopeKey(scope) {
  if (!scope) return 0
  let id = scopeIds.get(scope)
  if (id === undefined) {
    nextScopeId += 1
    id = nextScopeId
    scopeIds.set(scope, id)
  }
  return id
}

function spreadKey(context, name) {
  const scope = context.scope ?? context.info?.moduleScope ?? null
  return `${scopeKey(scope)}:${context.file ?? ''}#${name}`
}

async function resolveSpread(argument, context, seen) {
  const unwrapped = unwrapExpression(argument)
  if (!unwrapped) return null
  if (unwrapped.type === 'ObjectExpression') {
    return objectProps(unwrapped, context, seen)
  }
  if (unwrapped.type === 'Identifier') {
    const key = spreadKey(context, unwrapped.name)
    if (seen.has(key)) return null
    const nextSeen = new Set(seen)
    nextSeen.add(key)
    const info = context.info
    const local = info ? lookupObject(info, unwrapped.name, context.scope ?? null) : null
    if (local) return objectProps(local.value, { ...context, scope: local.scope }, nextSeen)
    if (info && isLocallyDeclared(info, unwrapped.name, context.scope ?? null)) return null
    const imported = context.resolveImported ? await context.resolveImported(unwrapped.name) : null
    if (imported) {
      const definingContext = {
        info: imported.info,
        scope: imported.scope ?? imported.info.moduleScope,
        file: imported.file,
        resolver: context.resolver,
        loadModuleInfo: context.loadModuleInfo,
        resolveImported: imported.resolveImported ?? null,
      }
      return objectProps(imported.node, definingContext, nextSeen)
    }
  }
  return null
}

async function objectProps(node, context, seen) {
  if (!node || node.type !== 'ObjectExpression') return null
  const result = new Map()
  let unknown = false
  for (const prop of node.properties) {
    if (prop.type === 'SpreadElement') {
      const inner = await resolveSpread(prop.argument, context, seen)
      if (inner) {
        if (inner.unknown) {
          for (const [name] of result) {
            result.set(name, { value: null, nonStatic: true })
          }
          unknown = true
        }
        for (const [name, value] of inner.props) result.set(name, value)
      } else {
        for (const [name] of result) {
          result.set(name, { value: null, nonStatic: true })
        }
        unknown = true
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
  return { props: result, unknown }
}

/**
 * Resolve an imported binding to the object expression it names in the
 * imported module, or null when it is not a constant object. Follows local
 * definitions, named re-exports, `export *` and default exports through the
 * resolver, returning the defining module's evaluation context.
 */
export async function resolveImportedObject(info, name, file, resolver, loadModuleInfo, visited = new Set()) {
  const binding = info?.imports?.get?.(name)
  if (!binding) return null
  const resolved = await resolveSpecifier(resolver, binding.source, file)
  if (resolved.state !== 'resolved') return null
  return resolveExportObject(resolved.file, binding.imported, resolver, loadModuleInfo, visited)
}

async function resolveExportObject(file, exportName, resolver, loadModuleInfo, visited) {
  const key = `${file}#${exportName}`
  if (visited.has(key)) return null
  const nextVisited = new Set(visited)
  nextVisited.add(key)
  const importedInfo = await loadModuleInfo(file)
  if (!importedInfo) return null

  const makeContext = (definingFile, definingInfo, scope = definingInfo.moduleScope) => ({
    node: null,
    info: definingInfo,
    scope,
    file: definingFile,
    resolveImported: (localName) =>
      resolveImportedObject(definingInfo, localName, definingFile, resolver, loadModuleInfo, nextVisited),
  })

  if (exportName === 'default' && importedInfo.defaultObject) {
    const ctx = makeContext(file, importedInfo)
    return { ...ctx, node: importedInfo.defaultObject }
  }
  const entry = importedInfo.exports?.get?.(exportName)
  if (entry) {
    if (entry.type === 'local') {
      const local = lookupObject(importedInfo, entry.local, importedInfo.moduleScope)
      if (local) return { ...makeContext(file, importedInfo, local.scope), node: local.value }
      const localImport = importedInfo.imports?.get?.(entry.local)
      if (localImport) {
        const resolved = await resolveSpecifier(resolver, localImport.source, file)
        if (resolved.state === 'resolved') {
          return resolveExportObject(resolved.file, localImport.imported, resolver, loadModuleInfo, nextVisited)
        }
      }
      return null
    }
    if (entry.type === 'definition') {
      const local = lookupObject(importedInfo, exportName, importedInfo.moduleScope)
      if (local) return { ...makeContext(file, importedInfo, local.scope), node: local.value }
      return null
    }
    if (entry.type === 'reexport') {
      const resolved = await resolveSpecifier(resolver, entry.source, file)
      if (resolved.state === 'resolved') {
        return resolveExportObject(resolved.file, entry.imported, resolver, loadModuleInfo, nextVisited)
      }
      return null
    }
    if (entry.type === 'namespace') return null
  }
  for (const source of importedInfo.stars ?? []) {
    const resolved = await resolveSpecifier(resolver, source, file)
    if (resolved.state !== 'resolved') continue
    const found = await resolveExportObject(resolved.file, exportName, resolver, loadModuleInfo, nextVisited)
    if (found) return found
  }
  return null
}
