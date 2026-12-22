const PREFIX = '[material-symbols-baseline]'

export function createDiagnostics({ logger, logLevel, warnings }) {
  const seen = new Set()
  const allowsWarn = logLevel === 'warn' || logLevel === 'info'

  function warn(category, message, loc) {
    if (!warnings || !allowsWarn) return
    const key = `${category}|${loc?.file ?? ''}:${loc?.line ?? ''}:${loc?.column ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    const where = loc?.file ? `${loc.file}:${loc.line}:${loc.column} ` : ''
    logger.warn(`${PREFIX} ${where}${message}`)
  }

  function info(message) {
    if (logLevel === 'info') logger.info(`${PREFIX} ${message}`)
  }

  return { warn, info }
}
