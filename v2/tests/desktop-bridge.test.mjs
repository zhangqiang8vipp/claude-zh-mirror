import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDesktopBridge } from '../server/desktop-bridge.mjs'
import { createWorkbenchServer } from '../server/index.mjs'

const FIXTURE_REPO_ROOT = path.join(os.tmpdir(), 'claude-zh-fixture-repo')

test('desktop bridge starts legacy server and WSL services on demand', async () => {
  let legacyStarted = false
  const spawnCalls = []
  const fetchImpl = async (url) => {
    if (!legacyStarted) throw new Error('ECONNREFUSED')
    assert.match(String(url), /\/api\/vnc-ready$/)
    return new Response(JSON.stringify({ vncOk: true, sseOk: true, controlOk: true }), { status: 200 })
  }
  const spawnImpl = (command, args, options) => {
    spawnCalls.push({ command, args, options })
    if (args.some((arg) => String(arg).endsWith('server.js'))) legacyStarted = true
    if (command === 'wsl.exe' && args.includes('sh')) {
      const stdoutHandlers = []
      const closeHandlers = []
      queueMicrotask(() => {
        for (const cb of stdoutHandlers) cb('inactive inactive\n')
        for (const cb of closeHandlers) cb(0)
      })
      return {
        killed: false,
        stdin: { end() {} },
        stdout: { on: (ev, cb) => { if (ev === 'data') stdoutHandlers.push(cb) } },
        stderr: { on() {} },
        on: (ev, cb) => { if (ev === 'close') closeHandlers.push(cb) },
        kill() {},
        unref() {},
      }
    }
    return { killed: false, on() {}, unref() {} }
  }
  const bridge = createDesktopBridge({
    repoRoot: FIXTURE_REPO_ROOT,
    legacyPort: 18765,
    fetchImpl,
    spawnImpl,
    pollIntervalMs: 1,
    ensureTimeoutMs: 500,
    log: { warn() {} },
  })
  const initial = await bridge.pingLegacy()
  assert.equal(initial.ready, false)
  const status = await bridge.ensureLegacy()
  assert.equal(status.ready, true)
  assert.equal(status.vncOk, true)
  assert.equal(status.attempted, true)
  const legacySpawn = spawnCalls.find((call) => call.args.some((arg) => String(arg).endsWith('server.js')))
  assert.ok(legacySpawn)
  assert.equal(legacySpawn.options.cwd, FIXTURE_REPO_ROOT)
  assert.equal(legacySpawn.options.detached, true)
  if (process.platform === 'win32') {
    assert.ok(spawnCalls.some((call) => call.command === 'wsl.exe' && call.args.includes('claude-vnc') && call.args.includes('claude-novnc')))
  }
})

test('desktop bridge stop tears down legacy bridge and noVNC/bridge units while keeping claude-vnc alive', async () => {
  let legacyKilled = false
  const spawnCalls = []
  let legacyStarted = false
  const fetchImpl = async () => {
    if (!legacyStarted) throw new Error('ECONNREFUSED')
    return new Response(JSON.stringify({ vncOk: true, sseOk: true, controlOk: true }), { status: 200 })
  }
  const spawnImpl = (command, args) => {
    spawnCalls.push({ command, args })
    if (args.some((arg) => String(arg).endsWith('server.js'))) {
      legacyStarted = true
      return { killed: false, on() {}, unref() {}, kill() { legacyKilled = true; this.killed = true } }
    }
    if (command === 'wsl.exe' && args.includes('sh')) {
      const stdoutHandlers = []
      const closeHandlers = []
      queueMicrotask(() => {
        for (const cb of stdoutHandlers) cb('inactive inactive\n')
        for (const cb of closeHandlers) cb(0)
      })
      return {
        killed: false,
        stdin: { end() {} },
        stdout: { on: (ev, cb) => { if (ev === 'data') stdoutHandlers.push(cb) } },
        stderr: { on() {} },
        on: (ev, cb) => { if (ev === 'close') closeHandlers.push(cb) },
        kill() {},
        unref() {},
      }
    }
    return { killed: false, on() {}, unref() {} }
  }
  const bridge = createDesktopBridge({
    repoRoot: FIXTURE_REPO_ROOT,
    fetchImpl,
    spawnImpl,
    pollIntervalMs: 1,
    ensureTimeoutMs: 500,
    log: { warn() {} },
  })
  await bridge.ensureLegacy()
  bridge.stop()
  assert.equal(legacyKilled, true)
  if (process.platform === 'win32') {
    const stopCall = spawnCalls.find((call) => call.command === 'wsl.exe' && call.args.includes('stop'))
    assert.ok(stopCall)
    assert.ok(stopCall.args.includes('claude-novnc'))
    assert.ok(stopCall.args.includes('claude-clip-sse'))
    assert.ok(stopCall.args.includes('claude-x99-control'))
    assert.equal(stopCall.args.includes('claude-vnc'), false)
    assert.equal(stopCall.args.includes('mihomo'), false)
    assert.equal(stopCall.args.includes('us-killswitch'), false)
  }
})

