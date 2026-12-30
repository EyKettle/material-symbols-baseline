import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRequestId, probeKeyFor, stripQuery } from '../../src/scanner/request-id.js'
import { toPosixPath } from '../../src/paths.js'
import path from 'node:path'

test('request ids keep SFC script language suffixes and strip queries', () => {
  assert.deepEqual(parseRequestId('/p/App.vue?vue&type=script&lang.ts'), { file: '/p/App.vue', ext: '.ts' })
  assert.deepEqual(parseRequestId('/p/App.vue?vue&type=script&lang.tsx'), { file: '/p/App.vue', ext: '.tsx' })
  assert.deepEqual(parseRequestId('/p/App.vue?vue&type=script&lang.js'), { file: '/p/App.vue', ext: '.js' })
  assert.deepEqual(parseRequestId('/p/a.ts?commonjs-proxy'), { file: '/p/a.ts', ext: '.ts' })
  assert.deepEqual(parseRequestId('/p/a.mjs?import&v=abc'), { file: '/p/a.mjs', ext: '.mjs' })
  assert.equal(stripQuery('/p/a.ts?v=1&lang.ts'), '/p/a.ts')
  assert.equal(stripQuery('/p/a.ts'), '/p/a.ts')
})

test('probe keys strip cache busting queries and keep SFC sub-request markers', () => {
  const mainFile = toPosixPath(path.resolve('/p/src/main.jsx'))
  const vueFile = toPosixPath(path.resolve('/p/App.vue'))
  const htmlFile = toPosixPath(path.resolve('/p/index.html'))
  assert.equal(probeKeyFor('/p/src/main.jsx'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?v=abc123'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?t=1700000000000'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?import&v=abc'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?direct&t=123'), mainFile)
  assert.equal(probeKeyFor('/p/src/main.jsx?v=1&v=2'), mainFile)
  assert.equal(probeKeyFor('/p//src/./main.jsx?v=1'), mainFile)
  assert.equal(
    probeKeyFor('/p/App.vue?vue&type=script&lang.ts&t=123'),
    `${vueFile}?lang.ts&type=script&vue`,
  )
  assert.equal(
    probeKeyFor('/p/App.vue?vue&type=style&index=0&lang.css'),
    `${vueFile}?index=0&lang.css&type=style&vue`,
  )
  assert.equal(
    probeKeyFor('/p/index.html?html-proxy&index=0.js'),
    `${htmlFile}?html-proxy&index=0.js`,
  )
  assert.notEqual(
    probeKeyFor('/p/App.vue?vue&type=script&lang.ts'),
    probeKeyFor('/p/App.vue?vue&type=script&setup=true&lang.ts'),
  )
})
