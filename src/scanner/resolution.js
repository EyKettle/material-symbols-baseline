import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { parseModule } from './ast.js'
import { analyzeModule, lookupAlias, lookupConst } from './module-info.js'

const infoCache = new Map()

let moduleInfoResolver = null

export function setModuleInfoResolver(resolver) {
  moduleInfoResolver = resolver
}

export async function loadModuleInfo(file) {
  if (moduleInfoResolver) {
    const provided = await moduleInfoResolver(file)
    if (provided) return provided
  }
  if (!infoCache.has(file)) {
    const promise = (async () => {
      try {
        const code = await readFile(file, 'utf8')
        return analyzeModule(parseModule(code, file))
      } catch {
        return null
      }
    })()
    infoCache.set(file, promise)
  }
  return infoCache.get(file)
}

export function clearModuleInfoCache() {
  infoCache.clear()
}

export function invalidateModuleInfo(file) {
  infoCache.delete(file)
}

async function resolveSpecifier(resolver, specifier, importer) {
  try {
    const resolved = await resolver(specifier, importer)
    if (!resolved) return { state: 'unresolved' }
    const id = typeof resolved === 'string' ? resolved : resolved.id
    if (!id || id.startsWith('\0')) return { state: 'unresolved' }
    if (!/^[a-zA-Z]:[\\/]/.test(id) && /^[a-z]+:/i.test(id) && !id.startsWith('file:')) {
      return { state: 'unresolved' }
    }
    return { state: 'resolved', file: id.replace(/\?.*$/, '') }
  } catch {
    return { state: 'unresolved' }
  }
}

function bindingOf(info, name, scope = null, visited = new Set()) {
  if (visited.has(name)) return null
  visited.add(name)
  const alias = lookupAlias(info, name, scope)
  if (alias) {
    if (alias.type === 'identifier') return bindingOf(info, alias.name, scope, visited)
    if (alias.type === 'member') {
      const base = bindingOf(info, alias.object, scope, visited)
      if (base?.kind === 'namespace') {
        return { kind: 'member', source: base.source, property: alias.property }
      }
      if (base?.kind === 'import') {
        return { kind: 'import', source: base.source, imported: `${base.imported}.${alias.property}` }
      }
      return null
    }
  }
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
  return Boolean(targetFile) && path.resolve(file) === path.resolve(targetFile)
}

async function traceExport(resolver, file, exportName, visited, target, inTarget) {
  const atTarget = inTarget || (isTargetFile(file, target.file) && exportName === target.exportName)
  const key = `${file}#${exportName}`
  if (visited.has(key)) return { state: 'unresolved' }
  visited.add(key)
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
      return traceExport(resolver, resolved.file, rest, visited, target, inTarget)
    }
    if (base.state === 'unresolved') return base
    return { state: 'no' }
  }
  const entry = info.exports.get(exportName)
  if (entry) {
    if (entry.type === 'definition') return atTarget ? { state: 'hit' } : { state: 'no' }
    if (entry.type === 'namespace') return { state: 'namespace', source: entry.source, file }
    if (entry.type === 'reexport') {
      const resolved = await resolveSpecifier(resolver, entry.source, file)
      if (resolved.state === 'unresolved') return unresolvedSource(target, entry.source, entry.imported)
      return traceExport(resolver, resolved.file, entry.imported, visited, target, atTarget)
    }
    if (entry.type === 'local') {
      const binding = bindingOf(info, entry.local)
      if (binding?.kind === 'import') {
        const resolved = await resolveSpecifier(resolver, binding.source, file)
        if (resolved.state === 'unresolved') return unresolvedSource(target, binding.source, binding.imported)
        return traceExport(resolver, resolved.file, binding.imported, visited, target, atTarget)
      }
      if (binding?.kind === 'member') {
        const resolved = await resolveSpecifier(resolver, binding.source, file)
        if (resolved.state === 'unresolved') return unresolvedSource(target, binding.source, binding.property)
        return traceExport(resolver, resolved.file, binding.property, visited, target, atTarget)
      }
      if (binding?.kind === 'namespace') return { state: 'no' }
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
    const result = await traceExport(resolver, resolved.file, exportName, visited, target, atTarget)
    if (result.state === 'hit') return result
    if (result.state === 'unresolved') sawUnresolved = true
  }
  return sawUnresolved ? { state: 'unresolved' } : { state: 'no' }
}

function publicState(result) {
  return result.state === 'namespace' ? { state: 'no' } : result
}

export async function resolveCallTarget({ resolver, file, info, callee, scope = null, targetModule, targetExport }) {
  const targetEntry = await resolveSpecifier(resolver, targetModule, file)
  const target = {
    module: targetModule,
    exportName: targetExport,
    file: targetEntry.state === 'resolved' ? targetEntry.file : null,
  }
  let binding
  if (callee.type === 'identifier') {
    binding = bindingOf(info, callee.name, scope)
  } else {
    const base = bindingOf(info, callee.object, scope)
    if (!base) return { state: 'no' }
    if (base.kind === 'namespace') {
      binding = { kind: 'member', source: base.source, property: callee.property }
    } else if (base.kind === 'import') {
      binding = { kind: 'import', source: base.source, imported: `${base.imported}.${callee.property}` }
    } else if (base.kind === 'member') {
      binding = { kind: 'member', source: base.source, property: `${base.property}.${callee.property}` }
    } else {
      return { state: 'no' }
    }
  }
  if (!binding || binding.kind === 'namespace') return { state: 'no' }
  const source = binding.source
  const imported = binding.kind === 'import' ? binding.imported : binding.property
  const resolved = await resolveSpecifier(resolver, source, file)
  if (resolved.state === 'unresolved') {
    return unresolvedSource(target, source, imported)
  }
  const onTarget = isTargetFile(resolved.file, target.file) && imported === target.exportName
  return publicState(await traceExport(resolver, resolved.file, imported, new Set(), target, onTarget))
}
