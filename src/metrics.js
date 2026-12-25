const BASE_UPM = 960
const BASE_SCALE = 1.2
const BASE_CENTER_Y = 362
const MIN_UPM = 16
const MAX_UPM = 16384
const SCALE_RANGE = [0.25, 4]
const TARGET_CY_RANGE = [-0.5, 1.5]

export const METRICS_PRESETS = {
  mixed: { scale: 1.2, targetCy: 362 / 960 },
  cjk: { scale: 1.2, targetCy: 365 / 960 },
  latin: { scale: 1.0, targetCy: 345 / 960 },
}

function validateMetricsNumber(name, value, [low, high]) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`fontReducer: metrics.${name} must be a finite number`)
  }
  if (value < low || value > high) {
    throw new Error(
      `fontReducer: metrics.${name} must be between ${low} and ${high}`,
    )
  }
}

function validateNewUpm(scale) {
  const newUpm = Math.round((BASE_UPM * BASE_SCALE) / scale)
  if (!Number.isInteger(newUpm) || newUpm < MIN_UPM || newUpm > MAX_UPM) {
    throw new Error(
      `fontReducer: metrics produces an invalid unitsPerEm (${newUpm}) at scale ${scale}`,
    )
  }
  return newUpm
}

export function normalizeMetricsOption(value) {
  const selected = value === undefined ? 'mixed' : value
  if (typeof selected === 'string') {
    if (!Object.prototype.hasOwnProperty.call(METRICS_PRESETS, selected)) {
      throw new Error(
        `fontReducer: \`metrics\` must be one of ${Object.keys(METRICS_PRESETS).join(', ')} or { scale, targetCy }`,
      )
    }
    const preset = METRICS_PRESETS[selected]
    validateNewUpm(preset.scale)
    return { ...preset }
  }
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) {
    throw new Error(
      `fontReducer: \`metrics\` must be one of ${Object.keys(METRICS_PRESETS).join(', ')} or { scale, targetCy }`,
    )
  }
  const { scale, targetCy } = selected
  validateMetricsNumber('scale', scale, SCALE_RANGE)
  validateMetricsNumber('targetCy', targetCy, TARGET_CY_RANGE)
  validateNewUpm(scale)
  return { scale, targetCy }
}

export function metricsPlan(metrics) {
  const newUpm = validateNewUpm(metrics.scale)
  const targetCenterUnits = Math.round(metrics.targetCy * newUpm)
  const deltaY = targetCenterUnits - BASE_CENTER_Y
  return {
    newUpm,
    targetCenterUnits,
    deltaY,
    identity: newUpm === BASE_UPM && deltaY === 0,
  }
}

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function readTables(bytes) {
  const view = viewOf(bytes)
  const sfnt = view.getUint32(0)
  const numTables = view.getUint16(4)
  const order = []
  const tables = new Map()
  const checksums = new Map()
  for (let index = 0; index < numTables; index += 1) {
    const record = 12 + index * 16
    const tag = String.fromCharCode(
      bytes[record],
      bytes[record + 1],
      bytes[record + 2],
      bytes[record + 3],
    )
    const checksum = view.getUint32(record + 4)
    const offset = view.getUint32(record + 8)
    const length = view.getUint32(record + 12)
    order.push(tag)
    checksums.set(tag, checksum)
    tables.set(tag, bytes.subarray(offset, offset + length))
  }
  return { sfnt, order, tables, checksums }
}

function tableChecksum(bytes) {
  const view = viewOf(bytes)
  const words = bytes.length >>> 2
  let sum = 0
  for (let index = 0; index < words; index += 1) {
    sum = (sum + view.getUint32(index * 4)) >>> 0
  }
  const remainder = bytes.length & 3
  if (remainder !== 0) {
    const base = words * 4
    let tail = 0
    for (let i = 0; i < 4; i += 1) {
      tail = (tail << 8) | (i < remainder ? bytes[base + i] : 0)
    }
    sum = (sum + (tail >>> 0)) >>> 0
  }
  return sum >>> 0
}

