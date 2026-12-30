import test from 'node:test'
import assert from 'node:assert/strict'
import { createDiagnostics } from '../src/diagnostics.js'
import { createTestLogger } from './helpers.js'

test('diagnostics dedupe by error identity and reset per build session', () => {
  const { logger, warnings } = createTestLogger({ warn: true })
  const diagnostics = createDiagnostics({ logger, logLevel: 'warn', warnings: true })
  const loc = { file: '/p/a.jsx', line: 3, column: 5 }
  const unknown = (name, variant) => `"${name}" is not a known icon name for variant "${variant}"; not counted.`
  diagnostics.warn('unknown-literal', unknown('bad_one', 'outlined'), loc)
  diagnostics.warn('unknown-literal', unknown('bad_one', 'outlined'), loc)
  assert.equal(warnings.length, 1)
  diagnostics.warn('unknown-literal', unknown('bad_two', 'outlined'), loc)
  assert.equal(warnings.length, 2)
  diagnostics.warn('unknown-literal', unknown('bad_one', 'sharp'), loc)
  assert.equal(warnings.length, 3)
  diagnostics.warn('unknown-literal', unknown('bad_two', 'outlined'), { file: '/p/a.jsx', line: 9, column: 1 })
  assert.equal(warnings.length, 4)
  diagnostics.reset()
  diagnostics.warn('unknown-literal', unknown('bad_two', 'outlined'), loc)
  assert.equal(warnings.length, 5)
})
