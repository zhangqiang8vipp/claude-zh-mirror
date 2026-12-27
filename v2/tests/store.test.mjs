import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { WorkbenchStore, DEFAULT_SETTINGS } from '../server/store.mjs'

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-store-'))
}

function speak(session, text = 'Hello') {
  session.messages.push({ id: `msg_${Math.random().toString(36).slice(2)}`, role: 'user', createdAt: Date.now(), textZh: text, textEn: text })
}

test('creates, updates, persists and reloads sessions/settings', async () => {
  const dir = await tempDir()
  let tick = 100
  const store = await new WorkbenchStore({ dataDir: dir, now: () => tick++ }).load()
  assert.deepEqual(store.settings, DEFAULT_SETTINGS)
  const session = store.createSession({ title: 'First', cwd: '/home/claude/projects/demo' })
  assert.equal(session.status, 'idle')
  assert.equal(store.listSessions().length, 0)
  speak(session, 'First message')
  store.updateSession(session.id, { title: 'Renamed', model: 'sonnet' })
  store.updateSettings({ displayMode: 'bilingual', translateOutput: false, permissionMode: 'invalid-mode', theme: 'dark' })
  assert.equal(store.settings.displayMode, 'bilingual')
  assert.equal(store.settings.translateOutput, false)
  assert.equal(store.settings.permissionMode, 'manual')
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
  speak(inherited)
  assert.equal(inherited.ultracode, true)

  const overridden = store.createSession({ title: 'Explicit off', ultracode: false })
  speak(overridden)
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

test('persists fastMode defaults, per-session toggles and validation', async () => {
  const dir = await tempDir()
  const store = await new WorkbenchStore({ dataDir: dir }).load()
  assert.equal(store.settings.fastMode, false)

  store.updateSettings({ fastMode: true })
  assert.equal(store.settings.fastMode, true)
  store.updateSettings({ fastMode: 'yes' })
  assert.equal(store.settings.fastMode, true)

  const inherited = store.createSession({ title: 'Fast inherited' })
  speak(inherited)
  assert.equal(inherited.fastMode, true)

  const overridden = store.createSession({ title: 'Fast off', fastMode: false })
  speak(overridden)
  assert.equal(overridden.fastMode, false)
  assert.equal(store.listSessions().find((item) => item.id === inherited.id).fastMode, true)
  assert.equal(store.listSessions().find((item) => item.id === overridden.id).fastMode, false)

  store.updateSession(overridden.id, { fastMode: true })
  assert.equal(store.getSession(overridden.id).fastMode, true)
  store.updateSession(overridden.id, { fastMode: 'invalid' })
  assert.equal(store.getSession(overridden.id).fastMode, false)

  await store.flush()
  const reloaded = await new WorkbenchStore({ dataDir: dir }).load()
  assert.equal(reloaded.settings.fastMode, true)
  assert.equal(reloaded.getSession(inherited.id).fastMode, true)
  assert.equal(reloaded.getSession(overridden.id).fastMode, false)
})
test('hides blank draft sessions until the first user message', async () => {
  const dir = await tempDir()
  const store = await new WorkbenchStore({ dataDir: dir }).load()
  const draft = store.createSession({ title: 'Draft', cwd: '/home/claude/projects/demo' })
  assert.equal(store.getSession(draft.id).id, draft.id)
  // Creating another draft must not delete the first one (other views may still hold its id).
  const secondDraft = store.createSession({ title: 'Draft 2', cwd: '/home/claude/projects/demo' })
  assert.equal(store.getSession(draft.id).id, draft.id)
  assert.equal(store.getSession(secondDraft.id).id, secondDraft.id)
  assert.equal(store.listSessions().length, 0)

  draft.messages.push({ id: 'm1', role: 'assistant', createdAt: Date.now(), textEn: 'ready' })
  assert.equal(store.listSessions().length, 0)

  draft.messages.push({ id: 'm2', role: 'user', createdAt: Date.now(), textZh: '你好', textEn: 'Hello' })
  const list = store.listSessions()
  assert.equal(list.length, 1)
  assert.equal(list[0].id, draft.id)
  assert.equal(list[0].messageCount, 2)
})

test('coalesces burst persist calls and flushes latest state cleanly', async () => {
  const dir = await tempDir()
  const store = await new WorkbenchStore({ dataDir: dir, persistDelayMs: 60 }).load()
  const session = store.createSession({ title: 'S1', cwd: '/home/claude/projects/demo' })
  speak(session, 'hi')
  for (let i = 0; i < 10; i += 1) {
    store.updateSession(session.id, { title: `Title ${i}` })
  }
  await store.flush()
  const reloaded = await new WorkbenchStore({ dataDir: dir }).load()
  assert.equal(reloaded.getSession(session.id).title, 'Title 9')
})
