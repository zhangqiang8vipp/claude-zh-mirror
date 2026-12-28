import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'

const LEGACY_ACTIONS = new Map([
  ['paste-to-x99', '/api/paste-to-x99'],
  ['vnc-restart', '/api/vnc-restart'],
  ['translate-clipboard', '/api/translate-clipboard'],
  ['auto-copy-now', '/api/auto-copy-now'],
  ['live-ocr', '/api/live-ocr'],
  ['translate-blocks', '/api/translate-blocks'],
  ['ocr-read', '/api/ocr-read'],
  ['x99-zoom', '/api/x99-zoom'],
  ['reply-mode', '/api/reply-mode'],
  ['a11y-mode', '/api/a11y-mode'],
  ['watch-mode', '/api/watch-mode'],
  ['toggle-watch', '/api/toggle-watch'],
  ['toggle-wsl-only', '/api/toggle-wsl-only'],
  ['x99-new-chat', '/api/x99-new-chat'],
  ['x99-mode', '/api/x99-mode'],
  ['x99-meta', '/api/x99-meta'],
  ['x99-rename', '/api/x99-rename'],
  ['x99-delete', '/api/x99-delete'],
  ['x99-activate', '/api/x99-activate'],
  ['x99-launch', '/api/x99-launch'],
  ['open-native-vnc-viewer', '/api/open-native-vnc-viewer'],
  ['open-wslg-viewer', '/api/open-wslg-viewer'],
  ['clear-history', '/api/clear-history'],
  ['ai-topic', '/api/ai-topic'],
  ['open-wsl-chrome', '/api/open-wsl-chrome'],
  ['env-check', '/api/env-check'],
  ['close-wsl-chrome', '/api/close-wsl-chrome'],
  ['env-init', '/api/env-init'],
  ['device-reset', '/api/device-reset'],
])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function joinUrl(base, pathname) {
  return `${base.replace(/\/+$/, '')}${pathname.startsWith('/') ? pathname : `/${pathname}`}`
}

/**
 * Adapter around the legacy v1 Claude Desktop bridge (server.js on 18765).
 * The legacy service keeps owning :99 automation, VNC, AT-SPI, clipboard and OCR.
 * This module only starts it on demand and relays HTTP/SSE for the v2 desktop channel.
 */
