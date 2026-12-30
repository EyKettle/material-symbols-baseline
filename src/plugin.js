import { createHash } from 'node:crypto'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import valueParser from 'postcss-value-parser'
import {
  PACKAGE_DIR,
  PACKAGE_NAME,
  VARIANTS,
  fontFileName,
  fontPath,
} from './constants.js'
import { normalizeOptions } from './options.js'
import { loadIconData } from './icon-data.js'
import { metricsPlan } from './metrics.js'
import { subsetFont, transformFontMetricsToTtf } from './subset.js'
import { createDiagnostics } from './diagnostics.js'
import { createScanBuilder, normalizeScanResult } from './scanner/builder.js'
import {
  compileMatchers,
  probeFile,
  resolveGlobFiles,
  scanFile,
} from './scanner/index.js'
import { parseCss } from './scanner/css.js'
import { parseRequestId, probeKeyFor, stripQuery } from './scanner/request-id.js'
import { clearRealPathCache, invalidateRealPathCache, isWithinDir, relativePath, sameFile, toPosixPath } from './paths.js'
import {
  clearModuleInfoCache,
  invalidateModuleInfo,
} from './scanner/resolution.js'

const CSS_REQUEST_RE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:$|\?)/i
const SPECIAL_QUERY_RE = /[?&](?:worker|sharedworker|raw|url)\b/
const COMMONJS_PROXY_RE = /[?&]commonjs-proxy\b/
const JS_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/i
const NODE_MODULES_RE = /(?:^|\/)node_modules\//
const PLACEHOLDER_PREFIX = '@msb-font/'
const BUILD_PLACEHOLDER_ORIGIN = 'https://material-symbols-baseline.invalid'
const DEV_ROUTE = /\/@msb-font\/material-symbols-(outlined|rounded|sharp)\.(woff2|ttf)(?:\?.*)?$/
const VITE_ASSET_RE = /^__VITE_ASSET__([\w$-]+?)(?:_[a-f\d]{24})?__(?:\$_.*?__)?$/
const VARIANT_BY_FAMILY = new Map(
  VARIANTS.map((variant) => [`material symbols baseline ${variant}`, variant]),
)

function etagMatches(header, etag) {
  return header
    .split(',')
    .map((part) => part.trim())
    .some((candidate) => candidate === '*' || candidate === etag || candidate === `W/${etag}`)
}

function isExternalId(id) {
  if (!id || id.startsWith('\0')) return true
  if (/^[a-zA-Z]:[\\/]/.test(id)) return false
  return /^[a-z]+:/i.test(id)
}

function resolvedFilePath(resolved) {
  if (!resolved) return null
  let id = typeof resolved === 'string' ? resolved : resolved.id
  if (!id || id.startsWith('\0')) return null
  if (id.startsWith('file:')) {
    try {
      id = fileURLToPath(id.replace(/\?.*$/, ''))
    } catch {
      return null
    }
  } else if (!/^[a-zA-Z]:[\\/]/.test(id) && /^[a-z]+:/i.test(id)) {
    return null
  }
  return toPosixPath(id.replace(/\?.*$/, ''))
}

function fontUrlFor(base, fileName, fromDir) {
  if (!base || base === './' || base === '.') {
    const rel = path.posix.relative(fromDir, fileName)
    return rel.startsWith('.') ? rel : `./${rel}`
  }
  const normalized = base.endsWith('/') ? base : `${base}/`
  return `${normalized}${fileName}`
}

function devFontUrl(config, variant, extension = 'woff2') {
  const base = config.base === './' ? '/' : config.base
  const prefix = base.endsWith('/') ? base : `${base}/`
  const fileName = fontFileName(variant).replace(/\.woff2$/, `.${extension}`)
  return `${prefix}@msb-font/${fileName}`
}

function buildFontToken(variant) {
  return `${BUILD_PLACEHOLDER_ORIGIN}/${PLACEHOLDER_PREFIX}${fontFileName(variant)}`
}

