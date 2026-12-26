import { escapePath, glob } from 'tinyglobby'
import picomatch from 'picomatch'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { parseModule } from './ast.js'
import { analyzeModule } from './module-info.js'
import { matchJsxRules } from './jsx.js'
import { matchCssRules, parseCss } from './css.js'
import { matchCallRules } from './call.js'
import { loadModuleInfo } from './resolution.js'
import { PACKAGE_NAME } from '../constants.js'
import { relativePath, toPosixPath } from '../paths.js'

const JS_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/i
const CSS_EXTENSIONS = /\.(?:css|pcss|postcss)$/i

function relativeTo(root, file) {
  return relativePath(root, file)
}

export function compileMatchers(entries, root, { outDir } = {}) {
  return entries.map((entry) => {
    const ignore = globIgnores(entry.glob, root, outDir)
    return { ...entry, matcher: picomatch(entry.glob, { dot: false, ignore }) }
  })
}

function globTargets(globPattern, target) {
  if (!target) return false
  const normalized = toPosixPath(target).replace(/^\.\//, '')
  if (!normalized || normalized.startsWith('..')) return false
  if (normalized.includes('/')) {
    return globPattern === normalized || globPattern.startsWith(`${normalized}/`) || globPattern.includes(`/${normalized}/`)
  }
  return globPattern.split(/[\\/]+/).includes(normalized)
}

function globIgnores(pattern, root, outDir) {
  const ignore = []
  if (!globTargets(pattern, 'node_modules')) {
    ignore.push('**/node_modules/**', 'node_modules/**')
  }
  const outDirRelative = outDir ? relativePath(root, path.resolve(root, outDir)) : null
  if (outDirRelative && !outDirRelative.startsWith('..') && !globTargets(pattern, outDirRelative)) {
    ignore.push(`${escapePath(outDirRelative)}/**`)
  }
  return ignore
}

export async function resolveGlobFiles(entries, root, { outDir } = {}) {
  const files = new Set()
  for (const entry of entries) {
    const matched = await glob([entry.glob], {
      cwd: root,
      absolute: true,
      dot: false,
      ignore: globIgnores(entry.glob, root, outDir),
    })
    for (const file of matched) files.add(toPosixPath(path.resolve(file)))
  }
  return [...files]
}

function entriesForFile(entries, file, root) {
  const relative = relativeTo(root, file)
  return entries.filter((entry) => entry.matcher(relative))
}

export async function scanFile({ file, code, entries, root, defaultVariant, resolver, onParseError }) {
  const rules = entriesForFile(entries, file, root).map((entry) => entry.rule)
  if (rules.length === 0) return []
  const hits = []

  if (CSS_EXTENSIONS.test(file)) {
    const cssRules = rules.filter((rule) => rule.anchor.type === 'css')
    if (cssRules.length === 0) return []
    const source = code ?? (await readFile(file, 'utf8'))
    let rootNode
    try {
      rootNode = parseCss(source)
    } catch (error) {
      onParseError?.(file, error)
      return []
    }
    return matchCssRules(rootNode, cssRules, defaultVariant)
      .filter((hit) => !hit.emptyContent)
      .map((hit) => ({ ...hit, file: toPosixPath(file) }))
  }

  if (!JS_EXTENSIONS.test(file)) return []
  const jsxRules = rules.filter((rule) => rule.anchor.type === 'jsx')
  const callRules = rules.filter((rule) => rule.anchor.type === 'call')
  if (jsxRules.length === 0 && callRules.length === 0) return []
  const source = code ?? (await readFile(file, 'utf8'))
  let ast
  try {
    ast = parseModule(source, file)
  } catch (error) {
    onParseError?.(file, error)
    return []
  }
  const info = analyzeModule(ast)
  if (jsxRules.length > 0) {
    hits.push(
      ...(await matchJsxRules(ast, jsxRules, defaultVariant, {
        file,
        info,
        resolver,
        loadModuleInfo,
      })),
    )
  }
  if (callRules.length > 0) {
    hits.push(
      ...(await matchCallRules(ast, callRules, defaultVariant, {
        file,
        info,
        resolver,
      })),
    )
  }
  return hits.map((hit) => ({ ...hit, file: toPosixPath(file) }))
}

const PROBE_RULE = {
  anchor: { type: 'call', module: PACKAGE_NAME, exportName: 'icon' },
  value: { type: 'arg', index: 0 },
  variantSource: null,
}

export async function probeFile({ file, ext, code, resolver, defaultVariant, onParseError }) {
  const effectiveExt = ext ?? path.extname(file).toLowerCase()
  if (!JS_EXTENSIONS.test(effectiveExt)) return []
  if (!/\bimport\b/.test(code)) return []
  let ast
  try {
    ast = parseModule(code, file, effectiveExt)
  } catch (error) {
    onParseError?.(file, error)
    return []
  }
  const info = analyzeModule(ast)
  const hits = await matchCallRules(ast, [PROBE_RULE], defaultVariant, { file, info, resolver })
  return hits.map((hit) => ({ ...hit, file: toPosixPath(file) }))
}
