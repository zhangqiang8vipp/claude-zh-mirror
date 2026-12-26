import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ClaudeTurnParser } from '../server/claude-parser.mjs'
import { takeStableMarkdownChunk } from '../server/translate.mjs'
import { ClaudeSdkBridge } from '../server/claude-sdk-bridge.mjs'
import { createWorkbenchServer } from '../server/index.mjs'

class FakeChild {
  kill() {}
}

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-advanced-'))
}

async function waitFor(check, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('waitFor timed out')
}

test('keeps structuredPatch and filePath from tool_result', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm-patch' })
  parser.feed({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_e', name: 'Edit', input: {} } } })
  parser.feed({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_e', name: 'Edit', input: { file_path: '/tmp/a.txt', old_string: 'alpha', new_string: 'beta' } }] } })
  parser.feed({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_e', content: 'updated' }] },
    tool_use_result: {
      filePath: '/tmp/a.txt',
      structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-alpha', '+beta'] }],
    },
  })
  const message = parser.finish({ exitCode: 0 }).find((event) => event.type === 'assistant.completed').message
  const tool = message.tools[0]
  assert.equal(tool.filePath, '/tmp/a.txt')
  assert.equal(tool.structuredPatch.length, 1)
  assert.deepEqual(tool.structuredPatch[0].lines, ['-alpha', '+beta'])
})

test('stream translation only emits stable paragraph or closed code-fence chunks', () => {
  const first = takeStableMarkdownChunk('First paragraph.\n\nSecond para', 0)
  assert.equal(first.chunk, 'First paragraph.\n\n')
  assert.equal(first.nextCursor, 'First paragraph.\n\n'.length)

  const openFence = takeStableMarkdownChunk('Intro\n\n```js\nconst a = 1\n\nconst b = 2', 0)
  assert.equal(openFence.chunk, 'Intro\n\n')

  const closedFence = takeStableMarkdownChunk('```js\nconst a = 1\n```\n\nTail', 0)
  assert.equal(closedFence.chunk, '```js\nconst a = 1\n```\n\n')

  assert.equal(takeStableMarkdownChunk('First\n\nLast', 'First\n\n'.length), null)
  assert.equal(takeStableMarkdownChunk('', 0), null)
})

test('rewindFiles validates UUID and checkpoint flags before opening a Query', async () => {
  let calls = 0
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: () => {
      calls++
      throw new Error('should not be called')
    },
  })
  await assert.rejects(() => bridge.rewindFiles({ sessionId: 'nope', userMessageUuid: '00000000-0000-4000-8000-000000000000' }), /Claude 会话 ID/)
  await assert.rejects(
    () => bridge.rewindFiles({ sessionId: '00000000-0000-4000-8000-000000000000', userMessageUuid: 'bad' }),
    /用户消息 UUID/,
  )
  await assert.rejects(
    () =>
      bridge.rewindFiles({
        sessionId: '00000000-0000-4000-8000-000000000000',
        userMessageUuid: '00000000-0000-4000-8000-000000000001',
        sdk: { enableFileCheckpointing: false },
      }),
    /enableFileCheckpointing/,
  )
  assert.equal(calls, 0)
})

test('rewindFiles resumes the session with checkpointing and proxies the SDK call', async () => {
  let captured = null
  const rewindCalls = []
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: ({ options }) => {
      captured = options
      return {
        async rewindFiles(uuid, opts) {
          rewindCalls.push([uuid, opts])
          return opts.dryRun
            ? { canRewind: true, filesChanged: ['/tmp/a.txt'], insertions: 1, deletions: 1 }
            : { canRewind: true, skippedLinks: 0 }
        },
        async return() {
          return { value: undefined, done: true }
        },
      }
    },
  })
  const dry = await bridge.rewindFiles({
    cwd: '/tmp',
    sessionId: '11111111-1111-4111-8111-111111111111',
    userMessageUuid: '22222222-2222-4222-8222-222222222222',
    dryRun: true,
  })
  assert.equal(dry.canRewind, true)
  assert.equal(captured.resume, '11111111-1111-4111-8111-111111111111')
  assert.equal(captured.enableFileCheckpointing, true)
  assert.equal(captured.persistSession, true)
  assert.deepEqual(rewindCalls, [['22222222-2222-4222-8222-222222222222', { dryRun: true }]])

  rewindCalls.length = 0
  const applied = await bridge.rewindFiles({
    cwd: '/tmp',
    sessionId: '11111111-1111-4111-8111-111111111111',
    userMessageUuid: '22222222-2222-4222-8222-222222222222',
    dryRun: false,
  })
  assert.equal(applied.canRewind, true)
  assert.equal(applied.skippedLinks, 0)
  assert.deepEqual(applied.filesChanged, ['/tmp/a.txt'])
  assert.equal(applied.insertions, 1)
  assert.equal(applied.deletions, 1)
  assert.deepEqual(rewindCalls, [
    ['22222222-2222-4222-8222-222222222222', { dryRun: true }],
    ['22222222-2222-4222-8222-222222222222', { dryRun: false }],
  ])
})