function writeTables({ sfnt, order, tables, cachedChecksums = null }) {
  const numTables = order.length
  const entrySelector = Math.floor(Math.log2(numTables))
  const searchRange = 16 * 2 ** entrySelector
  const rangeShift = 16 * numTables - searchRange
  const headerLength = 12 + numTables * 16
  let cursor = headerLength
  const records = []
  let tableSum = 0
  for (const tag of order) {
    const data = tables.get(tag)
    const checksum = cachedChecksums?.get(tag) ?? tableChecksum(data)
    records.push({ tag, data, offset: cursor, checksum })
    tableSum = (tableSum + checksum) >>> 0
    cursor += Math.ceil(data.length / 4) * 4
  }
  const output = new Uint8Array(cursor)
  const view = viewOf(output)
  view.setUint32(0, sfnt)
  view.setUint16(4, numTables)
  view.setUint16(6, searchRange)
  view.setUint16(8, entrySelector)
  view.setUint16(10, rangeShift)
  for (let index = 0; index < records.length; index += 1) {
    const { tag, data, offset, checksum } = records[index]
    const record = 12 + index * 16
    for (let i = 0; i < 4; i += 1) output[record + i] = tag.charCodeAt(i)
    view.setUint32(record + 4, checksum)
    view.setUint32(record + 8, offset)
    view.setUint32(record + 12, data.length)
  }
  const headerChecksum = tableChecksum(output.subarray(0, headerLength))
  const adjustment = (0xb1b0afba - ((headerChecksum + tableSum) >>> 0)) >>> 0
  for (const { data, offset } of records) {
    output.set(data, offset)
  }
  const head = records.find((record) => record.tag === 'head')
  if (head) view.setUint32(head.offset + 8, adjustment)
  return output
}

function parseSkipGlyphIds(cmapBytes) {
  const view = viewOf(cmapBytes)
  const numTables = view.getUint16(2)
  const skip = new Set()
  for (let index = 0; index < numTables; index += 1) {
    const record = 4 + index * 8
    const subtableOffset = view.getUint32(record + 4)
    const format = view.getUint16(subtableOffset)
    if (format === 4) {
      const segCount = view.getUint16(subtableOffset + 6) / 2
      const endCodeOffset = subtableOffset + 14
      const startCodeOffset = endCodeOffset + segCount * 2 + 2
      const idDeltaOffset = startCodeOffset + segCount * 2
      const idRangeOffsetOffset = idDeltaOffset + segCount * 2
      for (let seg = 0; seg < segCount; seg += 1) {
        const start = view.getUint16(startCodeOffset + seg * 2)
        const end = view.getUint16(endCodeOffset + seg * 2)
        if (start > 0xa0) continue
        const idDelta = view.getInt16(idDeltaOffset + seg * 2)
        const idRangeOffset = view.getUint16(idRangeOffsetOffset + seg * 2)
        const last = Math.min(end, 0xa0)
        for (let code = start; code <= last; code += 1) {
          let gid
          if (idRangeOffset === 0) {
            gid = (code + idDelta) & 0xffff
          } else {
            const address =
              idRangeOffsetOffset + seg * 2 + idRangeOffset + (code - start) * 2
            gid = view.getUint16(address)
            if (gid !== 0) gid = (gid + idDelta) & 0xffff
          }
          if (gid > 0) skip.add(gid)
        }
      }
    } else if (format === 12) {
      const groups = view.getUint32(subtableOffset + 12)
      for (let group = 0; group < groups; group += 1) {
        const offset = subtableOffset + 16 + group * 12
        const start = view.getUint32(offset)
        const end = view.getUint32(offset + 4)
        const startGlyph = view.getUint32(offset + 8)
        if (start > 0xa0) continue
        const last = Math.min(end, 0xa0)
        for (let code = start; code <= last; code += 1) {
          skip.add(startGlyph + code - start)
        }
      }
    }
  }
  return skip
}

function encodeGlyphFlags(flags) {
  const encoded = []
  for (let i = 0; i < flags.length; i += 1) {
    let run = 1
    while (i + run < flags.length && flags[i + run] === flags[i] && run < 256) run += 1
    if (run > 1) {
      encoded.push(flags[i] | 0x08, run - 1)
      i += run - 1
    } else {
      encoded.push(flags[i])
    }
  }
  return encoded
}

function yFlagBits(delta) {
  if (delta === 0) return 0x20
  if (delta >= -255 && delta <= 255) return delta >= 0 ? 0x24 : 0x04
  return 0
}