test('desktop bridge proxy auto-starts legacy once when unreachable', async () => {
  let ready = false
  let requests = 0
  const fetchImpl = async (url, init) => {
    const target = String(url)
    if (target.endsWith('/api/vnc-ready')) {
      if (!ready) throw new Error('ECONNREFUSED')
      return new Response(JSON.stringify({ vncOk: true, sseOk: true, controlOk: true }), { status: 200 })
    }
    requests += 1
    assert.equal(target, 'http://127.0.0.1:18765/api/send')
    assert.equal(init.method, 'POST')
    assert.deepEqual(JSON.parse(init.body), { text: 'Hello', autoSend: true })
    return new Response(JSON.stringify({ ok: true, enText: 'Hello' }), { status: 200 })
  }
  const spawnImpl = () => {
    ready = true
    return { killed: false, on() {}, unref() {} }
  }
  const bridge = createDesktopBridge({
    repoRoot: FIXTURE_REPO_ROOT,
    fetchImpl,
    spawnImpl,
    pollIntervalMs: 1,
    ensureTimeoutMs: 500,
    log: { warn() {} },
  })
  const result = await bridge.proxy('/api/send', { method: 'POST', body: { text: 'Hello', autoSend: true } })
  assert.equal(result.status, 200)
  assert.equal(result.data.ok, true)
  assert.equal(result.data.enText, 'Hello')
  assert.equal(requests, 1)
})

