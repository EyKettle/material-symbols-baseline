import { setModuleInfoResolver } from '../../src/scanner/resolution.js'

export async function withModuleInfoResolver(resolver, run) {
  setModuleInfoResolver(resolver)
  try {
    return await run()
  } finally {
    setModuleInfoResolver(null)
  }
}
