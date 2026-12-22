import { readFile } from 'node:fs/promises'
import { iconDataPath, VARIANTS } from './constants.js'

const cache = new Map()

export async function loadIconData(variant) {
  if (!VARIANTS.includes(variant)) {
    throw new Error(`Unknown variant: ${variant}`)
  }
  if (!cache.has(variant)) {
    const promise = readFile(iconDataPath(variant), 'utf8').then((text) =>
      JSON.parse(text),
    )
    cache.set(variant, promise)
  }
  return cache.get(variant)
}