test('v2 server exposes desktop channel proxy, actions and allowlist', async () => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-desktop-'))
  const calls = []
  const desktopBridge = {
    pingLegacy: async () => ({ ready: true, vncOk: true, sseOk: true, controlOk: true }),
    ensureLegacy: async () => ({ ready: true, vncOk: true, sseOk: true, controlOk: true, attempted: false }),
    proxy: async (legacyPath, options = {}) => {
      calls.push({ legacyPath, ...options })
      if (legacyPath === '/api/sessions' || legacyPath.startsWith('/api/sessions?')) {
        return { status: 200, data: { ok: true, online: true, conversations: [{ uuid: 'u-1', name: 'Demo' }] } }
      }
      if (legacyPath === '/api/sessions/u-1/messages?refresh=1') {
        return { status: 200, data: { ok: true, messages: [{ id: 'm1', role: 'user', zhText: '你好' }] } }
      }
      if (legacyPath === '/api/send') return { status: 200, data: { ok: true, enText: 'Hello' } }
      if (legacyPath === '/api/ocr-read?engine=rapid%2Bllm') return { status: 200, data: { ok: true, chars: 12, engine: 'rapid+llm' } }
      return { status: 200, data: { ok: true, legacyPath } }
    },
    relayEvents(req, res) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.end('event: init\ndata: {"status":{"state":"connected"}}\n\n')
    },
    actionPath(name) {
      if (name === 'ocr-read') return '/api/ocr-read'
      if (name === 'paste-to-x99') return '/api/paste-to-x99'
      if (name === 'x99-meta') return '/api/x99-meta'
      if (name === 'x99-mode') return '/api/x99-mode'
      if (name === 'x99-rename') return '/api/x99-rename'
      if (name === 'x99-delete') return '/api/x99-delete'
      if (name === 'a11y-mode') return '/api/a11y-mode'
      return null
    },
  }
  const app = await createWorkbenchServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    desktopBridge,
    bridge: { channel: 'test', protocol: 'test', updateConfig() {}, probe: async () => ({ available: true }) },
    translator: { describe: async () => ({ available: false, providers: [] }) },
    files: { setDistro() {} },
    claudeSessions: { setDistro() {} },
    terminal: { handleUpgrade() {} },
    log: { log() {}, warn() {}, error() {} },
  })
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
    let res = await request('/api/desktop/status')
    assert.equal(res.status, 200)
    assert.equal(res.data.ready, true)

    res = await request('/api/desktop/ensure', { method: 'POST' })
    assert.equal(res.status, 200)
    assert.equal(res.data.ok, true)

    res = await request('/api/desktop/sessions?local=1')
    assert.equal(res.status, 200)
    assert.equal(res.data.conversations[0].uuid, 'u-1')
    assert.equal(calls.at(-1).legacyPath, '/api/sessions?local=1')

    res = await request('/api/desktop/sessions/u-1/messages?refresh=1')
    assert.equal(res.status, 200)
    assert.equal(res.data.messages[0].zhText, '你好')
    assert.equal(calls.at(-1).legacyPath, '/api/sessions/u-1/messages?refresh=1')

    res = await request('/api/desktop/send', { method: 'POST', body: JSON.stringify({ text: 'Hello' }) })
    assert.equal(res.status, 200)
    assert.equal(res.data.enText, 'Hello')
    assert.deepEqual(calls.at(-1).body, { text: 'Hello' })

    res = await request('/api/desktop/action/ocr-read?engine=rapid%2Bllm', { method: 'POST', body: '{}' })
    assert.equal(res.status, 200)
    assert.equal(res.data.chars, 12)
    assert.equal(calls.at(-1).legacyPath, '/api/ocr-read?engine=rapid%2Bllm')

    res = await request('/api/desktop/action/paste-to-x99', { method: 'POST', body: '{}' })
    assert.equal(res.status, 200)
    assert.equal(calls.at(-1).legacyPath, '/api/paste-to-x99')

    res = await request('/api/desktop/action/x99-meta?refresh=1')
    assert.equal(res.status, 200)
    assert.equal(calls.at(-1).legacyPath, '/api/x99-meta?refresh=1')

    res = await request('/api/desktop/action/x99-mode', { method: 'POST', body: JSON.stringify({ mode: 'code' }) })
    assert.equal(res.status, 200)
    assert.equal(calls.at(-1).legacyPath, '/api/x99-mode')
    assert.deepEqual(calls.at(-1).body, { mode: 'code' })

    const realBridge = createDesktopBridge({ repoRoot: FIXTURE_REPO_ROOT, log: { warn() {} } })
    assert.equal(realBridge.actionPath('x99-meta'), '/api/x99-meta')
    assert.equal(realBridge.actionPath('x99-mode'), '/api/x99-mode')
    assert.equal(realBridge.actionPath('x99-rename'), '/api/x99-rename')
    assert.equal(realBridge.actionPath('x99-delete'), '/api/x99-delete')
    assert.equal(realBridge.actionPath('a11y-mode'), '/api/a11y-mode')

    res = await request('/api/desktop/action/x99-rename', { method: 'POST', body: JSON.stringify({ uuid: 'u-1', title: 'Old', newTitle: 'New' }) })
    assert.equal(res.status, 200)
    assert.equal(calls.at(-1).legacyPath, '/api/x99-rename')
    assert.deepEqual(calls.at(-1).body, { uuid: 'u-1', title: 'Old', newTitle: 'New' })

    res = await request('/api/desktop/action/x99-delete', { method: 'POST', body: JSON.stringify({ uuid: 'u-1', title: 'Old' }) })
    assert.equal(res.status, 200)
    assert.equal(calls.at(-1).legacyPath, '/api/x99-delete')
    assert.deepEqual(calls.at(-1).body, { uuid: 'u-1', title: 'Old' })

    res = await request('/api/desktop/action/a11y-mode', { method: 'POST', body: JSON.stringify({ enabled: false }) })
    assert.equal(res.status, 200)
    assert.equal(calls.at(-1).legacyPath, '/api/a11y-mode')
    assert.deepEqual(calls.at(-1).body, { enabled: false })

    res = await request('/api/desktop/action/not-allowed', { method: 'POST', body: '{}' })
    assert.equal(res.status, 404)
    assert.equal(res.data.ok, false)

    const sse = await fetch(`${base}/api/desktop/events`)
    assert.equal(sse.status, 200)
    assert.match(sse.headers.get('content-type') || '', /text\/event-stream/)
    const text = await sse.text()
    assert.match(text, /event: init/)
  } finally {
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  }
})