function fontFamilyName(value) {
  const parsed = valueParser(value)
  const parts = []
  for (const node of parsed.nodes) {
    if (node.type === 'string' || node.type === 'word') parts.push(node.value)
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().toLowerCase()
}

function rewriteFontFaces(code, { config, metricsIdentity }) {
  if (!/@font-face/i.test(code) || !/material\s+symbols\s+baseline/i.test(code)) return null
  let root
  try {
    root = parseCss(code)
  } catch {
    return null
  }
  let changed = false
  const variants = new Set()
  const refIds = new Set()
  const useTtf = config.command === 'serve' && !metricsIdentity
  root.walkAtRules(/^font-face$/i, (atRule) => {
    let variant = null
    atRule.walkDecls(/^font-family$/i, (decl) => {
      if (variant === null) variant = VARIANT_BY_FAMILY.get(fontFamilyName(decl.value)) ?? null
    })
    if (!variant) return
    variants.add(variant)
    atRule.walkDecls(/^src$/i, (decl) => {
      const parsed = valueParser(decl.value)
      let declChanged = false
      parsed.walk((node) => {
        if (node.type !== 'function') return
        const fn = node.value.toLowerCase()
        if (useTtf && fn === 'format') {
          const raw = node.nodes.map((child) => child.value).join('').trim().toLowerCase()
          if (raw === 'woff2') {
            node.nodes = [{ type: 'string', quote: '"', value: 'truetype' }]
            declChanged = true
          }
          return
        }
        if (fn !== 'url') return
        const raw = node.nodes.map((child) => child.value).join('').trim()
        let replacement
        if (config.command === 'serve') {
          replacement = devFontUrl(config, variant, useTtf ? 'ttf' : 'woff2')
        } else {
          const assetMatch = raw.match(VITE_ASSET_RE)
          if (assetMatch) refIds.add(assetMatch[1])
          replacement = buildFontToken(variant)
        }
        node.nodes = [{ type: 'string', quote: '"', value: replacement }]
        declChanged = true
      })
      if (declChanged) {
        decl.value = parsed.toString()
        changed = true
      }
    })
  })
  return { code: changed ? root.toString() : null, variants, refIds }
}

function variantNotInUseMessage(variant) {
  return `variant "${variant}" is not in use (no package CSS import and not listed in the "variants" option); no font is emitted for it. Import "material-symbols-baseline/${variant}.css" or add it to "variants".`
}

function stripSsrFontFaces(code) {
  const refIds = new Set()
  if (!/@font-face/i.test(code) || !/material\s+symbols\s+baseline/i.test(code)) {
    return { code: null, refIds }
  }
  let root
  try {
    root = parseCss(code)
  } catch {
    return { code: null, refIds }
  }
  let changed = false
  root.walkAtRules(/^font-face$/i, (atRule) => {
    let variant = null
    atRule.walkDecls(/^font-family$/i, (decl) => {
      if (variant === null) variant = VARIANT_BY_FAMILY.get(fontFamilyName(decl.value)) ?? null
    })
    if (!variant) return
    atRule.walkDecls(/^src$/i, (decl) => {
      const parsed = valueParser(decl.value)
      parsed.walk((node) => {
        if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return
        const raw = node.nodes.map((child) => child.value).join('').trim()
        const assetMatch = raw.match(VITE_ASSET_RE)
        if (assetMatch) refIds.add(assetMatch[1])
      })
    })
    atRule.remove()
    changed = true
  })
  return { code: changed ? root.toString() : null, refIds }
}

export default function fontReducer(userOptions) {
  const options = normalizeOptions(userOptions)
  const metricsIdentity = metricsPlan(options.metrics).identity
  let config = null
  let diagnostics = null
  let scanRoot = null
  let entries = []
  let scanEnabled = false
  let devTimer = null
  let devServer = null
  let devClosed = false
  let devFontCache = new Map()
  const configHitsByFile = new Map()
  const probeHitsByFile = new Map()
  const buildModuleVariants = new Map()
  const buildModuleRefs = new Map()
  const everFontModules = new Set()
  const depsByScanned = new Map()
  const dependentsByDep = new Map()
  const scanGenerations = new Map()
  const fileGenerations = new Map()
  const probeGenerations = new Map()

  function resetSessionState() {
    if (devTimer) {
      clearTimeout(devTimer)
      devTimer = null
    }
    devServer = null
    devClosed = false
    devFontCache = new Map()
    configHitsByFile.clear()
    probeHitsByFile.clear()
    buildModuleVariants.clear()
    buildModuleRefs.clear()
    everFontModules.clear()
    depsByScanned.clear()
    dependentsByDep.clear()
    scanGenerations.clear()
    fileGenerations.clear()
    probeGenerations.clear()
  }

  function bumpGeneration(generations, file) {
    const next = (generations.get(file) ?? 0) + 1
    generations.set(file, next)
    return next
  }

  function isCurrentGeneration(generations, file, generation) {
    return generations.get(file) === generation
  }

  function hitLoc(hit) {
    return { file: hit.file, line: hit.loc?.line ?? 1, column: hit.loc?.column ?? 1 }
  }

  function positionKey(hit) {
    const value = hit.rule?.value
    if (!value) return ''
    if (value.type === 'attr') return `attr:${value.name}`
    if (value.type === 'text') return 'text'
    if (value.type === 'property') return `property:${String(value.name).toLowerCase()}`
    if (value.type === 'arg') return `arg:${value.index}`
    return ''
  }

  function hitKey(hit) {
    const loc = hitLoc(hit)
    return [
      loc.file,
      loc.line,
      loc.column,
      hit.variant ?? '',
      JSON.stringify(hit.value ?? null),
      hit.nonStatic ? 'non-static' : 'static',
      positionKey(hit),
    ].join('|')
  }

  /**
   * Merge hits from all scan sources by their result (reference position and
   * variant), so one reference seen by both the config scan and the built-in
   * probe is counted and warned once. A resolved hit wins over an unresolved
   * fallback at the same reference.
   */
  function dedupeHits(hits) {
    const merged = new Map()
    for (const hit of hits) {
      const key = hitKey(hit)
      const existing = merged.get(key)
      if (!existing) {
        merged.set(key, hit)
        continue
      }
      if (existing.resolution?.state === 'unresolved' && hit.resolution?.state !== 'unresolved') {
        merged.set(key, hit)
      }
    }
    return [...merged.values()]
  }

  function collectHits() {
    const hits = []
    for (const list of configHitsByFile.values()) hits.push(...list)
    for (const list of probeHitsByFile.values()) hits.push(...list)
    return hits
  }

  function collectBuildHits(currentIds) {
    const hits = []
    for (const list of configHitsByFile.values()) hits.push(...list)
    for (const [id, list] of probeHitsByFile) {
      if (currentIds.has(id)) hits.push(...list)
    }
    return hits
  }

  function warnVariantResult(hit) {
    if (!hit.variantWarn) return
    const suffix =
      hit.variantWarn.category === 'invalid-variant'
        ? 'icon ignored'
        : 'counted in all in-use variants'
    diagnostics.warn(
      hit.variantWarn.category,
      `${hit.variantWarn.detail}; ${suffix}.`,
      hitLoc(hit),
    )
  }

  /**
   * Emit diagnostics that depend only on the hit itself, never on the in-use
   * variant set: variant source warnings, non-static values, resolution
   * fallbacks and unknown icon literals.
   */
  async function reportHitDiagnostics(hit) {
    warnVariantResult(hit)
    if (hit.variant === null) return
    if (hit.nonStatic) {
      diagnostics.warn(
        'non-static-value',
        'icon name is not a static string literal; icon not counted. Use a string literal.',
        hitLoc(hit),
      )
      if (hit.resolution?.state === 'unresolved') {
        diagnostics.warn(
          'import-resolution-failure',
          `could not resolve call target to ${PACKAGE_NAME}; icon not counted.`,
          hitLoc(hit),
        )
      }
      return
    }
    if (hit.resolution?.state === 'unresolved') {
      diagnostics.warn(
        'import-resolution-failure',
        `could not resolve call target to ${PACKAGE_NAME}; counted "${hit.value}" as a fallback.`,
        hitLoc(hit),
      )
    }
    const variants = hit.variant === 'all' ? VARIANTS : [hit.variant]
    for (const variant of variants) {
      const data = await loadIconData(variant)
      if (!Object.prototype.hasOwnProperty.call(data, hit.value)) {
        diagnostics.warn(
          'unknown-literal',
          `"${hit.value}" is not a known icon name for variant "${variant}"; not counted.`,
          hitLoc(hit),
        )
      }
    }
  }

  /**
   * Classify hits against the build's complete in-use variant set: count known
   * icons per in-use variant and warn for variants not in use.
   */
  async function countBuildHits(hits, inUse) {
    const counts = new Map()
    const fallbacks = new Map()
    for (const variant of VARIANTS) {
      counts.set(variant, new Set())
      fallbacks.set(variant, 0)
    }
    for (const hit of hits) {
      if (hit.variant === null) continue
      if (hit.nonStatic) continue
      const variants = hit.variant === 'all' ? [...inUse] : [hit.variant]
      for (const variant of variants) {
        if (!inUse.has(variant)) {
          diagnostics.warn('variant-not-in-use', variantNotInUseMessage(variant), hitLoc(hit))
          continue
        }
        const data = await loadIconData(variant)
        if (!Object.prototype.hasOwnProperty.call(data, hit.value)) continue
        counts.get(variant).add(hit.value)
        if (hit.resolution?.state === 'unresolved') {
          fallbacks.set(variant, fallbacks.get(variant) + 1)
        }
      }
    }
    return { counts, fallbacks }
  }

  function scheduleDevFlush() {
    if (config?.command !== 'serve' || devClosed) return
    if (devTimer) clearTimeout(devTimer)
    devTimer = setTimeout(() => {
      devTimer = null
      flushDevDiagnostics().catch((error) => {
        if (devClosed) return
        diagnostics.warn(
          'scan-error',
          `failed to report scan diagnostics: ${error?.message ?? String(error)}`,
          null,
        )
      })
    }, 300)
    devTimer.unref?.()
  }

  async function flushDevDiagnostics() {
    if (devClosed) return
    const hits = dedupeHits(collectHits())
    for (const hit of hits) {
      if (devClosed) return
      await reportHitDiagnostics(hit)
    }
  }

  const depsIndexCache = new WeakMap()

  function buildDepsIndex(metadata) {
    const optimized = metadata.optimized ?? {}
    const discovered = metadata.discovered ?? {}
    const index = new Map()
    for (const dep of [...Object.values(optimized), ...Object.values(discovered)]) {
      if (dep?.src && dep.file) index.set(toPosixPath(dep.file), dep.src)
    }
    return {
      optimized,
      discovered,
      optimizedCount: Object.keys(optimized).length,
      discoveredCount: Object.keys(discovered).length,
      index,
    }
  }

  function depSourceFor(metadata, cleanPath) {
    let entry = depsIndexCache.get(metadata)
    if (!entry) {
      entry = buildDepsIndex(metadata)
      depsIndexCache.set(metadata, entry)
    }
    const hit = entry.index.get(cleanPath)
    if (hit) return hit
    const optimized = metadata.optimized ?? {}
    const discovered = metadata.discovered ?? {}
    if (
      entry.optimized !== optimized ||
      entry.discovered !== discovered ||
      entry.optimizedCount !== Object.keys(optimized).length ||
      entry.discoveredCount !== Object.keys(discovered).length
    ) {
      entry = buildDepsIndex(metadata)
      depsIndexCache.set(metadata, entry)
      return entry.index.get(cleanPath) ?? null
    }
    return null
  }

  function resolveWithServer(server, specifier, importer) {
    return server.environments.client.pluginContainer.resolveId(specifier, importer).then((resolved) => {
      if (!resolved?.id) return resolved
      const metadata = server.environments.client.depsOptimizer?.metadata
      if (!metadata) return resolved
      const cleanPath = toPosixPath(stripQuery(resolved.id))
      const source = depSourceFor(metadata, cleanPath)
      if (source) return { ...resolved, id: source }
      return resolved
    })
  }

  function resolveSpecifier(context, specifier, importer) {
    if (devServer) return resolveWithServer(devServer, specifier, importer)
    return context.resolve(specifier, importer)
  }

  function deleteHitsByFile(map, file) {
    for (const key of [...map.keys()]) {
      if (sameFile(stripQuery(key), file)) map.delete(key)
    }
  }

  function refreshDependencies(scannedFile, deps) {
    const previous = depsByScanned.get(scannedFile)
    if (previous) {
      for (const dep of previous) {
        const set = dependentsByDep.get(dep)
        if (!set) continue
        set.delete(scannedFile)
        if (set.size === 0) dependentsByDep.delete(dep)
      }
    }
    if (deps.size === 0) {
      depsByScanned.delete(scannedFile)
      return
    }
    const next = new Set(deps)
    depsByScanned.set(scannedFile, next)
    for (const dep of next) {
      let set = dependentsByDep.get(dep)
      if (!set) {
        set = new Set()
        dependentsByDep.set(dep, set)
      }
      set.add(scannedFile)
    }
  }

  function dependentsOf(file) {
    const out = new Set()
    for (const [dep, scanned] of dependentsByDep) {
      if (!sameFile(dep, file)) continue
      for (const scannedFile of scanned) out.add(scannedFile)
    }
    return out
  }

  function reportParseError(failedFile, error) {
    diagnostics.warn(
      'parse-error',
      `failed to parse ${failedFile}: ${error?.message ?? String(error)}`,
      { file: failedFile, line: 1, column: 1 },
    )
  }

  async function scanAndRecord(file, resolver, devMode) {
    const posixFile = toPosixPath(path.resolve(file))
    const generation = bumpGeneration(scanGenerations, posixFile)
    const collectDeps = config?.command === 'serve'
    const deps = new Set()
    const scanResolver = collectDeps
      ? async (specifier, importer) => {
          const resolved = await resolver(specifier, importer)
          const depFile = resolvedFilePath(resolved)
          if (depFile && !NODE_MODULES_RE.test(depFile) && !isWithinDir(depFile, PACKAGE_DIR)) {
            deps.add(depFile)
          }
          return resolved
        }
      : resolver
    let hits
    try {
      hits = await scanFile({
        file: posixFile,
        entries,
        root: scanRoot,
        defaultVariant: options.defaultVariant,
        resolver: scanResolver,
        onParseError: (failedFile, error) => {
          if (devMode && devClosed) return
          if (!isCurrentGeneration(scanGenerations, posixFile, generation)) return
          reportParseError(failedFile, error)
        },
      })
    } catch (error) {
      if (!isCurrentGeneration(scanGenerations, posixFile, generation)) return
      if (devMode && devClosed) return
      if (devMode && error?.code === 'ENOENT') {
        configHitsByFile.delete(posixFile)
        deleteHitsByFile(configHitsByFile, posixFile)
        refreshDependencies(posixFile, new Set())
        return
      }
      if (devMode) {
        diagnostics.warn(
          'scan-error',
          `failed to scan ${posixFile}: ${error?.message ?? String(error)}`,
          null,
        )
        return
      }
      throw error
    }
    if (!isCurrentGeneration(scanGenerations, posixFile, generation)) return
    if (devMode && devClosed) return
    configHitsByFile.set(posixFile, hits)
    if (collectDeps) refreshDependencies(posixFile, deps)
    if (devMode) scheduleDevFlush()
  }

  function cleanupDev() {
    if (devTimer) {
      clearTimeout(devTimer)
      devTimer = null
    }
    devClosed = true
    devServer = null
    devFontCache = new Map()
    clearModuleInfoCache()
    clearRealPathCache()
  }

  function resolveScanOutDir() {
    const root = config?.root ?? process.cwd()
    return path.resolve(root, config?.build?.outDir ?? 'dist')
  }

  const prePlugin = {
    name: 'material-symbols-baseline:font-reducer',
    enforce: 'pre',

    applyToEnvironment(environment) {
      return environment.name === 'client'
    },

    configResolved(resolved) {
      config = resolved
      scanRoot = toPosixPath(path.resolve(resolved.root, options.root))
      diagnostics = createDiagnostics({
        logger: resolved.logger,
        logLevel: options.logLevel,
        warnings: options.warnings,
      })
      resetSessionState()
      entries = []
      scanEnabled = false
      if (options.scan) {
        const builder = createScanBuilder()
        const result = options.scan(builder.s)
        entries = compileMatchers(normalizeScanResult(result, builder), scanRoot, { outDir: resolveScanOutDir() })
        scanEnabled = true
      }
    },

    async buildStart() {
      clearModuleInfoCache()
      clearRealPathCache()
      if (config?.command !== 'build') return
      diagnostics?.reset()
      configHitsByFile.clear()
      buildModuleVariants.clear()
      buildModuleRefs.clear()
      depsByScanned.clear()
      dependentsByDep.clear()
      scanGenerations.clear()
      fileGenerations.clear()
      probeGenerations.clear()
      if (!scanEnabled) return
      const files = await resolveGlobFiles(entries, scanRoot, { outDir: resolveScanOutDir() })
      const resolver = (specifier, importer) => this.resolve(specifier, importer)
      for (const file of files) {
        await scanAndRecord(file, resolver, false)
      }
    },

    async transform(code, rawId) {
      if (isExternalId(rawId)) return null
      const request = parseRequestId(rawId)
      if (!JS_EXTENSIONS.test(request.ext)) return null
      const posixFile = toPosixPath(request.file)
      if (NODE_MODULES_RE.test(posixFile)) return null
      if (isWithinDir(request.file, PACKAGE_DIR)) return null
      const sourceFile = toPosixPath(path.resolve(request.file))
      const fileGeneration = fileGenerations.get(sourceFile) ?? 0
      const requestKey = probeKeyFor(rawId)
      const generation = bumpGeneration(probeGenerations, requestKey)
      const hits = await probeFile({
        file: request.file,
        ext: request.ext,
        code,
        defaultVariant: options.defaultVariant,
        resolver: (specifier, importer) => resolveSpecifier(this, specifier, importer),
        onParseError: (failedFile, error) => {
          if (config?.command === 'serve' && devClosed) return
          if ((fileGenerations.get(sourceFile) ?? 0) !== fileGeneration) return
          if (!isCurrentGeneration(probeGenerations, requestKey, generation)) return
          reportParseError(failedFile, error)
        },
      })
      if ((fileGenerations.get(sourceFile) ?? 0) !== fileGeneration) return null
      if (!isCurrentGeneration(probeGenerations, requestKey, generation)) return null
      if (config?.command === 'serve' && devClosed) return null
      const key = config?.command === 'serve' ? requestKey : rawId
      probeHitsByFile.set(key, hits)
      if (config?.command === 'serve') scheduleDevFlush()
      return null
    },

    configureServer(server) {
      devServer = server
      devClosed = false
      server.middlewares.use((req, res, next) => {
        const match = DEV_ROUTE.exec(req.url ?? '')
        if (!match) return next()
        const variant = match[1]
        const extension = match[2]
        const expectedExtension = metricsIdentity ? 'woff2' : 'ttf'
        if (extension !== expectedExtension) return next()
        let pending = devFontCache.get(variant)
        if (!pending) {
          pending = (async () => {
            const raw = await readFile(fontPath(variant))
            const bytes = metricsIdentity ? raw : await transformFontMetricsToTtf(raw, options.metrics)
            const etag = `"${createHash('sha256').update(bytes).digest('base64url')}"`
            return { bytes, etag }
          })()
          devFontCache.set(variant, pending)
          pending.catch(() => devFontCache.delete(variant))
        }
        pending
          .then(({ bytes, etag }) => {
            const ifNoneMatch = req.headers['if-none-match']
            if (ifNoneMatch && etagMatches(String(ifNoneMatch), etag)) {
              res.statusCode = 304
              res.setHeader('ETag', etag)
              res.setHeader('Cache-Control', 'no-cache')
              res.setHeader('X-Content-Type-Options', 'nosniff')
              res.end()
              return
            }
            res.statusCode = 200
            res.setHeader('Content-Type', metricsIdentity ? 'font/woff2' : 'font/ttf')
            res.setHeader('Content-Length', String(bytes.length))
            res.setHeader('ETag', etag)
            res.setHeader('Cache-Control', 'no-cache')
            res.setHeader('X-Content-Type-Options', 'nosniff')
            res.end(req.method === 'HEAD' ? undefined : bytes)
          })
          .catch(next)
      })

      const resolver = (specifier, importer) => resolveWithServer(server, specifier, importer)

      if (scanEnabled) {
        resolveGlobFiles(entries, scanRoot, { outDir: resolveScanOutDir() })
          .then(async (files) => {
            for (const file of files) {
              if (devClosed) return
              const posixFile = toPosixPath(path.resolve(file))
              if (fileGenerations.has(posixFile)) continue
              await scanAndRecord(file, resolver, true)
            }
          })
          .catch((error) => {
            if (devClosed) return
            diagnostics.warn('scan-error', `failed to scan configured files: ${error?.message ?? String(error)}`, null)
          })
      }

      const handle = async (file, removed) => {
        const resolved = toPosixPath(path.resolve(file))
        invalidateRealPathCache(resolved)
        invalidateModuleInfo(resolved)
        bumpGeneration(scanGenerations, resolved)
        bumpGeneration(fileGenerations, resolved)
        if (removed) {
          deleteHitsByFile(probeHitsByFile, resolved)
          configHitsByFile.delete(resolved)
          deleteHitsByFile(configHitsByFile, resolved)
          refreshDependencies(resolved, new Set())
          const dependents = dependentsOf(resolved)
          if (scanEnabled) {
            for (const target of dependents) {
              if (devClosed) return
              await scanAndRecord(target, resolver, true)
            }
          }
          return
        }
        deleteHitsByFile(probeHitsByFile, resolved)
        const targets = new Set()
        if (scanEnabled) {
          const relative = relativePath(scanRoot, resolved)
          if (entries.some((entry) => entry.matcher(relative))) targets.add(resolved)
        }
        for (const dependent of dependentsOf(resolved)) targets.add(dependent)
        for (const target of targets) {
          if (devClosed) return
          await scanAndRecord(target, resolver, true)
        }
      }
      const safeHandle = (file, removed) => {
        handle(file, removed).catch((error) => {
          if (devClosed) return
          diagnostics.warn('scan-error', `failed to rescan ${file}: ${error?.message ?? String(error)}`, null)
        })
      }
      server.watcher?.on('add', (file) => safeHandle(file, false))
      server.watcher?.on('change', (file) => safeHandle(file, false))
      server.watcher?.on('unlink', (file) => safeHandle(file, true))

      server.httpServer?.on('close', () => cleanupDev())
    },

    closeBundle() {
      if (config?.command === 'serve') cleanupDev()
    },

    generateBundle: {
      order: 'post',
      async handler(_outputOptions, bundle) {
        const currentIds = new Set(this.getModuleIds())
        for (const id of [...everFontModules]) {
          if (!currentIds.has(id)) everFontModules.delete(id)
        }
        const cssVariants = new Set()
        for (const id of currentIds) {
          const variants = buildModuleVariants.get(id)
          if (variants) {
            for (const variant of variants) cssVariants.add(variant)
          }
        }
        const inUse = new Set([...cssVariants, ...options.variants])
        const hits = dedupeHits(collectBuildHits(currentIds))
        for (const hit of hits) await reportHitDiagnostics(hit)
        const { counts, fallbacks } = await countBuildHits(hits, inUse)

        const refIds = new Set()
        for (const id of currentIds) {
          const refs = buildModuleRefs.get(id)
          if (refs) {
            for (const refId of refs) refIds.add(refId)
          }
        }
        for (const refId of refIds) {
          let fileName
          try {
            fileName = this.getFileName(refId)
          } catch {
            continue
          }
          if (fileName && bundle[fileName]) delete bundle[fileName]
        }

        const emitted = new Map()
        for (const variant of VARIANTS) {
          if (!inUse.has(variant)) continue
          const names = [...counts.get(variant)]
          const [fontBytes, iconData] = await Promise.all([
            readFile(fontPath(variant)),
            loadIconData(variant),
          ])
          const source = await subsetFont(fontBytes, iconData, names, options.metrics)
          if (cssVariants.has(variant)) {
            const referenceId = this.emitFile({
              type: 'asset',
              name: fontFileName(variant),
              source,
            })
            emitted.set(variant, this.getFileName(referenceId))
          } else {
            const fileName = `assets/${fontFileName(variant)}`
            this.emitFile({ type: 'asset', fileName, source })
            emitted.set(variant, fileName)
          }
        }

        const replaceTokens = (text, fromDir) => {
          let out = text
          for (const [variant, fileName] of emitted) {
            const token = buildFontToken(variant)
            if (!out.includes(token)) continue
            out = out.split(token).join(fontUrlFor(config.base, fileName, fromDir))
          }
          return out
        }

        for (const output of Object.values(bundle)) {
          const fromDir = path.posix.dirname(output.fileName)
          if (output.type === 'chunk') {
            if (typeof output.code === 'string' && output.code.includes(PLACEHOLDER_PREFIX)) {
              output.code = replaceTokens(output.code, fromDir)
            }
          } else if (output.type === 'asset') {
            if (typeof output.source === 'string') {
              if (output.source.includes(PLACEHOLDER_PREFIX)) {
                output.source = replaceTokens(output.source, fromDir)
              }
            } else if (output.source && /\.(?:css|html?|js|mjs|cjs)$/i.test(output.fileName)) {
              const text = Buffer.from(output.source).toString('utf8')
              if (text.includes(PLACEHOLDER_PREFIX)) {
                output.source = replaceTokens(text, fromDir)
              }
            }
          }
        }

        for (const variant of VARIANTS) {
          if (!inUse.has(variant)) continue
          diagnostics.info(
            `variant "${variant}": ${counts.get(variant).size} icon(s), ${fallbacks.get(variant)} fallback count(s).`,
          )
        }
      },
    },
  }

  const ssrModuleRefs = new Map()

  const cssPlugin = {
    name: 'material-symbols-baseline:font-reducer-css',

    applyToEnvironment(environment) {
      return environment.name === 'client' || environment.name === 'ssr'
    },

    shouldTransformCachedModule(options) {
      if (config?.command !== 'build') return null
      return everFontModules.has(options.id) ? true : null
    },

    async transform(code, rawId) {
      if (config === null) return null
      if (!CSS_REQUEST_RE.test(rawId)) return null
      if (COMMONJS_PROXY_RE.test(rawId) || SPECIAL_QUERY_RE.test(rawId)) return null
      if (this.environment?.name === 'ssr') {
        const ssrResult = stripSsrFontFaces(code)
        if (config.command === 'build') {
          if (ssrResult.refIds.size === 0) ssrModuleRefs.delete(rawId)
          else ssrModuleRefs.set(rawId, ssrResult.refIds)
        }
        return ssrResult.code === null ? null : { code: ssrResult.code, map: null }
      }
      const result = rewriteFontFaces(code, { config, metricsIdentity })
      if (config.command === 'build') {
        if (!result || result.variants.size === 0) {
          buildModuleVariants.delete(rawId)
          buildModuleRefs.delete(rawId)
          everFontModules.delete(rawId)
        } else {
          buildModuleVariants.set(rawId, result.variants)
          buildModuleRefs.set(rawId, result.refIds)
          everFontModules.add(rawId)
        }
      }
      if (!result || result.code === null) return null
      return { code: result.code, map: null }
    },

    generateBundle: {
      order: 'post',
      handler(_outputOptions, bundle) {
        if (this.environment?.name !== 'ssr') return
        const currentIds = new Set(this.getModuleIds())
        for (const id of [...ssrModuleRefs.keys()]) {
          if (!currentIds.has(id)) ssrModuleRefs.delete(id)
        }
        const refIds = new Set()
        for (const id of currentIds) {
          const refs = ssrModuleRefs.get(id)
          if (refs) {
            for (const refId of refs) refIds.add(refId)
          }
        }
        for (const refId of refIds) {
          let fileName
          try {
            fileName = this.getFileName(refId)
          } catch {
            continue
          }
          if (fileName && bundle[fileName]) delete bundle[fileName]
        }
      },
    },
  }

  return [prePlugin, cssPlugin]
}
