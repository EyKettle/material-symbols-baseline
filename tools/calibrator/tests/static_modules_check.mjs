import { parse } from '@babel/parser'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const GLOBALS = new Set([
  'Array',
  'ArrayBuffer',
  'Audio',
  'Blob',
  'Boolean',
  'CSS',
  'CanvasRenderingContext2D',
  'CustomEvent',
  'DOMParser',
  'DOMException',
  'DOMRect',
  'DOMRectReadOnly',
  'DataTransfer',
  'Date',
  'Element',
  'Error',
  'ErrorEvent',
  'Event',
  'EventTarget',
  'File',
  'FileReader',
  'Float32Array',
  'Float64Array',
  'FontFace',
  'FormData',
  'HTMLElement',
  'HTMLCanvasElement',
  'HTMLInputElement',
  'Image',
  'ImageData',
  'Infinity',
  'Int8Array',
  'Int16Array',
  'Int32Array',
  'IntersectionObserver',
  'Intl',
  'JSON',
  'Map',
  'Math',
  'MutationObserver',
  'MutationRecord',
  'NaN',
  'Node',
  'NodeList',
  'Number',
  'Object',
  'OffscreenCanvas',
  'Option',
  'Promise',
  'RegExp',
  'ResizeObserver',
  'Set',
  'String',
  'SVGElement',
  'TextDecoder',
  'TextEncoder',
  'TextMetrics',
  'TypeError',
  'URL',
  'URLSearchParams',
  'Uint8Array',
  'Uint8ClampedArray',
  'Uint16Array',
  'Uint32Array',
  'WeakMap',
  'WeakSet',
  'Worker',
  'XMLSerializer',
  'atob',
  'btoa',
  'cancelAnimationFrame',
  'clearInterval',
  'clearTimeout',
  'console',
  'crypto',
  'decodeURIComponent',
  'document',
  'encodeURIComponent',
  'fetch',
  'isFinite',
  'isNaN',
  'parseFloat',
  'parseInt',
  'getComputedStyle',
  'globalThis',
  'history',
  'location',
  'localStorage',
  'matchMedia',
  'navigator',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'screen',
  'sessionStorage',
  'setInterval',
  'setTimeout',
  'structuredClone',
  'undefined',
  'window',
  'alert',
  'confirm',
  'prompt',
])

function patternNames(node, output) {
  if (!node) return
  if (node.type === 'Identifier') {
    output.push(node.name)
    return
  }
  if (node.type === 'ObjectPattern' || node.type === 'ArrayPattern') {
    const nodes = node.type === 'ObjectPattern' ? node.properties : node.elements
    for (const item of nodes) {
      if (!item) continue
      if (item.type === 'RestElement') patternNames(item.argument, output)
      else if (item.type === 'ObjectProperty') patternNames(item.value, output)
      else patternNames(item, output)
    }
    return
  }
  if (node.type === 'AssignmentPattern') {
    patternNames(node.left, output)
    return
  }
  if (node.type === 'RestElement') patternNames(node.argument, output)
}

function declarationNames(declaration) {
  const names = []
  if (!declaration) return names
  if (declaration.type === 'VariableDeclaration') {
    for (const declarator of declaration.declarations) patternNames(declarator.id, names)
  } else if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
    if (declaration.id) names.push(declaration.id.name)
  } else if (declaration.type === 'ExportNamedDeclaration') {
    return declarationNames(declaration.declaration)
  } else if (declaration.type === 'ExportDefaultDeclaration') {
    if (declaration.declaration?.id?.name) names.push(declaration.declaration.id.name)
  }
  return names
}

function collectVarDeclarations(node, names) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) collectVarDeclarations(child, names)
    return
  }
  if (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'ClassDeclaration' ||
    node.type === 'ClassExpression'
  ) {
    return
  }
  if (node.type === 'VariableDeclaration' && node.kind === 'var') {
    for (const declarator of node.declarations) patternNames(declarator.id, names)
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue
    collectVarDeclarations(value, names)
  }
}

function addBindings(scope, names) {
  for (const name of names) scope.names.add(name)
}

function createScope(parent, kind = 'block') {
  const scope = {
    parent,
    kind,
    names: new Set(),
    varScope: kind === 'function' || kind === 'program' ? null : parent?.varScope ?? null,
  }
  if (kind === 'function' || kind === 'program') scope.varScope = scope
  return scope
}

