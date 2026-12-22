import { staticString } from './ast.js'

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

/**
 * Extract import bindings, local aliases, string constants and export map from
 * a parsed module AST.
 * imports: localName -> { source, imported } where imported is a name or '*'
 * aliases: module-scope localName -> { type: 'identifier', name } | { type: 'member', object, property }
 * scopeAliases: scope node -> Map of localName -> alias (Program is the module scope)
 * scopeConsts: scope node -> Map of localName -> static string value
 * scopeParent: scope node -> parent scope node
 * scopeOf: AST node -> enclosing scope node
 * exports: exportName -> { type, ... }
 *   { type: 'local', local }        local binding (import or definition)
 *   { type: 'reexport', source, imported }
 *   { type: 'namespace', source }   export * as name from source
 *   { type: 'definition' }
 * stars: sources of export * from
 */
export function analyzeModule(ast) {
  const imports = new Map()
  const exports = new Map()
  const stars = []

  for (const node of ast.program.body) {
    if (node.type === 'ImportDeclaration') {
      const source = staticString(node.source)
      if (source === null) continue
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          imports.set(spec.local.name, { source, imported: 'default' })
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          imports.set(spec.local.name, { source, imported: '*' })
        } else if (spec.type === 'ImportSpecifier') {
          const imported = importedName(spec.imported)
          if (imported !== null) imports.set(spec.local.name, { source, imported })
        }
      }
    } else if (node.type === 'ExportNamedDeclaration') {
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
          const exported = importedName(spec.exported)
          const local = importedName(spec.local)
          if (exported !== null && local !== null) {
            exports.set(exported, { type: 'local', local })
          }
        }
      }
    } else if (node.type === 'ExportDefaultDeclaration') {
      exports.set('default', { type: 'definition' })
    } else if (node.type === 'ExportAllDeclaration') {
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
  let defaultObject = null
  const scopeParent = new Map([[moduleScope, null]])
  const scopeOf = new Map()

  const nearestFunctionScope = (scope) => {
    let current = scope
    while (current && !isFunctionScope(current) && current !== moduleScope) {
      current = scopeParent.get(current)
    }
    return current ?? moduleScope
  }

  const visit = (node, scope) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, scope)
      return
    }
    if (typeof node.type !== 'string') return
    scopeOf.set(node, scope)
    let childScope = scope
    if (isFunctionScope(node)) {
      childScope = node
      scopeParent.set(childScope, scope)
      scopeAliases.set(childScope, new Map())
      scopeConsts.set(childScope, new Map())
      scopeObjects.set(childScope, new Map())
    } else if (node.type === 'BlockStatement' && node !== ast.program) {
      childScope = node
      scopeParent.set(childScope, scope)
      scopeAliases.set(childScope, new Map())
      scopeConsts.set(childScope, new Map())
      scopeObjects.set(childScope, new Map())
    }
    if (node.type === 'VariableDeclaration') {
      const target = node.kind === 'var' ? nearestFunctionScope(childScope) : childScope
      collectAliases(node, scopeAliases.get(target) ?? scopeAliases.get(moduleScope))
      collectStringConsts(node, scopeConsts.get(target) ?? scopeConsts.get(moduleScope))
      collectObjectConsts(node, scopeObjects.get(target) ?? scopeObjects.get(moduleScope))
    }
    if (node.type === 'ExportDefaultDeclaration' && node.declaration?.type === 'ObjectExpression') {
      defaultObject = node.declaration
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
    aliases: scopeAliases.get(moduleScope),
    exports,
    stars,
    moduleScope,
    scopeAliases,
    scopeConsts,
    scopeObjects,
    defaultObject,
    scopeParent,
    scopeOf,
  }
}

export function lookupAlias(info, name, scope) {
  let current = scope ?? info.moduleScope
  while (current) {
    const map = info.scopeAliases.get(current)
    if (map?.has(name)) return map.get(name)
    current = info.scopeParent.get(current)
  }
  return null
}

export function lookupConst(info, name, scope) {
  let current = scope ?? info.moduleScope
  while (current) {
    const map = info.scopeConsts.get(current)
    if (map?.has(name)) return map.get(name)
    current = info.scopeParent.get(current)
  }
  return null
}

function collectAliases(declaration, aliases) {
  for (const declarator of declaration.declarations) {
    if (declarator.id.type === 'Identifier' && declarator.init) {
      const init = declarator.init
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
    } else if (declarator.id.type === 'ObjectPattern' && declarator.init?.type === 'Identifier') {
      for (const prop of declarator.id.properties) {
        if (prop.type !== 'ObjectProperty' || prop.computed) continue
        const key = importedName(prop.key)
        const value = prop.value
        if (key !== null && value.type === 'Identifier') {
          aliases.set(value.name, {
            type: 'member',
            object: declarator.init.name,
            property: key,
          })
        }
      }
    }
  }
}

function collectObjectConsts(declaration, objects) {
  for (const declarator of declaration.declarations) {
    if (declarator.id.type === 'Identifier' && declarator.init?.type === 'ObjectExpression') {
      objects.set(declarator.id.name, declarator.init)
    }
  }
}

export function lookupObject(info, name, scope) {
  let current = scope ?? info.moduleScope
  while (current) {
    const map = info.scopeObjects.get(current)
    if (map?.has(name)) return map.get(name)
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
    declaration.type === 'TSInterfaceDeclaration' ||
    declaration.type === 'TSTypeAliasDeclaration' ||
    declaration.type === 'TSEnumDeclaration'
  ) {
    if (declaration.id?.name) exports.set(declaration.id.name, { type: 'definition' })
  }
}

function collectPatternNames(pattern, exports) {
  if (!pattern) return
  if (pattern.type === 'Identifier') {
    exports.set(pattern.name, { type: 'definition' })
  } else if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'RestElement') collectPatternNames(prop.argument, exports)
      else collectPatternNames(prop.value, exports)
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements) collectPatternNames(el, exports)
  } else if (pattern.type === 'AssignmentPattern') {
    collectPatternNames(pattern.left, exports)
  } else if (pattern.type === 'RestElement') {
    collectPatternNames(pattern.argument, exports)
  }
}
