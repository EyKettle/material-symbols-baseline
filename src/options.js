import path from 'node:path'
import { DEFAULT_VARIANT, VARIANTS } from './constants.js'
import { normalizeMetricsOption } from './metrics.js'

const LOG_LEVELS = ['silent', 'error', 'warn', 'info']

export function normalizeOptions(options) {
  if (!options || typeof options !== 'object') {
    throw new Error('fontReducer: options object is required')
  }
  const { root, logLevel = 'warn', warnings = true } = options
  if (typeof root !== 'string' || root.length === 0) {
    throw new Error('fontReducer: `root` is required and must be a non-empty string')
  }
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(
      `fontReducer: \`logLevel\` must be one of ${LOG_LEVELS.join(', ')}`,
    )
  }
  if (typeof warnings !== 'boolean') {
    throw new Error('fontReducer: `warnings` must be a boolean')
  }
  const defaultVariant = options.defaultVariant ?? DEFAULT_VARIANT
  if (!VARIANTS.includes(defaultVariant)) {
    throw new Error(
      `fontReducer: \`defaultVariant\` must be one of ${VARIANTS.join(', ')}`,
    )
  }
  const variants = options.variants ?? []
  if (!Array.isArray(variants) || variants.some((v) => !VARIANTS.includes(v))) {
    throw new Error(
      `fontReducer: \`variants\` must contain only ${VARIANTS.join(', ')}`,
    )
  }
  const scan = options.scan
  if (scan !== undefined && typeof scan !== 'function') {
    throw new Error('fontReducer: `scan` must be a function')
  }
  const metrics = normalizeMetricsOption(options.metrics)
  return {
    root,
    logLevel,
    warnings,
    defaultVariant,
    variants: [...new Set(variants)],
    scan,
    metrics,
  }
}
