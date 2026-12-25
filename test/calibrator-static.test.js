import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { realpathSync } from 'node:fs'

const repoRoot = realpathSync.native(path.resolve(import.meta.dirname, '..'))
const checkerUrl = pathToFileURL(
  path.join(repoRoot, 'tools', 'calibrator', 'tests', 'static_modules_check.mjs'),
).href
const { checkStaticModules } = await import(checkerUrl)

test('calibrator static modules declare every referenced identifier and import valid exports', async () => {
  const directory = path.join(repoRoot, 'tools', 'calibrator', 'static')
  const result = await checkStaticModules(directory)
  assert.deepEqual(result.errors, [])
  assert.ok(result.files.length >= 15)
})

test('static module checker reports undeclared identifiers and missing exports', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'msb-static-check-'))
  try {
    await writeFile(
      path.join(directory, 'a.js'),
      `export const present = 1;\nexport function run() { return missingName; }\n`,
    )
    await writeFile(
      path.join(directory, 'b.js'),
      `import { absent, present } from './a.js';\nexport const value = present + ghost;\n`,
    )
    const result = await checkStaticModules(directory)
    const text = result.errors.join('\n')
    assert.match(text, /undeclared identifier "missingName"/)
    assert.match(text, /undeclared identifier "ghost"/)
    assert.match(text, /module \.\/a\.js has no export "absent"/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
