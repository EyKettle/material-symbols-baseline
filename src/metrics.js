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
  for (let index = 0; index < numTables; index += 1) {
    const record = 12 + index * 16
    const tag = String.fromCharCode(
      bytes[record],
      bytes[record + 1],
      bytes[record + 2],
      bytes[record + 3],
    )
    const offset = view.getUint32(record + 8)
    const length = view.getUint32(record + 12)
    order.push(tag)
    tables.set(tag, bytes.slice(offset, offset + length))
  }
  return { sfnt, order, tables }
}

function tableChecksum(bytes) {
  let sum = 0
  const paddedLength = Math.ceil(bytes.length / 4) * 4
  for (let offset = 0; offset < paddedLength; offset += 4) {
    let word = 0
    for (let i = 0; i < 4; i += 1) {
      const index = offset + i
      word = (word << 8) | (index < bytes.length ? bytes[index] : 0)
    }
    sum = (sum + (word >>> 0)) >>> 0
  }
  return sum >>> 0
}

function writeTables({ sfnt, order, tables }) {
  const numTables = order.length
  const entrySelector = Math.floor(Math.log2(numTables))
  const searchRange = 16 * 2 ** entrySelector
  const rangeShift = 16 * numTables - searchRange
  const headerLength = 12 + numTables * 16
  let cursor = headerLength
  const records = []
  for (const tag of order) {
    const data = tables.get(tag)
    const offset = cursor
    records.push({ tag, data, offset, checksum: tableChecksum(data) })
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
    output.set(data, offset)
  }
  const head = records.find((record) => record.tag === 'head')
  if (head) {
    view.setUint32(head.offset + 8, 0)
    let sum = 0
    for (let offset = 0; offset < output.length; offset += 4) {
      sum = (sum + view.getUint32(offset)) >>> 0
    }
    view.setUint32(head.offset + 8, (0xb1b0afba - sum) >>> 0)
  }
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

function decodeSimpleGlyph(data) {
  if (data.length === 0) return null
  const view = viewOf(data)
  const numberOfContours = view.getInt16(0)
  if (numberOfContours <= 0) return null
  const endPts = []
  for (let i = 0; i < numberOfContours; i += 1) {
    endPts.push(view.getUint16(10 + i * 2))
  }
  const pointCount = endPts[endPts.length - 1] + 1
  const instructionLength = view.getUint16(10 + numberOfContours * 2)
  const instructionStart = 12 + numberOfContours * 2
  const instructions = data.slice(instructionStart, instructionStart + instructionLength)
  let cursor = instructionStart + instructionLength
  const flags = []
  while (flags.length < pointCount) {
    const flag = data[cursor]
    cursor += 1
    flags.push(flag)
    if (flag & 0x08) {
      const repeat = data[cursor]
      cursor += 1
      for (let i = 0; i < repeat; i += 1) flags.push(flag)
    }
  }
  const xs = []
  let x = 0
  for (let i = 0; i < pointCount; i += 1) {
    const flag = flags[i]
    let delta = 0
    if (flag & 0x02) {
      const byte = data[cursor]
      cursor += 1
      delta = flag & 0x10 ? byte : -byte
    } else if (!(flag & 0x10)) {
      delta = view.getInt16(cursor)
      cursor += 2
    }
    x += delta
    xs.push(x)
  }
  const ys = []
  let y = 0
  for (let i = 0; i < pointCount; i += 1) {
    const flag = flags[i]
    let delta = 0
    if (flag & 0x04) {
      const byte = data[cursor]
      cursor += 1
      delta = flag & 0x20 ? byte : -byte
    } else if (!(flag & 0x20)) {
      delta = view.getInt16(cursor)
      cursor += 2
    }
    y += delta
    ys.push(y)
  }
  return {
    numberOfContours,
    xMin: view.getInt16(2),
    yMin: view.getInt16(4),
    xMax: view.getInt16(6),
    yMax: view.getInt16(8),
    endPts,
    instructions,
    onCurve: flags.map((flag) => (flag & 0x01) !== 0),
    xs,
    ys,
  }
}

function encodeSimpleGlyph(glyph, deltaY) {
  const xs = glyph.xs
  const ys = glyph.ys.map((value) => value + deltaY)
  const flags = []
  const xDeltas = []
  const yDeltas = []
  let previousX = 0
  let previousY = 0
  for (let i = 0; i < xs.length; i += 1) {
    const xDelta = xs[i] - previousX
    const yDelta = ys[i] - previousY
    previousX = xs[i]
    previousY = ys[i]
    xDeltas.push(xDelta)
    yDeltas.push(yDelta)
    let flag = glyph.onCurve[i] ? 0x01 : 0
    if (xDelta === 0) flag |= 0x10
    else if (xDelta >= -255 && xDelta <= 255) {
      flag |= 0x02
      if (xDelta >= 0) flag |= 0x10
    }
    if (yDelta === 0) flag |= 0x20
    else if (yDelta >= -255 && yDelta <= 255) {
      flag |= 0x04
      if (yDelta >= 0) flag |= 0x20
    }
    flags.push(flag)
  }
  const encodedFlags = []
  for (let i = 0; i < flags.length; i += 1) {
    let run = 1
    while (i + run < flags.length && flags[i + run] === flags[i] && run < 256) run += 1
    if (run > 1) {
      encodedFlags.push(flags[i] | 0x08, run - 1)
      i += run - 1
    } else {
      encodedFlags.push(flags[i])
    }
  }
  const bytes = []
  const pushUint16 = (value) => bytes.push((value >> 8) & 0xff, value & 0xff)
  const pushInt16 = (value) => {
    const unsigned = value < 0 ? value + 0x10000 : value
    pushUint16(unsigned)
  }
  pushInt16(glyph.numberOfContours)
  pushInt16(glyph.xMin)
  pushInt16(glyph.yMin + deltaY)
  pushInt16(glyph.xMax)
  pushInt16(glyph.yMax + deltaY)
  for (const point of glyph.endPts) pushUint16(point)
  pushUint16(glyph.instructions.length)
  for (const byte of glyph.instructions) bytes.push(byte)
  for (const byte of encodedFlags) bytes.push(byte)
  for (let i = 0; i < xDeltas.length; i += 1) {
    const delta = xDeltas[i]
    const flag = flags[i]
    if (flag & 0x02) bytes.push(Math.abs(delta))
    else if (!(flag & 0x10)) pushInt16(delta)
  }
  for (let i = 0; i < yDeltas.length; i += 1) {
    const delta = yDeltas[i]
    const flag = flags[i]
    if (flag & 0x04) bytes.push(Math.abs(delta))
    else if (!(flag & 0x20)) pushInt16(delta)
  }
  return Uint8Array.from(bytes)
}

function align4(length) {
  return (length + 3) & ~3
}

export function applyMetricsToTtf(ttfBytes, metrics) {
  const plan = metricsPlan(metrics)
  if (plan.identity) return ttfBytes
  const parsed = readTables(ttfBytes)
  const tables = new Map(parsed.tables)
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

  const headCopy = head.slice()
  const hheaCopy = hhea.slice()
  const os2Copy = os2.slice()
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
    const offsets = []
    for (let gid = 0; gid <= numGlyphs; gid += 1) {
      offsets.push(
        longLoca ? locaView.getUint32(gid * 4) : locaView.getUint16(gid * 2) * 2,
      )
    }
    const glyphChunks = []
    const newOffsets = []
    let cursor = 0
    let yMin = null
    let yMax = null
    for (let gid = 0; gid < numGlyphs; gid += 1) {
      newOffsets.push(cursor)
      const source = glyf.slice(offsets[gid], offsets[gid + 1])
      let chunk = source
      if (source.length >= 10) {
        const sourceView = viewOf(source)
        const contours = sourceView.getInt16(0)
        const glyphYMin = sourceView.getInt16(4)
        const glyphYMax = sourceView.getInt16(8)
        if (contours > 0 && gid !== 0 && !skipGids.has(gid)) {
          const glyph = decodeSimpleGlyph(source)
          if (glyph) chunk = encodeSimpleGlyph(glyph, deltaY)
        }
        const shiftedMin = chunk === source ? glyphYMin : glyphYMin + deltaY
        const shiftedMax = chunk === source ? glyphYMax : glyphYMax + deltaY
        yMin = yMin === null ? shiftedMin : Math.min(yMin, shiftedMin)
        yMax = yMax === null ? shiftedMax : Math.max(yMax, shiftedMax)
      }
      const paddedLength = align4(chunk.length)
      const padded = new Uint8Array(paddedLength)
      padded.set(chunk)
      glyphChunks.push(padded)
      cursor += paddedLength
    }
    newOffsets.push(cursor)
    const newGlyf = new Uint8Array(cursor)
    let glyphCursor = 0
    for (const chunk of glyphChunks) {
      newGlyf.set(chunk, glyphCursor)
      glyphCursor += chunk.length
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
  }

  tables.set('head', headCopy)
  tables.set('hhea', hheaCopy)
  tables.set('OS/2', os2Copy)
  return writeTables({
    sfnt: parsed.sfnt,
    order: parsed.order,
    tables,
  })
}
