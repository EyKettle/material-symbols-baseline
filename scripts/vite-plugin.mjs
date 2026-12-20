// Vite plugin: subset the corrected icon font by glyph ID at build time,
// preserving variable axes (FILL/GRAD/opsz/wght) and ligatures (rlig/rclt).
// Dev mode serves the full corrected font so any icon can be tried.
//
// Dependencies: harfbuzzjs, fontverter
import { readFile, readdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const fontverter = require('fontverter')

async function scanIcons(srcDir, pattern) {
  const icons = new Set()
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
        const text = await readFile(path, 'utf8')
        for (const match of text.matchAll(pattern)) icons.add(match[1])
      }
    }
  }
  await walk(srcDir)
  return [...icons]
}

async function subset(fontPath, glyphMapPath, icons) {
  const glyphMap = JSON.parse(await readFile(glyphMapPath, 'utf8'))
  const { instance: { exports: hb } } = await WebAssembly.instantiate(
    await readFile(require.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm')))
  hb._initialize()
  const heap = () => new Uint8Array(hb.memory.buffer)
  const buf = await fontverter.convert(await readFile(fontPath), 'truetype')
  const input = hb.hb_subset_input_create_or_fail()
  const fontBuffer = hb.malloc(buf.byteLength)
  heap().set(new Uint8Array(buf), fontBuffer)
  const blob = hb.hb_blob_create(fontBuffer, buf.byteLength, 2, 0, 0)
  const face = hb.hb_face_create(blob, 0)
  hb.hb_blob_destroy(blob)
  const TAG = s => s.split('').reduce((a, c) => (a << 8) + c.charCodeAt(0), 0)
  // Material Symbols ligatures live in rlig/rclt, not liga.
  const feats = hb.hb_subset_input_set(input, 6)
  hb.hb_set_clear(feats)
  hb.hb_set_add(feats, TAG('rlig'))
  hb.hb_set_add(feats, TAG('rclt'))
  // NO_LAYOUT_CLOSURE: without it, text-based closure drags in every
  // icon composed of the same letters.
  hb.hb_subset_input_set_flags(input, hb.hb_subset_input_get_flags(input) | 0x200)
  const unicodes = hb.hb_subset_input_unicode_set(input)
  for (const c of icons.join('')) hb.hb_set_add(unicodes, c.codePointAt(0))
  const glyphs = hb.hb_subset_input_set(input, 0)
  for (const icon of icons) {
    const gid = glyphMap[icon]
    if (gid === undefined) throw new Error(`unknown icon: ${icon}`)
    hb.hb_set_add(glyphs, gid)
  }
  const face2 = hb.hb_subset_or_fail(face, input)
  if (!face2) throw new Error('harfbuzz subset failed')
  const result = hb.hb_face_reference_blob(face2)
  const offset = hb.hb_blob_get_data(result, 0)
  const len = hb.hb_blob_get_length(result)
  return fontverter.convert(Buffer.from(heap().slice(offset, offset + len)), 'woff2')
}

export function iconFont({ srcDir, fontPath, glyphMapPath, pattern = /<Icon[^>]*\bid="([^"]+)"/g }) {
  let cached
  return {
    name: 'material-symbols-baseline',
    configureServer(server) {
      server.middlewares.use('/assets/icon-font.woff2', (req, res) => {
        res.setHeader('Content-Type', 'font/woff2')
        createReadStream(fontPath).pipe(res)
      })
    },
    async buildStart() {
      if (this.environment?.mode === 'dev') return
      cached ??= (async () => {
        const icons = await scanIcons(srcDir, pattern)
        const woff2 = await subset(fontPath, glyphMapPath, icons)
        console.log(`[icon-font] ${icons.length} icons, ${woff2.length} bytes`)
        return woff2
      })()
      this.emitFile({ type: 'asset', fileName: 'assets/icon-font.woff2', source: await cached })
    },
  }
}
