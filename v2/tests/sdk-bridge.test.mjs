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
  const sdkQueryImpl = ({ prompt, options }) => {
    capturedOptions = options
    assert.equal(prompt, 'Hello')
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