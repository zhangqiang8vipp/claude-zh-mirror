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

test('translates stable paragraphs incrementally during streaming without duplicating calls', async () => {
  const dataDir = await tempDir()
  const incomingCalls = []
  let callsDuringStreaming = 0
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: () =>
      (async function* () {
        yield { type: 'system', subtype: 'init', session_id: '44444444-4444-4444-8444-444444444444', model: 'claude-sonnet-5-6', cwd: '/tmp' }
        yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }
        yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First paragraph.\n\n' } } }
        await new Promise((resolve) => setTimeout(resolve, 120))
        callsDuringStreaming = incomingCalls.length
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
    assert.equal(callsDuringStreaming, 1)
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

test('event bus replays incrementally when lastId is retained and clears on demand', async () => {
  const { SessionEventBus } = await import('../server/events.mjs')
  const bus = new SessionEventBus()
  const e1 = bus.publish('s1', { type: 'assistant.delta', text: 'a' })
  const e2 = bus.publish('s1', { type: 'assistant.delta', text: 'b' })
  bus.publish('s2', { type: 'assistant.delta', text: 'other' })
  assert.equal(bus.canReplayFrom('s1', e1.id), true)
  assert.deepEqual(bus.eventsAfter('s1', e1.id).map((e) => e.id), [e2.id])
  assert.equal(bus.canReplayFrom('s1', 999), false)
  bus.clear('s1')
  assert.equal(bus.canReplayFrom('s1', e1.id), false)
})

test('server replays missed SSE events by last-event-id and aborts translation when session is deleted', async () => {
  const dataDir = await tempDir()
  let signalAborted = false
  let inspectCalls = 0
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: () =>
      (async function* () {
        yield { type: 'system', subtype: 'init', session_id: '55555555-5555-4555-8555-555555555555', model: 'claude-sonnet-5-6', cwd: '/tmp' }
        yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }
        yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First paragraph.\n\nTail' } } }
        await new Promise((resolve) => setTimeout(resolve, 200))
      })(),
  })
  bridge.inspectSdk = async ({ methods }) => {
    inspectCalls += 1
    await new Promise((resolve) => setTimeout(resolve, 25))
    return {
      at: Date.now(),
      cwd: '/tmp',
      methods: Object.fromEntries(
        methods.map((m) => [
          m,
          m === 'supportedModels'
            ? { ok: true, value: [{ value: 'claude-sonnet-5-6', supportsFastMode: true }] }
            : { ok: true, value: [{ name: 'compact', description: 'Compact' }] },
        ]),
      ),
    }
  }
  const translator = {
    async describe() { return { available: true, providers: [] } },
    async outgoing(text) { return { translated: false, text } },
    async incoming(_text, options) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 400)
        options?.signal?.addEventListener('abort', () => {
          signalAborted = true
          clearTimeout(timer)
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })
      return { translated: true, text: '[zh]' }
    },
  }
  const app = await createWorkbenchServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    bridge,
    translator,
    files: {
      async readModelCatalog() { return { source: 'test', models: [{ id: 'claude-sonnet-5-6' }] } },
      setDistro() {},
    },
    log: { log() {}, warn() {}, error() {} },
  })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  const request = async (urlPath, init) => {
    const response = await fetch(base + urlPath, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } })
    return { status: response.status, data: await response.json() }
  }
  try {
    // Concurrent /api/claude/models must share one inspectSdk call.
    await Promise.all([request('/api/claude/models'), request('/api/claude/models')])
    assert.equal(inspectCalls, 1)

    const created = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: '/tmp', model: 'claude-sonnet-5-6' }) })
    const sessionId = created.data.session.id
    const first = app.bus.publish(sessionId, { type: 'assistant.delta', text: 'one' })
    app.bus.publish(sessionId, { type: 'assistant.delta', text: 'two' })
    const sseAbort = new AbortController()
    const sseRes = await fetch(`${base}/api/sessions/${sessionId}/events?since=${first.id}`, { signal: sseAbort.signal })
    const reader = sseRes.body.getReader()
    const chunk = new TextDecoder().decode((await reader.read()).value || new Uint8Array())
    sseAbort.abort()
    assert.match(chunk, /"text":"two"/)
    assert.doesNotMatch(chunk, /session\.snapshot/)

    // Deleting a streaming session must abort the live translator HTTP signal.
    await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Hello' }) })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const del = await request(`/api/sessions/${sessionId}`, { method: 'DELETE' })
    assert.equal(del.status, 200)
    assert.equal(signalAborted, true)
    assert.equal(app.bus.canReplayFrom(sessionId, first.id), false)
  } finally {
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})

