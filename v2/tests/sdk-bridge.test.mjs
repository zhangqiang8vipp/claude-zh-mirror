import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  ClaudeSdkBridge,
  createClaudeBridge,
  mapSdkPermissionMode,
} from '../server/claude-sdk-bridge.mjs'

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new PassThrough()
    this.pid = 4321
    this.killed = false
  }
  kill() {
    this.killed = true
    this.emit('close', 143)
  }
}

test('maps workbench permission modes to the official SDK modes', () => {
  assert.equal(mapSdkPermissionMode('manual'), 'default')
  assert.equal(mapSdkPermissionMode('default'), 'default')
  assert.equal(mapSdkPermissionMode('acceptEdits'), 'acceptEdits')
  assert.equal(mapSdkPermissionMode('plan'), 'plan')
  assert.equal(mapSdkPermissionMode('bypassPermissions'), 'bypassPermissions')
  assert.equal(mapSdkPermissionMode('unknown'), 'acceptEdits')
})

test('official SDK bridge uses custom spawn to run the WSL CLI and streams SDK messages', async () => {
  const child = new FakeChild()
  const spawnCalls = []
  let capturedOptions = null
  let promptMessagePromise = null
  const sdkQueryImpl = ({ prompt, options }) => {
    capturedOptions = options
    promptMessagePromise = (async () => {
      for await (const message of prompt) return message
      return null
    })()
    return (async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'sdk-session', model: 'claude-sonnet-5-6', cwd: '/tmp' }
      yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }
      yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } } }
      yield { type: 'result', subtype: 'success', session_id: 'sdk-session', result: 'Hi' }
    })()
  }
  const bridge = new ClaudeSdkBridge({
    spawnImpl: (command, args, options) => {
      spawnCalls.push({ command, args, options })
      return child
    },
    platform: 'linux',
    sdkQueryImpl,
  })
  const events = []
  const run = bridge.runTurn({
    prompt: 'Hello',
    messageId: 'm-sdk-1',
    cwd: '/tmp',
    model: 'claude-sonnet-5-6',
    effort: 'high',
    permissionMode: 'bypassPermissions',
    resumeSessionId: 'sdk-session',
    onEvent: (event) => events.push(event),
  })
  assert.ok(capturedOptions)
  assert.equal(capturedOptions.model, 'claude-sonnet-5-6')
  assert.equal(capturedOptions.effort, 'high')
  assert.equal(capturedOptions.permissionMode, 'bypassPermissions')
  assert.equal(capturedOptions.allowDangerouslySkipPermissions, true)
  assert.equal(capturedOptions.resume, 'sdk-session')
  assert.equal(capturedOptions.includePartialMessages, true)
  assert.equal(capturedOptions.enableFileCheckpointing, true)

  const abort = new AbortController()
  const spawned = capturedOptions.spawnClaudeCodeProcess({
    command: 'claude.exe',
    args: ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model=claude-sonnet-5-6'],
    cwd: process.cwd(),
    env: {},
    signal: abort.signal,
  })
  assert.equal(spawned, child)
  assert.equal(spawnCalls.length, 1)
  assert.equal(spawnCalls[0].command, bridge.wslExe)
  assert.deepEqual(spawnCalls[0].args.slice(0, 6), ['-d', 'claude', '--cd', '/tmp', '--exec', '/home/claude/.local/bin/claude'])
  assert.ok(spawnCalls[0].args.includes('--input-format'))
  assert.ok(spawnCalls[0].args.includes('--model=claude-sonnet-5-6'))

  const result = await run.done
  const promptMessage = await promptMessagePromise
  assert.equal(promptMessage?.message?.content, 'Hello')
  assert.match(promptMessage?.uuid || '', /^[0-9a-f-]{36}$/i)
  assert.equal(result.exitCode, 0)
  assert.equal(result.message.textEn, 'Hi')
  assert.equal(result.message.status, 'completed')
  assert.equal(result.message.claudeSessionId, 'sdk-session')
  assert.ok(events.some((event) => event.type === 'claude.init'))
  assert.ok(events.some((event) => event.type === 'assistant.delta' && event.text === 'Hi'))
  assert.ok(events.some((event) => event.type === 'assistant.completed'))
})

