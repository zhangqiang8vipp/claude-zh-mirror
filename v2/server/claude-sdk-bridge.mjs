import { query } from '@anthropic-ai/claude-agent-sdk'
import {
  ClaudeBridge as LegacyClaudeBridge,
  buildWslArgs,
} from './claude-bridge.mjs'
import { ClaudeTurnParser, stderrTail } from './claude-parser.mjs'

export const CLAUDE_SDK_CHANNEL = 'claude-agent-sdk'
export const CLAUDE_SDK_PROTOCOL = 'claude-agent-sdk+custom-wsl-spawn'

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const VALID_SDK_PERMISSION_MODES = new Set(['default', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions'])

/** The workbench exposes "manual"; the SDK's permission mode name for manual approval is "default". */
export function mapSdkPermissionMode(permissionMode) {
  if (permissionMode === 'manual' || permissionMode === 'default') return 'default'
  if (VALID_SDK_PERMISSION_MODES.has(permissionMode)) return permissionMode
  return 'acceptEdits'
}

/**
 * Official @anthropic-ai/claude-agent-sdk bridge running on Windows.
 * It uses the SDK's documented `spawnClaudeCodeProcess` hook to run the untouched WSL
 * Claude Code CLI via `wsl.exe`, so WSL stays clean (no daemon, no npm install, no ACP adapter).
 */
export class ClaudeSdkBridge extends LegacyClaudeBridge {
  constructor(options = {}) {
    super(options)
    this.channel = CLAUDE_SDK_CHANNEL
    this.protocol = CLAUDE_SDK_PROTOCOL
    this.sdkQueryImpl = options.sdkQueryImpl || query
    this.hostCwd = options.hostCwd || process.cwd()
  }

  /**
   * Run one prompt through the official SDK's Query API and translate SDK messages into the
   * same normalized workbench events as the legacy stream-json parser.
   * Returns { child, done, cancel } where done resolves to { exitCode, stderr, message, cancelled, sessionId }.
   */
  runTurn({
    prompt,
    messageId,
    cwd = '/home/claude',
    model = '',
    effort = 'high',
    permissionMode = 'acceptEdits',
    resumeSessionId = '',
    sessionId = '',
    onEvent = () => {},
    onStderr = () => {},
  }) {
    const parser = new ClaudeTurnParser({ messageId })
    const abortController = new AbortController()
    const effectiveEffort = VALID_EFFORTS.has(effort) ? effort : 'high'
    const sdkPermissionMode = mapSdkPermissionMode(permissionMode)
    let activeChild = null
    let cancelled = false
    let stderr = ''
    let failure = null

    const emit = (events) => {
      for (const event of events) onEvent(event)
    }

    const sdkOptions = {
      model: model || undefined,
      effort: effectiveEffort,
      permissionMode: sdkPermissionMode,
      includePartialMessages: true,
      abortController,
      // The SDK expects a host cwd; our custom spawn below runs the process in the WSL cwd.
      cwd: this.hostCwd,
      stderr: (data) => {
        const text = String(data || '')
        stderr += text
        if (stderr.length > 64_000) stderr = stderr.slice(-64_000)
        onStderr(text)
      },
      spawnClaudeCodeProcess: (spawnOptions) => {
        const args = buildWslArgs({
          distro: this.distro,
          cwd,
          claudeBin: this.claudeBin,
          args: spawnOptions.args,
        })
        const child = this.spawnImpl(this.wslExe, args, {
          env: { ...process.env, WSL_UTF8: '1' },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        })
        activeChild = child
        spawnOptions.signal.addEventListener(
          'abort',
          () => {
            this.killTree(child)
          },
          { once: true },
        )
        return child
      },
    }
    if (sdkPermissionMode === 'bypassPermissions') sdkOptions.allowDangerouslySkipPermissions = true
    if (resumeSessionId) sdkOptions.resume = resumeSessionId
    else if (sessionId) sdkOptions.sessionId = sessionId

    let iterable = null
    try {
      iterable = this.sdkQueryImpl({ prompt: String(prompt ?? ''), options: sdkOptions })
    } catch (error) {
      failure = error
      stderr += `${stderr ? '\n' : ''}${error.message || String(error)}`
    }

    const done = (async () => {
      if (iterable) {
        try {
          for await (const message of iterable) {
            const events = parser.feed(message)
            if (events.length) emit(events)
          }
        } catch (error) {
          if (!cancelled) {
            failure = error
            stderr += `${stderr ? '\n' : ''}${error.message || String(error)}`
          }
        }
      }

      // Finish the parser and emit the final assistant.completed message.
      const exitCode = cancelled ? 143 : failure ? 1 : 0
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
      } else if (failure) {
        const fallbackError = failure.message || String(failure) || stderrTail(stderr) || 'Claude Agent SDK failed.'
        for (const event of finalEvents) {
          if (event.type === 'assistant.completed' && event.message.status === 'error' && !event.message.error) {
            event.message.error = fallbackError
          }
        }
      }
      emit(finalEvents)
      const finalMessage = finalEvents.find((event) => event.type === 'assistant.completed')?.message
        || parser.toMessage({ exitCode, stderr })
      return {
        exitCode,
        stderr,
        message: finalMessage,
        cancelled,
        sessionId: parser.sessionId,
      }
    })()

    return {
      get child() {
        return activeChild
      },
      done,
      cancel: () => {
        cancelled = true
        try {
          abortController.abort()
        } catch {
          // ignore
        }
        if (activeChild) this.killTree(activeChild)
      },
    }
  }
}

/**
 * Default: official Agent SDK on Windows with custom WSL spawn.
 * Set CLAUDE_ZH_PROTOCOL=stream-json to fall back to the previous direct CLI process bridge.
 */
export function createClaudeBridge(options = {}) {
  const protocol = options.protocol || process.env.CLAUDE_ZH_PROTOCOL || 'sdk'
  if (protocol === 'stream-json' || protocol === 'legacy') return new LegacyClaudeBridge(options)
  return new ClaudeSdkBridge(options)
}