test('server uses native SDK streamInput queueing and graceful interrupt on a single warm Query', async () => {
  const dataDir = await tempDir()
  let queryCalls = 0
  let interruptCalls = 0
  const pushedPrompts = []
  let releaseTurn1 = null
  const turn1Gate = new Promise((resolve) => {
    releaseTurn1 = resolve
  })
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: ({ prompt }) => {
      queryCalls += 1
      const iterator = (async function* () {
        const it = prompt[Symbol.asyncIterator]()
        const first = await it.next()
        pushedPrompts.push(first.value)
        yield { type: 'system', subtype: 'init', session_id: '66666666-6666-4666-8666-666666666666', model: 'claude-sonnet-5-6', cwd: '/tmp', capabilities: ['interrupt_receipt_v1'] }
        yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }
        yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First reply' } } }
        await turn1Gate
        yield { type: 'result', subtype: 'success', session_id: '66666666-6666-4666-8666-666666666666', result: 'First reply' }

        // Continue pulling queued/urgent user messages on the exact same live Query,
        // prioritizing 'now' ahead of 'next' just like the real Claude Code CLI.
        const pending = []
        let doneInput = false
        let inflight = null
        while (true) {
          const deadline = Date.now() + 20
          while (!doneInput) {
            if (!inflight) {
              inflight = it.next().then((r) => {
                inflight = null
                return r
              })
            }
            const remaining = Math.max(0, deadline - Date.now())
            const race = await Promise.race([
              inflight.then((r) => ({ got: true, r })),
              new Promise((resolve) => setTimeout(() => resolve({ got: false }), remaining)),
            ])
            if (!race.got) break
            if (race.r.done) {
              doneInput = true
              break
            }
            pending.push(race.r.value)
          }
          if (!pending.length) {
            if (doneInput) break
            continue
          }
          const rank = { now: 0, next: 1, later: 2 }
          pending.sort((a, b) => (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1))
          const msg = pending.shift()
          pushedPrompts.push(msg)
          const replyText = `Reply to: ${msg.message.content}`
          yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }
          yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: replyText } } }
          yield { type: 'result', subtype: 'success', session_id: '66666666-6666-4666-8666-666666666666', result: replyText }
        }
      })()
      iterator.interrupt = async () => {
        interruptCalls += 1
        releaseTurn1()
        return { still_queued: [] }
      }
      return iterator
    },
  })
  const translator = {
    async describe() { return { available: true, providers: [] } },
    async incoming(text) { return { translated: false, text } },
    async outgoing(text) {
      if (text.includes('FAIL')) throw new Error('provider down')
      return { translated: true, text: 'Keep it brief' }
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
    const created = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: '/tmp', model: 'claude-sonnet-5-6' }) })
    const sessionId = created.data.session.id

    const startRes = await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Start long work' }) })
    assert.equal(startRes.status, 202)
    await new Promise((resolve) => setTimeout(resolve, 40))

    // Failed outgoing translation must NOT interrupt the running turn.
    const badInterrupt = await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: '请 FAIL', mode: 'interrupt' }) })
    assert.equal(badInterrupt.status, 502)
    assert.equal(interruptCalls, 0)

    // Native queue push (priority: 'next') keeps the single Query alive.
    const queueRes = await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Follow up question', mode: 'queue', priority: 'next' }) })
    assert.equal(queueRes.status, 202)
    assert.equal(queueRes.data.queued, true)
    assert.equal(queueRes.data.nativeStreamInput, true)
    assert.equal(queueRes.data.priority, 'next')

    // Native interrupt-and-send translates Chinese first, interrupts gracefully, and pushes priority: 'now'.
    const intRes = await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: '请先说短一点', mode: 'interrupt' }) })
    assert.equal(intRes.status, 202)
    assert.equal(intRes.data.interrupted, true)
    assert.equal(intRes.data.nativeInterrupt, true)
    assert.equal(intRes.data.priority, 'now')
    assert.equal(interruptCalls, 1)

    const finalSession = await waitFor(async () => {
      const current = await request(`/api/sessions/${sessionId}`)
      const s = current.data.session
      return s.status === 'idle' && s.messages.length === 6 ? s : null
    }, 3000)
    assert.equal(queryCalls, 1)
    assert.equal(pushedPrompts.length, 3)
    assert.equal(pushedPrompts[1].priority, 'now')
    assert.equal(pushedPrompts[1].message.content, 'Keep it brief')
    assert.equal(pushedPrompts[2].priority, 'next')
    assert.equal(pushedPrompts[2].message.content, 'Follow up question')
    const assistants = finalSession.messages.filter((m) => m.role === 'assistant')
    assert.equal(assistants[0].status, 'cancelled')
    assert.equal(assistants[1].textEn, 'Reply to: Keep it brief')
    assert.equal(assistants[2].textEn, 'Reply to: Follow up question')
  } finally {
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})