function shiftedSimpleGlyph(source, deltaY) {
  const view = viewOf(source)
  const numberOfContours = view.getInt16(0)
  const endPtsOffset = 10
  const pointCount = view.getUint16(endPtsOffset + (numberOfContours - 1) * 2) + 1
  const instructionLength = view.getUint16(endPtsOffset + numberOfContours * 2)
  const instructionStart = 12 + numberOfContours * 2
  const flagsStart = instructionStart + instructionLength
  const flags = new Array(pointCount)
  let cursor = flagsStart
  let point = 0
  while (point < pointCount) {
    if (cursor >= source.length) throw new Error('truncated glyph flags')
    const byte = source[cursor]
    cursor += 1
    const flag = byte & ~0x08
    flags[point] = flag
    point += 1
    if (byte & 0x08) {
      if (cursor >= source.length) throw new Error('truncated glyph repeat')
      const repeat = source[cursor]
      cursor += 1
      if (point + repeat > pointCount) throw new Error('glyph repeat overflows points')
      for (let i = 0; i < repeat; i += 1) flags[point++] = flag
    }
  }
  const xStart = cursor
  for (let i = 0; i < pointCount; i += 1) {
    const flag = flags[i]
    if (flag & 0x02) cursor += 1
    else if (!(flag & 0x10)) cursor += 2
  }
  const xEnd = cursor
  if (xEnd > source.length) throw new Error('truncated glyph x coordinates')
  let yCursor = xEnd
  let firstY = 0
  const firstFlag = flags[0]
  if (firstFlag & 0x04) {
    if (yCursor >= source.length) throw new Error('truncated glyph y coordinate')
    const byte = source[yCursor]
    yCursor += 1
    firstY = firstFlag & 0x20 ? byte : -byte
  } else if (!(firstFlag & 0x20)) {
    if (yCursor + 2 > source.length) throw new Error('truncated glyph y coordinate')
    firstY = view.getInt16(yCursor)
    yCursor += 2
  }
  const yFirstEnd = yCursor
  for (let i = 1; i < pointCount; i += 1) {
    const flag = flags[i]
    if (flag & 0x04) yCursor += 1
    else if (!(flag & 0x20)) yCursor += 2
  }
  const yEnd = yCursor
  if (yEnd > source.length) throw new Error('truncated glyph y coordinates')

  const shiftedY = firstY + deltaY
  const nextFlags = flags.slice()
  nextFlags[0] = (firstFlag & ~(0x04 | 0x20)) | yFlagBits(shiftedY)
  const encodedFlags = encodeGlyphFlags(nextFlags)
  const firstYBytes = []
  if (nextFlags[0] & 0x04) {
    firstYBytes.push(Math.abs(shiftedY))
  } else if (!(nextFlags[0] & 0x20)) {
    const unsigned = shiftedY < 0 ? shiftedY + 0x10000 : shiftedY
    firstYBytes.push((unsigned >> 8) & 0xff, unsigned & 0xff)
  }

  const prefix = new Uint8Array(flagsStart)
  prefix.set(source.subarray(0, flagsStart))
  const prefixView = viewOf(prefix)
  prefixView.setInt16(4, prefixView.getInt16(4) + deltaY)
  prefixView.setInt16(8, prefixView.getInt16(8) + deltaY)

  const xBytes = source.subarray(xStart, xEnd)
  const yRest = source.subarray(yFirstEnd, yEnd)
  const chunk = new Uint8Array(
    prefix.length + encodedFlags.length + xBytes.length + firstYBytes.length + yRest.length,
  )
  let offset = 0
  chunk.set(prefix, offset)
  offset += prefix.length
  chunk.set(encodedFlags, offset)
  offset += encodedFlags.length
  chunk.set(xBytes, offset)
  offset += xBytes.length
  chunk.set(firstYBytes, offset)
  offset += firstYBytes.length
  chunk.set(yRest, offset)
  return chunk
}

function align4(length) {
  return (length + 3) & ~3
}

