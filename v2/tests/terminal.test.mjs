import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import WebSocket from 'ws'
import {
  buildWslPtySpawn,
  buildWslTerminalPlan,
  createTerminalManager,
  isAllowedTerminalOrigin,
} from '../server/terminal.mjs'

function createFakePty() {
  const listeners = { data: [], exit: [] }
  const pty = {
    pid: 4242,
    writes: [],
    resizes: [],
    killed: false,
    onData(cb) {
      listeners.data.push(cb)
    },
    onExit(cb) {
      listeners.exit.push(cb)
    },
    write(data) {
      this.writes.push(data)
      for (const cb of listeners.data) cb(`ECHO:${data}`)
    },
    resize(cols, rows) {
      this.resizes.push([cols, rows])
    },
    kill() {
      this.killed = true
      for (const cb of listeners.exit) cb({ exitCode: 0 })
    },
  }
  return pty
}

function waitForMessage(ws, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage)
      reject(new Error('timed out waiting for websocket message'))
    }, timeoutMs)
    function onMessage(raw) {
      const msg = JSON.parse(String(raw))
      if (!predicate(msg)) return
      clearTimeout(timer)
      ws.off('message', onMessage)
      resolve(msg)
    }
    ws.on('message', onMessage)
  })
}

test('buildWslTerminalPlan launches an external console window in the requested WSL directory', () => {
  const plan = buildWslTerminalPlan({ cwd: '/tmp/work', distro: 'claude' })
  assert.equal(plan.cwd, '/tmp/work')
  assert.equal(plan.distro, 'claude')
  const script = Buffer.from(plan.args.at(-1), 'base64').toString('utf16le')
  assert.match(script, /Start-Process/)
  assert.match(script, /-d "claude" --cd "\/tmp\/work"/)
  assert.throws(() => buildWslTerminalPlan({ cwd: '/mnt/c/Users' }), /只能打开 WSL/)
  assert.throws(() => buildWslTerminalPlan({ cwd: '/home/claude', distro: 'bad distro' }), /发行版名称不合法/)
})

test('buildWslPtySpawn validates paths and clamps terminal size', () => {
  const plan = buildWslPtySpawn({ cwd: '/home/claude', distro: 'claude', cols: 5, rows: 500 })
  assert.deepEqual(plan.args, ['-d', 'claude', '--cd', '/home/claude'])
  assert.equal(plan.cols, 20)
  assert.equal(plan.rows, 200)
  assert.throws(() => buildWslPtySpawn({ cwd: '/proc/self' }), /只能打开 WSL/)
  assert.throws(() => buildWslPtySpawn({ cwd: '/tmp/bad"path' }), /不能用于终端/)
})

test('isAllowedTerminalOrigin only accepts loopback and null origins', () => {
  assert.equal(isAllowedTerminalOrigin(undefined), true)
  assert.equal(isAllowedTerminalOrigin('null'), true)
  assert.equal(isAllowedTerminalOrigin('http://127.0.0.1:18780'), true)
  assert.equal(isAllowedTerminalOrigin('http://localhost:5173'), true)
  assert.equal(isAllowedTerminalOrigin('https://evil.example'), false)
  assert.equal(isAllowedTerminalOrigin('file:///etc/passwd'), false)
})

test('createTerminalManager bridges PTY input/output/resize over loopback websocket', async () => {
  const fake = createFakePty()
  let spawnArgs = null
  const manager = createTerminalManager({
    platform: 'win32',
    distro: 'claude',
    spawnPty: (file, args, options) => {
      spawnArgs = { file, args, options }
      return fake
    },
  })
  const server = http.createServer((req, res) => res.end('ok'))
  server.on('upgrade', (req, socket, head) => manager.handleUpgrade(req, socket, head))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws?cwd=/tmp&cols=101&rows=29`, {
      headers: { origin: 'http://127.0.0.1:18780' },
    })
    const ready = waitForMessage(ws, (msg) => msg.type === 'ready')
    await once(ws, 'open')
    const readyMsg = await ready
    assert.equal(readyMsg.cwd, '/tmp')
    assert.equal(readyMsg.distro, 'claude')
    assert.equal(readyMsg.pid, 4242)
    assert.equal(spawnArgs.file.endsWith('wsl.exe'), true)
    assert.deepEqual(spawnArgs.args, ['-d', 'claude', '--cd', '/tmp'])
    assert.equal(spawnArgs.options.cols, 101)
    assert.equal(spawnArgs.options.rows, 29)

    const output = waitForMessage(ws, (msg) => msg.type === 'output' && msg.data.includes('ECHO:echo hi'))
    ws.send(JSON.stringify({ type: 'input', data: 'echo hi' }))
    const outputMsg = await output
    assert.equal(outputMsg.data, 'ECHO:echo hi')

    ws.send(JSON.stringify({ type: 'resize', cols: 140, rows: 40 }))
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.deepEqual(fake.resizes, [[140, 40]])

    ws.close()
    await once(ws, 'close')
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(fake.killed, true)
  } finally {
    manager.close()
    server.close()
  }
})

test('createTerminalManager rejects cross-origin websocket upgrades', async () => {
  const manager = createTerminalManager({ platform: 'win32', spawnPty: () => createFakePty() })
  const server = http.createServer((req, res) => res.end('ok'))
  server.on('upgrade', (req, socket, head) => manager.handleUpgrade(req, socket, head))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws?cwd=/tmp`, {
      headers: { origin: 'https://evil.example' },
    })
    const [error] = await once(ws, 'error').catch((err) => [err])
    assert.ok(error)
    assert.match(String(error.message), /403/)
  } finally {
    manager.close()
    server.close()
  }
})