test('desktop bridge controlWindow validates actions and isolates claude-vnc restart/stop', async () => {
  const calls = []
  const spawnImpl = (command, args) => {
    calls.push({ command, args })
    const stdoutHandlers = []
    const closeHandlers = []
    queueMicrotask(() => {
      if (args.includes('is-active')) {
        for (const cb of stdoutHandlers) cb('active\ninactive\ninactive\ninactive\n')
      }
      for (const cb of closeHandlers) cb(0)
    })
    return {
      stdout: { on: (ev, cb) => { if (ev === 'data') stdoutHandlers.push(cb) } },
      stderr: { on: () => {} },
      on: (ev, cb) => { if (ev === 'close') closeHandlers.push(cb) },
      kill() {},
    }
  }
  const bridge = createDesktopBridge({ repoRoot: FIXTURE_REPO_ROOT, spawnImpl, log: { warn() {} } })
  const bad = await bridge.controlWindow('nuke')
  assert.equal(bad.ok, false)
  if (process.platform === 'win32') {
    const restarted = await bridge.controlWindow('restart')
    assert.equal(restarted.ok, true)
    assert.equal(restarted.windowActive, true)
    assert.equal(restarted.novncActive, false)
    assert.deepEqual(calls[0].args.slice(-2), ['restart', 'claude-vnc'])

    calls.length = 0
    const stopped = await bridge.controlWindow('stop')
    assert.equal(stopped.ok, true)
    assert.deepEqual(calls[0].args.slice(-5), ['stop', 'claude-clip-sse', 'claude-x99-control', 'claude-novnc', 'claude-vnc'])
  }
})

test('desktop bridge respawns legacy server if previous handle exited with killed=false', async () => {
  let spawns = 0
  let ready = false
  const fetchImpl = async () => {
    if (!ready) throw new Error('ECONNREFUSED')
    return new Response(JSON.stringify({ vncOk: true, sseOk: true, controlOk: true }), { status: 200 })
  }
  const spawnImpl = () => {
    spawns += 1
    ready = true
    return {
      killed: false,
      exitCode: null,
      signalCode: null,
      on() {},
      unref() {},
    }
  }
  const children = []
  const bridge = createDesktopBridge({
    repoRoot: FIXTURE_REPO_ROOT,
    fetchImpl,
    spawnImpl: (...args) => {
      const child = spawnImpl(...args)
      children.push(child)
      return child
    },
    pollIntervalMs: 1,
    ensureTimeoutMs: 500,
    log: { warn() {} },
  })
  const first = await bridge.ensureCore()
  assert.equal(first.ready, true)
  assert.equal(spawns, 1)
  // Simulate external exit where Node keeps child.killed === false
  children[0].exitCode = 0
  ready = false
  const second = await bridge.ensureCore()
  assert.equal(second.ready, true)
  assert.equal(spawns, 2)
})

