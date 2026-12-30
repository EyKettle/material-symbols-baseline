import test from 'node:test'
import assert from 'node:assert/strict'
import { parseModule, staticString, walk } from '../../src/scanner/ast.js'

test('staticString unwraps TypeScript assertions', () => {
  const code = `
    export const a = 'home' as const
    export const b = 'search'!
    export const c = 'menu' satisfies string
    export const d = <string>'settings'
    export const e = ('delete')
    export const f = 'x' as string
  `
  const ast = parseModule(code, 'a.ts')
  const values = []
  walk(ast.program, (node) => {
    if (node.type === 'VariableDeclarator' && node.init) {
      values.push(staticString(node.init))
    }
  })
  assert.deepEqual(values, ['home', 'search', 'menu', 'settings', 'delete', 'x'])
})
