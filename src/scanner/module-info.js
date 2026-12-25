import { staticString, unwrapExpression } from './ast.js'

function importedName(node) {
  if (!node) return null
  if (node.type === 'Identifier') return node.name
  if (node.type === 'StringLiteral') return node.value
  return null
}

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
])

function isFunctionScope(node) {
  return FUNCTION_TYPES.has(node.type)
}

function isScopeNode(node) {
  return (
    isFunctionScope(node) ||
    node.type === 'BlockStatement' ||
    node.type === 'CatchClause' ||
    node.type === 'ForStatement' ||
    node.type === 'ForInStatement' ||
    node.type === 'ForOfStatement'
  )
}

/**
 * Extract import bindings, local aliases, string constants and export map from
 * a parsed module AST.
 * imports: localName -> { source, imported } where imported is a name or '*'
 * scopeAliases: scope node -> Map of localName -> alias (Program is the module scope)
 * scopeConsts: scope node -> Map of localName -> static string value
 * scopeObjects: scope node -> Map of localName -> ObjectExpression
 * scopeDeclarations: scope node -> Set of declared binding names (params, locals, catch params)
 * scopeParent: scope node -> parent scope node
 * scopeOf: AST node -> enclosing scope node
 * exports: exportName -> { type, ... }
 *   { type: 'local', local }        local binding (import or definition)
 *   { type: 'reexport', source, imported }
 *   { type: 'namespace', source }   export * as name from source
 *   { type: 'definition' }
 * stars: sources of export * from
 * hasEsmExports: whether the module uses ESM export syntax
 */
