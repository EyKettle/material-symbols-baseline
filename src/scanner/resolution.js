import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseModule } from './ast.js'
import { analyzeModule, isLocallyDeclared, lookupAlias } from './module-info.js'
import { sameFile, toPosixPath } from '../paths.js'

const infoCache = new Map()
const MAX_INFO_CACHE_ENTRIES = 128
const traceMemo = new Map()
const MAX_TRACE_MEMO_ENTRIES = 512
const resolveMemo = new Map()
const MAX_RESOLVE_MEMO_ENTRIES = 2048
const packageDependencyMemo = new Map()
const MAX_PACKAGE_DEPENDENCY_ENTRIES = 256
const resolverKeys = new WeakMap()
let nextResolverKey = 0

let moduleInfoResolver = null

function boundedMemoGet(map, key) {
  if (!map.has(key)) return undefined
  const value = map.get(key)
  map.delete(key)
  map.set(key, value)
  return value
}

function boundedMemoSet(map, key, value, limit) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    map.delete(map.keys().next().value)
  }
}

function clearResolutionMemo() {
  traceMemo.clear()
  resolveMemo.clear()
  packageDependencyMemo.clear()
}

export function setModuleInfoResolver(resolver) {
  moduleInfoResolver = resolver
}

export async function loadModuleInfo(file) {
  if (moduleInfoResolver) {
    const provided = await moduleInfoResolver(file)
    if (provided) return provided
  }
  const cached = boundedMemoGet(infoCache, file)
  if (cached !== undefined) {
    const info = await cached
    if (!info) infoCache.delete(file)
    return info
  }
  const promise = (async () => {
    try {
      const code = await readFile(file, 'utf8')
      const ast = parseModule(code, file)
      return analyzeModule(ast, { includeScopeOf: false })
    } catch {
      return null
    }
  })()
  boundedMemoSet(infoCache, file, promise, MAX_INFO_CACHE_ENTRIES)
  const info = await promise
  if (!info) infoCache.delete(file)
  return info
}

export function clearModuleInfoCache() {
  infoCache.clear()
  clearResolutionMemo()
}

export function invalidateModuleInfo(file) {
  for (const key of [...infoCache.keys()]) {
    if (key === file || sameFile(key, file)) infoCache.delete(key)
  }
  clearResolutionMemo()
}

function resolverKey(resolver) {
  if (typeof resolver !== 'function') return 0
  let key = resolverKeys.get(resolver)
  if (key === undefined) {
    nextResolverKey += 1
    key = nextResolverKey
    resolverKeys.set(resolver, key)
  }
  return key
}

async function resolveSpecifierUncached(resolver, specifier, importer) {
  try {
    const resolved = await resolver(specifier, importer)
    if (!resolved) return { state: 'unresolved' }
    const isExternal = typeof resolved === 'object' && resolved.external === true
    let id = typeof resolved === 'string' ? resolved : resolved.id
    if (typeof id !== 'string' || id.length === 0) return { state: 'unresolved' }
    if (id.startsWith('\0')) return { state: 'no' }
    if (id.startsWith('file:')) {
      try {
        id = fileURLToPath(id.replace(/\?.*$/, ''))
      } catch {
        return { state: 'unresolved' }
      }
    } else if (!/^[a-zA-Z]:[\\/]/.test(id) && /^[a-z]+:/i.test(id)) {
      return isExternal ? { state: 'external', id } : { state: 'no' }
    }
    if (isExternal) return { state: 'external', id }
    return { state: 'resolved', file: toPosixPath(id.replace(/\?.*$/, '')) }
  } catch {
    return { state: 'unresolved' }
  }
}

