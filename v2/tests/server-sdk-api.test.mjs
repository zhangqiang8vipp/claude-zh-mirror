import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createWorkbenchServer } from '../server/index.mjs'
import { ClaudeSdkBridge } from '../server/claude-sdk-bridge.mjs'

class FakeChild {
  kill() {}
}

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-server-sdk-'))
}

async function waitFor(check, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('waitFor timed out')
}

function makeControlQuery() {
  const calls = []
  return {
    calls,
    async supportedModels() {
      return [{ value: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }]
    },
    async supportedCommands() {
      return [{ name: '/help', description: 'Show help' }]
    },
    async supportedAgents() {
      return [{ name: 'reviewer', description: 'Reviewer' }]
    },
    async mcpServerStatus() {
      return [{ name: 'demo', status: 'connected' }]
    },
    async getContextUsage() {
      return { tokens: 12 }
    },
    async initializationResult() {
      return { commands: [], models: [] }
    },
    async accountInfo() {
      return { account: 'demo' }
    },
    async reloadPlugins() {
      calls.push(['reloadPlugins'])
      return { ok: true, reloaded: 1 }
    },
    async return() {
      return { value: undefined, done: true }
    },
  }
}

test('server integrates SDK options, capabilities, live controls and canUseTool approvals over HTTP', async () => {
  const dataDir = await tempDir()
  let capturedOptions = null
  let activeQuery = null
  let finishResolve = null
  let controlQuery = null

  const sdkQueryImpl = ({ prompt, options }) => {
    if (options.permissionMode === 'plan' && options.includePartialMessages === false) {
      controlQuery = makeControlQuery()
      capturedOptions = options
      return controlQuery
    }
    capturedOptions = options
    activeQuery = {
      calls: [],
      async setModel(model) {
        this.calls.push(['setModel', model])
      },
      async setPermissionMode(mode) {
        this.calls.push(['setPermissionMode', mode])
        return { mode: mode === 'bypassPermissions' ? 'default' : mode }
      },
      async setMaxThinkingTokens(tokens, display) {
        this.calls.push(['setMaxThinkingTokens', tokens, display])
      },
      async interrupt() {
        this.calls.push(['interrupt'])
        return { subtype: 'interrupt' }
      },
      async *[Symbol.asyncIterator]() {
        yield { type: 'system', subtype: 'init', session_id: 'sess-live-1', model: 'claude-sonnet-5-6', cwd: '/tmp' }
        yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} } } }
        yield { type: 'tool_progress', tool_use_id: 'toolu_1', tool_name: 'Read', elapsed_time_seconds: 3, session_id: 'sess-live-1' }
        yield { type: 'system', subtype: 'task_started', task_id: 'task-1', description: 'Read a file' }
        await new Promise((resolve) => {
          finishResolve = resolve
        })
        yield { type: 'system', subtype: 'task_notification', task_id: 'task-1', status: 'completed', summary: 'Done' }
        yield { type: 'result', subtype: 'success', session_id: 'sess-live-1', result: 'Done' }
      },
    }
    return activeQuery
  }

  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl,
  })
  const translator = {
    async describe() {
      return { available: false, providers: [], mt: { baidu: false, niutrans: false, microsoft: false } }
    },
    async outgoing(text) {
      return { translated: false, text }
    },
    async incoming(text) {
      return { translated: false, text }
    },
  }

  const app = await createWorkbenchServer({ port: 0, host: '127.0.0.1', dataDir, bridge, translator, log: { log() {}, warn() {}, error() {} } })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  const request = async (urlPath, init) => {
    const response = await fetch(base + urlPath, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    })
    const data = await response.json()
    return { status: response.status, data }
  }

  try {
    // Invalid SDK options are rejected with 400; valid advanced options are persisted.
    let res = await request('/api/settings', { method: 'PATCH', body: JSON.stringify({ sdk: { model: 'nope' } }) })
    assert.equal(res.status, 400)
    res = await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        sdk: {
          interactivePermissions: true,
          observeHooks: true,
          maxTurns: 2,
          additionalDirectories: ['/tmp/extra'],
          mcpServers: { demo: { command: 'node', args: ['server.mjs'] } },
        },
      }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.settings.sdk.maxTurns, 2)

    res = await request('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ cwd: '/tmp', model: 'claude-sonnet-5-6', effort: 'high', permissionMode: 'manual' }),
    })
    assert.equal(res.status, 201)
    const sessionId = res.data.session.id

    res = await request(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ ultracode: true }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.session.ultracode, true)
    res = await request(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ ultracode: 'yes' }),
    })
    assert.equal(res.status, 400)

    res = await request(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Hello' }) })
    assert.equal(res.status, 202)
    const assistantMessageId = res.data.assistantMessageId
    await waitFor(() => activeQuery && capturedOptions)
    assert.equal(capturedOptions.permissionMode, 'default')
    assert.equal(capturedOptions.settings.ultracode, true)
    assert.equal(capturedOptions.maxTurns, 2)
    assert.deepEqual(capturedOptions.additionalDirectories, ['/tmp/extra'])
    assert.equal(capturedOptions.mcpServers.demo.command, 'node')
    assert.equal(capturedOptions.includeHookEvents, true)
    assert.equal(typeof capturedOptions.canUseTool, 'function')

    // Ask for permission through the official SDK callback and approve with updated input.
    const abort = new AbortController()
    const permissionPromise = capturedOptions.canUseTool(
      'Read',
      { file_path: '/tmp/a.txt' },
      {
        signal: abort.signal,
        title: 'Read file',
        suggestions: [{ type: 'addRules', rules: [{ toolName: 'Read' }], behavior: 'allow', destination: 'session' }],
        toolUseID: 'toolu_1',
      },
    )
    const pending = await waitFor(async () => {
      const current = await request(`/api/sessions/${sessionId}`)
      const message = current.data.session.messages.find((item) => item.id === assistantMessageId)
      return message?.permissions?.find((item) => item.status === 'pending') || null
    })
    assert.equal(pending.toolName, 'Read')
    assert.equal(pending.title, 'Read file')

    // Live Query control while the turn is active.
    res = await request('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify({ sessionId, action: 'setPermissionMode', args: ['plan'] }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.session.permissionMode, 'plan')
    // Record the effective mode returned by CLI when policy overrides the requested mode.
    res = await request('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify({ sessionId, action: 'setPermissionMode', args: ['bypassPermissions'] }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.session.permissionMode, 'manual')
    res = await request('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify({ sessionId, action: 'setMaxThinkingTokens', args: [2048, 'summarized'] }),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(activeQuery.calls, [
      ['setPermissionMode', 'plan'],
      ['setPermissionMode', 'bypassPermissions'],
      ['setMaxThinkingTokens', 2048, 'summarized'],
    ])

    res = await request(`/api/sessions/${sessionId}/permissions/${pending.requestId}`, {
      method: 'POST',
      body: JSON.stringify({ behavior: 'allow', alwaysAllow: true, updatedInput: { file_path: '/tmp/b.txt' } }),
    })
    assert.equal(res.status, 200)
    const permissionResult = await permissionPromise
    assert.equal(permissionResult.behavior, 'allow')
    assert.deepEqual(permissionResult.updatedInput, { file_path: '/tmp/b.txt' })
    assert.equal(permissionResult.toolUseID, 'toolu_1')
    assert.equal(permissionResult.updatedPermissions.length, 1)

    finishResolve()
    const finished = await waitFor(async () => {
      const current = await request(`/api/sessions/${sessionId}`)
      const message = current.data.session.messages.find((item) => item.id === assistantMessageId)
      return message?.status === 'completed' && current.data.session.status === 'idle' ? current.data.session : null
    })
    const finalMessage = finished.messages.find((item) => item.id === assistantMessageId)
    assert.equal(finalMessage.textEn, 'Done')
    assert.equal(finalMessage.permissions[0].status, 'allowed')
    assert.ok(finalMessage.telemetry.some((event) => event.type === 'tool.progress'))
    assert.ok(finalMessage.telemetry.some((event) => event.type === 'task.started'))
    assert.ok(finalMessage.telemetry.some((event) => event.type === 'task.completed'))

    // Idle controls: setModel persists for the next turn; metadata methods use a temporary Query.
    res = await request('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify({ sessionId, action: 'setModel', args: ['claude-opus-5-6'] }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.deferred, true)
    assert.equal(res.data.session.model, 'claude-opus-5-6')

    res = await request('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify({ action: 'reloadPlugins', args: [] }),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(res.data.result, { ok: true, reloaded: 1 })
    assert.ok(controlQuery?.calls.some((call) => call[0] === 'reloadPlugins'))
    assert.equal(capturedOptions.includePartialMessages, false)
    assert.equal(capturedOptions.permissionMode, 'plan')
    assert.equal(capturedOptions.persistSession, false)

    res = await request('/api/sdk/capabilities?cwd=/tmp')
    assert.equal(res.status, 200)
    assert.equal(res.data.methods.supportedModels.ok, true)
    assert.equal(res.data.methods.supportedModels.value[0].displayName, 'Sonnet 5.6')
    assert.equal(res.data.methods.mcpServerStatus.value[0].status, 'connected')

    res = await request('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify({ action: 'notARealMethod', args: [] }),
    })
    assert.equal(res.status, 400)

    res = await request('/api/claude/commands?cwd=/tmp')
    assert.equal(res.status, 200)
    assert.equal(res.data.ok, true)
    assert.equal(res.data.cached, false)
    assert.equal(res.data.commands[0].name, 'help')
    assert.equal(res.data.commands[0].description, 'Show help')
    res = await request('/api/claude/commands?cwd=/tmp')
    assert.equal(res.status, 200)
    assert.equal(res.data.cached, true)
    res = await request('/api/claude/commands?cwd=/tmp&refresh=1')
    assert.equal(res.status, 200)
    assert.equal(res.data.cached, false)
    res = await request('/api/claude/commands?cwd=/mnt/c/Users')
    assert.equal(res.status, 400)
  } finally {
    await app.stop()
  }
})

