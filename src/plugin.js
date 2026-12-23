import path from 'node:path'
import { readFile } from 'node:fs/promises'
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
import { subsetFont } from './subset.js'
import { createDiagnostics } from './diagnostics.js'
import { createScanBuilder, normalizeScanResult } from './scanner/builder.js'
import {
  compileMatchers,
  probeFile,
  resolveGlobFiles,
  scanFile,
} from './scanner/index.js'
import { parseCss } from './scanner/css.js'
import { parseRequestId, stripQuery } from './scanner/request-id.js'
import { clearRealPathCache, isWithinDir, relativePath, sameFile, toPosixPath } from './paths.js'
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
const DEV_ROUTE = /\/@msb-font\/material-symbols-(outlined|rounded|sharp)\.woff2(?:\?.*)?$/
const VITE_ASSET_RE = /^__VITE_ASSET__([\w$-]+?)(?:_[a-f\d]{24})?__(?:\$_.*?__)?$/
const VARIANT_BY_FAMILY = new Map(
  VARIANTS.map((variant) => [`material symbols baseline ${variant}`, variant]),
)

function isExternalId(id) {
  if (!id || id.startsWith('\0')) return true
  if (/^[a-zA-Z]:[\\/]/.test(id)) return false
  return /^[a-z]+:/i.test(id)
}

function fontUrlFor(base, fileName, fromDir) {
  if (!base || base === './' || base === '.') {
    const rel = path.posix.relative(fromDir, fileName)
    return rel.startsWith('.') ? rel : `./${rel}`
  }
  const normalized = base.endsWith('/') ? base : `${base}/`
  return `${normalized}${fileName}`
}

