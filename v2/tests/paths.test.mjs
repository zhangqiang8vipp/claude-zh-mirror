import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fromWslUnc,
  isInsideProjects,
  isSafeCwd,
  normalizePosix,
  toUncFilePath,
  toWslUnc,
} from '../server/paths.mjs'

test('converts POSIX workspace paths to \\\\wsl.localhost UNC and back', () => {
  const posix = '/home/claude/projects/demo/src/app.ts'
  const unc = toWslUnc(posix)
  assert.equal(unc, '\\\\wsl.localhost\\claude\\home\\claude\\projects\\demo\\src\\app.ts')
  assert.equal(fromWslUnc(unc), posix)
  assert.equal(fromWslUnc('C:\\Users\\me\\app.ts'), null)
})

test('rejects traversal, Windows drives, mounts and backslashes', () => {
  assert.equal(normalizePosix('/home/claude/projects/../secrets'), null)
  assert.equal(normalizePosix('C:\\Users\\me'), null)
  assert.equal(normalizePosix('/mnt/c/Users'), '/mnt/c/Users')
  assert.equal(isInsideProjects('/mnt/c/Users'), false)
  assert.equal(normalizePosix('/home/claude/projects\\demo'), null)
  assert.equal(normalizePosix('/home/claude/projects/demo\0x'), null)
  assert.throws(() => toUncFilePath('/mnt/c/Users'), /outside/)
})

test('only allows cwd at /home/claude or inside projects', () => {
  assert.equal(isSafeCwd('/home/claude'), true)
  assert.equal(isSafeCwd('/home/claude/projects/demo'), true)
  assert.equal(isSafeCwd('/home/claude/.ssh'), false)
  assert.equal(isSafeCwd('/tmp'), false)
  assert.equal(isSafeCwd('/home/claude/projects/../.ssh'), false)
})