test('server protects leading slash commands and translates only their arguments', async () => {
  const dataDir = await tempDir()
  const prompts = []
  const translatedInputs = []
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: ({ prompt }) => {
      prompts.push(
        (async () => {
          for await (const message of prompt) return String(message?.message?.content ?? '')
          return ''
        })(),
      )
      return (async function* () {
        yield { type: 'result', subtype: 'success', session_id: 'sdk-slash-1', result: 'OK' }
      })()
    },
  })
  const translator = {
    async describe() {
      return { available: true, providers: [], mt: { baidu: false, niutrans: false, microsoft: false } }
    },
    async outgoing(text) {
      translatedInputs.push(text)
      return { translated: true, text: 'check this file' }
    },
    async incoming(text) {
      return { translated: false, text }
    },
  }
  const app = await createWorkbenchServer({ port: 0, host: '127.0.0.1', dataDir, bridge, translator, log: { log() {}, warn() {}, error() {} } })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  try {
    const post = async (urlPath, body) => {
      const response = await fetch(base + urlPath, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, data: await response.json() }
    }
    const created = await post('/api/sessions', { cwd: '/tmp' })
    const sent = await post(`/api/sessions/${created.data.session.id}/messages`, { text: '/code-review 检查这个文件' })
    assert.equal(sent.status, 202)
    await waitFor(() => prompts.length > 0)
    assert.deepEqual(translatedInputs, ['检查这个文件'])
    assert.equal(await prompts[0], '/code-review check this file')

    const second = await post('/api/sessions', { cwd: '/tmp' })
    const plain = await post(`/api/sessions/${second.data.session.id}/messages`, { text: '/compact' })
    assert.equal(plain.status, 202)
    await waitFor(() => prompts.length > 1)
    assert.equal(await prompts[1], '/compact')
    assert.deepEqual(translatedInputs, ['检查这个文件'])
  } finally {
    await app.stop()
  }
})

