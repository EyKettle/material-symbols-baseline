const PREFIX = '[material-symbols-baseline]'

export function createDiagnostics({ logger, logLevel, warnings }) {
  const seen = new Set()
  const allowsWarn = logLevel === 'warn' || logLevel === 'info'

  function warn(category, message, loc) {
    if (!warnings || !allowsWarn) return
    const where = loc?.file ? `${loc.file}:${loc.line}:${loc.column}` : ''
    const key = `${category}|${where}|${message}`
    if (seen.has(key)) return
    seen.add(key)
    logger.warn(`${PREFIX} ${where ? `${where} ` : ''}${message}`)
  }

  function info(message) {
    if (logLevel === 'info') logger.info(`${PREFIX} ${message}`)
  }

  function reset() {
    seen.clear()
  }

  return { warn, info, reset }
}