export function createDesktopBridge({
  repoRoot,
  legacyPort = Number(process.env.CLAUDE_ZH_LEGACY_PORT || 18765),
  legacyHost = '127.0.0.1',
  fetchImpl = fetch,
  spawnImpl = spawn,
  log = console,
  pollIntervalMs = 200,
  ensureTimeoutMs = 30_000,
  wslDistro = 'claude',
} = {}) {
  const legacyBase = `http://${legacyHost}:${legacyPort}`
  let ensurePromise = null
  let legacyChild = null
  let orphanShutdownPromise = null
  let nativeMode = false
  let autoStartSuppressed = false

  async function pingLegacy(timeoutMs = 1800) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(joinUrl(legacyBase, '/api/vnc-ready'), {
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!response.ok) return { ready: false, vncOk: false, sseOk: false, controlOk: false }
      const data = await response.json().catch(() => ({}))
      return {
        ready: true,
        vncOk: Boolean(data.vncOk),
        sseOk: Boolean(data.sseOk),
        controlOk: Boolean(data.controlOk),
      }
    } catch {
      return { ready: false, vncOk: false, sseOk: false, controlOk: false }
    } finally {
      clearTimeout(timer)
    }
  }

  function isLegacyChildAlive(child) {
    return Boolean(child && !child.killed && child.exitCode == null && child.signalCode == null)
  }

  function startLegacyProcess() {
    if (!repoRoot) return false
    if (isLegacyChildAlive(legacyChild)) return true
    legacyChild = null
    try {
      const entry = path.join(repoRoot, 'server.js')
      const child = spawnImpl(process.execPath, [entry], {
        cwd: repoRoot,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        // v2 owns the on-demand lifecycle of VNC / clipboard / control and the CDP bridge.
        // A legacy process spawned only for core checks must not wake the desktop stack by itself.
        env: { ...process.env, CLAUDE_ZH_NO_DESKTOP_AUTOSTART: '1' },
      })
      child.on?.('error', (error) => {
        if (legacyChild === child) legacyChild = null
        log.warn?.(`[desktop-bridge] legacy server spawn failed: ${error.message}`)
      })
      child.on?.('exit', (code, signal) => {
        if (legacyChild === child) legacyChild = null
        if (code && code !== 0) {
          log.warn?.(`[desktop-bridge] legacy server exited (code=${code}, signal=${signal || 'none'})`)
        }
      })
      child.unref?.()
      legacyChild = child
      return true
    } catch (error) {
      log.warn?.(`[desktop-bridge] legacy server spawn failed: ${error.message}`)
      return false
    }
  }

  function startWslServices() {
    nativeMode = false
    autoStartSuppressed = false
    if (process.platform !== 'win32') return
    try {
      // Starting claude-vnc is a no-op when already active, so an open Claude Desktop window stays intact.
      const child = spawnImpl(
        'wsl.exe',
        ['-d', wslDistro, '-u', 'root', '--', 'systemctl', 'start', 'us-killswitch', 'mihomo', 'claude-vnc', 'claude-novnc', 'claude-clip-sse', 'claude-x99-control'],
        { stdio: 'ignore', windowsHide: true, env: { ...process.env } },
      )
      child.on?.('error', () => {})
      child.unref?.()
    } catch {
      // Best effort: the legacy server can still start and report what is missing.
    }
  }

  function stopWslServices() {
    if (process.platform !== 'win32') return
    try {
      // Stop only our noVNC proxy and bridge daemons. Keep claude-vnc (Xvnc :99 + Claude Desktop) and CLI networking alive.
      const child = spawnImpl(
        'wsl.exe',
        ['-d', wslDistro, '-u', 'root', '--', 'systemctl', 'stop', 'claude-clip-sse', 'claude-x99-control', 'claude-novnc'],
        { stdio: 'ignore', windowsHide: true, env: { ...process.env } },
      )
      child.on?.('error', () => {})
      child.unref?.()
    } catch {
      // Best effort cleanup on shutdown.
    }
  }

  function runWslSystemctl(args, timeoutMs = 20_000) {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') {
        resolve({ ok: false, stdout: '', stderr: 'unsupported platform' })
        return
      }
      let settled = false
      let stdout = ''
      let stderr = ''
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      let child
      try {
        child = spawnImpl(
          'wsl.exe',
          ['-d', wslDistro, '-u', 'root', '--', 'systemctl', ...args],
          { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env } },
        )
      } catch (error) {
        finish({ ok: false, stdout: '', stderr: error?.message || 'spawn failed' })
        return
      }
      const timer = setTimeout(() => {
        try { child?.kill?.() } catch { /* ignore */ }
        finish({ ok: false, stdout, stderr: stderr || 'systemctl timeout' })
      }, timeoutMs)
      child?.stdout?.on?.('data', (chunk) => { stdout += String(chunk) })
      child?.stderr?.on?.('data', (chunk) => { stderr += String(chunk) })
      child?.on?.('error', (error) => finish({ ok: false, stdout, stderr: error?.message || 'spawn error' }))
      child?.on?.('close', (code) => finish({ ok: code === 0, stdout, stderr }))
    })
  }

  async function getWindowStatus() {
    const res = await runWslSystemctl(['is-active', 'claude-vnc', 'claude-novnc', 'claude-clip-sse', 'claude-x99-control'], 8000)
    const lines = res.stdout.trim().split(/\r?\n/).map((line) => line.trim())
    const [vnc = 'unknown', novnc = 'unknown', sse = 'unknown', control = 'unknown'] = lines
    return {
      ok: true,
      windowActive: vnc === 'active',
      vncState: vnc,
      novncActive: novnc === 'active',
      sseActive: sse === 'active',
      controlActive: control === 'active',
    }
  }

  async function controlWindow(action) {
    if (!['start', 'stop', 'restart'].includes(action)) {
      return { ok: false, error: 'action must be start, stop, or restart' }
    }
    const args = action === 'stop'
      ? ['stop', 'claude-clip-sse', 'claude-x99-control', 'claude-novnc', 'claude-vnc']
      : [action, 'claude-vnc']
    const res = await runWslSystemctl(args, 25_000)
    if (!res.ok) {
      return { ok: false, error: (res.stderr || res.stdout || `systemctl ${action} failed`).trim().slice(0, 240) }
    }
    autoStartSuppressed = action === 'stop'
    const status = await getWindowStatus()
    return { ...status, ok: true, action }
  }

  function runWslAsUser(script, timeoutMs = 10_000, user = 'claude') {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') {
        resolve({ ok: false, stdout: '', stderr: 'unsupported platform' })
        return
      }
      let settled = false
      let stdout = ''
      let stderr = ''
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      let child
      try {
        child = spawnImpl(
          'wsl.exe',
          ['-d', wslDistro, '-u', user, '--', 'sh', '-s'],
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env } },
        )
        // Pipe the script over stdin so wsl.exe never mangles quotes or $(...) substitutions.
        child?.stdin?.end?.(`${script}\n`)
      } catch (error) {
        finish({ ok: false, stdout: '', stderr: error?.message || 'spawn failed' })
        return
      }
      const timer = setTimeout(() => {
        try { child?.kill?.() } catch { /* ignore */ }
        finish({ ok: false, stdout, stderr: stderr || 'wsl command timeout' })
      }, timeoutMs)
      child?.stdout?.on?.('data', (chunk) => { stdout += String(chunk) })
      child?.stderr?.on?.('data', (chunk) => { stderr += String(chunk) })
      child?.on?.('error', (error) => finish({ ok: false, stdout, stderr: error?.message || 'spawn error' }))
      child?.on?.('close', (code) => finish({ ok: code === 0, stdout, stderr }))
    })
  }

  async function getWslgViewerStatus() {
    const script = [
      'SHARED=inactive',
      'if pgrep -u claude -f "[x]tigervncviewer.*127\\.0\\.0\\.1:5999" >/dev/null 2>&1; then SHARED=active; fi',
      'VNC_SVC=$(systemctl is-active claude-vnc 2>/dev/null | head -n 1 | tr -d "\\r\\n" || true)',
      'if [ -z "$VNC_SVC" ]; then VNC_SVC=inactive; fi',
      'NATIVE=inactive',
      'X99=inactive',
      'for p in $(pgrep -u claude -f "^/usr/lib/claude-desktop/claude-desktop" 2>/dev/null); do',
      '  cmd=$(tr "\\0" " " < "/proc/$p/cmdline" 2>/dev/null || true)',
      '  case "$cmd" in *"--type="*) continue ;; esac',
      '  disp=$(tr "\\0" "\\n" < "/proc/$p/environ" 2>/dev/null | grep "^DISPLAY=" | head -n 1 || true)',
      '  if [ "$disp" = "DISPLAY=:0" ]; then NATIVE=active; continue; fi',
      '  if [ -z "$disp" ] && [ "$VNC_SVC" != "active" ]; then',
      '    case "$cmd" in *"--disable-gpu"*) X99=active ;; *) NATIVE=active ;; esac',
      '    continue',
      '  fi',
      '  X99=active',
      'done',
      'echo "$SHARED $NATIVE $X99 $VNC_SVC"',
    ].join('\n')
    const res = await runWslAsUser(script, 6000)
    if (!res.ok) {
      return {
        ok: false,
        active: false,
        nativeActive: nativeMode,
        x99Active: false,
        vncActive: false,
        desktopActive: nativeMode,
        desktopMode: nativeMode ? 'native' : 'none',
      }
    }
    const last = res.stdout.trim().split(/\r?\n/).pop() || ''
    const [shared = 'inactive', native = 'inactive', x99 = 'inactive', vncSvc = 'inactive'] = last.split(/\s+/)
    const isNative = native === 'active'
    const isX99 = x99 === 'active'
    nativeMode = isNative
    return {
      ok: true,
      active: shared === 'active',
      nativeActive: isNative,
      x99Active: isX99,
      vncActive: vncSvc === 'active',
      desktopActive: isNative || isX99,
      desktopMode: isNative ? 'native' : isX99 ? 'x99' : 'none',
    }
  }

  async function controlWslgNative(action) {
    if (!['start', 'stop'].includes(action)) {
      return { ok: false, error: 'action must be start or stop' }
    }
    if (action === 'stop') {
      const stopScript = [
        'VNC_SVC=$(systemctl is-active claude-vnc 2>/dev/null | head -n 1 | tr -d "\\r\\n" || true)',
      'if [ -z "$VNC_SVC" ]; then VNC_SVC=inactive; fi',
        'for p in $(pgrep -u claude -f "^/usr/lib/claude-desktop/claude-desktop" 2>/dev/null); do',
        '  cmd=$(tr "\\0" " " < "/proc/$p/cmdline" 2>/dev/null || true)',
        '  case "$cmd" in *"--type="*) continue ;; esac',
        '  disp=$(tr "\\0" "\\n" < "/proc/$p/environ" 2>/dev/null | grep "^DISPLAY=" | head -n 1 || true)',
        '  if [ "$disp" = "DISPLAY=:0" ]; then kill "$p" 2>/dev/null || true; continue; fi',
        '  if [ -z "$disp" ] && [ "$VNC_SVC" != "active" ]; then',
        '    case "$cmd" in *"--disable-gpu"*) ;; *) kill "$p" 2>/dev/null || true ;; esac',
        '  fi',
        'done',
      ].join('\n')
      await runWslAsUser(stopScript, 6000)
      nativeMode = false
      autoStartSuppressed = true
      let status = { ok: true, active: false, nativeActive: false, x99Active: false, vncActive: false, desktopActive: false, desktopMode: 'none' }
      for (let i = 0; i < 8; i += 1) {
        await sleep(350)
        status = await getWslgViewerStatus()
        if (!status.nativeActive) break
      }
      return { ...status, ok: !status.nativeActive, action }
    }

    const existing = await getWslgViewerStatus()
    if (existing.nativeActive) return { ok: true, ...existing, alreadyRunning: true, action }

    // Release :99 Xvnc, noVNC, bridges, and SingletonLock before launching the pure native WSLg :0 instance.
    nativeMode = true
    await runWslAsUser('pkill -u claude -f "[x]tigervncviewer.*127\\.0\\.0\\.1:5999" 2>/dev/null || true', 5000)
    await runWslSystemctl(['stop', 'claude-clip-sse', 'claude-x99-control', 'claude-novnc', 'claude-vnc'], 20_000)
    await runWslAsUser(
      'for i in $(seq 1 20); do pgrep -u claude -f "^/usr/lib/claude-desktop/claude-desktop" >/dev/null 2>&1 || exit 0; sleep 0.25; done; pkill -9 -u claude -f "^/usr/lib/claude-desktop/claude-desktop" 2>/dev/null || true',
      8000,
    )

    // Launch native WSLg Claude Desktop silently via setsid inside WSL so no Windows console window pops up,
    // resetting the :99-only GNOME accessibility toggle while passing NO extra CLI automation/X11 flags.
    const launchScript = [
      'export DISPLAY=:0',
      'export WAYLAND_DISPLAY=wayland-0',
      'export XDG_RUNTIME_DIR=/run/user/1000',
      'export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/1000/bus"',
      'gsettings set org.gnome.desktop.interface toolkit-accessibility false 2>/dev/null || true',
      'setsid -f /usr/local/bin/claude-desktop </dev/null >/tmp/claude-desktop-wslg.log 2>&1',
    ].join('\n')
    const launchRes = await runWslAsUser(launchScript, 8000)
    if (!launchRes.ok) {
      nativeMode = false
      return {
        ok: false,
        active: false,
        nativeActive: false,
        error: (launchRes.stderr || launchRes.stdout || '启动原生 WSLg Claude 失败').trim().slice(0, 240),
      }
    }

    let status = { ok: true, active: false, nativeActive: false }
    for (let i = 0; i < 10; i += 1) {
      await sleep(450)
      status = await getWslgViewerStatus()
      if (status.nativeActive) break
    }
    if (!status.nativeActive) {
      nativeMode = false
      return { ...status, ok: false, error: '原生 WSLg Claude 启动后未检测到存活进程' }
    }
    nativeMode = true
    return { ...status, ok: true, action }
  }

  async function controlWslgViewer(action) {
    if (!['start', 'stop'].includes(action)) {
      return { ok: false, error: 'action must be start or stop' }
    }
    if (action === 'stop') {
      await runWslAsUser('pkill -u claude -f "[x]tigervncviewer.*127\\.0\\.0\\.1:5999" 2>/dev/null || true', 6000)
      await sleep(250)
      const status = await getWslgViewerStatus()
      return { ...status, ok: !status.active, action }
    }
    const existing = await getWslgViewerStatus()
    if (existing.nativeActive) {
      return { ...existing, ok: false, error: '当前正在运行原生 WSLg :0，请先切换回 :99 / noVNC 再开启共享窗口' }
    }
    if (existing.active) return { ok: true, ...existing, alreadyRunning: true, action }

    // Ensure :99 Xvnc is running without touching claude-novnc or interrupting an already-open Claude Desktop window.
    await runWslSystemctl(['start', 'claude-vnc'], 20_000)
    const readyWait = await runWslAsUser(
      'for i in $(seq 1 20); do ss -tln 2>/dev/null | grep -q ":5999[[:space:]]" && exit 0; sleep 0.3; done; exit 1',
      10_000,
    )
    if (!readyWait.ok) {
      return { ok: false, active: false, error: 'WSL :99 VNC 端口 (5999) 未就绪' }
    }
    // Launch xtigervncviewer silently via setsid inside WSL so no Windows console window pops up.
    const viewerScript = [
      'export DISPLAY=:0',
      'export WAYLAND_DISPLAY=wayland-0',
      'export XDG_RUNTIME_DIR=/run/user/1000',
      'setsid -f /usr/bin/xtigervncviewer -Shared -SecurityTypes None -RemoteResize=0 -FullColor 127.0.0.1:5999 </dev/null >/tmp/wslg-vnc-viewer.log 2>&1',
    ].join('\n')
    const launchRes = await runWslAsUser(viewerScript, 8000)
    if (!launchRes.ok) {
      return {
        ok: false,
        active: false,
        error: (launchRes.stderr || launchRes.stdout || 'WSLg xtigervncviewer 启动失败').trim().slice(0, 240),
      }
    }
    await sleep(900)
    const status = await getWslgViewerStatus()
    if (!status.active) {
      return { ok: false, active: false, error: 'WSLg xtigervncviewer 启动后立即退出' }
    }
    return { ...status, ok: true, action }
  }

  function openWslTerminal() {
    if (process.platform !== 'win32') {
      return { ok: false, error: '仅支持在 Windows 上打开 WSL 终端' }
    }
    const launchFallback = () => {
      try {
        const fb = spawnImpl('cmd.exe', ['/c', 'start', '', 'wsl.exe', '-d', wslDistro, '-u', 'claude', '--cd', '/home/claude'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
        fb.on?.('error', () => {})
        fb.unref?.()
      } catch { /* ignore */ }
    }
    try {
      const child = spawnImpl('wt.exe', ['wsl.exe', '-d', wslDistro, '-u', 'claude', '--cd', '/home/claude'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
      child.on?.('error', launchFallback)
      child.unref?.()
      return { ok: true, distro: wslDistro, terminal: 'windows-terminal' }
    } catch {
      launchFallback()
      return { ok: true, distro: wslDistro, terminal: 'wsl-console' }
    }
  }

  function shutdownOrphanLegacy() {
    if (orphanShutdownPromise) return orphanShutdownPromise
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1800)
    orphanShutdownPromise = (async () => {
      try {
        await fetchImpl(joinUrl(legacyBase, '/api/shutdown'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ stopWsl: false }),
          signal: controller.signal,
        })
      } catch {
        // Ignore if legacy server is already stopped.
      } finally {
        clearTimeout(timer)
        orphanShutdownPromise = null
      }
    })()
    return orphanShutdownPromise
  }

  function stopLegacyProcess() {
    const child = legacyChild
    legacyChild = null
    if (!isLegacyChildAlive(child)) {
      void shutdownOrphanLegacy()
      return
    }
    if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
      // Kill the full process tree on Windows so clip-watch.exe and the WSL keepalive do not stay orphaned.
      try {
        const killer = spawnImpl('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
        killer.on?.('error', () => {
          try { child.kill() } catch { /* ignore */ }
        })
        killer.unref?.()
        return
      } catch {
        // Fallback below if taskkill fails.
      }
    }
    try {
      child.kill()
    } catch {
      // ignore
    }
  }

  /** Stop the desktop channel started on demand: legacy Node bridge + WSL VNC/clipboard/control units. */
  function stop({ stopDesktop = true } = {}) {
    stopLegacyProcess()
    if (stopDesktop) stopWslServices()
  }

  async function doEnsureCore() {
    if (orphanShutdownPromise) await orphanShutdownPromise
    const current = await pingLegacy()
    if (current.ready) return { ...current, attempted: false }
    startLegacyProcess()
    const deadline = Date.now() + ensureTimeoutMs
    let last = current
    while (Date.now() < deadline) {
      await sleep(pollIntervalMs)
      last = await pingLegacy(1200)
      if (last.ready) break
    }
    return { ...last, attempted: true }
  }

  /** Start only the lightweight legacy Node process for core checks; do not wake VNC / clipboard / control. */
  function ensureCore() {
    return doEnsureCore()
  }

  async function doEnsure() {
    const current = await pingLegacy()
    if (current.ready && current.vncOk && current.sseOk && current.controlOk) {
      return { ...current, attempted: false }
    }
    // Never auto-start :99 claude-vnc while running native WSLg :0 or right after the user explicitly closed :0.
    if (nativeMode) {
      return { ...current, attempted: false, skipped: 'native-active' }
    }
    if (autoStartSuppressed) {
      return { ...current, attempted: false, skipped: 'native-stopped' }
    }
    const wslg = await getWslgViewerStatus()
    if (!wslg.ok || wslg.nativeActive) {
      return { ...current, attempted: false, skipped: wslg.nativeActive ? 'native-active' : 'wslg-unknown' }
    }
    startWslServices()
    if (!current.ready) startLegacyProcess()
    const deadline = Date.now() + ensureTimeoutMs
    let last = current
    while (Date.now() < deadline) {
      await sleep(pollIntervalMs)
      last = await pingLegacy(1200)
      if (last.ready) {
        // Give the freshly started WSL units a short window to become reachable too.
        if (last.vncOk && last.sseOk && last.controlOk) break
      }
    }
    return { ...last, attempted: true }
  }

  function ensureLegacy() {
    if (!ensurePromise) {
      ensurePromise = doEnsure().finally(() => {
        ensurePromise = null
      })
    }
    return ensurePromise
  }

  async function legacyFetch(legacyPath, { method = 'GET', body, timeoutMs = 60_000 } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const init = {
        method,
        cache: 'no-store',
        signal: controller.signal,
        headers: {},
      }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = typeof body === 'string' ? body : JSON.stringify(body)
      }
      const response = await fetchImpl(joinUrl(legacyBase, legacyPath), init)
      const text = await response.text()
      let data
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = { ok: response.ok, raw: text.slice(0, 500) }
      }
      return { status: response.status, data }
    } catch (error) {
      if (error?.name === 'AbortError') {
        return { status: 504, data: { ok: false, error: '桌面桥应答超时，请稍后重试' } }
      }
      return {
        status: 502,
        data: {
          ok: false,
          error: '旧版桌面桥未运行，请先点击“启动桌面桥”',
          code: 'LEGACY_UNREACHABLE',
        },
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /** Proxy a legacy path, auto-starting the legacy service once when unreachable. */
  async function proxy(legacyPath, options = {}) {
    let result = await legacyFetch(legacyPath, options)
    if (result.data?.code === 'LEGACY_UNREACHABLE') {
      const status = await ensureLegacy()
      if (status.ready) result = await legacyFetch(legacyPath, options)
    }
    return result
  }

  /** Proxy without waking WSL desktop units (env-check, browser open/close, core checks). */
  async function coreProxy(legacyPath, options = {}) {
    let result = await legacyFetch(legacyPath, options)
    if (result.data?.code === 'LEGACY_UNREACHABLE') {
      const status = await ensureCore()
      if (status.ready) result = await legacyFetch(legacyPath, options)
    }
    return result
  }

  /** Relay the legacy /api/events SSE stream verbatim to a v2 HTTP response. */
  function relayEvents(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write(': desktop-bridge connected\n\n')

    let upstream = null
    let closed = false

    const cleanup = () => {
      closed = true
      try {
        upstream?.destroy()
      } catch {
        // ignore
      }
    }
    req.on('close', cleanup)
    res.on('error', cleanup)

    const connect = () => {
      if (closed) return
      upstream = http.get(
        {
          host: legacyHost,
          port: legacyPort,
          path: '/api/events',
          headers: { accept: 'text/event-stream', ...(req.headers['last-event-id'] ? { 'last-event-id': String(req.headers['last-event-id']) } : {}) },
          timeout: 0,
        },
        (upstreamRes) => {
          if (upstreamRes.statusCode !== 200) {
            upstreamRes.resume()
            res.write('event: bridge_error\ndata: {"ok":false,"error":"legacy events unavailable"}\n\n')
            return
          }
          upstreamRes.on('data', (chunk) => {
            if (!closed) res.write(chunk)
          })
          upstreamRes.on('end', () => {
            if (!closed) {
              res.write('event: bridge_end\ndata: {}\n\n')
            }
          })
          upstreamRes.on('error', () => {})
        },
      )
      upstream.on('error', () => {
        if (closed) return
        res.write('event: bridge_error\ndata: {"ok":false,"error":"legacy events unreachable"}\n\n')
      })
    }

    connect()
  }

  function actionPath(name) {
    return LEGACY_ACTIONS.get(name) || null
  }

  return {
    legacyBase,
    pingLegacy,
    ensureLegacy,
    ensureCore,
    proxy,
    coreProxy,
    relayEvents,
    actionPath,
    startWslServices,
    stopWslServices,
    getWindowStatus,
    controlWindow,
    getWslgViewerStatus,
    controlWslgViewer,
    controlWslgNative,
    openWslTerminal,
    isAutoStartSuppressed: () => autoStartSuppressed,
    stop,
  }
}