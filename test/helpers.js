import { realpathSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readdir, readFile, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const repoRoot = realpathSync.native(path.resolve(import.meta.dirname, '..'))
export const tmpRoot = realpathSync.native(os.tmpdir())
export const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
const repoRootPosix = repoRoot.replace(/\\/g, '/')
export const repoRootFsUrl = repoRootPosix.startsWith('/') ? `/@fs${repoRootPosix}` : `/@fs/${repoRootPosix}`

const fixturePackageJson = JSON.stringify({ name: 'fixture', private: true, type: 'module' })
const fixtureHtml =
  '<!doctype html><html><body><script type="module" src="/src/main.jsx"></script></body></html>'

export async function makeBuildProject() {
  const dir = await mkdtemp(path.join(tmpRoot, 'msb-plugin-'))
  await mkdir(path.join(dir, 'src'), { recursive: true })
  await mkdir(path.join(dir, 'node_modules', 'react'), { recursive: true })
  await symlink(repoRoot, path.join(dir, 'node_modules', 'material-symbols-baseline'), dirLinkType)
  await symlink(path.join(repoRoot, 'node_modules', 'vite'), path.join(dir, 'node_modules', 'vite'), dirLinkType)
  await writeFile(path.join(dir, 'package.json'), fixturePackageJson)
  await writeFile(path.join(dir, 'index.html'), fixtureHtml)
  await writeFile(
    path.join(dir, 'node_modules', 'react', 'package.json'),
    JSON.stringify({
      name: 'react',
      version: '0.0.0',
      type: 'module',
      exports: {
        '.': './index.js',
        './jsx-runtime': './jsx-runtime.js',
        './jsx-dev-runtime': './jsx-dev-runtime.js',
      },
    }),
  )
  await writeFile(path.join(dir, 'node_modules', 'react', 'index.js'), 'export default {}\n')
  await writeFile(
    path.join(dir, 'node_modules', 'react', 'jsx-runtime.js'),
    'export function jsx(t, p) { return { t, p } }\nexport const jsxs = jsx\nexport const Fragment = Symbol("Fragment")\n',
  )
  await writeFile(
    path.join(dir, 'node_modules', 'react', 'jsx-dev-runtime.js'),
    'export { jsx, jsxs, Fragment } from "./jsx-runtime.js"\n',
  )
  return dir
}

export async function makeMetricsProject() {
  const dir = await mkdtemp(path.join(tmpRoot, 'msb-metrics-'))
  await mkdir(path.join(dir, 'src'), { recursive: true })
  await mkdir(path.join(dir, 'node_modules'), { recursive: true })
  await symlink(repoRoot, path.join(dir, 'node_modules', 'material-symbols-baseline'), dirLinkType)
  await symlink(path.join(repoRoot, 'node_modules', 'vite'), path.join(dir, 'node_modules', 'vite'), dirLinkType)
  await writeFile(path.join(dir, 'package.json'), fixturePackageJson)
  await writeFile(path.join(dir, 'index.html'), fixtureHtml)
  return dir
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

export function createTestLogger({ warn = false, info = false, warnOnce = false, infoOnce = false } = {}) {
  const warnings = []
  const infos = []
  const logger = {
    warn: warn ? (message) => warnings.push(String(message)) : () => {},
    info: info ? (message) => infos.push(String(message)) : () => {},
    error: () => {},
  }
  if (warnOnce) logger.warnOnce = warn ? (message) => warnings.push(String(message)) : () => {}
  if (infoOnce) logger.infoOnce = info ? (message) => infos.push(String(message)) : () => {}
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
