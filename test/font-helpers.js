import fontverter from 'fontverter'

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

export async function toTtf(woff2Bytes) {
  return Buffer.from(await fontverter.convert(Buffer.from(woff2Bytes), 'truetype'))
}

export function parseTableDirectory(ttfBytes) {
  const bytes = Buffer.from(ttfBytes)
  const view = viewOf(bytes)
  const numTables = view.getUint16(4)
  const tables = new Map()
  for (let index = 0; index < numTables; index += 1) {
    const record = 12 + index * 16
    const tag = bytes.toString('latin1', record, record + 4)
    const offset = view.getUint32(record + 8)
    const length = view.getUint32(record + 12)
    tables.set(tag, Buffer.from(bytes.subarray(offset, offset + length)))
  }
  return { bytes, view, tables }
}

export function parseFont(ttfBytes) {
  const { tables } = parseTableDirectory(ttfBytes)
  const headBytes = tables.get('head')
  const hheaBytes = tables.get('hhea')
  const os2Bytes = tables.get('OS/2')
  const maxpBytes = tables.get('maxp')
  const hmtxBytes = tables.get('hmtx')
  const locaBytes = tables.get('loca')
  const glyfBytes = tables.get('glyf')
  const fvarBytes = tables.get('fvar')
  const headView = viewOf(headBytes)
  const hheaView = viewOf(hheaBytes)
  const os2View = viewOf(os2Bytes)
  const maxpView = viewOf(maxpBytes)
  const numGlyphs = maxpView.getUint16(4)
  const longLoca = headView.getInt16(50) === 1
  const locaView = viewOf(locaBytes)
  const offsets = []
  for (let gid = 0; gid <= numGlyphs; gid += 1) {
    offsets.push(
      longLoca ? locaView.getUint32(gid * 4) : locaView.getUint16(gid * 2) * 2,
    )
  }
  const numberOfHMetrics = hheaView.getUint16(34)
  const hmtx = []
  let lastAdvance = 0
  for (let gid = 0; gid < numGlyphs; gid += 1) {
    let advance
    let lsb
    if (gid < numberOfHMetrics) {
      advance = viewOf(hmtxBytes).getUint16(gid * 4)
      lsb = viewOf(hmtxBytes).getInt16(gid * 4 + 2)
      lastAdvance = advance
    } else {
      advance = lastAdvance
      lsb = viewOf(hmtxBytes).getInt16(numberOfHMetrics * 4 + (gid - numberOfHMetrics) * 2)
    }
    hmtx.push({ advance, lsb })
  }
  const glyphs = []
  const glyfView = viewOf(glyfBytes)
  for (let gid = 0; gid < numGlyphs; gid += 1) {
    const start = offsets[gid]
    const end = offsets[gid + 1]
    if (end - start < 10) {
      glyphs.push({ gid, empty: true, bounds: null, advance: hmtx[gid].advance })
      continue
    }
    glyphs.push({
      gid,
      empty: false,
      contours: glyfView.getInt16(start),
      bounds: {
        xMin: glyfView.getInt16(start + 2),
        yMin: glyfView.getInt16(start + 4),
        xMax: glyfView.getInt16(start + 6),
        yMax: glyfView.getInt16(start + 8),
      },
      advance: hmtx[gid].advance,
    })
  }
  let axes = []
  if (fvarBytes) {
    const fvarView = viewOf(fvarBytes)
    const axesOffset = fvarView.getUint16(4)
    const axisCount = fvarView.getUint16(8)
    const axisSize = fvarView.getUint16(10)
    for (let index = 0; index < axisCount; index += 1) {
      const offset = axesOffset + index * axisSize
      axes.push(fvarBytes.toString('latin1', offset, offset + 4))
    }
  }
  return {
    tables,
    unitsPerEm: headView.getUint16(18),
    headBounds: {
      xMin: headView.getInt16(36),
      yMin: headView.getInt16(38),
      xMax: headView.getInt16(40),
      yMax: headView.getInt16(42),
    },
    hhea: {
      ascent: hheaView.getInt16(4),
      descent: hheaView.getInt16(6),
      lineGap: hheaView.getInt16(8),
    },
    os2: {
      typoAscender: os2View.getInt16(68),
      typoDescender: os2View.getInt16(70),
      typoLineGap: os2View.getInt16(72),
      winAscent: os2View.getUint16(74),
      winDescent: os2View.getUint16(76),
      xHeight: os2View.getInt16(86),
      capHeight: os2View.getInt16(88),
    },
    numGlyphs,
    glyphs,
    axes,
  }
}

export function findGlyphByBounds(font, bounds) {
  return font.glyphs.find(
    (glyph) =>
      glyph.bounds &&
      glyph.bounds.xMin === bounds.xMin &&
      glyph.bounds.yMin === bounds.yMin &&
      glyph.bounds.xMax === bounds.xMax &&
      glyph.bounds.yMax === bounds.yMax,
  )
}
