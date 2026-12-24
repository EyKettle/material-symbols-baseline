import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { applyMetricsToTtf, metricsPlan } from './metrics.js'

const require = createRequire(import.meta.url)

let subsetModulePromise = null
let fontverterPromise = null

async function loadSubsetModule() {
  subsetModulePromise ??= (async () => {
    const wasmPath = require.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm')
    const wasm = await readFile(wasmPath)
    const { instance } = await WebAssembly.instantiate(wasm)
    const hb = instance.exports
    hb._initialize?.()
    return hb
  })()
  return subsetModulePromise
}

async function loadFontverter() {
  fontverterPromise ??= import('fontverter').then((mod) => mod.default ?? mod)
  return fontverterPromise
}

const TAG = (s) =>
  s.split('').reduce((acc, ch) => (acc << 8) + ch.charCodeAt(0), 0)

const NO_LAYOUT_CLOSURE = 0x200
const SUBSET_GLYPHS = 0
const SUBSET_FEATURES = 6

function withMalloc(hb, bytes) {
  const ptr = hb.malloc(bytes.byteLength)
  new Uint8Array(hb.memory.buffer).set(bytes, ptr)
  return ptr
}

/**
 * Subset a corrected Material Symbols WOFF2 font to the given icon names.
 * names is an array of ligature texts present in iconData; iconData maps
 * name -> [baseGid, fillGid|null].
 */
export async function subsetFont(fontBytes, iconData, names, metrics) {
  const hb = await loadSubsetModule()
  const fontverter = await loadFontverter()
  const ttf = await fontverter.convert(fontBytes, 'truetype')
  const ttfBytes = ttf instanceof Uint8Array ? ttf : new Uint8Array(ttf)

  const fontPtr = withMalloc(hb, ttfBytes)
  const blob = hb.hb_blob_create(fontPtr, ttfBytes.byteLength, 2, 0, 0)
  const face = hb.hb_face_create(blob, 0)
  hb.hb_blob_destroy(blob)

  const input = hb.hb_subset_input_create_or_fail()
  try {
    const features = hb.hb_subset_input_set(input, SUBSET_FEATURES)
    hb.hb_set_clear(features)
    hb.hb_set_add(features, TAG('rlig'))
    hb.hb_set_add(features, TAG('rclt'))

    const flags = hb.hb_subset_input_get_flags(input)
    hb.hb_subset_input_set_flags(input, flags | NO_LAYOUT_CLOSURE)

    const unicodes = hb.hb_subset_input_unicode_set(input)
    const glyphs = hb.hb_subset_input_set(input, SUBSET_GLYPHS)
    const sorted = [...new Set(names)].sort()
    for (const name of sorted) {
      const entry = iconData[name]
      if (!entry) throw new Error(`Unknown icon: ${name}`)
      const [baseGid, fillGid] = entry
      hb.hb_set_add(glyphs, baseGid)
      if (fillGid !== null && fillGid !== undefined) hb.hb_set_add(glyphs, fillGid)
      for (const ch of name) hb.hb_set_add(unicodes, ch.codePointAt(0))
    }

    const subsetFace = hb.hb_subset_or_fail(face, input)
    if (!subsetFace) throw new Error('harfbuzz subset failed')
    try {
      const resultBlob = hb.hb_face_reference_blob(subsetFace)
      const length = hb.hb_blob_get_length(resultBlob)
      const offset = hb.hb_blob_get_data(resultBlob, 0)
      const resultBytes = Buffer.from(hb.memory.buffer.slice(offset, offset + length))
      const transformed = metrics ? Buffer.from(applyMetricsToTtf(resultBytes, metrics)) : resultBytes
      const woff2 = await fontverter.convert(transformed, 'woff2')
      return Buffer.from(woff2)
    } finally {
      // no explicit blob destroy export is guaranteed; face ownership keeps blob alive
    }
  } finally {
    hb.hb_subset_input_destroy(input)
    hb.hb_face_destroy(face)
    hb.free(fontPtr)
  }
}

/**
 * Decode a WOFF2 font to TTF and apply metrics without recompressing it.
 * Identity metrics return the original bytes unchanged.
 */
export async function transformFontMetricsToTtf(fontBytes, metrics) {
  if (!metrics || metricsPlan(metrics).identity) return fontBytes
  const fontverter = await loadFontverter()
  const ttf = await fontverter.convert(fontBytes, 'truetype')
  const ttfBytes = ttf instanceof Uint8Array ? ttf : new Uint8Array(ttf)
  return Buffer.from(applyMetricsToTtf(ttfBytes, metrics))
}
