import { realpathSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readdir, readFile, symlink, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import fontReducer from '../src/index.js'
import { normalizeMetricsOption } from '../src/metrics.js'
import { subsetFont } from '../src/subset.js'

export const repoRoot = realpathSync.native(path.resolve(import.meta.dirname, '..'))
export const tmpRoot = realpathSync.native(os.tmpdir())
export const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
const repoRootPosix = repoRoot.replace(/\\/g, '/')
export const repoRootFsUrl = repoRootPosix.startsWith('/') ? `/@fs${repoRootPosix}` : `/@fs/${repoRootPosix}`

const referenceSubsetCache = new Map()
const referenceAssetCache = new Map()

async function loadReferenceAsset(variant, kind) {
  const key = `${variant}:${kind}`
  let pending = referenceAssetCache.get(key)
  if (!pending) {
    const fileName = kind === 'font' ? `material-symbols-${variant}.woff2` : `icon-data-${variant}.json`
    pending = readFile(path.join(repoRoot, 'assets', fileName), kind === 'data' ? 'utf8' : undefined)
    referenceAssetCache.set(key, pending)
  }
  return pending
}

export async function referenceSubset(variant, names, metrics) {
  const normalizedMetrics = normalizeMetricsOption(metrics)
  const normalizedNames = [...new Set(names)].sort()
  const key = `${variant}:${JSON.stringify(normalizedMetrics)}:${normalizedNames.join(',')}`
  let pending = referenceSubsetCache.get(key)
  if (!pending) {
    pending = (async () => {
      const fontBytes = await loadReferenceAsset(variant, 'font')
      const iconData = JSON.parse(await loadReferenceAsset(variant, 'data'))
      return subsetFont(fontBytes, iconData, normalizedNames, normalizedMetrics)
    })()
    referenceSubsetCache.set(key, pending)
  }
  return pending
}

const fixturePackageJson = JSON.stringify({ name: 'fixture', private: true, type: 'module' })
const fixtureHtml =
  '<!doctype html><html><body><script type="module" src="/src/main.jsx"></script></body></html>'
const fixtureReactPackageJson = JSON.stringify({
  name: 'react',
  version: '0.0.0',
  type: 'module',
  exports: {
    '.': './index.js',
    './jsx-runtime': './jsx-runtime.js',
    './jsx-dev-runtime': './jsx-dev-runtime.js',
  },
})

const cleanupStacks = new WeakMap()

function cleanupStack(t) {
  let stack = cleanupStacks.get(t)
  if (!stack) {
    stack = []
    cleanupStacks.set(t, stack)
    t.after(async () => {
      let firstError
      for (const cleanup of stack.reverse()) {
        try {
          await cleanup()
        } catch (error) {
          firstError ??= error
        }
      }
      if (firstError) throw firstError
    })
  }
  return stack
}

export function onCleanup(t, cleanup) {
  cleanupStack(t).push(cleanup)
}

export async function makeProject(t, { react = false, files = {} } = {}) {
  const dir = await mkdtemp(path.join(tmpRoot, 'msb-project-'))
  cleanupStack(t).push(() => rm(dir, { recursive: true, force: true }))
  await mkdir(path.join(dir, 'src'), { recursive: true })
  await mkdir(path.join(dir, 'node_modules'), { recursive: true })
  await symlink(repoRoot, path.join(dir, 'node_modules', 'material-symbols-baseline'), dirLinkType)
  await symlink(path.join(repoRoot, 'node_modules', 'vite'), path.join(dir, 'node_modules', 'vite'), dirLinkType)
  await writeFile(path.join(dir, 'package.json'), fixturePackageJson)
  await writeFile(path.join(dir, 'index.html'), fixtureHtml)
  if (react) {
    await mkdir(path.join(dir, 'node_modules', 'react'), { recursive: true })
    await writeFile(path.join(dir, 'node_modules', 'react', 'package.json'), fixtureReactPackageJson)
    await writeFile(path.join(dir, 'node_modules', 'react', 'index.js'), 'export default {}\n')
    await writeFile(
      path.join(dir, 'node_modules', 'react', 'jsx-runtime.js'),
      'export function jsx(t, p) { return { t, p } }\nexport const jsxs = jsx\nexport const Fragment = Symbol("Fragment")\n',
    )
    await writeFile(
      path.join(dir, 'node_modules', 'react', 'jsx-dev-runtime.js'),
      'export { jsx, jsxs, Fragment } from "./jsx-runtime.js"\n',
    )
  }
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(dir, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  return dir
}

export function createViteConfig(dir, { logger, ...options } = {}) {
  return {
    root: dir,
    configFile: false,
    logLevel: 'silent',
    ...(logger ? { customLogger: logger } : {}),
    ...options,
  }
}

export async function createPluginDriver(
  t,
  dir,
  options,
  {
    command = 'build',
    base = '/',
    logger = createTestLogger().logger,
    resolve = async () => null,
    ...configOverrides
  } = {},
) {
  const plugins = await fontReducer(options)
  const [prePlugin, cssPlugin] = plugins
  const resolved = { root: dir, logger, base, command, ...configOverrides }
  prePlugin.configResolved(resolved)
  let resolveImpl = resolve
  const context = {
    resolve: (specifier, importer) => resolveImpl(specifier, importer),
  }
  const driver = {
    plugins,
    prePlugin,
    cssPlugin,
    resolved,
    context,
    setResolve(nextResolve) {
      resolveImpl = nextResolve
    },
    transform(code, id) {
      return prePlugin.transform.call(context, code, id)
    },
    buildStart() {
      return prePlugin.buildStart.call(context)
    },
    cssTransform(code, id) {
      return cssPlugin.transform.call({}, code, id)
    },
    shouldTransformCachedModule(options) {
      return cssPlugin.shouldTransformCachedModule(options)
    },
    async generateBundle(bundle = {}, { moduleIds = [], emitFile, getFileName, ...contextOverrides } = {}) {
      const emitted = new Map()
      const names = new Map()
      let nextId = 0
      const bundleContext = {
        resolve: context.resolve,
        getModuleIds: () => moduleIds,
        emitFile(file) {
          if (emitFile) return emitFile(file)
          const refId = `emitted-${nextId++}`
          const fileName = file.fileName ?? `assets/${file.name}`
          names.set(refId, fileName)
          emitted.set(fileName, { ...file, fileName })
          bundle[fileName] = { type: file.type, fileName, source: file.source, name: file.name }
          return refId
        },
        getFileName(refId) {
          if (getFileName) return getFileName(refId)
          return names.get(refId)
        },
        ...contextOverrides,
      }
      await prePlugin.generateBundle.handler.call(bundleContext, {}, bundle)
      return emitted
    },
  }
  onCleanup(t, () => prePlugin.closeBundle())
  return driver
}

export async function readAssetFiles(dir) {
  const assetsDir = path.join(dir, 'assets')
  const entries = await readdir(assetsDir)
  const files = {}
  for (const name of entries) files[name] = await readFile(path.join(assetsDir, name))
  return files
}

export async function listDist(dir) {
  return readAssetFiles(path.join(dir, 'dist'))
}

export async function readOutputTree(dir) {
  const entries = await readdir(dir, { recursive: true })
  const files = {}
  for (const name of entries) {
    const bytes = await readFile(path.join(dir, name)).catch(() => null)
    if (bytes) files[name] = bytes
  }
  return files
}

export async function waitFor(predicate, timeout = 5000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export async function waitForImmediate(predicate, timeout = 5000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setImmediate(resolve))
  }
}

export async function drainTasks() {
  await new Promise((resolve) => setImmediate(resolve))
}

export async function waitForTimers(t, predicate, { step = 100, timeout = 5000 } = {}) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for condition')
    t.mock.timers.tick(step)
    await drainTasks()
  }
}

export function createTestLogger({ warn = false, info = false, warnOnce = false, infoOnce = false } = {}) {
  const warnings = []
  const infos = []
  const logger = {
    warn: warn ? (message) => {
      warnings.push(String(message))
      return undefined
    } : () => undefined,
    info: info ? (message) => {
      infos.push(String(message))
      return undefined
    } : () => undefined,
    error: () => undefined,
  }
  if (warnOnce) {
    logger.warnOnce = warn ? (message) => {
      warnings.push(String(message))
      return undefined
    } : () => undefined
  }
  if (infoOnce) {
    logger.infoOnce = info ? (message) => {
      infos.push(String(message))
      return undefined
    } : () => undefined
  }
  return { logger, warnings, infos }
}

export function createFakeServer(resolveId = async () => null) {
  const handlers = {}
  const fakeServer = {
    middlewares: { use: () => {} },
    watcher: { on: (event, fn) => { handlers[event] = fn } },
    httpServer: { on: () => {} },
    environments: { client: { pluginContainer: { resolveId } } },
  }
  return { fakeServer, handlers }
}