export function analyzeModule(ast, { includeScopeOf = true } = {}) {
  const imports = new Map()
  const exports = new Map()
  const stars = []
  let hasEsmExports = false

  for (const node of ast.program.body) {
    if (node.type === 'ImportDeclaration') {
      if (node.importKind === 'type') continue
      const source = staticString(node.source)
      if (source === null) continue
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          imports.set(spec.local.name, { source, imported: 'default' })
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          imports.set(spec.local.name, { source, imported: '*' })
        } else if (spec.type === 'ImportSpecifier') {
          if (spec.importKind === 'type') continue
          const imported = importedName(spec.imported)
          if (imported !== null) imports.set(spec.local.name, { source, imported })
        }
      }
    } else if (node.type === 'ExportNamedDeclaration') {
      hasEsmExports = true
      if (node.exportKind === 'type') continue
      if (node.source) {
        const source = staticString(node.source)
        if (source === null) continue
        for (const spec of node.specifiers) {
          if (spec.type === 'ExportNamespaceSpecifier') {
            const exported = importedName(spec.exported)
            if (exported !== null) exports.set(exported, { type: 'namespace', source })
            continue
          }
          if (spec.type !== 'ExportSpecifier') continue
          if (spec.exportKind === 'type') continue
          const exported = importedName(spec.exported)
          const local = importedName(spec.local)
          if (exported !== null && local !== null) {
            exports.set(exported, { type: 'reexport', source, imported: local })
          }
        }
      } else if (node.declaration) {
        collectDeclarationNames(node.declaration, exports)
      } else {
        for (const spec of node.specifiers) {
          if (spec.type !== 'ExportSpecifier') continue
          if (spec.exportKind === 'type') continue
          const exported = importedName(spec.exported)
          const local = importedName(spec.local)
          if (exported !== null && local !== null) {
            exports.set(exported, { type: 'local', local })
          }
        }
      }
    } else if (node.type === 'ExportDefaultDeclaration') {
      hasEsmExports = true
      const declaration = unwrapExpression(node.declaration)
      if (declaration?.type === 'Identifier') {
        exports.set('default', { type: 'local', local: declaration.name })
      } else {
        exports.set('default', { type: 'definition' })
      }
    } else if (node.type === 'ExportAllDeclaration') {
      hasEsmExports = true
      if (node.exportKind === 'type') continue
      const source = staticString(node.source)
      if (source === null) continue
      const exported = node.exported ? importedName(node.exported) : null
      if (exported !== null) exports.set(exported, { type: 'namespace', source })
      else stars.push(source)
    }
  }

  const moduleScope = ast.program
  const scopeAliases = new Map([[moduleScope, new Map()]])
  const scopeConsts = new Map([[moduleScope, new Map()]])
  const scopeObjects = new Map([[moduleScope, new Map()]])
  const scopeDeclarations = new Map([[moduleScope, new Set()]])
  let defaultObject = null
  const scopeParent = new Map([[moduleScope, null]])
  const scopeOf = new Map()

  const createScope = (node, parent) => {
    scopeParent.set(node, parent)
    scopeAliases.set(node, new Map())
    scopeConsts.set(node, new Map())
    scopeObjects.set(node, new Map())
    scopeDeclarations.set(node, new Set())
  }

  const nearestFunctionScope = (scope) => {
    let current = scope
    while (current && !isFunctionScope(current) && current !== moduleScope) {
      current = scopeParent.get(current)
    }
    return current ?? moduleScope
  }

  const declare = (scope, names) => {
    const set = scopeDeclarations.get(scope)
    if (!set) return
    for (const name of names) set.add(name)
  }

  const visit = (node, scope) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, scope)
      return
    }
    if (typeof node.type !== 'string') return
    if (includeScopeOf) scopeOf.set(node, scope)
    let childScope = scope
    if (isScopeNode(node) && !(node.type === 'BlockStatement' && node === ast.program)) {
      childScope = node
      createScope(childScope, scope)
    }
    if (isFunctionScope(node)) {
      for (const param of node.params ?? []) {
        declare(childScope, patternNames(param))
      }
      if (node.type === 'FunctionExpression' && node.id?.name) {
        declare(childScope, [node.id.name])
      }
    }
    if (node.type === 'CatchClause' && node.param) {
      declare(childScope, patternNames(node.param))
    }
    if (node.type === 'VariableDeclaration') {
      const target = node.kind === 'var' ? nearestFunctionScope(childScope) : childScope
      if (node.kind === 'const') {
        collectAliases(node, scopeAliases.get(target) ?? scopeAliases.get(moduleScope))
        collectStringConsts(node, scopeConsts.get(target) ?? scopeConsts.get(moduleScope))
        collectObjectConsts(node, scopeObjects.get(target) ?? scopeObjects.get(moduleScope))
      }
      for (const declarator of node.declarations) {
        declare(target, patternNames(declarator.id))
      }
    }
    if (node.type === 'FunctionDeclaration' && node.id?.name) {
      declare(scope, [node.id.name])
    }
    if (node.type === 'ClassDeclaration' && node.id?.name) {
      declare(scope, [node.id.name])
    }
    if (node.type === 'ClassExpression' && node.id?.name) {
      declare(childScope, [node.id.name])
    }
    if (node.type === 'ExportDefaultDeclaration') {
      const declaration = unwrapExpression(node.declaration)
      if (declaration?.type === 'ObjectExpression') {
        defaultObject = declaration
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'extra' || key === 'errors' || key === 'comments' || key === 'tokens') continue
      const value = node[key]
      if (value && typeof value === 'object') visit(value, childScope)
    }
  }
  visit(ast.program, moduleScope)

  return {
    imports,
    exports,
    stars,
    hasEsmExports,
    moduleScope,
    scopeAliases,
    scopeConsts,
    scopeObjects,
    scopeDeclarations,
    defaultObject,
    scopeParent,
    scopeOf: includeScopeOf ? scopeOf : null,
  }
}

export function isLocallyDeclared(info, name, scope) {
  let current = scope ?? info.moduleScope
  while (current) {
    if (info.scopeDeclarations?.get(current)?.has(name)) return true
    current = info.scopeParent.get(current)
  }
  return false
}