test('server supports multimodal attachments, @path protection, live controls, tasks, context usage, elicitation and compact boundaries', async () => {
  const dataDir = await tempDir()
  const controls = []
  let receivedPromptContent = null
  let outgoingTranslated = null
  let releaseTurn = null
  const turnGate = new Promise((resolve) => {
    releaseTurn = resolve
  })
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: ({ prompt, options }) => {
      const iter = (async function* () {
        const it = prompt[Symbol.asyncIterator]()
        const first = await it.next()
        receivedPromptContent = first.value.message.content
        yield { type: 'system', subtype: 'init', session_id: '77777777-7777-4777-8777-777777777777', model: 'claude-sonnet-5-6', cwd: '/tmp' }
        yield { type: 'system', subtype: 'compact_boundary', session_id: '77777777-7777-4777-8777-777777777777', compact_metadata: { trigger: 'manual', pre_tokens: 142000 } }
        yield { type: 'system', subtype: 'task_started', session_id: '77777777-7777-4777-8777-777777777777', task_id: 'task_1', tool_use_id: 'tool_1', description: 'Run ffmpeg render' }
        yield { type: 'prompt_suggestion', session_id: '77777777-7777-4777-8777-777777777777', suggestion: 'Run the tests' }
        if (options.onElicitation) {
          void options.onElicitation({ serverName: 'demo-mcp', message: 'Enter token', mode: 'form', requestedSchema: { properties: { key: { type: 'string' } } } })
        }
        await turnGate
        yield { type: 'result', subtype: 'success', session_id: '77777777-7777-4777-8777-777777777777', result: 'Done' }
      })()
      iter.setModel = async (m) => { controls.push(['setModel', m]) }
      iter.setPermissionMode = async (m) => { controls.push(['setPermissionMode', m]); return { mode: m } }
      iter.getContextUsage = async (opts) => {
        controls.push(['getContextUsage', opts])
        return { totalTokens: 64000, maxTokens: 200000, percentage: 32 }
      }
      iter.stopTask = async (id) => { controls.push(['stopTask', id]) }
      iter.backgroundTasks = async (id) => { controls.push(['backgroundTasks', id]); return true }
      return iter
    },
  })
  const translator = {
    async describe() { return { available: true, providers: [] } },
    async incoming(text) { return { translated: true, text: `[ZH] ${text}` } },
    async outgoing(text) {
      outgoingTranslated = text
      return { translated: true, text: text.replace('请检查', 'Please inspect') }
    },
  }
  const files = {
    setDistro() {},
    async searchFiles(q, { root }) {
      return { root, results: [{ name: 'App.tsx', relPath: 'src/App.tsx', posixPath: `${root}/src/App.tsx`, type: 'file' }], truncated: false, scanned: 1 }
    },
  }
  const app = await createWorkbenchServer({ port: 0, host: '127.0.0.1', dataDir, bridge, translator, files, log: { log() {}, warn() {}, error() {} } })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  const request = async (urlPath, init) => {
    const response = await fetch(base + urlPath, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } })
    return { status: response.status, data: await response.json() }
  }
  try {
    const searchRes = await request('/api/files/search?root=/tmp&q=App')
    assert.equal(searchRes.status, 200)
    assert.equal(searchRes.data.results[0].relPath, 'src/App.tsx')

    const created = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: '/tmp', model: 'claude-sonnet-5-6' }) })
    const sessionId = created.data.session.id
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const sendRes = await request(`/api/sessions/${sessionId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        text: '请检查 @src/App.tsx',
        attachments: [{ name: 'shot.png', mediaType: 'image/png', data: pngBase64 }],
      }),
    })
    assert.equal(sendRes.status, 202)
    await new Promise((resolve) => setTimeout(resolve, 60))

    assert.match(outgoingTranslated, /__AT_REF_0__/)
    assert.ok(Array.isArray(receivedPromptContent))
    assert.equal(receivedPromptContent[0].type, 'image')
    assert.equal(receivedPromptContent[1].type, 'text')
    assert.equal(receivedPromptContent[1].text, 'Please inspect @src/App.tsx')

    await request(`/api/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ model: 'claude-opus-5-6', permissionMode: 'acceptEdits' }) })
    const ctxRes = await request(`/api/sessions/${sessionId}/context-usage`)
    assert.equal(ctxRes.status, 200)
    assert.equal(ctxRes.data.usage.percentage, 32)
    const bgRes = await request(`/api/sessions/${sessionId}/tasks/background`, { method: 'POST', body: JSON.stringify({ toolUseId: 'tool_1' }) })
    assert.equal(bgRes.data.backgrounded, true)
    const stopRes = await request(`/api/sessions/${sessionId}/tasks/task_1/stop`, { method: 'POST', body: '{}' })
    assert.equal(stopRes.status, 200)

    const sessionSnap = (await request(`/api/sessions/${sessionId}`)).data.session
    assert.equal(sessionSnap.compactions.length, 1)
    assert.equal(sessionSnap.compactions[0].preTokens, 142000)
    assert.equal(sessionSnap.messages.length, 2)
    const pendingEl = sessionSnap.messages[1].elicitations?.[0]
    assert.ok(pendingEl)
    const elRes = await request(`/api/sessions/${sessionId}/elicitations/${pendingEl.requestId}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'accept', content: { key: 'abc' } }),
    })
    assert.equal(elRes.status, 200)
    assert.equal(elRes.data.result.action, 'accept')

    const trOut = await request('/api/translate/outgoing', { method: 'POST', body: JSON.stringify({ text: '请检查 @src/App.tsx' }) })
    assert.equal(trOut.data.textEn, 'Please inspect @src/App.tsx')

    assert.ok(controls.some((c) => c[0] === 'setModel' && c[1] === 'claude-opus-5-6'))
    assert.ok(controls.some((c) => c[0] === 'setPermissionMode' && c[1] === 'acceptEdits'))
    assert.ok(controls.some((c) => c[0] === 'backgroundTasks' && c[1] === 'tool_1'))
    assert.ok(controls.some((c) => c[0] === 'stopTask' && c[1] === 'task_1'))

    releaseTurn()
    await waitFor(async () => {
      const s = (await request(`/api/sessions/${sessionId}`)).data.session
      return s.status === 'idle' ? s : null
    }, 3000)
  } finally {
    releaseTurn()
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})

test('server reconciles orphaned running/streaming/queued states on startup', async () => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-reconcile-'))
  await fsp.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      version: 2,
      settings: {},
      sessions: [
        {
          id: 'sess_orphan',
          title: 'Orphaned turn',
          createdAt: 100,
          updatedAt: 100,
          cwd: '/tmp',
          model: '',
          effort: 'high',
          permissionMode: 'manual',
          status: 'running',
          messages: [
            { id: 'u1', role: 'user', createdAt: 100, textZh: 'hi', textEn: 'hi', translationStatus: 'skipped', queued: true },
            {
              id: 'a1',
              role: 'assistant',
              createdAt: 101,
              updatedAt: 101,
              status: 'streaming',
              textEn: '',
              textZh: '',
              translationStatus: 'translating',
              tools: [{ id: 't1', name: 'Bash', input: {}, status: 'running', result: null, isError: false }],
              permissions: [{ id: 'p1', requestId: 'p1', toolName: 'Bash', input: {}, status: 'pending', createdAt: 101 }],
              elicitations: [{ id: 'e1', requestId: 'e1', serverName: 'm', message: 'k', mode: 'form', status: 'pending', createdAt: 101 }],
            },
          ],
        },
      ],
    }),
    'utf8',
  )
  const app = await createWorkbenchServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    bridge: { channel: 'sdk', async probe() { return { available: true } } },
    translator: { async describe() { return { available: true, providers: [] } } },
    log: { log() {}, warn() {}, error() {} },
  })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  try {
    const res = await fetch(`${base}/api/sessions/sess_orphan`)
    assert.equal(res.status, 200)
    const { session } = await res.json()
    assert.equal(session.status, 'idle')
    assert.equal(session.messages[0].queued, false)
    assert.equal(session.messages[1].status, 'cancelled')
    assert.equal(session.messages[1].translationStatus, 'skipped')
    assert.equal(session.messages[1].tools[0].status, 'error')
    assert.equal(session.messages[1].permissions[0].status, 'denied')
    assert.equal(session.messages[1].elicitations[0].status, 'cancel')
  } finally {
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})

test('parser maps refusal/memory/reset/mirror/worker events and server exposes subagents, settings, prewarm and MCP routes', async () => {
  const parser = new ClaudeTurnParser({ messageId: 'm-ext' })
  const e1 = parser.feed({ type: 'system', subtype: 'model_refusal_fallback', direction: 'retry', original_model: 'opus', fallback_model: 'sonnet' })
  const e2 = parser.feed({ type: 'system', subtype: 'model_refusal_no_fallback', original_model: 'opus', api_refusal_category: 'safety', content: 'refused' })
  const e3 = parser.feed({ type: 'system', subtype: 'memory_recall', mode: 'select', memories: [{ path: '/home/claude/MEMORY.md' }] })
  const e4 = parser.feed({ type: 'conversation_reset', new_conversation_id: '11111111-1111-4111-8111-111111111111', reason: 'clear' })
  const e5 = parser.feed({ type: 'system', subtype: 'mirror_error', error: 'disk full' })
  const e6 = parser.feed({ type: 'system', subtype: 'worker_shutting_down', reason: 'host_exit' })
  assert.equal(e1[0].type, 'model.refusal_fallback')
  assert.equal(e1[0].fallbackModel, 'sonnet')
  assert.equal(e2[0].type, 'model.refusal_no_fallback')
  assert.equal(e3[0].type, 'memory.recall')
  assert.equal(e3[0].memories.length, 1)
  assert.equal(e4[0].type, 'conversation.reset')
  assert.equal(e5[0].type, 'mirror.error')
  assert.equal(e6[0].type, 'worker.shutting_down')

  const dataDir = await tempDir()
  const calls = []
  let disposed = false
  const bridge = {
    channel: 'sdk',
    async probe() { return { available: true } },
    async prewarm({ cwd }) {
      calls.push(['prewarm', cwd])
      return { ok: true, supported: true, warmedAt: 123, cwd }
    },
    async disposeSpare() { disposed = true; return true },
    async callSdkMethod({ method, args }) {
      calls.push([method, args])
      if (method === 'mcpServerStatus') return [{ name: 'demo', status: 'connected' }]
      return { ok: true, method }
    },
  }
  const claudeSessions = {
    setDistro() {},
    close() {},
    async listSubagents(id) { calls.push(['listSubagents', id]); return ['agent-1'] },
    async getSubagentMessages(id, agentId) { calls.push(['getSubagentMessages', id, agentId]); return [{ role: 'assistant', text: 'sub ok' }] },
    async resolveSettings(opts) { calls.push(['resolveSettings', opts]); return { resolved: { settings: {} }, filtered: { defaultMode: 'default' } } },
    async matchDeniedModels(models) { calls.push(['matchDeniedModels', models]); return { denied: [] } },
  }
  const app = await createWorkbenchServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    bridge,
    claudeSessions,
    translator: { async describe() { return { available: true, providers: [] } } },
    log: { log() {}, warn() {}, error() {} },
  })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  const req = async (urlPath, init) => {
    const r = await fetch(base + urlPath, { ...init, headers: { 'content-type': 'application/json' } })
    return { status: r.status, data: await r.json() }
  }
  try {
    const sid = '22222222-2222-4222-8222-222222222222'
    assert.deepEqual((await req(`/api/claude/sessions/${sid}/subagents`)).data.agents, ['agent-1'])
    assert.equal((await req(`/api/claude/sessions/${sid}/subagents/agent-1/messages`)).data.messages[0].text, 'sub ok')
    assert.equal((await req('/api/sdk/resolve-settings', { method: 'POST', body: JSON.stringify({ cwd: '/tmp' }) })).data.filtered.defaultMode, 'default')
    assert.equal((await req('/api/sdk/match-denied-models', { method: 'POST', body: JSON.stringify({ models: ['claude-sonnet-5-6'] }) })).status, 200)
    assert.equal((await req('/api/sdk/prewarm', { method: 'POST', body: JSON.stringify({ cwd: '/tmp' }) })).data.warmedAt, 123)
    assert.equal((await req('/api/sdk/mcp/status?cwd=/tmp')).data.servers[0].name, 'demo')
    assert.equal((await req('/api/sdk/mcp/toggle', { method: 'POST', body: JSON.stringify({ serverName: 'demo', enabled: false, cwd: '/tmp' }) })).status, 200)
    assert.equal((await req('/api/sdk/mcp/reconnect', { method: 'POST', body: JSON.stringify({ serverName: 'demo', cwd: '/tmp' }) })).status, 200)
    assert.equal((await req('/api/sdk/mcp/read-resource', { method: 'POST', body: JSON.stringify({ serverName: 'demo', uri: 'file:///a', cwd: '/tmp' }) })).status, 200)
    assert.equal((await req('/api/sdk/mcp/set-servers', { method: 'POST', body: JSON.stringify({ servers: {}, cwd: '/tmp' }) })).status, 200)
    assert.equal((await req('/api/sdk/mcp/permission-override', { method: 'POST', body: JSON.stringify({ serverName: 'demo', mode: 'auto', cwd: '/tmp' }) })).status, 200)
    assert.ok(calls.some((c) => c[0] === 'toggleMcpServer'))
    assert.ok(calls.some((c) => c[0] === 'setMcpPermissionModeOverride'))
  } finally {
    await app.stop()
    assert.equal(disposed, true)
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})