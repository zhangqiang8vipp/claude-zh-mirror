import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  ClaudeBridge,
  buildTurnArgs,
  buildWslArgs,
  decodeWslText,
} from '../server/claude-bridge.mjs'

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new PassThrough()
    this.pid = 1234
    this.killed = false
  }
  kill() {
    this.killed = true
    this.emit('close', 143)
  }
}

test('builds wsl.exe args for one-shot official CLI turns', () => {
  const resumeArgs = buildTurnArgs({ resumeSessionId: 'abc', model: 'sonnet', permissionMode: 'plan', cwd: '/home/claude/projects/demo' })
  assert.deepEqual(resumeArgs.slice(0, 6), ['-d', 'claude', '--cd', '/home/claude/projects/demo', '--exec', '/home/claude/.local/bin/claude'])
  assert.ok(resumeArgs.includes('--print'))
  assert.ok(resumeArgs.includes('stream-json'))
  assert.ok(resumeArgs.includes('--include-partial-messages'))
  assert.ok(resumeArgs.includes('--resume'))
  assert.ok(!resumeArgs.includes('--session-id'))
  assert.deepEqual(buildWslArgs({ args: ['--version'] }).slice(-1), ['--version'])
})

test('decodes both UTF-8 and UTF-16LE WSL output', () => {
  assert.equal(decodeWslText(Buffer.from('2.1.358 (Claude Code)\n', 'utf8')).trim(), '2.1.358 (Claude Code)')
  assert.equal(decodeWslText(Buffer.from('2.1.358 (Claude Code)\n', 'utf16le')).trim(), '2.1.358 (Claude Code)')
})

test('streams JSONL stdout into normalized events and resolves a final message', async () => {
  const child = new FakeChild()
  const spawnCalls = []
  const bridge = new ClaudeBridge({
    spawnImpl: (command, args, options) => {
      spawnCalls.push({ command, args, options })
      return child
    },
    platform: 'linux',
  })
  const events = []
  const run = bridge.runTurn({
    prompt: 'Hello',
    messageId: 'm1',
    cwd: '/home/claude',
    resumeSessionId: 'session-x',
    onEvent: (event) => events.push(event),
  })
  child.stdout.write('{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}}\n')
  child.stdout.write('{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}}\n')
  child.stdout.write('{"type":"result","subtype":"success","session_id":"session-x","result":"Hi"}\n')
  child.emit('close', 0)
  const result = await run.done
  assert.equal(spawnCalls[0].args[0], '-d')
  assert.equal(result.exitCode, 0)
  assert.equal(result.message.textEn, 'Hi')
  assert.equal(result.message.status, 'completed')
  assert.ok(events.some((event) => event.type === 'assistant.completed'))
})

test('probe parses version from WSL output', async () => {
  const child = new FakeChild()
  const bridge = new ClaudeBridge({ spawnImpl: () => child, platform: 'linux' })
  const promise = bridge.probe({ force: true })
  child.stdout.write(Buffer.from('2.1.358 (Claude Code)\n', 'utf8'))
  child.emit('close', 0)
  const info = await promise
  assert.equal(info.available, true)
  assert.equal(info.version, '2.1.358 (Claude Code)')
})

test('authStatus parses signed-in and exit-code-1 signed-out JSON locally', async () => {
  const c1 = new FakeChild()
  const b1 = new ClaudeBridge({ spawnImpl: () => c1, platform: 'linux' })
  const p1 = b1.authStatus()
  c1.stdout.write(Buffer.from('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"pro"}\n', 'utf8'))
  c1.emit('close', 0)
  const s1 = await p1
  assert.equal(s1.ok, true)
  assert.equal(s1.loggedIn, true)
  assert.equal(s1.subscriptionType, 'pro')

  const c2 = new FakeChild()
  const b2 = new ClaudeBridge({ spawnImpl: () => c2, platform: 'linux' })
  const p2 = b2.authStatus()
  c2.stdout.write(Buffer.from('{"loggedIn":false,"authMethod":"none"}\n', 'utf8'))
  c2.emit('close', 1)
  const s2 = await p2
  assert.equal(s2.ok, true)
  assert.equal(s2.loggedIn, false)
})