test('server enriches models with SDK Fast mode support and forwards fastMode per session', async () => {
  const dataDir = await tempDir()
  const turnOptions = []
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: ({ prompt, options }) => {
      if (options.permissionMode === 'plan' && options.includePartialMessages === false) {
        return {
          async supportedModels() {
            return [
              { value: 'fable', resolvedModel: 'claude-fable-5-2', supportsFastMode: true },
              { value: 'opus', resolvedModel: 'claude-opus-5-6', supportsEffort: true },
            ]
          },
          async return() {},
        }
      }
      turnOptions.push(options)
      return (async function* () {
        yield { type: 'result', subtype: 'success', session_id: 'sdk-fast-1', result: 'OK' }
      })()
    },
  })
  const files = {
    setDistro() {},
    async readModelCatalog() {
      return {
        source: 'test-catalog',
        models: [
          { id: 'claude-fable-5-2', name: 'Fable 5.2', shortName: 'Fable', description: '', section: 'main', efforts: ['high'], defaultEffort: 'medium', supportsFastMode: false },
          { id: 'claude-opus-5-6', name: 'Opus 5.6', shortName: 'Opus', description: '', section: 'main', efforts: ['high'], defaultEffort: 'medium', supportsFastMode: false },
        ],
      }
    },
  }
  const translator = {
    async describe() {
      return { available: true, providers: [], mt: { baidu: false, niutrans: false, microsoft: false } }
    },
    async outgoing(text) {
      return { translated: false, text }
    },
    async incoming(text) {
      return { translated: false, text }
    },
  }
  const app = await createWorkbenchServer({ port: 0, host: '127.0.0.1', dataDir, bridge, files, translator, log: { log() {}, warn() {}, error() {} } })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  const request = async (urlPath, init) => {
    const response = await fetch(base + urlPath, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    })
    return { status: response.status, data: await response.json() }
  }
  try {
    let res = await request('/api/claude/models')
    assert.equal(res.status, 200)
    assert.equal(res.data.fastModeSource, 'sdk-supported-models')
    assert.equal(res.data.models.find((model) => model.id === 'claude-fable-5-2').supportsFastMode, true)
    assert.equal(res.data.models.find((model) => model.id === 'claude-opus-5-6').supportsFastMode, false)

    res = await request('/api/settings')
    assert.equal(res.data.settings.fastMode, false)
    res = await request('/api/settings', { method: 'PATCH', body: JSON.stringify({ fastMode: true }) })
    assert.equal(res.status, 200)
    assert.equal(res.data.settings.fastMode, true)

    res = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: '/tmp', model: 'claude-fable-5-2' }) })
    assert.equal(res.status, 201)
    const inheritedId = res.data.session.id
    assert.equal(res.data.session.fastMode, true)
    app.store.getSession(inheritedId).messages.push({ id: 'm-inherited', role: 'user', createdAt: Date.now(), textZh: 'Hello', textEn: 'Hello' })

    res = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: '/tmp', model: 'claude-fable-5-2', fastMode: false }) })
    assert.equal(res.status, 201)
    const offId = res.data.session.id
    assert.equal(res.data.session.fastMode, false)

    res = await request(`/api/sessions/${offId}`, { method: 'PATCH', body: JSON.stringify({ fastMode: 'yes' }) })
    assert.equal(res.status, 400)
    res = await request(`/api/sessions/${offId}`, { method: 'PATCH', body: JSON.stringify({ fastMode: true }) })
    assert.equal(res.status, 200)
    assert.equal(res.data.session.fastMode, true)
    res = await request('/api/sessions')
    assert.equal(res.data.sessions.find((session) => session.id === inheritedId).fastMode, true)
    assert.equal(res.data.sessions.some((session) => session.id === offId), false)

    // A blank draft becomes a real session once its first user message exists.
    app.store.getSession(offId).messages.push({ id: 'm-off', role: 'user', createdAt: Date.now(), textZh: 'Hello', textEn: 'Hello' })
    res = await request('/api/sessions')
    assert.equal(res.data.sessions.find((session) => session.id === offId).fastMode, true)

    res = await request(`/api/sessions/${offId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Hello' }) })
    assert.equal(res.status, 202)
    await waitFor(() => turnOptions.length === 1)
    assert.equal(turnOptions[0].settings.fastMode, true)
    assert.equal(turnOptions[0].settings.ultracode, false)
  } finally {
    await app.stop()
  }
})