import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { applyMetricsToTtf, metricsPlan } from './metrics.js'

const require = createRequire(import.meta.url)

let subsetModulePromise = null
let fontverterPromise = null
let wasmQueue = Promise.resolve()
const fontDecodeCache = new Map()
const MAX_DECODE_CACHE_ENTRIES = 4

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

function runExclusiveWasm(task) {
  const result = wasmQueue.then(task, task)
  wasmQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function asBuffer(bytes) {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function fontCacheKey(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function decodeTtf(fontBytes) {
  const bytes = fontBytes instanceof Uint8Array ? fontBytes : new Uint8Array(fontBytes)
  const key = fontCacheKey(bytes)
  const cached = fontDecodeCache.get(key)
  if (cached) {
    fontDecodeCache.delete(key)
    fontDecodeCache.set(key, cached)
    return cached
  }
  const pending = (async () => {
    const fontverter = await loadFontverter()
    const ttf = await fontverter.convert(bytes, 'truetype')
    const ttfBytes = ttf instanceof Uint8Array ? ttf : new Uint8Array(ttf)
    return Buffer.from(ttfBytes)
  })()
  fontDecodeCache.set(key, pending)
  try {
    const decoded = await pending
    if (fontDecodeCache.get(key) === pending) {
      fontDecodeCache.set(key, Promise.resolve(decoded))
    }
    while (fontDecodeCache.size > MAX_DECODE_CACHE_ENTRIES) {
      const oldest = fontDecodeCache.keys().next().value
      fontDecodeCache.delete(oldest)
    }
    return decoded
  } catch (error) {
    if (fontDecodeCache.get(key) === pending) fontDecodeCache.delete(key)
    throw error
  }
}

const TAG = (s) =>
  s.split('').reduce((acc, ch) => (acc << 8) + ch.charCodeAt(0), 0)

const NO_LAYOUT_CLOSURE = 0x200
const SUBSET_GLYPHS = 0
const SUBSET_FEATURES = 6

function withMalloc(hb, bytes) {
  const ptr = hb.malloc(bytes.byteLength)
  if (!ptr) throw new Error('harfbuzz malloc returned null')
  new Uint8Array(hb.memory.buffer).set(bytes, ptr)
  return ptr
}

function subsetWithHarfBuzz(hb, ttfBytes, iconData, names) {
  const fontPtr = withMalloc(hb, ttfBytes)
  let blob = 0
  let face = 0
  let input = 0
  let subsetFace = 0
  let resultBlob = 0
  try {
    blob = hb.hb_blob_create(fontPtr, ttfBytes.byteLength, 2, 0, 0)
    if (!blob) throw new Error('harfbuzz blob creation failed')
    face = hb.hb_face_create(blob, 0)
    if (!face) throw new Error('harfbuzz face creation failed')
    hb.hb_blob_destroy(blob)
    blob = 0

    input = hb.hb_subset_input_create_or_fail()
    if (!input) throw new Error('harfbuzz subset input creation failed')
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

    subsetFace = hb.hb_subset_or_fail(face, input)
    if (!subsetFace) throw new Error('harfbuzz subset failed')
    resultBlob = hb.hb_face_reference_blob(subsetFace)
    if (!resultBlob) throw new Error('harfbuzz result blob creation failed')
    const length = hb.hb_blob_get_length(resultBlob)
    const offset = hb.hb_blob_get_data(resultBlob, 0)
    if (length > 0 && !offset) throw new Error('harfbuzz result blob data unavailable')
    return Buffer.from(hb.memory.buffer.slice(offset, offset + length))
  } finally {
    if (resultBlob) hb.hb_blob_destroy(resultBlob)
    if (subsetFace) hb.hb_face_destroy(subsetFace)
    if (input) hb.hb_subset_input_destroy(input)
    if (face) hb.hb_face_destroy(face)
    if (blob) hb.hb_blob_destroy(blob)
    if (fontPtr) hb.free(fontPtr)
  }
}

/**
 * Subset a corrected Material Symbols WOFF2 font to the given icon names.
 * names is an array of ligature texts present in iconData; iconData maps
 * name -> [baseGid, fillGid|null].
 */
export async function subsetFont(fontBytes, iconData, names, metrics) {
  const hb = await loadSubsetModule()
  const ttfBytes = await decodeTtf(fontBytes)
  const resultBytes = await runExclusiveWasm(() =>
    subsetWithHarfBuzz(hb, ttfBytes, iconData, names),
  )
  const transformed = metrics ? asBuffer(applyMetricsToTtf(resultBytes, metrics)) : resultBytes
  const fontverter = await loadFontverter()
  const woff2 = await fontverter.convert(transformed, 'woff2')
  return Buffer.from(woff2)
}

/**
 * Decode a WOFF2 font to TTF and apply metrics without recompressing it.
 * Identity metrics return the original bytes unchanged.
 */
export async function transformFontMetricsToTtf(fontBytes, metrics) {
  if (!metrics || metricsPlan(metrics).identity) return fontBytes
  const ttfBytes = await decodeTtf(fontBytes)
  return asBuffer(applyMetricsToTtf(ttfBytes, metrics))
}

export function clearFontDecodeCache() {
  fontDecodeCache.clear()
}

export function fontDecodeCacheSize() {
  return fontDecodeCache.size
}