test('official SDK bridge passes sessionId for new sessions and cancels cleanly', async () => {
  const child = new FakeChild()
  const spawnCalls = []
  let capturedOptions = null
  const sdkQueryImpl = ({ options }) => {
    capturedOptions = options
    return (async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'new-sdk-session', model: 'claude-sonnet-5-6', cwd: '/home/claude' }
      await new Promise((resolve) => {
        if (options.abortController.signal.aborted) resolve()
        else options.abortController.signal.addEventListener('abort', resolve, { once: true })
      })
    })()
  }
  const bridge = new ClaudeSdkBridge({
    spawnImpl: (_command, args) => {
      spawnCalls.push(args)
      return child
    },
    platform: 'linux',
    sdkQueryImpl,
  })
  const events = []
  const run = bridge.runTurn({
    prompt: 'Cancel me',
    messageId: 'm-sdk-2',
    cwd: '/home/claude',
    model: 'claude-sonnet-5-6',
    effort: 'medium',
    permissionMode: 'manual',
    sessionId: '11111111-2222-3333-4444-555555555555',
    onEvent: (event) => events.push(event),
  })
  assert.equal(capturedOptions.permissionMode, 'default')
  assert.equal(capturedOptions.sessionId, '11111111-2222-3333-4444-555555555555')
  const abort = new AbortController()
  capturedOptions.spawnClaudeCodeProcess({
    command: 'claude.exe',
    args: ['--output-format', 'stream-json', '--input-format', 'stream-json'],
    cwd: process.cwd(),
    env: {},
    signal: abort.signal,
  })
  assert.equal(spawnCalls.length, 1)
  run.cancel()
  assert.equal(capturedOptions.abortController.signal.aborted, true)
  assert.equal(child.killed, true)
  const result = await run.done
  assert.equal(result.cancelled, true)
  assert.equal(result.message.status, 'cancelled')
  assert.equal(result.exitCode, 143)
})

test('factory defaults to the official SDK bridge and keeps the legacy bridge as opt-in fallback', () => {
  assert.ok(createClaudeBridge({ sdkQueryImpl: () => {} }) instanceof ClaudeSdkBridge)
  assert.equal(createClaudeBridge({ protocol: 'stream-json' }).channel, 'wsl-claude-cli')
})