function devFontUrl(config, variant) {
  const base = config.base === './' ? '/' : config.base
  const prefix = base.endsWith('/') ? base : `${base}/`
  return `${prefix}@msb-font/${fontFileName(variant)}`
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

function rewriteFontFaces(code, { config, importedVariants, staleRefIds, onVariantImported }) {
  let root
  try {
    root = parseCss(code)
  } catch {
    return null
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
      let declChanged = false
      parsed.walk((node) => {
        if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return
        const raw = node.nodes.map((child) => child.value).join('').trim()
        let replacement
        if (config.command === 'serve') {
          replacement = devFontUrl(config, variant)
        } else {
          const assetMatch = raw.match(VITE_ASSET_RE)
          if (assetMatch) staleRefIds.add(assetMatch[1])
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
    if (!importedVariants.has(variant)) {
      importedVariants.add(variant)
      onVariantImported?.(variant)
    }
  })
  return changed ? root.toString() : null
}

function variantNotInUseMessage(variant) {
  return `variant "${variant}" is not in use (no package CSS import and not listed in the "variants" option); no font is emitted for it. Import "material-symbols-baseline/${variant}.css" or add it to "variants".`
}

export default function fontReducer(userOptions) {
  const options = normalizeOptions(userOptions)
  let config = null
  let diagnostics = null
  let scanRoot = null
  let entries = []
  let scanEnabled = false
  const configHitsByFile = new Map()
  const probeHitsByFile = new Map()
  const importedVariants = new Set()
  const staleRefIds = new Set()
  let devTimer = null
  let devServer = null

  function inUseVariants() {
    return new Set([...importedVariants, ...options.variants])
  }

  function hitLoc(hit) {
    return { file: hit.file, line: hit.loc?.line ?? 1, column: hit.loc?.column ?? 1 }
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

  function hitKey(hit) {
    const loc = hitLoc(hit)
    return `${loc.file}:${loc.line}:${loc.column}|${hit.variant ?? ''}`
  }

  /**
   * Merge hits from all scan sources by their result (call site and variant),
   * so one reference seen by both the config scan and the built-in probe is
   * counted and warned once. A resolved hit wins over an unresolved fallback
   * at the same site.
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

  /**
   * Classify collected hits for one in-use variant set.
   * Emits warnings for invalid/non-static values, unknown literals, unresolved
   * resolution fallbacks and variants not in use; calls onCount for each counted
   * (variant, name) pair.
   */
  async function classifyHits(hits, inUse, onCount) {
    for (const hit of dedupeHits(hits)) {
      warnVariantResult(hit)
      if (hit.variant === null) continue
      const variants = hit.variant === 'all' ? [...inUse] : [hit.variant]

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
        continue
      }

      if (hit.resolution?.state === 'unresolved') {
        diagnostics.warn(
          'import-resolution-failure',
          `could not resolve call target to ${PACKAGE_NAME}; counted "${hit.value}" as a fallback.`,
          hitLoc(hit),
        )
      }

      for (const variant of variants) {
        if (!inUse.has(variant)) {
          onCount({ kind: 'not-in-use', hit, variant })
          continue
        }
        const data = await loadIconData(variant)
        if (!Object.prototype.hasOwnProperty.call(data, hit.value)) {
          diagnostics.warn(
            'unknown-literal',
            `"${hit.value}" is not a known icon name for variant "${variant}"; not counted.`,
            hitLoc(hit),
          )
          continue
        }
        onCount({
          kind: 'count',
          hit,
          variant,
          name: hit.value,
          fallback: hit.resolution?.state === 'unresolved',
        })
      }
    }
  }

  function scheduleDevFlush() {
    if (devTimer) clearTimeout(devTimer)
    devTimer = setTimeout(async () => {
      devTimer = null
      const inUse = inUseVariants()
      const hits = []
      for (const list of configHitsByFile.values()) hits.push(...list)
      for (const list of probeHitsByFile.values()) hits.push(...list)
      await classifyHits(hits, inUse, (event) => {
        if (event.kind === 'not-in-use') {
          diagnostics.warn('variant-not-in-use', variantNotInUseMessage(event.variant), hitLoc(event.hit))
        }
      })
    }, 300)
    devTimer.unref?.()
  }

  function resolveWithServer(server, specifier, importer) {
    return server.environments.client.pluginContainer.resolveId(specifier, importer).then((resolved) => {
      if (!resolved?.id) return resolved
      const metadata = server.environments.client.depsOptimizer?.metadata
      if (!metadata) return resolved
      const cleanPath = toPosixPath(stripQuery(resolved.id))
      const deps = [
        ...Object.values(metadata.optimized ?? {}),
        ...Object.values(metadata.discovered ?? {}),
      ]
      for (const dep of deps) {
        if (dep?.src && dep.file && toPosixPath(dep.file) === cleanPath) {
          return { ...resolved, id: dep.src }
        }
      }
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

  async function scanAndRecord(file, resolver, devMode) {
    const posixFile = toPosixPath(file)
    const hits = await scanFile({
      file: posixFile,
      entries,
      root: scanRoot,
      defaultVariant: options.defaultVariant,
      resolver,
      onParseError: (failedFile, error) => {
        diagnostics.warn(
          'parse-error',
          `failed to parse ${failedFile}: ${error?.message ?? String(error)}`,
          { file: failedFile, line: 1, column: 1 },
        )
      },
    })
    configHitsByFile.set(posixFile, hits)
    if (devMode) scheduleDevFlush()
  }

  function reportParseError(failedFile, error) {
    diagnostics.warn(
      'parse-error',
      `failed to parse ${failedFile}: ${error?.message ?? String(error)}`,
      { file: failedFile, line: 1, column: 1 },
    )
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
      if (options.scan) {
        const builder = createScanBuilder()
        const result = options.scan(builder.s)
        entries = compileMatchers(normalizeScanResult(result, builder))
        scanEnabled = true
      }
    },

    async buildStart() {
      if (config?.command === 'build') staleRefIds.clear()
      clearModuleInfoCache()
      clearRealPathCache()
      if (!scanEnabled) return
      const files = await resolveGlobFiles(entries, scanRoot)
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
      const hits = await probeFile({
        file: request.file,
        ext: request.ext,
        code,
        defaultVariant: options.defaultVariant,
        resolver: (specifier, importer) => resolveSpecifier(this, specifier, importer),
        onParseError: reportParseError,
      })
      probeHitsByFile.set(rawId, hits)
      if (config?.command === 'serve') scheduleDevFlush()
      return null
    },

    configureServer(server) {
      devServer = server
      server.middlewares.use((req, res, next) => {
        const match = DEV_ROUTE.exec(req.url ?? '')
        if (!match) return next()
        const variant = match[1]
        readFile(fontPath(variant))
          .then((bytes) => {
            res.statusCode = 200
            res.setHeader('Content-Type', 'font/woff2')
            res.setHeader('Cache-Control', 'no-cache')
            res.end(bytes)
          })
          .catch(next)
      })

      const resolver = (specifier, importer) => resolveWithServer(server, specifier, importer)

      if (scanEnabled) {
        resolveGlobFiles(entries, scanRoot)
          .then(async (files) => {
            for (const file of files) await scanAndRecord(file, resolver, true)
          })
          .catch((error) => {
            diagnostics.warn('scan-error', `failed to scan configured files: ${error?.message ?? String(error)}`, null)
          })
      }

      const handle = async (file, removed) => {
        clearRealPathCache()
        const resolved = toPosixPath(path.resolve(file))
        invalidateModuleInfo(resolved)
        if (removed) {
          probeHitsByFile.delete(resolved)
          deleteHitsByFile(probeHitsByFile, resolved)
          scheduleDevFlush()
          if (scanEnabled) {
            const relative = relativePath(scanRoot, resolved)
            if (entries.some((entry) => entry.matcher(relative))) {
              configHitsByFile.delete(resolved)
              deleteHitsByFile(configHitsByFile, resolved)
            }
          }
          return
        }
        if (!scanEnabled) return
        const relative = relativePath(scanRoot, resolved)
        if (!entries.some((entry) => entry.matcher(relative))) return
        await scanAndRecord(resolved, resolver, true)
      }
      const safeHandle = (file, removed) => {
        handle(file, removed).catch((error) => {
          diagnostics.warn('scan-error', `failed to rescan ${file}: ${error?.message ?? String(error)}`, null)
        })
      }
      server.watcher?.on('add', (file) => safeHandle(file, false))
      server.watcher?.on('change', (file) => safeHandle(file, false))
      server.watcher?.on('unlink', (file) => safeHandle(file, true))

      server.httpServer?.on('close', () => {
        if (devTimer) clearTimeout(devTimer)
        clearModuleInfoCache()
        clearRealPathCache()
      })
    },

    generateBundle: {
      order: 'post',
      async handler(_outputOptions, bundle) {
        const inUse = inUseVariants()
        const allHits = []
        for (const list of configHitsByFile.values()) allHits.push(...list)
        for (const list of probeHitsByFile.values()) allHits.push(...list)
        const counts = new Map()
        const fallbacks = new Map()
        for (const variant of VARIANTS) {
          counts.set(variant, new Set())
          fallbacks.set(variant, 0)
        }
        await classifyHits(allHits, inUse, (event) => {
          if (event.kind === 'not-in-use') {
            diagnostics.warn('variant-not-in-use', variantNotInUseMessage(event.variant), hitLoc(event.hit))
            return
          }
          counts.get(event.variant).add(event.name)
          if (event.fallback) fallbacks.set(event.variant, fallbacks.get(event.variant) + 1)
        })

        for (const refId of staleRefIds) {
          const fileName = this.getFileName(refId)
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
          const source = await subsetFont(fontBytes, iconData, names)
          if (importedVariants.has(variant)) {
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

  const cssPlugin = {
    name: 'material-symbols-baseline:font-reducer-css',

    applyToEnvironment(environment) {
      return environment.name === 'client'
    },

    async transform(code, rawId) {
      if (config === null) return null
      if (!CSS_REQUEST_RE.test(rawId)) return null
      if (COMMONJS_PROXY_RE.test(rawId) || SPECIAL_QUERY_RE.test(rawId)) return null
      const rewritten = rewriteFontFaces(code, {
        config,
        importedVariants,
        staleRefIds,
        onVariantImported: () => {
          if (config.command === 'serve') scheduleDevFlush()
        },
      })
      if (rewritten === null) return null
      return { code: rewritten, map: null }
    },
  }

  return [prePlugin, cssPlugin]
}
