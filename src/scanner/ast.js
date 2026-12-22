import path from 'node:path'
import { parse } from '@babel/parser'

export function parseModule(code, file) {
  const ext = path.extname(file).toLowerCase()
  const plugins = []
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

export function staticString(node) {
  if (!node) return null
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw
  }
  if (
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'TSTypeAssertion' ||
    node.type === 'ParenthesizedExpression'
  ) {
    return staticString(node.expression)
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

export function jsxAttributeValue(attr) {
  if (!attr || attr.type !== 'JSXAttribute') return { present: false }
  if (attr.value === null) return { present: true, nonStatic: true, value: null }
  if (attr.value.type === 'StringLiteral') return { present: true, nonStatic: false, value: attr.value.value }
  if (attr.value.type === 'JSXExpressionContainer') {
    const value = staticString(attr.value.expression)
    if (value === null) return { present: true, nonStatic: true, value: null }
    return { present: true, nonStatic: false, value }
  }
  return { present: true, nonStatic: true, value: null }
}

export function findJsxAttribute(element, name) {
  for (const attr of element.openingElement.attributes) {
    if (attr.type === 'JSXAttribute' && attr.name.type === 'JSXIdentifier' && attr.name.name === name) {
      return attr
    }
  }
  return null
}