function isShadowed(info, name, scope) {
  const declarations = info.scopeDeclarations?.get(scope)
  return Boolean(declarations?.has(name))
}

export function lookupAlias(info, name, scope) {
  let current = scope ?? info.moduleScope
  while (current) {
    const map = info.scopeAliases.get(current)
    if (map?.has(name)) return { value: map.get(name), scope: current }
    if (isShadowed(info, name, current)) return null
    current = info.scopeParent.get(current)
  }
  return null
}

export function lookupConst(info, name, scope) {
  let current = scope ?? info.moduleScope
  while (current) {
    const map = info.scopeConsts.get(current)
    if (map?.has(name)) return map.get(name)
    if (isShadowed(info, name, current)) return null
    current = info.scopeParent.get(current)
  }
  return null
}

function collectAliases(declaration, aliases) {
  for (const declarator of declaration.declarations) {
    const init = unwrapExpression(declarator.init)
    if (!init) continue
    if (declarator.id.type === 'Identifier') {
      if (init.type === 'Identifier') {
        aliases.set(declarator.id.name, { type: 'identifier', name: init.name })
      } else if (
        init.type === 'MemberExpression' &&
        !init.computed &&
        init.object.type === 'Identifier' &&
        init.property.type === 'Identifier'
      ) {
        aliases.set(declarator.id.name, {
          type: 'member',
          object: init.object.name,
          property: init.property.name,
        })
      }
    } else if (declarator.id.type === 'ObjectPattern' && init.type === 'Identifier') {
      for (const prop of declarator.id.properties) {
        if (prop.type !== 'ObjectProperty' || prop.computed) continue
        const key = importedName(prop.key)
        const value = prop.value
        if (key !== null && value.type === 'Identifier') {
          aliases.set(value.name, {
            type: 'member',
            object: init.name,
            property: key,
          })
        }
      }
    }
  }
}

function collectObjectConsts(declaration, objects) {
  for (const declarator of declaration.declarations) {
    const init = unwrapExpression(declarator.init)
    if (declarator.id.type === 'Identifier' && init?.type === 'ObjectExpression') {
      objects.set(declarator.id.name, init)
    }
  }
}

export function lookupObject(info, name, scope) {
  let current = scope ?? info.moduleScope
  while (current) {
    const map = info.scopeObjects.get(current)
    if (map?.has(name)) return { value: map.get(name), scope: current }
    if (isShadowed(info, name, current)) return null
    current = info.scopeParent.get(current)
  }
  return null
}

function collectStringConsts(declaration, consts) {
  for (const declarator of declaration.declarations) {
    if (declarator.id.type === 'Identifier' && declarator.init) {
      const value = staticString(declarator.init)
      if (value !== null) consts.set(declarator.id.name, value)
    }
  }
}

function collectDeclarationNames(declaration, exports) {
  if (declaration.type === 'VariableDeclaration') {
    for (const declarator of declaration.declarations) {
      collectPatternNames(declarator.id, exports)
    }
  } else if (
    declaration.type === 'FunctionDeclaration' ||
    declaration.type === 'ClassDeclaration' ||
    declaration.type === 'TSEnumDeclaration'
  ) {
    if (declaration.id?.name) exports.set(declaration.id.name, { type: 'definition' })
  }
}

function collectPatternNames(pattern, exports) {
  for (const name of patternNames(pattern)) {
    exports.set(name, { type: 'definition' })
  }
}

function patternNames(pattern, out = []) {
  if (!pattern) return out
  if (pattern.type === 'Identifier') {
    out.push(pattern.name)
  } else if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'RestElement') patternNames(prop.argument, out)
      else patternNames(prop.value, out)
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements) patternNames(el, out)
  } else if (pattern.type === 'AssignmentPattern') {
    patternNames(pattern.left, out)
  } else if (pattern.type === 'RestElement') {
    patternNames(pattern.argument, out)
  }
  return out
}