export async function resolveSpecifier(resolver, specifier, importer) {
  if (typeof resolver !== 'function') return { state: 'unresolved' }
  const key = `${resolverKey(resolver)}\0${importer}\0${specifier}`
  const cached = boundedMemoGet(resolveMemo, key)
  if (cached !== undefined) return cached
  const promise = resolveSpecifierUncached(resolver, specifier, importer)
  boundedMemoSet(resolveMemo, key, promise, MAX_RESOLVE_MEMO_ENTRIES)
  try {
    const result = await promise
    if (resolveMemo.get(key) === promise) {
      boundedMemoSet(resolveMemo, key, Promise.resolve(result), MAX_RESOLVE_MEMO_ENTRIES)
    }
    return result
  } catch (error) {
    if (resolveMemo.get(key) === promise) resolveMemo.delete(key)
    throw error
  }
}

function bindingOf(info, name, scope = null, visited = new Map()) {
  const current = scope ?? info.moduleScope
  let names = visited.get(current)
  if (!names) {
    names = new Set()
    visited.set(current, names)
  }
  if (names.has(name)) return null
  names.add(name)
  const alias = lookupAlias(info, name, current)
  if (alias) {
    const value = alias.value
    if (value.type === 'identifier') return bindingOf(info, value.name, alias.scope, visited)
    if (value.type === 'member') {
      const base = bindingOf(info, value.object, alias.scope, visited)
      if (base?.kind === 'namespace') {
        return { kind: 'member', source: base.source, property: value.property }
      }
      if (base?.kind === 'import') {
        return { kind: 'import', source: base.source, imported: `${base.imported}.${value.property}` }
      }
      return null
    }
  }
  if (isLocallyDeclared(info, name, current)) return null
  const imported = info.imports.get(name)
  if (imported) {
    if (imported.imported === '*') return { kind: 'namespace', source: imported.source }
    return { kind: 'import', source: imported.source, imported: imported.imported }
  }
  return null
}

function unresolvedSource(target, source, imported) {
  if (source === target.module) {
    return { state: imported === target.exportName ? 'hit' : 'no' }
  }
  return { state: 'unresolved' }
}

function isTargetFile(file, targetFile) {
  return Boolean(targetFile) && sameFile(file, targetFile)
}

function nodeModulesPackageDir(file) {
  if (!file) return null
  let posix = toPosixPath(file)
  if (posix.startsWith('node_modules/')) posix = `/${posix}`
  const marker = '/node_modules/'
  const index = posix.lastIndexOf(marker)
  if (index === -1) return null
  const prefix = posix.slice(0, index + marker.length)
  const rest = posix.slice(index + marker.length)
  const parts = rest.split('/')
  if (!parts[0]) return null
  if (parts[0].startsWith('@')) {
    if (!parts[1]) return null
    return `${prefix}${parts[0]}/${parts[1]}`
  }
  return `${prefix}${parts[0]}`
}

function packageNameFromSpecifier(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/')) return null
  const parts = specifier.split('/')
  if (parts[0].startsWith('@')) return parts[1] ? `${parts[0]}/${parts[1]}` : null
  return parts[0]
}

async function packageDeclaresTarget(packageDir, target) {
  const targetPackage = packageNameFromSpecifier(target.module)
  if (!targetPackage) return false
  const key = `${packageDir}\0${targetPackage}`
  const cached = boundedMemoGet(packageDependencyMemo, key)
  if (cached !== undefined) return cached
  const promise = (async () => {
    try {
      const manifest = JSON.parse(await readFile(`${packageDir}/package.json`, 'utf8'))
      for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) {
        const entries = manifest?.[field]
        if (entries && typeof entries === 'object' && Object.hasOwn(entries, targetPackage)) return true
      }
      return manifest?.name === targetPackage
    } catch {
      return false
    }
  })()
  boundedMemoSet(packageDependencyMemo, key, promise, MAX_PACKAGE_DEPENDENCY_ENTRIES)
  const result = await promise
  if (packageDependencyMemo.get(key) === promise) {
    boundedMemoSet(packageDependencyMemo, key, result, MAX_PACKAGE_DEPENDENCY_ENTRIES)
  }
  return result
}