test('passes all advanced SDK options, registers canUseTool and observer hooks, and resolves approvals', async () => {
  const child = new FakeChild()
  const spawnCalls = []
  let capturedOptions = null
  const sdkQueryImpl = ({ options }) => {
    capturedOptions = options
    return (async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'perm-session', model: 'claude-sonnet-5-6', cwd: '/tmp' }
      yield { type: 'result', subtype: 'success', session_id: 'perm-session', result: 'Approved' }
    })()
  }
  const bridge = new ClaudeSdkBridge({
    spawnImpl: (command, args) => {
      spawnCalls.push({ command, args })
      return child
    },
    platform: 'linux',
    sdkQueryImpl,
  })
  const events = []
  const run = bridge.runTurn({
    prompt: 'Check permissions',
    messageId: 'm-perm',
    cwd: '/tmp',
    model: 'claude-sonnet-5-6',
    effort: 'high',
    permissionMode: 'manual',
    sdk: {
      interactivePermissions: true,
      observeHooks: true,
      additionalDirectories: ['/tmp/extra'],
      allowedTools: ['Read'],
      disallowedTools: ['WebFetch'],
      maxTurns: 4,
      maxBudgetUsd: 0.5,
      mcpServers: { demo: { command: 'node', args: ['server.mjs'] } },
      agents: { reviewer: { description: 'Reviewer', prompt: 'Review.' } },
      fallbackModel: 'claude-opus-5-6',
      promptSuggestions: true,
    },
    onEvent: (event) => events.push(event),
  })

  assert.ok(capturedOptions)
  assert.equal(capturedOptions.permissionMode, 'default')
  assert.equal(capturedOptions.additionalDirectories[0], '/tmp/extra')
  assert.deepEqual(capturedOptions.allowedTools, ['Read'])
  assert.deepEqual(capturedOptions.disallowedTools, ['WebFetch'])
  assert.equal(capturedOptions.maxTurns, 4)
  assert.equal(capturedOptions.maxBudgetUsd, 0.5)
  assert.equal(capturedOptions.mcpServers.demo.command, 'node')
  assert.equal(capturedOptions.agents.reviewer.description, 'Reviewer')
  assert.equal(capturedOptions.fallbackModel, 'claude-opus-5-6')
  assert.equal(capturedOptions.promptSuggestions, true)
  assert.equal(capturedOptions.includeHookEvents, true)
  assert.equal(capturedOptions.interactivePermissions, undefined)
  assert.equal(capturedOptions.observeHooks, undefined)
  assert.equal(typeof capturedOptions.canUseTool, 'function')
  assert.equal(typeof capturedOptions.hooks.PreToolUse[0].hooks[0], 'function')

  const abort = new AbortController()
  const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Read' }], behavior: 'allow', destination: 'session' }]
  const first = capturedOptions.canUseTool(
    'Read',
    { file_path: '/tmp/a.txt' },
    { signal: abort.signal, title: '读取文件 a.txt', suggestions, toolUseID: 'toolu_read' },
  )
  const requestEvent = events.find((event) => event.type === 'permission.request')
  assert.ok(requestEvent)
  assert.equal(requestEvent.toolName, 'Read')
  assert.equal(requestEvent.title, '读取文件 a.txt')
  assert.equal(requestEvent.toolUseID, 'toolu_read')
  const resolved = run.resolvePermission(requestEvent.requestId, {
    behavior: 'allow',
    alwaysAllow: true,
    updatedInput: { file_path: '/tmp/b.txt' },
  })
  assert.equal(resolved.behavior, 'allow')
  assert.deepEqual(resolved.updatedInput, { file_path: '/tmp/b.txt' })
  assert.deepEqual(resolved.updatedPermissions, suggestions)
  const firstResult = await first
  assert.equal(firstResult.behavior, 'allow')
  assert.equal(firstResult.toolUseID, 'toolu_read')

  const secondAbort = new AbortController()
  const second = capturedOptions.canUseTool('Bash', { command: 'ls' }, { signal: secondAbort.signal })
  const secondRequest = events.filter((event) => event.type === 'permission.request').at(-1)
  secondAbort.abort()
  const secondResult = await second
  assert.equal(secondResult.behavior, 'deny')
  assert.equal(secondResult.message, 'Permission request cancelled.')
  assert.equal(run.resolvePermission(secondRequest.requestId, { behavior: 'allow' }), null)

  const hook = capturedOptions.hooks.PreToolUse[0].hooks[0]
  const hookResult = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Read' }, 'toolu_read', { signal: abort.signal })
  assert.deepEqual(hookResult, { continue: true })
  assert.ok(events.some((event) => event.type === 'hook.callback' && event.toolUseID === 'toolu_read'))

  const final = await run.done
  assert.equal(final.message.status, 'completed')
  assert.ok(events.some((event) => event.type === 'permission.resolved' && event.behavior === 'allow'))
  assert.ok(events.some((event) => event.type === 'permission.resolved' && event.behavior === 'deny'))
})

test('exposes all live Query control methods and maps workbench permission modes', async () => {
  const calls = []
  const fakeQuery = {
    async interrupt() {
      calls.push(['interrupt'])
      return { subtype: 'interrupt' }
    },
    async setPermissionMode(mode) {
      calls.push(['setPermissionMode', mode])
      return { mode }
    },
    async setModel(model) {
      calls.push(['setModel', model])
      return undefined
    },
    async setMaxThinkingTokens(tokens, display) {
      calls.push(['setMaxThinkingTokens', tokens, display])
      return undefined
    },
    async rewindFiles(userMessageId, options) {
      calls.push(['rewindFiles', userMessageId, options])
      return { ok: true }
    },
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', session_id: 'ctrl-session', model: 'claude-sonnet-5-6', cwd: '/tmp' }
      yield { type: 'result', subtype: 'success', session_id: 'ctrl-session', result: 'Controlled' }
    },
  }
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => new FakeChild(),
    platform: 'linux',
    sdkQueryImpl: () => fakeQuery,
  })
  const events = []
  const run = bridge.runTurn({
    prompt: 'Control',
    messageId: 'm-ctrl',
    cwd: '/tmp',
    model: 'claude-sonnet-5-6',
    permissionMode: 'acceptEdits',
    onEvent: (event) => events.push(event),
  })
  assert.equal(run.query, fakeQuery)
  await run.control('interrupt', [])
  await run.control('setPermissionMode', ['manual'])
  await run.control('setModel', ['claude-opus-5-6'])
  await run.control('setMaxThinkingTokens', [4096, 'summarized'])
  await run.control('rewindFiles', ['user-msg-1', { dryRun: true }])
  await assert.rejects(() => run.control('unknownMethod', []), /Unsupported/)
  assert.deepEqual(calls, [
    ['interrupt'],
    ['setPermissionMode', 'default'],
    ['setModel', 'claude-opus-5-6'],
    ['setMaxThinkingTokens', 4096, 'summarized'],
    ['rewindFiles', 'user-msg-1', { dryRun: true }],
  ])
  await run.done
})

