import { spawn } from 'node:child_process'
import path from 'node:path'
import pty from 'node-pty'
import { WebSocketServer } from 'ws'
import { DEFAULT_DISTRO, isSafeCwd, normalizePosix, windowsSystemExe } from './paths.mjs'

const SAFE_DISTRO = /^[A-Za-z0-9._-]+$/
const UNSAFE_TERMINAL_PATH = /["\r\n\0]/
const TERMINAL_WS_PATH = '/api/terminal/ws'

function powerShellExe() {
  const systemRoot = process.env.SystemRoot?.trim() || process.env.WINDIR?.trim() || 'C:\\Windows'
  return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function psSingleQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function assertTerminalCwd(cwd) {
  const normalized = normalizePosix(cwd || '/home/claude')
  if (!normalized || !isSafeCwd(normalized)) {
    throw new Error('只能打开 WSL 内允许的真实目录，不能打开 /proc、/sys、/dev、/run、/mnt、/media 或 Windows 路径')
  }
  if (UNSAFE_TERMINAL_PATH.test(normalized)) {
    throw new Error('目录路径包含不能用于终端启动的字符')
  }
  return normalized
}

function assertTerminalDistro(distro) {
  const effectiveDistro = String(distro || DEFAULT_DISTRO).trim() || DEFAULT_DISTRO
  if (!SAFE_DISTRO.test(effectiveDistro)) throw new Error('WSL 发行版名称不合法')
  return effectiveDistro
}

/**
 * Build the Windows-side launcher plan for a standalone WSL console window.
 * Kept pure so the PowerShell command line can be unit tested.
 */
export function buildWslTerminalPlan({ cwd = '/home/claude', distro = DEFAULT_DISTRO } = {}) {
  const normalized = assertTerminalCwd(cwd)
  const effectiveDistro = assertTerminalDistro(distro)
  const wslExe = windowsSystemExe('wsl')
  const psExe = powerShellExe()
  // Start-Process receives its ArgumentList as one raw string, so quote the POSIX cwd explicitly.
  const wslArgs = `-d "${effectiveDistro}" --cd "${normalized}"`
  const script = [
    `$ErrorActionPreference = 'Stop'`,
    `Start-Process -FilePath ${psSingleQuote(wslExe)} -ArgumentList ${psSingleQuote(wslArgs)}`,
  ].join('; ')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return {
    cwd: normalized,
    distro: effectiveDistro,
    executable: psExe,
    args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    script,
  }
}

export function openWslTerminal({
  cwd = '/home/claude',
  distro = DEFAULT_DISTRO,
  platform = process.platform,
  spawnImpl = spawn,
} = {}) {
  if (platform !== 'win32') throw new Error('打开 WSL 终端仅支持 Windows 桌面壳')
  const plan = buildWslTerminalPlan({ cwd, distro })
  const child = spawnImpl(plan.executable, plan.args, {
    stdio: 'ignore',
    windowsHide: true,
    detached: true,
  })
  child?.on?.('error', () => {})
  child?.unref?.()
  return { cwd: plan.cwd, distro: plan.distro }
}

/**
 * Build the argv used to spawn an interactive WSL shell inside a ConPTY.
 * This runs the distro's own default shell; WSL stays clean and untouched.
 */
export function buildWslPtySpawn({ cwd = '/home/claude', distro = DEFAULT_DISTRO, cols = 100, rows = 28 } = {}) {
  const normalized = assertTerminalCwd(cwd)
  const effectiveDistro = assertTerminalDistro(distro)
  const safeCols = Math.max(20, Math.min(400, Number(cols) || 100))
  const safeRows = Math.max(4, Math.min(200, Number(rows) || 28))
  return {
    file: windowsSystemExe('wsl'),
    args: ['-d', effectiveDistro, '--cd', normalized],
    cwd: normalized,
    distro: effectiveDistro,
    cols: safeCols,
    rows: safeRows,
  }
}

export function isAllowedTerminalOrigin(origin) {
  if (!origin) return true
  if (origin === 'null') return true
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]'
  } catch {
    return false
  }
}