function infoReferencesTarget(info, target) {
  const matches = (source) => source === target.module || source?.startsWith(`${target.module}/`)
  for (const imported of info.imports?.values?.() ?? []) {
    if (matches(imported.source)) return true
  }
  for (const source of info.stars ?? []) {
    if (matches(source)) return true
  }
  for (const entry of info.exports?.values?.() ?? []) {
    if (entry && matches(entry.source)) return true
  }
  return false
}

async function isPrunedNodeModules(file, target) {
  const dir = nodeModulesPackageDir(file)
  if (!dir) return false
  if (target.packageDir === undefined) {
    target.packageDir = nodeModulesPackageDir(target.file ?? '')
  }
  if (target.packageDir && dir === target.packageDir) return false
  if (target.file && sameFile(file, target.file)) return false
  if (await packageDeclaresTarget(dir, target)) return false
  const info = await loadModuleInfo(file)
  if (info && infoReferencesTarget(info, target)) return false
  return true
}

async function traceExportInner(resolver, file, exportName, visited, target, inTarget) {
  if (await isPrunedNodeModules(file, target)) return { state: 'no' }
  const atTarget = inTarget || (isTargetFile(file, target.file) && exportName === target.exportName)
  const key = `${file}#${exportName}`
  if (visited.has(key)) return { state: 'unresolved' }
  visited.add(key)
  try {
    const info = await loadModuleInfo(file)
    if (!info) return { state: 'unresolved' }
    const dot = exportName.indexOf('.')
    if (dot > 0) {
      const baseName = exportName.slice(0, dot)
      const rest = exportName.slice(dot + 1)
      const base = await traceExport(resolver, file, baseName, visited, target, inTarget)
      if (base.state === 'namespace') {
        const resolved = await resolveSpecifier(resolver, base.source, base.file)
        if (resolved.state === 'unresolved') return unresolvedSource(target, base.source, rest)
        if (resolved.state === 'no') return { state: 'no' }
        if (resolved.state === 'external') {
          if (target.externalId && resolved.id === target.externalId && rest === target.exportName) {
            return { state: 'hit' }
          }
          return { state: 'no' }
        }
        return traceExport(resolver, resolved.file, rest, visited, target, inTarget)
      }
      if (base.state === 'unresolved') return base
      return { state: 'no' }
    }
    if (atTarget && info.hasEsmExports === false) return { state: 'hit' }
    const entry = info.exports.get(exportName)
    if (entry) {
      if (entry.type === 'definition') return atTarget ? { state: 'hit' } : { state: 'no' }
      if (entry.type === 'namespace') return { state: 'namespace', source: entry.source, file }
      if (entry.type === 'reexport') {
        const resolved = await resolveSpecifier(resolver, entry.source, file)
        if (resolved.state === 'unresolved') return unresolvedSource(target, entry.source, entry.imported)
        if (resolved.state === 'no') return { state: 'no' }
        if (resolved.state === 'external') {
          if (target.externalId && resolved.id === target.externalId && entry.imported === target.exportName) {
            return { state: 'hit' }
          }
          return { state: 'no' }
        }
        return traceExport(resolver, resolved.file, entry.imported, visited, target, atTarget)
      }
      if (entry.type === 'local') {
        const binding = bindingOf(info, entry.local)
        if (binding?.kind === 'import') {
          const resolved = await resolveSpecifier(resolver, binding.source, file)
          if (resolved.state === 'unresolved') return unresolvedSource(target, binding.source, binding.imported)
          if (resolved.state === 'no') return { state: 'no' }
          if (resolved.state === 'external') {
            if (target.externalId && resolved.id === target.externalId && binding.imported === target.exportName) {
              return { state: 'hit' }
            }
            return { state: 'no' }
          }
          return traceExport(resolver, resolved.file, binding.imported, visited, target, atTarget)
        }
        if (binding?.kind === 'member') {
          const resolved = await resolveSpecifier(resolver, binding.source, file)
          if (resolved.state === 'unresolved') return unresolvedSource(target, binding.source, binding.property)
          if (resolved.state === 'no') return { state: 'no' }
          if (resolved.state === 'external') {
            if (target.externalId && resolved.id === target.externalId && binding.property === target.exportName) {
              return { state: 'hit' }
            }
            return { state: 'no' }
          }
          return traceExport(resolver, resolved.file, binding.property, visited, target, atTarget)
        }
        if (binding?.kind === 'namespace') return { state: 'namespace', source: binding.source, file }
        return atTarget ? { state: 'hit' } : { state: 'no' }
      }
    }
    let sawUnresolved = false
    for (const source of info.stars) {
      const resolved = await resolveSpecifier(resolver, source, file)
      if (resolved.state === 'unresolved') {
        sawUnresolved = true
        continue
      }
      if (resolved.state === 'no') continue
      if (resolved.state === 'external') {
        if (target.externalId && resolved.id === target.externalId && exportName === target.exportName) {
          return { state: 'hit' }
        }
        continue
      }
      const result = await traceExport(resolver, resolved.file, exportName, visited, target, atTarget)
      if (result.state === 'hit' || result.state === 'namespace') return result
      if (result.state === 'unresolved') sawUnresolved = true
    }
    return sawUnresolved ? { state: 'unresolved' } : { state: 'no' }
  } finally {
    visited.delete(key)
  }
}

