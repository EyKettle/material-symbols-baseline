import test from 'node:test'
import assert from 'node:assert/strict'
import { isWithinDir, relativePath, sameFile, toPosixPath } from '../src/paths.js'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('path identity follows symlinks and POSIX separators', async () => {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'msb-paths-'))
  try {
    const real = path.join(dir, 'real')
    await mkdir(path.join(real, 'src'), { recursive: true })
    await writeFile(path.join(real, 'src', 'a.js'), 'export const a = 1\n')
    const link = path.join(dir, 'link')
    await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(toPosixPath('a\\b\\c.js'), 'a/b/c.js')
    assert.equal(sameFile(path.join(link, 'src', 'a.js'), path.join(real, 'src', 'a.js')), true)
    assert.equal(isWithinDir(path.join(link, 'src', 'a.js'), real), true)
    assert.equal(isWithinDir(path.join(real, 'src', 'a.js'), real), true)
    assert.equal(isWithinDir(real, real), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('relativePath computes platform-native relative paths in POSIX form', () => {
  const base = path.join(process.cwd(), 'base')
  assert.equal(relativePath(base, base), '')
  assert.equal(relativePath(base, path.join(base, 'child', 'file.js')), 'child/file.js')
  assert.equal(relativePath(path.join(base, 'child'), base), '..')
  assert.equal(relativePath(path.join(base, 'child', 'file.js'), base), '../..')
  assert.equal(relativePath(base, path.join(process.cwd(), 'other', 'x.js')), '../other/x.js')
})