test('inspection and idle controls use a temporary Query with no user prompt', async () => {
  const spawnCalls = []
  let captured = null
  let returned = false
  let reloads = 0
  const fakeQuery = {
    async supportedModels() {
      return [{ value: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }]
    },
    async supportedCommands() {
      return [{ name: '/help', description: 'Show help' }]
    },
    async supportedAgents() {
      return [{ name: 'reviewer', description: 'Code reviewer' }]
    },
    async mcpServerStatus() {
      return [{ name: 'demo', status: 'connected' }]
    },
    async getContextUsage() {
      return { tokens: 42, limit: 200000 }
    },
    async initializationResult() {
      return { commands: [], models: [] }
    },
    async accountInfo() {
      return { email: 'demo@example.invalid' }
    },
    async reloadPlugins() {
      reloads++
      return { ok: true }
    },
    async return() {
      returned = true
      return { value: undefined, done: true }
    },
  }
  const bridge = new ClaudeSdkBridge({
    spawnImpl: (command, args) => {
      spawnCalls.push({ command, args })
      return new FakeChild()
    },
    platform: 'linux',
    sdkQueryImpl: ({ prompt, options }) => {
      captured = { prompt, options }
      return fakeQuery
    },
  })
  const result = await bridge.inspectSdk({
    cwd: '/home/claude/projects/demo',
    sdk: { additionalDirectories: ['/tmp/extra'], interactivePermissions: true },
    methods: ['supportedModels', 'supportedCommands', 'supportedAgents', 'mcpServerStatus', 'getContextUsage', 'initializationResult', 'accountInfo'],
  })
  assert.equal(result.methods.supportedModels.ok, true)
  assert.equal(result.methods.supportedModels.value[0].displayName, 'Sonnet 5.6')
  assert.equal(result.methods.mcpServerStatus.value[0].status, 'connected')
  assert.equal(result.methods.getContextUsage.value.tokens, 42)
  assert.ok(captured.prompt && typeof captured.prompt[Symbol.asyncIterator] === 'function')
  assert.equal(captured.options.cwd, bridge.hostCwd)
  assert.equal(captured.options.permissionMode, 'plan')
  assert.equal(captured.options.persistSession, false)
  assert.equal(captured.options.includePartialMessages, false)
  assert.deepEqual(captured.options.additionalDirectories, ['/tmp/extra'])
  assert.equal(returned, true)

  const spawnAbort = new AbortController()
  const spawned = captured.options.spawnClaudeCodeProcess({
    command: 'claude.exe',
    args: ['--output-format', 'stream-json', '--input-format', 'stream-json'],
    cwd: process.cwd(),
    env: {},
    signal: spawnAbort.signal,
  })
  assert.ok(spawned)
  assert.deepEqual(spawnCalls[0].args.slice(0, 6), ['-d', 'claude', '--cd', '/home/claude/projects/demo', '--exec', '/home/claude/.local/bin/claude'])

  const reloadResult = await bridge.callSdkMethod({
    cwd: '/tmp',
    sdk: {},
    method: 'reloadPlugins',
    args: [],
  })
  assert.deepEqual(reloadResult, { ok: true })
  assert.equal(reloads, 1)
  await assert.rejects(() => bridge.callSdkMethod({ method: 'notARealMethod', args: [] }), /Unsupported/)
})
test('official SDK bridge forwards SDK-added env vars into WSL so stdio permissions work without leaking Windows PATH', async () => {
  const child = new FakeChild()
  const spawnCalls = []
  let capturedOptions = null
  const bridge = new ClaudeSdkBridge({
    spawnImpl: (command, args, options) => {
      spawnCalls.push({ command, args, options })
      return child
    },
    platform: 'linux',
    sdkQueryImpl: ({ options }) => {
      capturedOptions = options
      return (async function* () {
        yield { type: 'result', subtype: 'success', session_id: 'sdk-env', result: 'OK' }
      })()
    },
  })
  const run = bridge.runTurn({ prompt: 'Hello', messageId: 'm-sdk-env', cwd: '/tmp', model: 'claude-sonnet-5-6', effort: 'low', permissionMode: 'manual' })
  capturedOptions.spawnClaudeCodeProcess({
    command: 'claude.exe',
    args: ['--output-format', 'stream-json', '--input-format', 'stream-json', '--permission-prompt-tool=stdio', '--permission-mode=default'],
    cwd: process.cwd(),
    env: { PATH: 'C:\\Windows\\System32', Path: 'C:\\Windows\\System32', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_CODE_SDK_READS_SESSION_STATE: '1', BUN_ENABLE_CRASH_REPORTING: '0' },
    signal: new AbortController().signal,
  })
  const args = spawnCalls[0].args
  assert.deepEqual(args.slice(0, 6), ['-d', 'claude', '--cd', '/tmp', '--exec', '/usr/bin/env'])
  const envArgs = args.slice(6, args.indexOf('/home/claude/.local/bin/claude'))
  assert.ok(envArgs.includes('CLAUDE_CODE_ENTRYPOINT=sdk-ts'))
  assert.ok(envArgs.includes('CLAUDE_CODE_SDK_READS_SESSION_STATE=1'))
  assert.ok(envArgs.includes('BUN_ENABLE_CRASH_REPORTING=0'))
  assert.ok(!envArgs.some((item) => item.toUpperCase().startsWith('PATH=')))
  const cliArgs = args.slice(args.indexOf('/home/claude/.local/bin/claude') + 1)
  assert.ok(cliArgs.includes('--permission-prompt-tool=stdio'))
  assert.equal(spawnCalls[0].options.env.WSL_UTF8, '1')
  await run.done
})

