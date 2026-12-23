import path from 'node:path'
import { toPosixPath } from '../paths.js'

const LANG_QUERY_RE = /(?:^|&)lang[.=]([a-z0-9]+)(?:&|$)/i
const TRAILING_EXT_RE = /\.([cm]?[jt]sx?)$/i
const SCRIPT_QUERY_RE = /(?:^|&)type=script(?:&|$)/
const CACHE_BUSTING_PARAMS = new Set([
  't',
  'v',
  'import',
  'direct',
  'transform-only',
  'used',
  'timestamp',
  'ts',
  'cache',
  'hmr',
  'hash',
  'nocache',
  'pre',
])

export function stripQuery(id) {
  const index = id.indexOf('?')
  return index === -1 ? id : id.slice(0, index)
}

export function probeKeyFor(rawId) {
  const index = rawId.indexOf('?')
  const rawFile = index === -1 ? rawId : rawId.slice(0, index)
  const file = toPosixPath(path.resolve(rawFile))
  if (index === -1) return file
  const query = rawId.slice(index + 1)
  const kept = []
  for (const part of query.split('&')) {
    if (!part) continue
    const name = part.split('=')[0].toLowerCase()
    if (CACHE_BUSTING_PARAMS.has(name)) continue
    kept.push(part)
  }
  if (kept.length === 0) return file
  kept.sort()
  return `${file}?${kept.join('&')}`
}

export function parseRequestId(rawId) {
  const index = rawId.indexOf('?')
  const file = index === -1 ? rawId : rawId.slice(0, index)
  const query = index === -1 ? '' : rawId.slice(index + 1)
  let ext = null
  const langMatch = query.match(LANG_QUERY_RE)
  if (langMatch) ext = `.${langMatch[1].toLowerCase()}`
  if (!ext) {
    const trailing = rawId.match(TRAILING_EXT_RE)
    if (trailing) ext = `.${trailing[1].toLowerCase()}`
  }
  if (!ext && SCRIPT_QUERY_RE.test(query)) ext = '.js'
  if (!ext) ext = path.extname(file).toLowerCase()
  return { file, ext }
}
