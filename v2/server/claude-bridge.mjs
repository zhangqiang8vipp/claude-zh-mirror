import { spawn } from 'node:child_process'
import { ClaudeTurnParser, parseJsonLine, stderrTail, splitJsonLines } from './claude-parser.mjs'
import { DEFAULT_CLAUDE_BIN, DEFAULT_DISTRO, windowsSystemExe } from './paths.mjs'

export const CLAUDE_BRIDGE_CHANNEL = 'wsl-claude-cli'
export const NONESSENTIAL_CLAUDE_ENV = Object.freeze({
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
})

const VALID_PERMISSION_MODES = ['manual', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions']
const VALID_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

export function buildWslArgs({ distro = DEFAULT_DISTRO, cwd = '/home/claude', claudeBin = DEFAULT_CLAUDE_BIN, args = [], env = null } = {}) {
  const envArgs = []
  if (env && typeof env === 'object') {
    for (const [key, value] of Object.entries(env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
      if (typeof value !== 'string' || value.includes('\0')) continue
      envArgs.push(`${key}=${value}`)
    }
  }
  if (envArgs.length) {
    return ['-d', distro, '--cd', cwd, '--exec', '/usr/bin/env', ...envArgs, claudeBin, ...args]
  }
  return ['-d', distro, '--cd', cwd, '--exec', claudeBin, ...args]
}

/**
 * Build args for one print-mode turn. Prompt is sent through stdin as plain text, so it is never
 * passed through a Windows shell or argv quoting. Each turn is a separate official CLI process.
 */
export function buildTurnArgs({
  distro = DEFAULT_DISTRO,
  cwd = '/home/claude',
  claudeBin = DEFAULT_CLAUDE_BIN,
  model = '',
  effort = 'high',
  permissionMode = 'manual',
  resumeSessionId = '',
  sessionId = '',
} = {}) {
  const effectivePermission = permissionMode === 'default'
    ? 'manual'
    : VALID_PERMISSION_MODES.includes(permissionMode) ? permissionMode : 'manual'
  const effectiveEffort = VALID_EFFORT_LEVELS.includes(effort) ? effort : 'high'
  const cliArgs = [
    '--print',
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--permission-mode',
    effectivePermission,
    '--effort',
    effectiveEffort,
  ]
  if (model) cliArgs.push('--model', model)
  if (resumeSessionId) cliArgs.push('--resume', resumeSessionId)
  else if (sessionId) cliArgs.push('--session-id', sessionId)
  return buildWslArgs({ distro, cwd, claudeBin, args: cliArgs })
}

export function decodeWslText(buffer) {
  if (!buffer || buffer.length === 0) return ''
  // wsl.exe may emit UTF-16LE on some Windows builds; Linux process output is normally UTF-8.
  const sample = buffer.subarray(0, Math.min(buffer.length, 256))
  let nulls = 0
  for (const byte of sample) if (byte === 0) nulls++
  let text = nulls > sample.length / 6 ? buffer.toString('utf16le') : buffer.toString('utf8')
  text = text.replace(/^\uFEFF/, '').replaceAll('\0', '')
  return text
}

export class ClaudeBridge {
  constructor({
    distro = DEFAULT_DISTRO,
    claudeBin = DEFAULT_CLAUDE_BIN,
    wslExe = windowsSystemExe('wsl'),
    spawnImpl = spawn,
    platform = process.platform,
    probeTtlMs = 30_000,
    now = () => Date.now(),
  } = {}) {
    this.distro = distro
    this.claudeBin = claudeBin
    this.wslExe = wslExe
    this.spawnImpl = spawnImpl
    this.platform = platform
    this.probeTtlMs = probeTtlMs
    this.now = now
    this.probeCache = null
    this.channel = CLAUDE_BRIDGE_CHANNEL
    this.protocol = 'claude-code-stream-json'
  }

  updateConfig({ distro, claudeBin } = {}) {
    if (distro && distro !== this.distro) {
      this.distro = distro
      this.probeCache = null
    }
    if (claudeBin && claudeBin !== this.claudeBin) {
      this.claudeBin = claudeBin
      this.probeCache = null
    }
  }

  async probe({ force = false } = {}) {
    if (!force && this.probeCache && this.now() - this.probeCache.at < this.probeTtlMs) {
      return this.probeCache.value
    }
    const value = await this.probeUncached()
    this.probeCache = { at: this.now(), value }
    return value
  }

  probeUncached() {
    return new Promise((resolve) => {
      let settled = false
      const done = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      let child
      try {
        child = this.spawnImpl(
          this.wslExe,
          buildWslArgs({
            distro: this.distro,
            cwd: '/home/claude',
            claudeBin: this.claudeBin,
            args: ['--version'],
            env: NONESSENTIAL_CLAUDE_ENV,
          }),
          {
            env: { ...process.env, WSL_UTF8: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          },
        )
      } catch (error) {
        return done({ available: false, version: null, error: error.message, distro: this.distro, claudeBin: this.claudeBin })
      }
      const out = []
      const err = []
      const timer = setTimeout(() => {
        this.killTree(child)
        done({ available: false, version: null, error: 'WSL Claude probe timed out', distro: this.distro, claudeBin: this.claudeBin })
      }, 12_000)
      child.stdout?.on('data', (chunk) => out.push(Buffer.from(chunk)))
      child.stderr?.on('data', (chunk) => err.push(Buffer.from(chunk)))
      child.once('error', (error) => {
        done({ available: false, version: null, error: error.message, distro: this.distro, claudeBin: this.claudeBin })
      })
      child.once('close', (code) => {
        const stdout = decodeWslText(Buffer.concat(out)).trim()
        const stderr = decodeWslText(Buffer.concat(err)).trim()
        if (code === 0 && stdout) {
          const version = stdout.split(/\r?\n/)[0].trim()
          return done({
            available: true,
            version,
            error: null,
            distro: this.distro,
            claudeBin: this.claudeBin,
            channel: this.channel,
          })
        }
        done({
          available: false,
          version: null,
          error: stderrTail(stderr || stdout || `wsl.exe exited with code ${code}`),
          distro: this.distro,
          claudeBin: this.claudeBin,
        })
      })
    })
  }

  /**
   * Read local Claude Code login status via `claude auth status --json` (no network request,
   * exit code 1 is valid JSON when signed out). Never exposes tokens or raw secrets.
   */
  authStatus({ timeoutMs = 10_000 } = {}) {
    return new Promise((resolve) => {
      let settled = false
      const done = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      let child
      try {
        child = this.spawnImpl(
          this.wslExe,
          buildWslArgs({
            distro: this.distro,
            cwd: '/home/claude',
            claudeBin: this.claudeBin,
            args: ['auth', 'status', '--json'],
            env: NONESSENTIAL_CLAUDE_ENV,
          }),
          {
            env: { ...process.env, WSL_UTF8: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          },
        )
      } catch (error) {
        return done({ ok: false, loggedIn: false, error: error.message })
      }
      const out = []
      const err = []
      const timer = setTimeout(() => {
        this.killTree(child)
        done({ ok: false, loggedIn: false, error: 'claude auth status timed out' })
      }, timeoutMs)
      child.stdout?.on('data', (chunk) => out.push(Buffer.from(chunk)))
      child.stderr?.on('data', (chunk) => err.push(Buffer.from(chunk)))
      child.once('error', (error) => done({ ok: false, loggedIn: false, error: error.message }))
      child.once('close', () => {
        const stdout = decodeWslText(Buffer.concat(out)).trim()
        const stderr = decodeWslText(Buffer.concat(err)).trim()
        const parsed = parseJsonLine(stdout) || (() => {
          try {
            return stdout ? JSON.parse(stdout) : null
          } catch {
            return null
          }
        })()
        if (!parsed || typeof parsed !== 'object') {
          return done({ ok: false, loggedIn: false, error: stderrTail(stderr || stdout || 'auth status returned invalid JSON') })
        }
        return done({
          ok: true,
          loggedIn: Boolean(parsed.loggedIn),
          authMethod: typeof parsed.authMethod === 'string' ? parsed.authMethod : null,
          apiProvider: typeof parsed.apiProvider === 'string' ? parsed.apiProvider : null,
          subscriptionType: typeof parsed.subscriptionType === 'string' ? parsed.subscriptionType : null,
          email: typeof parsed.email === 'string' ? parsed.email : null,
        })
      })
    })
  }

  killTree(child) {
    if (!child) return
    if (this.platform === 'win32' && typeof child.pid === 'number' && child.pid > 0) {
      try {
        const killer = this.spawnImpl(windowsSystemExe('taskkill'), ['/T', '/F', '/PID', String(child.pid)], {
          stdio: 'ignore',
          windowsHide: true,
        })
        killer?.on?.('error', () => {})
      } catch {
        // Fall through to child.kill.
      }
    }
    try {
      child.kill()
    } catch {
      // Already gone.
    }
  }

  /**
   * Run one prompt through the untouched WSL Claude Code CLI.
   * Returns { child, done, cancel } where done resolves to { exitCode, stderr, message, cancelled }.
   */
  runTurn({
    prompt,
    messageId,
    cwd = '/home/claude',
    model = '',
    permissionMode = 'manual',
    resumeSessionId = '',
    sessionId = '',
    onEvent = () => {},
    onStderr = () => {},
  }) {
    const parser = new ClaudeTurnParser({ messageId })
    const args = buildTurnArgs({
      distro: this.distro,
      cwd,
      claudeBin: this.claudeBin,
      model,
      permissionMode,
      resumeSessionId,
      sessionId,
    })
    let child
    let cancelled = false
    let stderr = ''
    let buffer = ''
    const emit = (events) => {
      for (const event of events) onEvent(event)
    }

    try {
      child = this.spawnImpl(this.wslExe, args, {
        env: { ...process.env, WSL_UTF8: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      const message = {
        id: messageId,
        role: 'assistant',
        createdAt: parser.createdAt,
        updatedAt: parser.now(),
        status: 'error',
        textEn: '',
        textZh: null,
        translationStatus: 'skipped',
        blocks: [],
        tools: [],
        usage: null,
        costUsd: null,
        durationMs: null,
        error: error.message,
        claudeSessionId: null,
      }
      onEvent({ type: 'assistant.completed', messageId, message })
      return { child: null, done: Promise.resolve({ exitCode: -1, stderr: error.message, message, cancelled: false }), cancel: () => {} }
    }

    const done = new Promise((resolve) => {
      let settled = false
      const settle = (exitCode) => {
        if (settled) return
        settled = true
        if (buffer.trim()) {
          const obj = parseJsonLine(buffer)
          if (obj) emit(parser.feed(obj))
          buffer = ''
        }
        const finalEvents = parser.finish({ exitCode, stderr })
        if (cancelled) {
          for (const event of finalEvents) {
            if (event.type === 'assistant.completed') {
              event.message.status = 'cancelled'
              event.message.error = null
              event.message.translationStatus = 'skipped'
              event.message.updatedAt = parser.now()
            }
          }
        }
        emit(finalEvents)
        const finalMessage = finalEvents.find((event) => event.type === 'assistant.completed')?.message || parser.toMessage({ exitCode, stderr })
        resolve({
          exitCode,
          stderr,
          message: finalMessage,
          cancelled,
          sessionId: parser.sessionId,
        })
      }

      child.stdout?.on('data', (chunk) => {
        buffer += decodeWslText(Buffer.from(chunk))
        const split = splitJsonLines(buffer)
        buffer = split.rest
        for (const line of split.lines) {
          const obj = parseJsonLine(line)
          if (obj) emit(parser.feed(obj))
        }
      })
      child.stderr?.on('data', (chunk) => {
        const text = decodeWslText(Buffer.from(chunk))
        stderr += text
        if (stderr.length > 64_000) stderr = stderr.slice(-64_000)
        onStderr(text)
      })
      child.once('error', (error) => {
        stderr += `${stderr ? '\n' : ''}${error.message}`
        emit(parser.finish({ exitCode: -1, stderr }))
      })
      child.once('close', (code) => settle(typeof code === 'number' ? code : cancelled ? 143 : 1))
      child.stdin?.on('error', () => {})

      try {
        child.stdin.write(String(prompt ?? ''))
        child.stdin.end('\n')
      } catch (error) {
        stderr += `${stderr ? '\n' : ''}${error.message}`
        this.killTree(child)
      }
    })

    return {
      child,
      done,
      cancel: () => {
        cancelled = true
        this.killTree(child)
      },
    }
  }
}