async function traceExport(resolver, file, exportName, visited, target, inTarget) {
  const targetKey = target.file ?? target.externalId ?? target.module
  const memoKey = `${resolverKey(resolver)}\0${targetKey}\0${target.exportName}\0${inTarget ? '1' : '0'}\0${file}\0${exportName}`
  const cached = boundedMemoGet(traceMemo, memoKey)
  if (cached !== undefined) return cached
  const result = await traceExportInner(resolver, file, exportName, visited, target, inTarget)
  boundedMemoSet(traceMemo, memoKey, result, MAX_TRACE_MEMO_ENTRIES)
  return result
}

function publicState(result) {
  return result.state === 'namespace' ? { state: 'no' } : result
}

function calleeBinding(info, callee, scope) {
  if (callee.type === 'identifier') {
    return bindingOf(info, callee.name, scope)
  }
  if (callee.type === 'member') {
    const base = bindingOf(info, callee.object, scope)
    if (!base) return null
    if (base.kind === 'namespace') {
      return { kind: 'member', source: base.source, property: callee.property }
    }
    if (base.kind === 'import') {
      return { kind: 'import', source: base.source, imported: `${base.imported}.${callee.property}` }
    }
    if (base.kind === 'member') {
      return { kind: 'member', source: base.source, property: `${base.property}.${callee.property}` }
    }
  }
  return null
}

export async function resolveCallTarget({ resolver, file, info, callee, scope = null, targetModule, targetExport }) {
  const binding = calleeBinding(info, callee, scope)
  if (!binding || binding.kind === 'namespace') return { state: 'no' }
  const source = binding.source
  const imported = binding.kind === 'import' ? binding.imported : binding.property
  const resolved = await resolveSpecifier(resolver, source, file)
  if (resolved.state === 'unresolved') {
    if (source === targetModule) {
      return { state: imported === targetExport ? 'hit' : 'no' }
    }
    return { state: 'unresolved' }
  }
  if (resolved.state === 'no') return { state: 'no' }
  const targetEntry = await resolveSpecifier(resolver, targetModule, file)
  const target = {
    module: targetModule,
    exportName: targetExport,
    file: targetEntry.state === 'resolved' ? targetEntry.file : null,
    externalId: targetEntry.state === 'external' ? targetEntry.id : null,
    packageDir: undefined,
  }
  if (resolved.state === 'external') {
    if (target.externalId && resolved.id === target.externalId && imported === target.exportName) {
      return { state: 'hit' }
    }
    return { state: 'no' }
  }
  const onTarget = isTargetFile(resolved.file, target.file) && imported === target.exportName
  return publicState(await traceExport(resolver, resolved.file, imported, new Set(), target, onTarget))
}
