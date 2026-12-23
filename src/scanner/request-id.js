import path from 'node:path'

const LANG_QUERY_RE = /(?:^|&)lang[.=]([a-z0-9]+)(?:&|$)/i
const TRAILING_EXT_RE = /\.([cm]?[jt]sx?)$/i
const SCRIPT_QUERY_RE = /(?:^|&)type=script(?:&|$)/

export function stripQuery(id) {
  const index = id.indexOf('?')
  return index === -1 ? id : id.slice(0, index)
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
