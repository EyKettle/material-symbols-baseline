import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toPosixPath } from './paths.js'

export const PACKAGE_NAME = 'material-symbols-baseline'
export const VARIANTS = ['outlined', 'rounded', 'sharp']
export const DEFAULT_VARIANT = 'outlined'

export const PACKAGE_DIR = toPosixPath(path.resolve(fileURLToPath(new URL('..', import.meta.url))))

export function fontFileName(variant) {
  return `material-symbols-${variant}.woff2`
}

export function fontPath(variant) {
  return fileURLToPath(new URL(`../assets/${fontFileName(variant)}`, import.meta.url))
}

export function iconDataPath(variant) {
  return fileURLToPath(new URL(`../assets/icon-data-${variant}.json`, import.meta.url))
}