test('desktop bridge launches WSLg native and shared viewer silently via setsid without extra flags', async () => {
  if (process.platform !== 'win32') return
  const calls = []
  let nativeStarted = false
  let viewerStarted = false
  const spawnImpl = (command, args, options) => {
    const record = { command, args, options, script: '' }
    calls.push(record)
    const stdoutHandlers = []
    const closeHandlers = []
    return {
      killed: false,
      stdin: {
        end(data = '') {
          record.script = String(data)
          if (record.script.includes('setsid -f "$CLAUDE_BIN"')) nativeStarted = true
          if (record.script.includes('kill "$p"')) nativeStarted = false
          if (record.script.includes('setsid -f "$VIEWER_BIN"')) viewerStarted = true
          queueMicrotask(() => {
            if (record.script.includes('echo "$SHARED $NATIVE $X99 $VNC_SVC"')) {
              const x99 = !nativeStarted && viewerStarted ? 'active' : 'inactive'
              const vncSvc = !nativeStarted && viewerStarted ? 'active' : 'inactive'
              const out = `${viewerStarted ? 'active' : 'inactive'} ${nativeStarted ? 'active' : 'inactive'} ${x99} ${vncSvc}\n`
              for (const cb of stdoutHandlers) cb(out)
            }
            for (const cb of closeHandlers) cb(0)
          })
        },
      },
      stdout: { on: (ev, cb) => { if (ev === 'data') stdoutHandlers.push(cb) } },
      stderr: { on() {} },
      on: (ev, cb) => {
        if (ev === 'close') {
          closeHandlers.push(cb)
          if (!args.includes('sh')) queueMicrotask(() => cb(0))
        }
      },
      kill() {},
      unref() {},
    }
  }
  const bridge = createDesktopBridge({ repoRoot: FIXTURE_REPO_ROOT, wslDistro: 'my-distro', spawnImpl, log: { warn() {} } })
  const viewerRes = await bridge.controlWslgViewer('start')
  assert.equal(viewerRes.ok, true)
  assert.equal(viewerRes.active, true)
  assert.equal(viewerRes.desktopActive, true)
  assert.equal(viewerRes.desktopMode, 'x99')
  assert.equal(viewerRes.vncActive, true)
  const viewerLaunch = calls.find((c) => c.script.includes('setsid -f "$VIEWER_BIN"'))
  assert.ok(viewerLaunch)
  assert.ok(viewerLaunch.args.includes('my-distro'))
  assert.equal(viewerLaunch.options.windowsHide, true)
  assert.notEqual(viewerLaunch.options.detached, true)
  assert.match(viewerLaunch.script, /command -v xtigervncviewer/)
  assert.match(viewerLaunch.script, /NO_WSLG_SOCKET/)
  assert.match(viewerLaunch.script, />\/tmp\/wslg-vnc-viewer\.log 2>&1/)

  const nativeRes = await bridge.controlWslgNative('start')
  assert.equal(nativeRes.ok, true)
  assert.equal(nativeRes.nativeActive, true)
  assert.equal(nativeRes.desktopActive, true)
  assert.equal(nativeRes.desktopMode, 'native')
  assert.equal(nativeRes.vncActive, false)
  const nativeLaunch = calls.find((c) => c.script.includes('setsid -f "$CLAUDE_BIN"'))
  assert.ok(nativeLaunch)
  assert.ok(nativeLaunch.args.includes('my-distro'))
  assert.equal(nativeLaunch.options.windowsHide, true)
  assert.notEqual(nativeLaunch.options.detached, true)
  assert.match(nativeLaunch.script, /toolkit-accessibility false/)
  assert.match(nativeLaunch.script, /NO_WSLG_SOCKET/)
  assert.match(nativeLaunch.script, /NO_CLAUDE_DESKTOP/)
  assert.match(nativeLaunch.script, />\/tmp\/claude-desktop-wslg\.log 2>&1/)
  assert.equal(nativeLaunch.script.includes('--disable-gpu'), false)
  assert.equal(nativeLaunch.script.includes('--force-renderer-accessibility'), false)
  assert.equal(nativeLaunch.script.includes('--ozone-platform=x11'), false)

  bridge.setDistro('other-distro')
  const stopRes = await bridge.controlWslgNative('stop')
  assert.equal(stopRes.ok, true)
  assert.equal(bridge.isAutoStartSuppressed(), true)
  assert.ok(calls.some((c) => c.args.includes('other-distro')))
})

test('desktop bridge translates missing WSLg socket, viewer, and claude-desktop into clear errors', async () => {
  if (process.platform !== 'win32') return
  const makeBridge = (stderrMsg) => {
    const spawnImpl = (command, args) => {
      const stdoutHandlers = []
      const stderrHandlers = []
      const closeHandlers = []
      return {
        killed: false,
        stdin: {
          end(data = '') {
            const isLaunch = data.includes('setsid -f')
            queueMicrotask(() => {
              if (data.includes('echo "$SHARED $NATIVE $X99 $VNC_SVC"')) {
                for (const cb of stdoutHandlers) cb('inactive inactive inactive inactive\n')
                for (const cb of closeHandlers) cb(0)
                return
              }
              if (isLaunch) {
                for (const cb of stderrHandlers) cb(stderrMsg)
                for (const cb of closeHandlers) cb(10)
                return
              }
              for (const cb of closeHandlers) cb(0)
            })
          },
        },
        stdout: { on: (ev, cb) => { if (ev === 'data') stdoutHandlers.push(cb) } },
        stderr: { on: (ev, cb) => { if (ev === 'data') stderrHandlers.push(cb) } },
        on: (ev, cb) => {
          if (ev === 'close') {
            closeHandlers.push(cb)
            if (!args.includes('sh')) queueMicrotask(() => cb(0))
          }
        },
        kill() {},
        unref() {},
      }
    }
    return createDesktopBridge({ repoRoot: FIXTURE_REPO_ROOT, spawnImpl, log: { warn() {} } })
  }
  const noWslg = await makeBridge('NO_WSLG_SOCKET\n').controlWslgNative('start')
  assert.equal(noWslg.ok, false)
  assert.match(noWslg.error, /WSLg/)

  const noClaude = await makeBridge('NO_CLAUDE_DESKTOP\n').controlWslgNative('start')
  assert.equal(noClaude.ok, false)
  assert.match(noClaude.error, /claude-desktop/)

  const noViewer = await makeBridge('NO_VNCVIEWER\n').controlWslgViewer('start')
  assert.equal(noViewer.ok, false)
  assert.match(noViewer.error, /xtigervncviewer/)
})