import path from 'node:path'
import { parse } from '@babel/parser'

export function parseModule(code, file, ext = path.extname(file).toLowerCase()) {
  const plugins = ['decorators-legacy']
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') plugins.push('typescript')
  else if (ext === '.tsx') plugins.push('typescript', 'jsx')
  else plugins.push('jsx')
  return parse(code, { sourceType: 'module', plugins, errorRecovery: true, locations: true })
}

export function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node.type !== 'string') return
  visit(node)
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'extra' || key === 'errors' || key === 'comments' || key === 'tokens') continue
    const value = node[key]
    if (value && typeof value === 'object') walk(value, visit)
  }
}

const UNWRAP_TYPES = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ParenthesizedExpression',
])

export function unwrapExpression(node) {
  let current = node
  while (current && UNWRAP_TYPES.has(current.type)) {
    current = current.expression
  }
  return current
}

export function staticString(node) {
  const unwrapped = unwrapExpression(node)
  if (!unwrapped) return null
  if (unwrapped.type === 'StringLiteral') return unwrapped.value
  if (unwrapped.type === 'TemplateLiteral' && unwrapped.expressions.length === 0 && unwrapped.quasis.length === 1) {
    return unwrapped.quasis[0].value.cooked ?? unwrapped.quasis[0].value.raw
  }
  return null
}

export function locOf(node) {
  const loc = node?.loc
  if (!loc) return { line: 1, column: 1 }
  return { line: loc.start.line, column: loc.start.column + 1 }
}

function normalizeJsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/)
  let lastNonEmpty = 0
  for (let i = 0; i < lines.length; i += 1) {
    if (/[^ \t]/.test(lines[i])) lastNonEmpty = i
  }
  let out = ''
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].replace(/\t/g, ' ')
    if (i !== 0) line = line.replace(/^[ ]+/, '')
    if (i !== lines.length - 1) line = line.replace(/[ ]+$/, '')
    if (line) {
      if (i !== lastNonEmpty) line += ' '
      out += line
    }
  }
  return out
}

export function jsxChildrenText(children) {
  let text = ''
  let nonStatic = false
  for (const child of children) {
    if (child.type === 'JSXText') {
      text += normalizeJsxText(child.value)
    } else if (child.type === 'JSXExpressionContainer') {
      if (child.expression.type === 'JSXEmptyExpression') continue
      const value = staticString(child.expression)
      if (value === null) nonStatic = true
      else text += value
    } else if (child.type === 'JSXSpreadChild') {
      nonStatic = true
    } else {
      nonStatic = true
    }
  }
  return { text: text.trim(), nonStatic }
}