export function applyMetricsToTtf(ttfBytes, metrics) {
  const plan = metricsPlan(metrics)
  if (plan.identity) return ttfBytes
  const parsed = readTables(ttfBytes)
  const tables = new Map(parsed.tables)
  const cachedChecksums = new Map(parsed.checksums)
  for (const tag of ['head', 'hhea', 'OS/2']) cachedChecksums.delete(tag)
  const head = tables.get('head')
  const hhea = tables.get('hhea')
  const os2 = tables.get('OS/2')
  const maxp = tables.get('maxp')
  const loca = tables.get('loca')
  const glyf = tables.get('glyf')
  const cmap = tables.get('cmap')
  if (!head || !hhea || !os2 || !maxp || !loca || !glyf || !cmap) {
    throw new Error('fontReducer: font is missing required TrueType tables')
  }

  const headCopy = new Uint8Array(head)
  const hheaCopy = new Uint8Array(hhea)
  const os2Copy = new Uint8Array(os2)
  const headView = viewOf(headCopy)
  headView.setUint32(8, 0)
  const hheaView = viewOf(hheaCopy)
  const os2View = viewOf(os2Copy)
  const numGlyphs = viewOf(maxp).getUint16(4)
  const deltaY = plan.deltaY

  headView.setUint16(18, plan.newUpm)
  hheaView.setInt16(4, 842 + deltaY)
  hheaView.setInt16(6, -118 + deltaY)
  hheaView.setInt16(8, 0)
  os2View.setInt16(68, 842 + deltaY)
  os2View.setInt16(70, -118 + deltaY)
  os2View.setInt16(72, 0)
  os2View.setUint16(74, Math.max(0, 968 + deltaY))
  os2View.setUint16(76, Math.max(0, 231 - deltaY))
  os2View.setInt16(86, Math.max(0, plan.targetCenterUnits * 2))
  os2View.setInt16(88, Math.max(0, plan.targetCenterUnits * 2))

  if (deltaY !== 0) {
    const skipGids = parseSkipGlyphIds(cmap)
    const longLoca = headView.getInt16(50) === 1
    const locaView = viewOf(loca)
    const offsets = new Uint32Array(numGlyphs + 1)
    for (let gid = 0; gid <= numGlyphs; gid += 1) {
      offsets[gid] = longLoca
        ? locaView.getUint32(gid * 4)
        : locaView.getUint16(gid * 2) * 2
    }
    const glyphChunks = new Array(numGlyphs)
    const newOffsets = new Uint32Array(numGlyphs + 1)
    let cursor = 0
    let yMin = null
    let yMax = null
    for (let gid = 0; gid < numGlyphs; gid += 1) {
      newOffsets[gid] = cursor
      const source = glyf.subarray(offsets[gid], offsets[gid + 1])
      let chunk = source
      let shifted = false
      if (source.length >= 10) {
        const sourceView = viewOf(source)
        const contours = sourceView.getInt16(0)
        const glyphYMin = sourceView.getInt16(4)
        const glyphYMax = sourceView.getInt16(8)
        if (contours > 0 && gid !== 0 && !skipGids.has(gid)) {
          try {
            chunk = shiftedSimpleGlyph(source, deltaY)
            shifted = true
          } catch {
            chunk = source
            shifted = false
          }
        }
        const shiftedMin = shifted ? glyphYMin + deltaY : glyphYMin
        const shiftedMax = shifted ? glyphYMax + deltaY : glyphYMax
        yMin = yMin === null ? shiftedMin : Math.min(yMin, shiftedMin)
        yMax = yMax === null ? shiftedMax : Math.max(yMax, shiftedMax)
      }
      glyphChunks[gid] = chunk
      cursor += align4(chunk.length)
    }
    newOffsets[numGlyphs] = cursor
    const newGlyf = new Uint8Array(cursor)
    for (let gid = 0; gid < numGlyphs; gid += 1) {
      const chunk = glyphChunks[gid]
      if (chunk.length > 0) newGlyf.set(chunk, newOffsets[gid])
    }
    const newLoca = new Uint8Array((numGlyphs + 1) * 4)
    const newLocaView = viewOf(newLoca)
    for (let gid = 0; gid <= numGlyphs; gid += 1) {
      newLocaView.setUint32(gid * 4, newOffsets[gid])
    }
    headView.setInt16(50, 1)
    if (yMin !== null && yMax !== null) {
      headView.setInt16(38, yMin)
      headView.setInt16(42, yMax)
    }
    tables.set('glyf', newGlyf)
    tables.set('loca', newLoca)
    cachedChecksums.delete('glyf')
    cachedChecksums.delete('loca')
  }

  tables.set('head', headCopy)
  tables.set('hhea', hheaCopy)
  tables.set('OS/2', os2Copy)
  return writeTables({
    sfnt: parsed.sfnt,
    order: parsed.order,
    tables,
    cachedChecksums,
  })
}
