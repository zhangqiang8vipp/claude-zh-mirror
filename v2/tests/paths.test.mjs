import test from 'node:test'
import assert from 'node:assert/strict'
import { ClaudeSessionManager } from '../server/claude-sessions.mjs'
import {
  fromWslUnc,
  isBlockedPosix,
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
  assert.throws(() => toUncFilePath('/mnt/c/Users'), /accessible/)
})

test('allows any real WSL directory as cwd but blocks Windows mounts and pseudo filesystems', () => {
  assert.equal(isSafeCwd('/'), true)
  assert.equal(isSafeCwd('/home/claude'), true)
  assert.equal(isSafeCwd('/home/claude/projects/demo'), true)
  assert.equal(isSafeCwd('/tmp'), true)
  assert.equal(isSafeCwd('/opt/tools'), true)
  assert.equal(isSafeCwd('/home/claude/.ssh'), true)
  assert.equal(isSafeCwd('/mnt/c/Users'), false)
  assert.equal(isSafeCwd('/proc'), false)
  assert.equal(isSafeCwd('/proc/self'), false)
  assert.equal(isSafeCwd('/sys/kernel'), false)
  assert.equal(isSafeCwd('/dev/null'), false)
  assert.equal(isSafeCwd('/media/usb'), false)
  assert.equal(isBlockedPosix('/run/lock'), true)
  assert.equal(isBlockedPosix('/runtime'), false)
  assert.equal(isSafeCwd('/home/claude/projects/../.ssh'), false)
})

test('root POSIX path maps to the distro UNC root', () => {
  assert.equal(toWslUnc('/'), '\\\\wsl.localhost\\claude\\')
  assert.equal(toWslUnc('/tmp'), '\\\\wsl.localhost\\claude\\tmp')
})

test('ClaudeSessionManager deleteSession drops unsafe legacy dir hints while keeping UUID and other methods strict', async () => {
  const mgr = new ClaudeSessionManager({ distro: 'claude', log: { warn() {} } })
  const calls = []
  mgr._call = async (method, params) => {
    calls.push({ method, params })
    return {}
  }
  const id = '5d89698c-000a-4cab-b603-7a9b29ee668e'

  await mgr.deleteSession(id, { dir: '/mnt/d/ai/mirror-ui' })
  assert.deepEqual(calls.at(-1), {
    method: 'deleteSession',
    params: { sessionId: id, options: {} },
  })

  await mgr.deleteSession(id, { dir: '/home/claude/projects/demo' })
  assert.deepEqual(calls.at(-1), {
    method: 'deleteSession',
    params: { sessionId: id, options: { dir: '/home/claude/projects/demo' } },
  })

  await assert.rejects(() => mgr.deleteSession('not-a-uuid', { dir: '/mnt/d/ai/mirror-ui' }), /UUID/)
  await assert.rejects(() => mgr.listSessions({ dir: '/mnt/d/ai/mirror-ui' }), /工作区目录不可用/)
})