test('streams translation chunks while the assistant is still generating', async () => {
  const dataDir = await tempDir()
  const incomingCalls = []
  let releaseFirstChunk = null
  const firstChunkTranslated = new Promise((resolve) => {
    releaseFirstChunk = resolve
  })
  let reachedFinalDeltas = false
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: () =>
      (async function* () {
        yield { type: 'system', subtype: 'init', session_id: '44444444-4444-4444-8444-444444444444', model: 'claude-sonnet-5-6', cwd: '/tmp' }
        yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }
        yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First paragraph.\n\n' } } }
        await Promise.race([firstChunkTranslated, new Promise((resolve) => setTimeout(resolve, 2000))])
        reachedFinalDeltas = incomingCalls.length > 0
        yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Second paragraph.' } } }
        yield { type: 'result', subtype: 'success', session_id: '44444444-4444-4444-8444-444444444444', result: 'First paragraph.\n\nSecond paragraph.' }
      })(),
  })
  const translator = {
    async describe() {
      return { available: true, providers: [] }
    },
    async outgoing(text) {
      return { translated: false, text }
    },
    async incoming(text) {
      incomingCalls.push(text)
      if (text.includes('First paragraph')) releaseFirstChunk?.()
      return { translated: true, text: `[zh] ${text}` }
    },
  }
  const app = await createWorkbenchServer({ port: 0, host: '127.0.0.1', dataDir, bridge, translator, log: { log() {}, warn() {}, error() {} } })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  const request = async (urlPath, init) => {
    const response = await fetch(base + urlPath, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } })
    return { status: response.status, data: await response.json() }
  }
  try {
    let res = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: '/tmp', model: 'claude-sonnet-5-6', permissionMode: 'manual' }) })
    const sessionId = res.data.session.id
    res = await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Hello' }) })
    assert.equal(res.status, 202)
    const session = await waitFor(async () => {
      const current = await request(`/api/sessions/${sessionId}`)
      const value = current.data.session
      return value.messages.length >= 2 && value.status === 'idle' ? value : null
    })
    assert.equal(reachedFinalDeltas, true)
    assert.deepEqual(incomingCalls, ['First paragraph.', 'Second paragraph.'])
    const assistant = session.messages.find((message) => message.role === 'assistant')
    assert.equal(assistant.translationStatus, 'translated')
    assert.equal(assistant.textZh, '[zh] First paragraph.\n\n[zh] Second paragraph.')
  } finally {
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})

test('server exposes session rewind with dryRun and persists rewound badge', async () => {
  const dataDir = await tempDir()
  const rewindCalls = []
  let controlQuery = null
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: ({ options }) => {
      if (options.permissionMode === 'plan' && options.includePartialMessages === false && options.resume) {
        controlQuery = {
          async rewindFiles(uuid, opts) {
            rewindCalls.push({ uuid, opts, options })
            return { canRewind: true, filesChanged: ['/tmp/a.txt'], insertions: 2, deletions: 1 }
          },
          async return() {
            return { value: undefined, done: true }
          },
        }
        return controlQuery
      }
      return (async function* () {
        yield { type: 'system', subtype: 'init', session_id: '33333333-3333-4333-8333-333333333333', model: 'claude-sonnet-5-6', cwd: '/tmp' }
        yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }
        yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done' } } }
        yield { type: 'result', subtype: 'success', session_id: '33333333-3333-4333-8333-333333333333', result: 'Done' }
      })()
    },
  })
  const translator = {
    async describe() {
      return { available: false, providers: [] }
    },
    async incoming(text) {
      return { translated: false, text }
    },
    async outgoing(text) {
      return { translated: false, text }
    },
  }
  const app = await createWorkbenchServer({ port: 0, host: '127.0.0.1', dataDir, bridge, translator, log: { log() {}, warn() {}, error() {} } })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  const request = async (urlPath, init) => {
    const response = await fetch(base + urlPath, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } })
    return { status: response.status, data: await response.json() }
  }
  try {
    let res = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: '/tmp', model: 'claude-sonnet-5-6', permissionMode: 'manual' }) })
    assert.equal(res.status, 201)
    const sessionId = res.data.session.id
    res = await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Hello there' }) })
    assert.equal(res.status, 202)
    const session = await waitFor(async () => {
      const current = await request(`/api/sessions/${sessionId}`)
      const value = current.data.session
      return value.messages.length >= 2 && value.status === 'idle' && value.claudeSessionId ? value : null
    })
    const userMessage = session.messages.find((message) => message.role === 'user')
    const assistantMessage = session.messages.find((message) => message.role === 'assistant')
    assert.ok(userMessage.uuid)
    assert.equal(assistantMessage.userMessageUuid, userMessage.uuid)

    res = await request(`/api/sessions/${sessionId}/rewind`, { method: 'POST', body: JSON.stringify({ userMessageId: userMessage.id, dryRun: true }) })
    assert.equal(res.status, 200)
    assert.equal(res.data.dryRun, true)
    assert.equal(res.data.result.filesChanged[0], '/tmp/a.txt')
    assert.equal(rewindCalls.length, 1)
    assert.equal(rewindCalls[0].uuid, userMessage.uuid)
    assert.equal(rewindCalls[0].options.resume, session.claudeSessionId)
    assert.equal(assistantMessage.rewind, undefined)

    res = await request(`/api/sessions/${sessionId}/rewind`, { method: 'POST', body: JSON.stringify({ userMessageId: assistantMessage.id }) })
    assert.equal(res.status, 200)
    assert.equal(res.data.message.rewind.status, 'rewound')
    assert.deepEqual(res.data.message.rewind.filesChanged, ['/tmp/a.txt'])
    assert.equal(res.data.message.rewind.insertions, 2)
    assert.equal(res.data.message.rewind.deletions, 1)

    controlQuery = null
    res = await request(`/api/sessions/${sessionId}/rewind`, { method: 'POST', body: JSON.stringify({ userMessageId: userMessage.id }) })
    assert.equal(res.status, 200)
  } finally {
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})