function declareLexicalFromStatements(statements, scope) {
  for (const statement of statements) {
    if (!statement) continue
    let declaration = statement
    if (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') {
      declaration = statement.declaration
    }
    if (!declaration) continue
    if (declaration.type === 'VariableDeclaration' && declaration.kind !== 'var') {
      addBindings(scope, declarationNames(declaration))
    } else if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
      addBindings(scope, declarationNames(declaration))
    }
  }
}

function checkModuleExports(ast) {
  const exports = new Set()
  for (const node of ast.program.body) {
    if (node.type === 'ExportNamedDeclaration') {
      if (node.declaration) {
        for (const name of declarationNames(node.declaration)) exports.add(name)
      }
      for (const specifier of node.specifiers ?? []) {
        if (specifier.exported?.name) exports.add(specifier.exported.name)
        else if (typeof specifier.exported?.value === 'string') exports.add(specifier.exported.value)
      }
    } else if (node.type === 'ExportDefaultDeclaration') {
      exports.add('default')
    } else if (node.type === 'ExportAllDeclaration' && node.exported?.name) {
      exports.add(node.exported.name)
    }
  }
  return exports
}

function checkModule(ast, file, exportsByFile, errors) {
  const references = []
  const programScope = createScope(null, 'program')
  addBindings(programScope, collectVarDeclarationsFromProgram(ast.program))
  for (const statement of ast.program.body) {
    if (statement.type !== 'ImportDeclaration') continue
    for (const specifier of statement.specifiers) {
      if (specifier.local?.name) programScope.names.add(specifier.local.name)
    }
  }

  function report(node, name) {
    errors.push(`${file}:${node.loc?.start?.line ?? 0}: undeclared identifier "${name}"`)
  }

  function hasBinding(scope, name) {
    for (let current = scope; current; current = current.parent) {
      if (current.names.has(name)) return true
    }
    return false
  }

  function use(name, node, scope) {
    if (GLOBALS.has(name)) return
    if (hasBinding(scope, name)) return
    report(node, name)
  }

  function visitPatternDefaults(node, scope) {
    if (!node) return
    if (node.type === 'Identifier') return
    if (node.type === 'ObjectPattern') {
      for (const property of node.properties) {
        if (property.type === 'RestElement') {
          visitPatternDefaults(property.argument, scope)
          continue
        }
        if (property.computed) visit(property.key, scope)
        visitPatternDefaults(property.value, scope)
      }
      return
    }
    if (node.type === 'ArrayPattern') {
      for (const element of node.elements) visitPatternDefaults(element, scope)
      return
    }
    if (node.type === 'AssignmentPattern') {
      visitPatternDefaults(node.left, scope)
      visit(node.right, scope)
      return
    }
    if (node.type === 'RestElement') visitPatternDefaults(node.argument, scope)
  }

  function visitFunction(node, scope) {
    const fnScope = createScope(scope, 'function')
    if (node.id?.name && node.type !== 'FunctionDeclaration') fnScope.names.add(node.id.name)
    const paramNames = []
    for (const param of node.params) patternNames(param, paramNames)
    addBindings(fnScope, paramNames)
    if (node.type !== 'ArrowFunctionExpression') fnScope.names.add('arguments')
    for (const param of node.params) visitPatternDefaults(param, fnScope)
    addBindings(fnScope.varScope, collectFunctionVars(node.body))
    if (node.body?.type === 'BlockStatement') {
      visitBlock(node.body, fnScope)
    } else {
      visit(node.body, fnScope)
    }
  }

  function collectFunctionVars(body) {
    const names = []
    collectVarDeclarations(body, names)
    return names
  }

  function collectVarDeclarationsFromProgram(program) {
    const names = []
    collectVarDeclarations(program, names)
    return names
  }

  function visitBlock(node, scope) {
    const blockScope = createScope(scope, 'block')
    declareLexicalFromStatements(node.body, blockScope)
    addBindings(blockScope.varScope, collectFunctionVars(node.body))
    for (const statement of node.body) visit(statement, blockScope)
  }

  function visit(node, scope) {
    if (!node || typeof node !== 'object') return
    switch (node.type) {
      case 'Program': {
        declareLexicalFromStatements(node.body, programScope)
        for (const statement of node.body) visit(statement, programScope)
        return
      }
      case 'BlockStatement':
        visitBlock(node, scope)
        return
      case 'ExpressionStatement':
        visit(node.expression, scope)
        return
      case 'VariableDeclaration': {
        const target = node.kind === 'var' ? scope.varScope : scope
        addBindings(target, declarationNames(node))
        for (const declarator of node.declarations) {
          visitPatternDefaults(declarator.id, scope)
          visit(declarator.init, scope)
        }
        return
      }
      case 'FunctionDeclaration':
        visitFunction(node, scope)
        return
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        visitFunction(node, scope)
        return
      case 'ReturnStatement':
      case 'ThrowStatement':
        visit(node.argument, scope)
        return
      case 'IfStatement':
        visit(node.test, scope)
        visit(node.consequent, scope)
        visit(node.alternate, scope)
        return
      case 'ForStatement': {
        const loopScope = createScope(scope)
        if (node.init?.type === 'VariableDeclaration') {
          const target = node.init.kind === 'var' ? loopScope.varScope : loopScope
          addBindings(target, declarationNames(node.init))
          for (const declarator of node.init.declarations) {
            visitPatternDefaults(declarator.id, loopScope)
            visit(declarator.init, loopScope)
          }
        } else {
          visit(node.init, loopScope)
        }
        visit(node.test, loopScope)
        visit(node.update, loopScope)
        visit(node.body, loopScope)
        return
      }
      case 'ForInStatement':
      case 'ForOfStatement': {
        const loopScope = createScope(scope)
        if (node.left?.type === 'VariableDeclaration') {
          const target = node.left.kind === 'var' ? loopScope.varScope : loopScope
          addBindings(target, declarationNames(node.left))
          for (const declarator of node.left.declarations) {
            visitPatternDefaults(declarator.id, loopScope)
          }
        } else {
          visit(node.left, loopScope)
        }
        visit(node.right, loopScope)
        visit(node.body, loopScope)
        return
      }
      case 'WhileStatement':
      case 'DoWhileStatement':
        visit(node.test, scope)
        visit(node.body, scope)
        return
      case 'SwitchStatement': {
        const switchScope = createScope(scope)
        visit(node.discriminant, switchScope)
        for (const switchCase of node.cases) declareLexicalFromStatements(switchCase.consequent, switchScope)
        for (const switchCase of node.cases) {
          visit(switchCase.test, switchScope)
          for (const statement of switchCase.consequent) visit(statement, switchScope)
        }
        return
      }
      case 'TryStatement':
        visit(node.block, scope)
        if (node.handler) visit(node.handler, scope)
        visit(node.finalizer, scope)
        return
      case 'CatchClause': {
        const catchScope = createScope(scope)
        const names = []
        patternNames(node.param, names)
        addBindings(catchScope, names)
        visitPatternDefaults(node.param, catchScope)
        visit(node.body, catchScope)
        return
      }
      case 'LabeledStatement':
        visit(node.body, scope)
        return
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'EmptyStatement':
      case 'DebuggerStatement':
      case 'ImportDeclaration':
        return
      case 'ExportNamedDeclaration':
        if (node.declaration) {
          visit(node.declaration, scope)
        } else if (!node.source) {
          for (const specifier of node.specifiers ?? []) {
            if (specifier.local?.name) use(specifier.local.name, specifier.local, scope)
          }
        }
        return
      case 'ExportDefaultDeclaration':
        visit(node.declaration, scope)
        return
      case 'ExportAllDeclaration':
        return
      case 'ClassDeclaration':
      case 'ClassExpression': {
        if (node.type === 'ClassExpression' && node.id?.name) scope.names.add(node.id.name)
        visit(node.superClass, scope)
        const classScope = createScope(scope)
        if (node.id?.name) classScope.names.add(node.id.name)
        for (const element of node.body.body) visit(element, classScope)
        return
      }
      case 'ClassMethod':
      case 'ClassPrivateMethod':
      case 'ObjectMethod':
        if (node.computed) visit(node.key, scope)
        visitFunction(node, scope)
        return
      case 'ClassProperty':
      case 'ClassPrivateProperty':
        if (node.computed) visit(node.key, scope)
        visit(node.value, scope)
        return
      case 'StaticBlock': {
        const staticScope = createScope(scope)
        declareLexicalFromStatements(node.body, staticScope)
        for (const statement of node.body) visit(statement, staticScope)
        return
      }
      case 'Identifier':
        use(node.name, node, scope)
        return
      case 'Literal':
      case 'NumericLiteral':
      case 'StringLiteral':
      case 'BooleanLiteral':
      case 'NullLiteral':
      case 'RegExpLiteral':
      case 'BigIntLiteral':
      case 'Super':
      case 'ThisExpression':
      case 'MetaProperty':
      case 'PrivateName':
      case 'TemplateElement':
        return
      case 'TemplateLiteral':
        for (const expression of node.expressions) visit(expression, scope)
        return
      case 'TaggedTemplateExpression':
        visit(node.tag, scope)
        visit(node.quasi, scope)
        return
      case 'ArrayExpression':
        for (const element of node.elements) visit(element, scope)
        return
      case 'ObjectExpression':
        for (const property of node.properties) {
          if (property.type === 'SpreadElement') {
            visit(property.argument, scope)
            continue
          }
          if (property.computed) visit(property.key, scope)
          if (property.type === 'ObjectMethod') {
            visitFunction(property, scope)
          } else {
            visit(property.value, scope)
          }
        }
        return
      case 'SpreadElement':
        visit(node.argument, scope)
        return
      case 'UnaryExpression':
      case 'UpdateExpression':
      case 'AwaitExpression':
      case 'YieldExpression':
      case 'ArgumentPlaceholder':
        visit(node.argument, scope)
        return
      case 'BinaryExpression':
      case 'LogicalExpression':
      case 'AssignmentExpression':
        visit(node.left, scope)
        visit(node.right, scope)
        return
      case 'ConditionalExpression':
        visit(node.test, scope)
        visit(node.consequent, scope)
        visit(node.alternate, scope)
        return
      case 'SequenceExpression':
        for (const expression of node.expressions) visit(expression, scope)
        return
      case 'MemberExpression':
      case 'OptionalMemberExpression':
        visit(node.object, scope)
        if (node.computed) visit(node.property, scope)
        return
      case 'CallExpression':
      case 'OptionalCallExpression':
      case 'NewExpression':
        visit(node.callee, scope)
        for (const argument of node.arguments) visit(argument, scope)
        return
      case 'ChainExpression':
        visit(node.expression, scope)
        return
      case 'ImportExpression':
        visit(node.source, scope)
        return
      case 'ParenthesizedExpression':
        visit(node.expression, scope)
        return
      case 'ObjectProperty':
        if (node.computed) visit(node.key, scope)
        visit(node.value, scope)
        return
      default:
        errors.push(`${file}:${node.loc?.start?.line ?? 0}: unsupported AST node ${node.type}`)
    }
  }

  visit(ast.program, programScope)

  for (const node of ast.program.body) {
    if (node.type !== 'ImportDeclaration') continue
    if (!node.source.value.startsWith('./')) continue
    const targetPath = path.posix.normalize(path.posix.join(path.posix.dirname(file), node.source.value))
    const targetExports = exportsByFile.get(targetPath)
    if (!targetExports) {
      errors.push(`${file}:${node.loc?.start?.line ?? 0}: missing module ${node.source.value}`)
      continue
    }
    for (const specifier of node.specifiers) {
      if (specifier.type === 'ImportDefaultSpecifier') {
        if (!targetExports.has('default')) {
          errors.push(`${file}:${node.loc?.start?.line ?? 0}: module ${node.source.value} has no default export`)
        }
      } else if (specifier.type === 'ImportSpecifier') {
        const imported = specifier.imported?.name ?? specifier.imported?.value
        if (!targetExports.has(imported)) {
          errors.push(`${file}:${node.loc?.start?.line ?? 0}: module ${node.source.value} has no export "${imported}"`)
        }
      }
    }
  }
  return references
}

export async function checkStaticModules(directory) {
  const entries = (await readdir(directory)).filter((name) => name.endsWith('.js')).sort()
  const errors = []
  const asts = new Map()
  const exportsByFile = new Map()
  for (const name of entries) {
    const file = path.posix.join(directory.replaceAll('\\', '/'), name)
    const source = await readFile(path.join(directory, name), 'utf8')
    let ast
    try {
      ast = parse(source, { sourceType: 'module', plugins: [] })
    } catch (error) {
      errors.push(`${file}: parse error: ${error.message}`)
      continue
    }
    asts.set(file, ast)
    exportsByFile.set(file, checkModuleExports(ast))
  }
  for (const [file, ast] of asts) {
    try {
      checkModule(ast, file, exportsByFile, errors)
    } catch (error) {
      errors.push(`${file}: checker failed: ${error.stack ?? error}`)
    }
  }
  return { files: [...asts.keys()], exportsByFile, errors }
}