test('official SDK bridge forwards ultracode through the inline settings layer', async () => {
  const child = new FakeChild()
  let capturedOptions = null
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => child,
    platform: 'linux',
    sdkQueryImpl: ({ options }) => {
      capturedOptions = options
      return (async function* () {
        yield { type: 'result', subtype: 'success', session_id: 'sdk-ultra', result: 'OK' }
      })()
    },
  })
  const run = bridge.runTurn({
    prompt: 'Hello',
    messageId: 'm-sdk-ultra',
    cwd: '/tmp',
    model: 'claude-opus-5-6',
    effort: 'high',
    fastMode: true,
    ultracode: true,
    sdk: { settings: { outputStyle: 'concise' }, interactivePermissions: false },
    permissionMode: 'manual',
  })
  assert.ok(capturedOptions)
  assert.equal(capturedOptions.effort, 'high')
  assert.deepEqual(capturedOptions.settings, { outputStyle: 'concise', ultracode: true, fastMode: true })
  await run.done

  const offRun = bridge.runTurn({ prompt: 'Hello', messageId: 'm-sdk-ultra-off', cwd: '/tmp' })
  assert.deepEqual(capturedOptions.settings, { ultracode: false, fastMode: false })
  await offRun.done
})

test('official SDK bridge keeps a settings file path and warns when ultracode cannot be merged', async () => {
  const child = new FakeChild()
  let capturedOptions = null
  const stderr = []
  const bridge = new ClaudeSdkBridge({
    spawnImpl: () => child,
    platform: 'linux',
    sdkQueryImpl: ({ options }) => {
      capturedOptions = options
      return (async function* () {
        yield { type: 'result', subtype: 'success', session_id: 'sdk-ultra-path', result: 'OK' }
      })()
    },
  })
  const run = bridge.runTurn({
    prompt: 'Hello',
    messageId: 'm-sdk-ultra-path',
    cwd: '/tmp',
    fastMode: true,
    ultracode: true,
    sdk: { settings: '/tmp/custom-settings.json', interactivePermissions: false },
    permissionMode: 'manual',
    onStderr: (chunk) => stderr.push(chunk),
  })
  assert.equal(capturedOptions.settings, '/tmp/custom-settings.json')
  assert.match(stderr.join(''), /Ultracode toggle ignored/)
  assert.match(stderr.join(''), /Fast mode toggle ignored/)
  await run.done
})
