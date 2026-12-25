import fs from 'node:fs'
import path from 'node:path'

export function toPosixPath(filePath) {
  return filePath.replace(/\\/g, '/')
}

export function relativePath(from, to) {
  return toPosixPath(path.relative(path.resolve(from), path.resolve(to)))
}

const realPathCache = new Map()

function realPath(filePath) {
  const key = toPosixPath(path.resolve(filePath))
  if (realPathCache.has(key)) return realPathCache.get(key)
  try {
    const resolved = toPosixPath(fs.realpathSync.native(key))
    realPathCache.set(key, resolved)
    return resolved
  } catch {
    return key
  }
}

export function clearRealPathCache() {
  realPathCache.clear()
}

export function invalidateRealPathCache(filePath) {
  const key = toPosixPath(path.resolve(filePath))
  const known = realPathCache.get(key)
  const targets = new Set([key])
  if (known) targets.add(known)
  for (const [cachedKey, cachedValue] of [...realPathCache]) {
    if (targets.has(cachedKey) || targets.has(cachedValue)) {
      realPathCache.delete(cachedKey)
    }
  }
}

export function sameFile(a, b) {
  if (!a || !b) return false
  if (path.relative(path.resolve(a), path.resolve(b)) === '') return true
  return path.relative(realPath(a), realPath(b)) === ''
}

function relativeInside(filePath, dir) {
  const relative = path.relative(path.resolve(dir), path.resolve(filePath))
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

export function isWithinDir(filePath, dir) {
  if (!filePath || !dir) return false
  if (relativeInside(filePath, dir)) return true
  return relativeInside(realPath(filePath), realPath(dir))
}
