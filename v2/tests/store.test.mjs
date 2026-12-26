import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { WorkbenchStore, DEFAULT_SETTINGS } from '../server/store.mjs'

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-store-'))
}

test('creates, updates, persists and reloads sessions/settings', async () => {
  const dir = await tempDir()
  let tick = 100
  const store = await new WorkbenchStore({ dataDir: dir, now: () => tick++ }).load()
  assert.deepEqual(store.settings, DEFAULT_SETTINGS)
  const session = store.createSession({ title: 'First', cwd: '/home/claude/projects/demo' })
  assert.equal(session.status, 'idle')
  store.updateSession(session.id, { title: 'Renamed', model: 'sonnet' })
  store.updateSettings({ displayMode: 'bilingual', translateOutput: false, permissionMode: 'invalid-mode', theme: 'dark' })
  assert.equal(store.settings.displayMode, 'bilingual')
  assert.equal(store.settings.translateOutput, false)
  assert.equal(store.settings.permissionMode, 'acceptEdits')
  assert.equal(store.settings.theme, 'dark')
  await store.flush()

  const reloaded = await new WorkbenchStore({ dataDir: dir }).load()
  assert.equal(reloaded.listSessions().length, 1)
  assert.equal(reloaded.listSessions()[0].title, 'Renamed')
  assert.equal(reloaded.settings.theme, 'dark')
})

test('persists ultracode defaults, per-session toggles and validation', async () => {
  const dir = await tempDir()
  const store = await new WorkbenchStore({ dataDir: dir }).load()
  assert.equal(store.settings.ultracode, false)

  store.updateSettings({ ultracode: true })
  assert.equal(store.settings.ultracode, true)
  store.updateSettings({ ultracode: 'yes' })
  assert.equal(store.settings.ultracode, true)

  const inherited = store.createSession({ title: 'Inherited' })
  assert.equal(inherited.ultracode, true)

  const overridden = store.createSession({ title: 'Explicit off', ultracode: false })
  assert.equal(overridden.ultracode, false)
  assert.equal(store.listSessions().find((item) => item.id === inherited.id).ultracode, true)

  store.updateSession(overridden.id, { ultracode: true })
  assert.equal(store.getSession(overridden.id).ultracode, true)
  store.updateSession(overridden.id, { ultracode: 'invalid' })
  assert.equal(store.getSession(overridden.id).ultracode, false)

  await store.flush()
  const reloaded = await new WorkbenchStore({ dataDir: dir }).load()
  assert.equal(reloaded.settings.ultracode, true)
  assert.equal(reloaded.getSession(inherited.id).ultracode, true)
  assert.equal(reloaded.getSession(overridden.id).ultracode, false)
})