/**
 * Owns PTY-backed terminal sessions exposed over a loopback WebSocket.
 * Protocol: server -> client JSON { type: 'output' | 'ready' | 'exit' | 'error', ... }
 *           client -> server JSON { type: 'input', data } | { type: 'resize', cols, rows }
 */
export function createTerminalManager({
  distro = DEFAULT_DISTRO,
  platform = process.platform,
  spawnPty = pty.spawn,
  log = console,
} = {}) {
  const wss = new WebSocketServer({ noServer: true })
  const sessions = new Set()

  function send(ws, payload) {
    if (ws.readyState !== 1) return
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      // socket already closing
    }
  }

  function handleConnection(ws, reqUrl) {
    if (platform !== 'win32') {
      send(ws, { type: 'error', message: '应用内 WSL 终端仅支持 Windows 桌面壳' })
      ws.close()
      return
    }
    let plan
    try {
      plan = buildWslPtySpawn({
        cwd: reqUrl.searchParams.get('cwd') || '/home/claude',
        distro,
        cols: Number(reqUrl.searchParams.get('cols') || 100),
        rows: Number(reqUrl.searchParams.get('rows') || 28),
      })
    } catch (error) {
      send(ws, { type: 'error', message: error.message })
      ws.close()
      return
    }

    let term = null
    let disposed = false
    let session = null
    const dispose = () => {
      if (disposed) return
      disposed = true
      if (session) sessions.delete(session)
      try {
        term?.kill?.()
      } catch {
        // already exited
      }
    }
    session = { ws, term: null, dispose }

    try {
      const baseOptions = {
        name: 'xterm-256color',
        cols: plan.cols,
        rows: plan.rows,
        cwd: process.env.USERPROFILE || process.cwd(),
        env: { ...process.env, WSL_UTF8: '1', COLORTERM: 'truecolor' },
      }
      try {
        // Prefer Windows ConPTY when it is available.
        term = spawnPty(plan.file, plan.args, { ...baseOptions, useConpty: true })
      } catch (conptyError) {
        // Some GUI/sandbox contexts cannot instantiate ConPTY; node-pty's winpty backend is a solid fallback.
        term = spawnPty(plan.file, plan.args, { ...baseOptions, useConpty: false })
      }
    } catch (error) {
      send(ws, { type: 'error', message: `无法启动 WSL 终端：${error.message}` })
      ws.close()
      return
    }

    session.term = term
    sessions.add(session)
    send(ws, { type: 'ready', cwd: plan.cwd, distro: plan.distro, pid: term.pid })

    term.onData((data) => send(ws, { type: 'output', data }))
    term.onExit(({ exitCode, signal } = {}) => {
      send(ws, { type: 'exit', exitCode, signal })
      sessions.delete(session)
      try {
        ws.close()
      } catch {
        // ignore
      }
    })

    ws.on('message', (raw) => {
      let msg
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'input' && typeof msg.data === 'string') {
        try {
          term.write(msg.data)
        } catch {
          // pty already closed
        }
      } else if (msg.type === 'resize') {
        const cols = Math.max(20, Math.min(400, Number(msg.cols) || plan.cols))
        const rows = Math.max(4, Math.min(200, Number(msg.rows) || plan.rows))
        try {
          term.resize(cols, rows)
        } catch {
          // pty already closed
        }
      }
    })
    ws.on('close', dispose)
    ws.on('error', dispose)
  }

  return {
    handleUpgrade(req, socket, head) {
      let url
      try {
        url = new URL(req.url || '/', 'http://127.0.0.1')
      } catch {
        socket.destroy()
        return
      }
      if (url.pathname !== TERMINAL_WS_PATH) {
        socket.destroy()
        return
      }
      if (!isAllowedTerminalOrigin(req.headers.origin)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => handleConnection(ws, url))
    },
    close() {
      for (const session of sessions) {
        try {
          session.ws.close()
        } catch {
          // ignore
        }
        session.dispose()
      }
      wss.close()
    },
    get activeCount() {
      return sessions.size
    },
    get sessionCountTotal() {
      return sessions.size
    },
  }
}