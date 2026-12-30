import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'vite'
import fontReducer from '../../src/index.js'
import { makeBuildProject, listDist, createTestLogger } from '../helpers.js'

test('HTML style blocks and SFC style and script queries are rewritten and scanned', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'index.html'),
      '<!doctype html><html><head><style>@import "material-symbols-baseline/rounded.css";</style></head><body><script type="module" src="/src/main.jsx"></script></body></html>',
    )
    await writeFile(
      path.join(dir, 'src', 'main.jsx'),
      `import 'material-symbols-baseline/outlined.css'
import './App.vue?vue&type=style&index=0&lang.css'
import script from './App.vue?vue&type=script&lang.ts'
export const a = script
`,
    )
    const sfcPlugin = {
      name: 'fake-sfc',
      resolveId(source) {
        if (!source.includes('App.vue')) return null
        const query = source.includes('?') ? source.slice(source.indexOf('?')) : ''
        return path.join(dir, 'src', 'App.vue') + query
      },
      load(id) {
        if (id.includes('type=style')) return `@import "material-symbols-baseline/outlined.css";\n.vue{color:red}`
        if (id.includes('type=script')) {
          return `import { icon } from 'material-symbols-baseline'\nexport default icon('home')`
        }
        return null
      },
    }
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true })
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [sfcPlugin, fontReducer({ root: 'src', logLevel: 'info' })],
    })
    const files = await listDist(dir)
    const woff = Object.keys(files).filter((name) => name.endsWith('.woff2'))
    assert.equal(woff.length, 2)
    const outlined = woff.find((name) => name.startsWith('material-symbols-outlined-'))
    const rounded = woff.find((name) => name.startsWith('material-symbols-rounded-'))
    assert.ok(outlined && rounded)
    assert.ok(files[outlined].byteLength > 844 && files[outlined].byteLength < 10000)
    assert.ok(files[rounded].byteLength > 0 && files[rounded].byteLength < 2000)
    const html = await readFile(path.join(dir, 'dist', 'index.html'), 'utf8')
    assert.match(html, new RegExp(`/assets/${rounded}`))
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 1 icon(s)')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('build counts icons from every inline module script in HTML', async () => {
  const dir = await makeBuildProject()
  try {
    await writeFile(
      path.join(dir, 'index.html'),
      `<!doctype html><html><body>
<script type="module">
import 'material-symbols-baseline/outlined.css'
import { icon } from 'material-symbols-baseline'
globalThis.a = icon('home')
</script>
<script type="module">
import { icon } from 'material-symbols-baseline'
globalThis.b = icon('search')
</script>
</body></html>
`,
    )
    const { logger, warnings, infos } = createTestLogger({ warn: true, info: true, warnOnce: true, infoOnce: true })
    await build({
      root: dir,
      logLevel: 'silent',
      customLogger: logger,
      plugins: [fontReducer({ root: 'src', logLevel: 'info' })],
    })
    assert.equal(warnings.length, 0)
    assert.ok(infos.some((line) => line.includes('variant "outlined": 2 icon(s), 0 fallback count(s).')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
