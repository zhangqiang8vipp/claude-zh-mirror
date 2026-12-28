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
  let currentDistro = wslDistro || 'claude'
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
        ['-d', currentDistro, '-u', 'root', '--', 'systemctl', 'start', 'us-killswitch', 'mihomo', 'claude-vnc', 'claude-novnc', 'claude-clip-sse', 'claude-x99-control'],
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
        ['-d', currentDistro, '-u', 'root', '--', 'systemctl', 'stop', 'claude-clip-sse', 'claude-x99-control', 'claude-novnc'],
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
          ['-d', currentDistro, '-u', 'root', '--', 'systemctl', ...args],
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

  function runWslAsUser(script, timeoutMs = 10_000, user = '') {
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
        const wslArgs = user
          ? ['-d', currentDistro, '-u', user, '--', 'sh', '-s']
          : ['-d', currentDistro, '--', 'sh', '-s']
        child = spawnImpl(
          'wsl.exe',
          wslArgs,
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

  const WSLG_ENV_PREAMBLE = [
    'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$HOME/.local/bin"',
    'MY_UID="$(id -u)"',
    'export DISPLAY="${DISPLAY:-:0}"',
    'export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"',
    'if [ -S "/mnt/wslg/runtime-dir/wayland-0" ] && [ ! -S "/run/user/${MY_UID}/wayland-0" ]; then export XDG_RUNTIME_DIR="/mnt/wslg/runtime-dir"; else export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/${MY_UID}}"; fi',
    'if [ -S "/run/user/${MY_UID}/bus" ]; then export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/${MY_UID}/bus}"; fi',
    'if [ -S "/mnt/wslg/PulseServer" ]; then export PULSE_SERVER="${PULSE_SERVER:-unix:/mnt/wslg/PulseServer}"; fi',
    'if [ ! -S /tmp/.X11-unix/X0 ] && [ ! -S /mnt/wslg/.X11-unix/X0 ] && [ ! -S /mnt/wslg/runtime-dir/wayland-0 ]; then echo "NO_WSLG_SOCKET" >&2; exit 10; fi',
  ]

  const CLAUDE_PID_LOOP = [
    'ME="$(id -un)"',
    'for p in $(pgrep -u "$ME" -f "claude-desktop" 2>/dev/null); do',
    '  [ -r "/proc/$p/cmdline" ] || continue',
    '  cmd=$(tr "\\0" " " < "/proc/$p/cmdline" 2>/dev/null || true)',
    '  case "$cmd" in *"--type="*|*"chrome_crashpad_handler"*|*"pgrep"*|*"sh -s"*) continue ;; esac',
    '  case "$cmd" in *"/claude-desktop"*|"claude-desktop"*) ;; *) continue ;; esac',
  ]

  async function readWslLogTail(logPath) {
    const res = await runWslAsUser(`tail -n 6 "${logPath}" 2>/dev/null || true`, 3000)
    return String(res.stdout || '').trim().replace(/\s+/g, ' ').slice(0, 260)
  }

  async function getWslgViewerStatus() {
    const script = [
      'ME="$(id -un)"',
      'SHARED=inactive',
      'if pgrep -u "$ME" -f "[x]tigervncviewer.*127\\.0\\.0\\.1:5999" >/dev/null 2>&1 || pgrep -u "$ME" -f "[v]ncviewer.*127\\.0\\.0\\.1:5999" >/dev/null 2>&1; then SHARED=active; fi',
      'VNC_SVC=$(systemctl is-active claude-vnc 2>/dev/null | head -n 1 | tr -d "\\r\\n" || true)',
      'if [ -z "$VNC_SVC" ]; then VNC_SVC=inactive; fi',
      'NATIVE=inactive',
      'X99=inactive',
      ...CLAUDE_PID_LOOP,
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
        ...CLAUDE_PID_LOOP,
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
    await runWslAsUser('ME="$(id -un)"; pkill -u "$ME" -f "[x]tigervncviewer.*127\\.0\\.0\\.1:5999" 2>/dev/null || true; pkill -u "$ME" -f "[v]ncviewer.*127\\.0\\.0\\.1:5999" 2>/dev/null || true', 5000)
    await runWslSystemctl(['stop', 'claude-clip-sse', 'claude-x99-control', 'claude-novnc', 'claude-vnc'], 20_000)
    await runWslAsUser(
      'ME="$(id -un)"; for i in $(seq 1 20); do pgrep -u "$ME" -f "^/usr/lib/claude-desktop/claude-desktop" >/dev/null 2>&1 || pgrep -u "$ME" -f "^/usr/bin/claude-desktop" >/dev/null 2>&1 || exit 0; sleep 0.25; done; pkill -9 -u "$ME" -f "^/usr/lib/claude-desktop/claude-desktop" 2>/dev/null || true; pkill -9 -u "$ME" -f "^/usr/bin/claude-desktop" 2>/dev/null || true',
      8000,
    )

    // Launch native WSLg Claude Desktop silently via setsid inside WSL so no Windows console window pops up,
    // resetting the :99-only GNOME accessibility toggle while passing NO extra CLI automation/X11 flags.
    const launchScript = [
      ...WSLG_ENV_PREAMBLE,
      'CLAUDE_BIN=""',
      'for cand in /usr/local/bin/claude-desktop /usr/bin/claude-desktop /usr/lib/claude-desktop/claude-desktop; do',
      '  if [ -x "$cand" ]; then CLAUDE_BIN="$cand"; break; fi',
      'done',
      'if [ -z "$CLAUDE_BIN" ]; then CLAUDE_BIN="$(command -v claude-desktop 2>/dev/null || true)"; fi',
      'if [ -z "$CLAUDE_BIN" ]; then echo "NO_CLAUDE_DESKTOP" >&2; exit 12; fi',
      'gsettings set org.gnome.desktop.interface toolkit-accessibility false 2>/dev/null || true',
      'EXTRA_ARG=""',
      'if [ "$CLAUDE_BIN" = "/usr/lib/claude-desktop/claude-desktop" ] || [ "$CLAUDE_BIN" = "/usr/bin/claude-desktop" ]; then',
      '  if command -v gnome-keyring-daemon >/dev/null 2>&1 && ! pgrep -u "$MY_UID" -x gnome-keyring-daemon >/dev/null 2>&1; then',
      '    eval "$(printf "\\n" | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null)" || true',
      '  fi',
      '  EXTRA_ARG="--password-store=gnome-libsecret"',
      'fi',
      'setsid -f "$CLAUDE_BIN" $EXTRA_ARG </dev/null >/tmp/claude-desktop-wslg.log 2>&1',
    ].join('\n')
    const launchRes = await runWslAsUser(launchScript, 8000)
    if (!launchRes.ok) {
      nativeMode = false
      const rawErr = (launchRes.stderr || launchRes.stdout || '').trim()
      const friendly = rawErr.includes('NO_WSLG_SOCKET')
        ? '未检测到 WSLg 图形接口（请确认 %USERPROFILE%\\.wslconfig 中 guiApplications=true 且 WSL 已升级，修改后重启 WSL）'
        : rawErr.includes('NO_CLAUDE_DESKTOP')
          ? 'WSL 内未安装 claude-desktop，请先安装官方 Linux 版 Claude Desktop（或在「环境」执行一键初始化）'
          : (rawErr || '启动原生 WSLg Claude 失败').slice(0, 240)
      return { ok: false, active: false, nativeActive: false, error: friendly }
    }

    let status = { ok: true, active: false, nativeActive: false }
    for (let i = 0; i < 10; i += 1) {
      await sleep(450)
      status = await getWslgViewerStatus()
      if (status.nativeActive) break
    }
    if (!status.nativeActive) {
      nativeMode = false
      const tail = await readWslLogTail('/tmp/claude-desktop-wslg.log')
      return {
        ...status,
        ok: false,
        error: tail ? `原生 WSLg Claude 启动后退出：${tail}` : '原生 WSLg Claude 启动后未检测到存活进程（查看 WSL /tmp/claude-desktop-wslg.log）',
      }
    }
    nativeMode = true
    return { ...status, ok: true, action }
  }

  async function controlWslgViewer(action) {
    if (!['start', 'stop'].includes(action)) {
      return { ok: false, error: 'action must be start or stop' }
    }
    if (action === 'stop') {
      await runWslAsUser('ME="$(id -un)"; pkill -u "$ME" -f "[x]tigervncviewer.*127\\.0\\.0\\.1:5999" 2>/dev/null || true; pkill -u "$ME" -f "[v]ncviewer.*127\\.0\\.0\\.1:5999" 2>/dev/null || true', 6000)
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
      return { ok: false, active: false, error: 'WSL :99 VNC 端口 (5999) 未就绪，请先在「环境」执行一键初始化' }
    }
    // Launch xtigervncviewer silently via setsid inside WSL so no Windows console window pops up.
    const viewerScript = [
      ...WSLG_ENV_PREAMBLE,
      'VIEWER_BIN="$(command -v xtigervncviewer 2>/dev/null || command -v vncviewer 2>/dev/null || true)"',
      'if [ -z "$VIEWER_BIN" ]; then echo "NO_VNCVIEWER" >&2; exit 13; fi',
      'setsid -f "$VIEWER_BIN" -Shared -SecurityTypes None -RemoteResize=0 -FullColor 127.0.0.1:5999 </dev/null >/tmp/wslg-vnc-viewer.log 2>&1',
    ].join('\n')
    const launchRes = await runWslAsUser(viewerScript, 8000)
    if (!launchRes.ok) {
      const rawErr = (launchRes.stderr || launchRes.stdout || '').trim()
      const friendly = rawErr.includes('NO_WSLG_SOCKET')
        ? '未检测到 WSLg 图形接口（请确认 %USERPROFILE%\\.wslconfig 中 guiApplications=true 且 WSL 已升级，修改后重启 WSL）'
        : rawErr.includes('NO_VNCVIEWER')
          ? 'WSL 内未安装 xtigervncviewer（请在「环境」一键初始化，或在 WSL 执行 sudo apt install -y tigervnc-viewer）'
          : (rawErr || 'WSLg xtigervncviewer 启动失败').slice(0, 240)
      return { ok: false, active: false, error: friendly }
    }
    await sleep(900)
    const status = await getWslgViewerStatus()
    if (!status.active) {
      const tail = await readWslLogTail('/tmp/wslg-vnc-viewer.log')
      return {
        ...status,
        ok: false,
        error: tail ? `WSLg 共享窗口启动后退出：${tail}` : 'WSLg xtigervncviewer 启动后立即退出（查看 WSL /tmp/wslg-vnc-viewer.log）',
      }
    }
    return { ...status, ok: true, action }
  }

  function openWslTerminal() {
    if (process.platform !== 'win32') {
      return { ok: false, error: '仅支持在 Windows 上打开 WSL 终端' }
    }
    const launchFallback = () => {
      try {
        const fb = spawnImpl('cmd.exe', ['/c', 'start', '', 'wsl.exe', '-d', currentDistro, '--cd', '~'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
        fb.on?.('error', () => {})
        fb.unref?.()
      } catch { /* ignore */ }
    }
    try {
      const child = spawnImpl('wt.exe', ['wsl.exe', '-d', currentDistro, '--cd', '~'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
      child.on?.('error', launchFallback)
      child.unref?.()
      return { ok: true, distro: currentDistro, terminal: 'windows-terminal' }
    } catch {
      launchFallback()
      return { ok: true, distro: currentDistro, terminal: 'wsl-console' }
    }
  }

  async function getGpsStatus() {
    const probeScript = [
      'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"',
      'GUARD_PID=""',
      'GUARD_ACTIVE=0',
      'if [ -f /tmp/wsl-gps-guard.pid ]; then',
      '  GUARD_PID=$(head -n 1 /tmp/wsl-gps-guard.pid 2>/dev/null | tr -d "[:space:]")',
      '  if [ -n "$GUARD_PID" ] && kill -0 "$GUARD_PID" 2>/dev/null; then GUARD_ACTIVE=1; fi',
      'fi',
      'GEO_STATE=$(systemctl is-active geoclue.service 2>/dev/null | head -n 1 | tr -d "\\r\\n")',
      '[ -z "$GEO_STATE" ] && GEO_STATE=inactive',
      'SCRIPT_OK=0',
      '[ -x /usr/local/bin/wsl-gps-guard.mjs ] && SCRIPT_OK=1',
      'printf "GUARD=%s\\nPID=%s\\nGEO=%s\\nSCRIPT=%s\\n" "$GUARD_ACTIVE" "$GUARD_PID" "$GEO_STATE" "$SCRIPT_OK"',
      'if [ -f /tmp/wsl-gps-guard.state.json ]; then printf "STATE=%s\\n" "$(cat /tmp/wsl-gps-guard.state.json | tr -d "\\r\\n")"; fi',
      'if [ -f "$HOME/.config/claude-zh-gps.json" ]; then printf "CFG=%s\\n" "$(cat "$HOME/.config/claude-zh-gps.json" | tr -d "\\r\\n")"; fi',
    ].join('\n')
    const res = await runWslAsUser(probeScript, 8000)
    if (!res.ok) {
      return {
        ok: false,
        active: false,
        guardActive: false,
        geoclueActive: false,
        attachedPages: 0,
        error: (res.stderr || res.stdout || '读取 GPS 模拟状态失败').trim().slice(0, 200),
      }
    }
    const kv = {}
    for (const line of String(res.stdout || '').split(/\r?\n/)) {
      const idx = line.indexOf('=')
      if (idx > 0) kv[line.slice(0, idx)] = line.slice(idx + 1)
    }
    let stateObj = null
    let cfgObj = null
    try { if (kv.STATE) stateObj = JSON.parse(kv.STATE) } catch { /* ignore */ }
    try { if (kv.CFG) cfgObj = JSON.parse(kv.CFG) } catch { /* ignore */ }
    const guardActive = kv.GUARD === '1'
    const geoclueActive = kv.GEO === 'active'
    const active = guardActive || geoclueActive
    return {
      ok: true,
      active,
      guardActive,
      geoclueActive,
      scriptInstalled: kv.SCRIPT === '1',
      port: guardActive && stateObj?.port ? Number(stateObj.port) : null,
      attachedPages: guardActive && Number.isFinite(Number(stateObj?.attachedPages)) ? Number(stateObj.attachedPages) : 0,
      name: String((guardActive ? stateObj?.name : cfgObj?.name) || cfgObj?.name || 'Millennium Tower Residences'),
      address: String((guardActive ? stateObj?.address : cfgObj?.address) || cfgObj?.address || '30 West Street, New York, NY 10004'),
      latitude: guardActive && Number.isFinite(Number(stateObj?.latitude))
        ? Number(stateObj.latitude)
        : (Number.isFinite(Number(cfgObj?.latitude)) ? Number(cfgObj.latitude) : 40.70615),
      longitude: guardActive && Number.isFinite(Number(stateObj?.longitude))
        ? Number(stateObj.longitude)
        : (Number.isFinite(Number(cfgObj?.longitude)) ? Number(cfgObj.longitude) : -74.01687),
      altitude: Number.isFinite(Number(cfgObj?.altitude)) ? Number(cfgObj.altitude) : 12,
      jitterMeters: Number.isFinite(Number(cfgObj?.jitterMeters)) ? Number(cfgObj.jitterMeters) : 15,
      accuracyMin: Number.isFinite(Number(cfgObj?.accuracyMin)) ? Number(cfgObj.accuracyMin) : 60,
      accuracyMax: Number.isFinite(Number(cfgObj?.accuracyMax)) ? Number(cfgObj.accuracyMax) : 140,
      accuracy: guardActive && Number.isFinite(Number(stateObj?.accuracy)) ? Number(stateObj.accuracy) : null,
    }
  }

  async function saveGpsConfig(raw = {}) {
    const lat = Number(raw.latitude)
    const lon = Number(raw.longitude)
    const alt = raw.altitude === '' || raw.altitude == null ? 12 : Number(raw.altitude)
    const jitter = raw.jitterMeters === '' || raw.jitterMeters == null ? 15 : Number(raw.jitterMeters)
    const accMin = raw.accuracyMin === '' || raw.accuracyMin == null ? 60 : Number(raw.accuracyMin)
    const accMax = raw.accuracyMax === '' || raw.accuracyMax == null ? 140 : Number(raw.accuracyMax)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      return { ok: false, error: '纬度必须在 -90 到 90 之间' }
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      return { ok: false, error: '经度必须在 -180 到 180 之间' }
    }
    if (!Number.isFinite(alt) || alt < -500 || alt > 9000) {
      return { ok: false, error: '海拔必须在 -500 到 9000 米之间' }
    }
    if (!Number.isFinite(jitter) || jitter < 0 || jitter > 5000) {
      return { ok: false, error: '抖动半径必须在 0 到 5000 米之间' }
    }
    if (!Number.isFinite(accMin) || accMin < 10 || accMin > 5000) {
      return { ok: false, error: '精度下限必须在 10 到 5000 米之间' }
    }
    if (!Number.isFinite(accMax) || accMax < accMin || accMax > 5000) {
      return { ok: false, error: '精度上限必须大于等于下限且不超过 5000 米' }
    }
    const cfg = {
      name: String(raw.name || '').trim().slice(0, 80) || 'Custom Residence',
      address: String(raw.address || '').trim().slice(0, 160),
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      altitude: Math.round(alt),
      jitterMeters: Math.round(jitter),
      accuracyMin: Math.round(accMin),
      accuracyMax: Math.round(accMax),
    }
    const cfgB64 = Buffer.from(JSON.stringify(cfg, null, 2) + '\n', 'utf8').toString('base64')
    const writeScript = [
      'set -e',
      'mkdir -p "$HOME/.config"',
      `printf '%s' '${cfgB64}' | base64 -d > "$HOME/.config/claude-zh-gps.json.tmp"`,
      'mv "$HOME/.config/claude-zh-gps.json.tmp" "$HOME/.config/claude-zh-gps.json"',
    ].join('\n')
    const wr = await runWslAsUser(writeScript, 8000)
    if (!wr.ok) {
      return { ok: false, error: (wr.stderr || wr.stdout || '写入 GPS 配置失败').trim().slice(0, 200) }
    }
    const current = await getGpsStatus()
    if (current.active) {
      const restarted = await controlGps('start')
      return { ...restarted, restarted: true }
    }
    return { ...current, ok: true, restarted: false }
  }

  async function detectGpsFromIp() {
    // Query exit IP location strictly inside WSL so nothing leaks out via Windows; strip raw IP before returning.
    const py = [
      'import json, sys, urllib.request',
      'req = urllib.request.Request("https://ipinfo.io/json", headers={"User-Agent": "curl/8.5"})',
      'with urllib.request.urlopen(req, timeout=8) as r:',
      '    d = json.loads(r.read().decode("utf-8"))',
      'loc = (d.get("loc") or "").split(",")',
      'lat = float(loc[0]) if len(loc) == 2 else None',
      'lon = float(loc[1]) if len(loc) == 2 else None',
      'print(json.dumps({',
      '    "city": d.get("city") or "",',
      '    "region": d.get("region") or "",',
      '    "country": d.get("country") or "",',
      '    "postal": d.get("postal") or "",',
      '    "timezone": d.get("timezone") or "",',
      '    "latitude": lat,',
      '    "longitude": lon,',
      '}))',
    ].join('\n')
    const pyB64 = Buffer.from(py, 'utf8').toString('base64')
    const res = await runWslAsUser(`printf '%s' '${pyB64}' | base64 -d | python3 -`, 12_000)
    if (!res.ok) {
      return { ok: false, error: (res.stderr || res.stdout || '按出口 IP 查询失败').trim().slice(0, 200) }
    }
    let data
    try {
      data = JSON.parse(String(res.stdout || '').trim())
    } catch {
      return { ok: false, error: '解析出口 IP 地理信息失败' }
    }
    if (!Number.isFinite(Number(data?.latitude)) || !Number.isFinite(Number(data?.longitude))) {
      return { ok: false, error: '出口 IP 未返回有效经纬度' }
    }
    const city = String(data.city || '').trim()
    const region = String(data.region || '').trim()
    const postal = String(data.postal || '').trim()
    const country = String(data.country || '').trim()
    const name = city ? `${city}${postal ? ` (${postal})` : ''}` : (country || 'Exit Node')
    const address = [city, [region, postal].filter(Boolean).join(' '), country].filter(Boolean).join(', ')
    return {
      ok: true,
      name,
      address,
      city,
      region,
      country,
      postal,
      timezone: String(data.timezone || ''),
      latitude: Number(Number(data.latitude).toFixed(5)),
      longitude: Number(Number(data.longitude).toFixed(5)),
    }
  }

  async function controlGps(action) {
    if (action !== 'start' && action !== 'stop') {
      return { ok: false, active: false, error: 'action must be start or stop' }
    }
    if (action === 'stop') {
      const stopScript = [
        'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"',
        'if [ -f /tmp/wsl-gps-guard.pid ]; then',
        '  P=$(head -n 1 /tmp/wsl-gps-guard.pid 2>/dev/null | tr -d "[:space:]")',
        '  if [ -n "$P" ] && kill -0 "$P" 2>/dev/null; then',
        '    kill -TERM "$P" 2>/dev/null || true',
        '    for i in $(seq 1 10); do kill -0 "$P" 2>/dev/null || break; sleep 0.2; done',
        '    if kill -0 "$P" 2>/dev/null; then kill -9 "$P" 2>/dev/null || true; fi',
        '  fi',
        '  rm -f /tmp/wsl-gps-guard.pid',
        'fi',
        'rm -f /tmp/wsl-gps-guard.state.json',
        'sudo -n rm -f /etc/geolocation 2>/dev/null || true',
        'sudo -n systemctl stop geoclue.service 2>/dev/null || true',
      ].join('\n')
      await runWslAsUser(stopScript, 12_000)
      const status = await getGpsStatus()
      return { ...status, ok: !status.active, action }
    }

    const startScript = [
      'set -e',
      'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$HOME/.local/bin"',
      'if [ ! -x /usr/local/bin/wsl-gps-guard.mjs ]; then echo "MISSING_SCRIPT" >&2; exit 2; fi',
      'NODE_BIN="$(command -v node 2>/dev/null || echo /usr/bin/node)"',
      'if [ ! -x "$NODE_BIN" ]; then echo "MISSING_NODE" >&2; exit 3; fi',
      'NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split(\'.\')[0]" 2>/dev/null || echo 0)"',
      'if [ "$NODE_MAJOR" -lt 22 ] 2>/dev/null; then echo "NODE_TOO_OLD:$NODE_MAJOR" >&2; exit 4; fi',
      'if [ -f /tmp/wsl-gps-guard.pid ]; then',
      '  OLD=$(head -n 1 /tmp/wsl-gps-guard.pid 2>/dev/null | tr -d "[:space:]")',
      '  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then kill -TERM "$OLD" 2>/dev/null || true; sleep 0.4; fi',
      '  rm -f /tmp/wsl-gps-guard.pid',
      'fi',
      'read -r GPS_LAT GPS_LON GPS_ALT GPS_ACC <<EOF',
      '$("$NODE_BIN" -e \'const fs=require("fs"),p=process.env.HOME+"/.config/claude-zh-gps.json";let c={latitude:40.70615,longitude:-74.01687,altitude:12,jitterMeters:15,accuracyMin:60,accuracyMax:140};try{if(fs.existsSync(p))c={...c,...JSON.parse(fs.readFileSync(p,"utf8").replace(/^\\uFEFF/,""))}}catch{};const g=()=>Math.sqrt(-2*Math.log(Math.max(1e-7,Math.random())))*Math.cos(2*Math.PI*Math.random()),R=Math.max(0,+c.jitterMeters||0),sig=R/2.2;let dx=sig>0?g()*sig:0,dy=sig>0?g()*sig:0,d=Math.hypot(dx,dy);if(R>0&&d>R){dx*=R/d;dy*=R/d;}const lat=+c.latitude+dy/111320,lon=+c.longitude+dx/Math.max(1,111320*Math.cos(+c.latitude*Math.PI/180)),min=Math.max(10,+c.accuracyMin||60),max=Math.max(min,+c.accuracyMax||140),mid=min+(max-min)*0.45,acc=Math.round(Math.min(Math.max(mid+g()*Math.max(4,(max-min)*0.22),min),max));console.log(lat.toFixed(6),lon.toFixed(6),Number(c.altitude??12),acc);\')',
      'EOF',
      'if sudo -n true 2>/dev/null; then',
      '  printf "%s\\n%s\\n%s\\n%s\\n" "$GPS_LAT" "$GPS_LON" "$GPS_ALT" "$GPS_ACC" | sudo -n tee /etc/geolocation >/dev/null || true',
      '  sudo -n chmod 644 /etc/geolocation 2>/dev/null || true',
      '  sudo -n systemctl start geoclue.service 2>/dev/null || true',
      'fi',
      'GPS_LAT="$GPS_LAT" GPS_LON="$GPS_LON" GPS_ACC="$GPS_ACC" setsid -f "$NODE_BIN" /usr/local/bin/wsl-gps-guard.mjs </dev/null >/tmp/wsl-gps-guard.log 2>&1',
      'for i in $(seq 1 15); do',
      '  if [ -f /tmp/wsl-gps-guard.pid ]; then',
      '    NP=$(head -n 1 /tmp/wsl-gps-guard.pid 2>/dev/null | tr -d "[:space:]")',
      '    if [ -n "$NP" ] && kill -0 "$NP" 2>/dev/null; then exit 0; fi',
      '  fi',
      '  sleep 0.2',
      'done',
      'exit 1',
    ].join('\n')
    const startRes = await runWslAsUser(startScript, 15_000)
    if (!startRes.ok) {
      const detail = (startRes.stderr || startRes.stdout || '').trim()
      return {
        ok: false,
        active: false,
        error: detail.includes('MISSING_SCRIPT')
          ? 'WSL 内未找到 /usr/local/bin/wsl-gps-guard.mjs（请在「环境」执行一键初始化）'
          : detail.includes('MISSING_NODE')
            ? 'WSL 内未安装 Node.js 22+（GPS 守卫需要内置 WebSocket）'
            : detail.includes('NODE_TOO_OLD')
              ? `WSL 内 Node.js 版本过低（${detail.match(/NODE_TOO_OLD:(\d+)/)?.[1] || '?'}），GPS 守卫需要 Node.js 22+`
              : (detail || '启动 GPS 模拟失败').slice(0, 220),
      }
    }
    await sleep(450)
    const status = await getGpsStatus()
    return { ...status, ok: status.guardActive, action }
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
    getGpsStatus,
    controlGps,
    saveGpsConfig,
    detectGpsFromIp,
    setDistro(nextDistro) {
      if (typeof nextDistro === 'string' && nextDistro.trim()) currentDistro = nextDistro.trim()
    },
    isAutoStartSuppressed: () => autoStartSuppressed,
    stop,
  }
}