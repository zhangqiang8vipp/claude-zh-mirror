import crypto from 'node:crypto'
import { query } from '@anthropic-ai/claude-agent-sdk'
import {
  ClaudeBridge as LegacyClaudeBridge,
  buildWslArgs,
} from './claude-bridge.mjs'
import { ClaudeTurnParser, stderrTail } from './claude-parser.mjs'
import { buildSdkQueryExtras } from './sdk-options.mjs'

export const CLAUDE_SDK_CHANNEL = 'claude-agent-sdk'
export const CLAUDE_SDK_PROTOCOL = 'claude-agent-sdk+custom-wsl-spawn'

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim())
}
const VALID_SDK_PERMISSION_MODES = new Set(['default', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions'])

/** Read-only Query inspection methods exposed through the SDK console. */
export const SDK_INSPECT_METHODS = [
  'supportedModels',
  'supportedCommands',
  'supportedAgents',
  'mcpServerStatus',
  'getContextUsage',
  'initializationResult',
  'accountInfo',
]

/** Live Query control methods that can be called while a turn is active (or on a temporary Query). */
export const SDK_CONTROL_METHODS = new Set([
  'interrupt',
  'setPermissionMode',
  'setMcpPermissionModeOverride',
  'setModel',
  'setMaxThinkingTokens',
  'applyFlagSettings',
  'updateSettings',
  'initializationResult',
  'reinitialize',
  'supportedCommands',
  'supportedModels',
  'supportedAgents',
  'mcpServerStatus',
  'getContextUsage',
  'readFile',
  'reloadPlugins',
  'reloadSkills',
  'reloadOutputStyles',
  'accountInfo',
  'rewindFiles',
  'seedReadState',
  'reconnectMcpServer',
  'toggleMcpServer',
  'readMcpResource',
  'setMcpServers',
])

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

  _spawnFor({ cwd, abortController, registerChild }) {
    return (spawnOptions = {}) => {
      const signal = spawnOptions.signal || abortController?.signal
      // The official SDK adds variables such as CLAUDE_CODE_ENTRYPOINT=sdk-ts that enable the
      // stdio permission prompt (canUseTool). WSL does not inherit arbitrary Windows env vars,
      // so pass only the SDK-changed variables inline through `/usr/bin/env`.
      const linuxEnv = {}
      if (spawnOptions.env && typeof spawnOptions.env === 'object') {
        for (const [key, value] of Object.entries(spawnOptions.env)) {
          if (key.toUpperCase() === 'PATH') continue
          if (typeof value !== 'string' || value === process.env[key]) continue
          linuxEnv[key] = value
        }
      }
      const args = buildWslArgs({
        distro: this.distro,
        cwd,
        claudeBin: this.claudeBin,
        args: spawnOptions.args || [],
        env: linuxEnv,
      })
      const child = this.spawnImpl(this.wslExe, args, {
        env: { ...process.env, WSL_UTF8: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      registerChild?.(child)
      const onAbort = () => {
        try {
          this.killTree(child)
        } catch {
          // ignore
        }
      }
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
      return child
    }
  }

  /**
   * Run one prompt through the official SDK's Query API and translate SDK messages into the
   * same normalized workbench events as the legacy stream-json parser.
   * Returns { child, query, done, cancel, control, resolvePermission } where done resolves to
   * { exitCode, stderr, message, cancelled, sessionId }.
   */
  runTurn({
    prompt,
    messageId,
    cwd = '/home/claude',
    model = '',
    effort = 'high',
    fastMode = false,
    ultracode = false,
    permissionMode = 'acceptEdits',
    resumeSessionId = '',
    sessionId = '',
    userMessageUuid = '',
    sdk = {},
    onEvent = () => {},
    onStderr = () => {},
  }) {
    const parser = new ClaudeTurnParser({ messageId })
    const promptUuid = isUuid(userMessageUuid) ? userMessageUuid : crypto.randomUUID()
    const promptStream = (async function* () {
      yield {
        type: 'user',
        message: { role: 'user', content: String(prompt ?? '') },
        parent_tool_use_id: null,
        uuid: promptUuid,
      }
    })()
    const abortController = new AbortController()
    const effectiveEffort = VALID_EFFORTS.has(effort) ? effort : 'high'
    const sdkPermissionMode = mapSdkPermissionMode(permissionMode)
    let activeChild = null
    let queryRef = null
    let cancelled = false
    let stderr = ''
    let failure = null
    const pendingPermissions = new Map()

    const emit = (events) => {
      for (const event of events) onEvent(event)
    }

    const { extras, interactivePermissions } = buildSdkQueryExtras(sdk, {
      onHook: (payload) => {
        emit([
          {
            type: 'hook.callback',
            messageId,
            hookEvent: payload.input?.hook_event_name || null,
            toolUseID: payload.toolUseID || null,
            input: payload.input || {},
          },
        ])
      },
    })

    const canUseTool = async (toolName, input, options = {}) => {
      if (!interactivePermissions || extras.permissionPrompts === 'none') {
        return { behavior: 'deny', message: 'Interactive permission prompts are disabled in the workbench.' }
      }
      const requestId = crypto.randomUUID()
      const request = {
        requestId,
        toolName,
        input: input && typeof input === 'object' ? input : {},
        title: options.title || null,
        displayName: options.displayName || null,
        description: options.description || null,
        decisionReason: options.decisionReason || null,
        blockedPath: options.blockedPath || null,
        mcpServer: options.mcpServer || null,
        suggestions: Array.isArray(options.suggestions) ? options.suggestions : [],
        defaultToNo: Boolean(options.defaultToNo),
        suppressAlwaysAllowRule: Boolean(options.suppressAlwaysAllowRule),
        autoModeUnchecked: Boolean(options.autoModeUnchecked),
        toolUseID: options.toolUseID || null,
        createdAt: Date.now(),
      }
      return new Promise((resolve) => {
        const entry = {
          requestId,
          toolName,
          resolve,
          suggestions: request.suggestions,
          toolUseID: request.toolUseID,
          suppressAlwaysAllowRule: request.suppressAlwaysAllowRule,
          settled: false,
        }
        pendingPermissions.set(requestId, entry)
        const onAbort = () => {
          if (entry.settled) return
          entry.settled = true
          pendingPermissions.delete(requestId)
          resolve({ behavior: 'deny', message: 'Permission request cancelled.' })
          emit([{ type: 'permission.resolved', messageId, requestId, behavior: 'deny', reason: 'aborted' }])
        }
        if (options.signal?.aborted) onAbort()
        else options.signal?.addEventListener('abort', onAbort, { once: true })
        // Emit only after the pending entry exists, so a synchronous listener can resolve it.
        emit([{ type: 'permission.request', messageId, ...request }])
      })
    }

    const resolvePermission = (requestId, decision = {}) => {
      const entry = pendingPermissions.get(requestId)
      if (!entry || entry.settled) return null
      entry.settled = true
      pendingPermissions.delete(requestId)
      const behavior = decision.behavior === 'allow' ? 'allow' : 'deny'
      let result
      if (behavior === 'allow') {
        result = { behavior: 'allow' }
        if (decision.updatedInput && typeof decision.updatedInput === 'object' && !Array.isArray(decision.updatedInput)) {
          result.updatedInput = decision.updatedInput
        }
        if (decision.alwaysAllow && !entry.suppressAlwaysAllowRule) {
          result.updatedPermissions = Array.isArray(decision.updatedPermissions) && decision.updatedPermissions.length
            ? decision.updatedPermissions
            : entry.suggestions?.length
              ? entry.suggestions
              : [{ type: 'addRules', rules: [{ toolName: entry.toolName }], behavior: 'allow', destination: 'session' }]
        } else if (Array.isArray(decision.updatedPermissions) && decision.updatedPermissions.length) {
          result.updatedPermissions = decision.updatedPermissions
        }
        if (entry.toolUseID) result.toolUseID = entry.toolUseID
      } else {
        result = { behavior: 'deny', message: String(decision.message || 'Denied by user.') }
        if (decision.interrupt) result.interrupt = true
        if (entry.toolUseID) result.toolUseID = entry.toolUseID
      }
      entry.resolve(result)
      emit([
        {
          type: 'permission.resolved',
          messageId,
          requestId,
          behavior: result.behavior,
          message: result.message || null,
          updatedPermissions: result.updatedPermissions || null,
        },
      ])
      return result
    }

    // Claude Code exposes Fast mode and Ultracode as session-scoped Settings flags (flag-settings
    // layer), not as top-level SDK options. Merge them into the inline settings object while
    // preserving extras.
    let inlineSettings = extras.settings
    if (typeof ultracode === 'boolean') {
      if (typeof inlineSettings === 'string') {
        onStderr('[workbench] Ultracode toggle ignored: sdk.settings is a settings file path.\n')
      } else {
        inlineSettings = {
          ...(inlineSettings && typeof inlineSettings === 'object' && !Array.isArray(inlineSettings) ? inlineSettings : {}),
          ultracode,
        }
      }
    }
    if (typeof fastMode === 'boolean') {
      if (typeof inlineSettings === 'string') {
        onStderr('[workbench] Fast mode toggle ignored: sdk.settings is a settings file path.\n')
      } else {
        inlineSettings = {
          ...(inlineSettings && typeof inlineSettings === 'object' && !Array.isArray(inlineSettings) ? inlineSettings : {}),
          fastMode,
        }
      }
    }

    const sdkOptions = {
      ...extras,
      ...(inlineSettings !== undefined ? { settings: inlineSettings } : {}),
      model: model || undefined,
      effort: effectiveEffort,
      permissionMode: sdkPermissionMode,
      includePartialMessages: true,
      enableFileCheckpointing: extras.enableFileCheckpointing !== false,
      abortController,
      // The SDK expects a host cwd; our custom spawn below runs the process in the WSL cwd.
      cwd: this.hostCwd,
      stderr: (data) => {
        const text = String(data || '')
        stderr += text
        if (stderr.length > 64_000) stderr = stderr.slice(-64_000)
        onStderr(text)
      },
      spawnClaudeCodeProcess: this._spawnFor({
        cwd,
        abortController,
        registerChild: (child) => {
          activeChild = child
        },
      }),
    }
    if (interactivePermissions && sdkOptions.permissionPrompts !== 'none') {
      sdkOptions.canUseTool = canUseTool
    } else if (!interactivePermissions && !sdkOptions.permissionPrompts) {
      sdkOptions.permissionPrompts = 'none'
    }
    if (sdkPermissionMode === 'bypassPermissions') sdkOptions.allowDangerouslySkipPermissions = true
    if (resumeSessionId) sdkOptions.resume = resumeSessionId
    else if (sessionId) sdkOptions.sessionId = sessionId

    let iterable = null
    try {
      iterable = this.sdkQueryImpl({ prompt: promptStream, options: sdkOptions })
      queryRef = iterable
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

      for (const entry of pendingPermissions.values()) {
        if (!entry.settled) {
          entry.settled = true
          entry.resolve({ behavior: 'deny', message: cancelled ? 'Turn cancelled.' : 'Turn ended before permission was resolved.' })
        }
      }
      pendingPermissions.clear()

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
        userMessageUuid: promptUuid,
      }
    })()

    const control = async (action, args = []) => {
      if (!SDK_CONTROL_METHODS.has(action)) throw new Error(`Unsupported SDK control method: ${action}`)
      if (!queryRef || typeof queryRef[action] !== 'function') {
        throw new Error(`SDK control method is not available for this turn: ${action}`)
      }
      const list = Array.isArray(args) ? args : [args]
      if (action === 'setPermissionMode') return queryRef.setPermissionMode(mapSdkPermissionMode(list[0]))
      return queryRef[action](...list)
    }

    return {
      get child() {
        return activeChild
      },
      get query() {
        return queryRef
      },
      done,
      control,
      resolvePermission,
      pendingPermissions,
      cancel: () => {
        cancelled = true
        for (const entry of pendingPermissions.values()) {
          if (!entry.settled) {
            entry.settled = true
            entry.resolve({ behavior: 'deny', message: 'Turn cancelled.' })
          }
        }
        pendingPermissions.clear()
        try {
          abortController.abort()
        } catch {
          // ignore
        }
        if (activeChild) this.killTree(activeChild)
      },
    }
  }

  /**
   * Run a temporary Query with streaming input held open (no prompt is sent) for SDK introspection
   * or metadata controls when no turn is active.
   */
  async _withQuery({ cwd = '/home/claude', sdk = {}, timeoutMs = 20_000, resumeSessionId = '', enableFileCheckpointing = false } = {}, callback) {
    const abortController = new AbortController()
    let child = null
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const idlePrompt = (async function* () {
      await gate
    })()
    const { extras } = buildSdkQueryExtras(sdk)
    const options = {
      ...extras,
      cwd: this.hostCwd,
      permissionMode: 'plan',
      includePartialMessages: false,
      persistSession: extras.persistSession ?? Boolean(resumeSessionId),
      ...(resumeSessionId ? { resume: resumeSessionId } : {}),
      ...(enableFileCheckpointing ? { enableFileCheckpointing: true } : {}),
      abortController,
      stderr: () => {},
      spawnClaudeCodeProcess: this._spawnFor({
        cwd,
        abortController,
        registerChild: (value) => {
          child = value
        },
      }),
    }
    let q
    try {
      q = this.sdkQueryImpl({ prompt: idlePrompt, options })
    } catch (error) {
      release?.()
      throw error
    }
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(() => callback(q)),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            abortController.abort()
            if (child) {
              try {
                this.killTree(child)
              } catch {
                // ignore
              }
            }
            reject(new Error(`SDK control request timed out after ${timeoutMs}ms`))
          }, timeoutMs)
        }),
      ])
    } finally {
      clearTimeout(timer)
      release?.()
      abortController.abort()
      if (child) {
        try {
          this.killTree(child)
        } catch {
          // ignore
        }
      }
      try {
        await q?.return?.()
      } catch {
        // ignore
      }
    }
  }

  async inspectSdk({ cwd = '/home/claude', sdk = {}, methods = SDK_INSPECT_METHODS, timeoutMs = 20_000 } = {}) {
    return this._withQuery({ cwd, sdk, timeoutMs }, async (q) => {
      const entries = await Promise.all(
        methods.map(async (method) => {
          if (typeof q?.[method] !== 'function') {
            return [method, { ok: false, error: 'Method not available in this SDK version.' }]
          }
          try {
            return [method, { ok: true, value: await q[method]() }]
          } catch (error) {
            return [method, { ok: false, error: error?.message || String(error) }]
          }
        }),
      )
      return { at: Date.now(), cwd, methods: Object.fromEntries(entries) }
    })
  }

  async callSdkMethod({ cwd = '/home/claude', sdk = {}, method, args = [], timeoutMs = 20_000 } = {}) {
    if (!SDK_CONTROL_METHODS.has(method)) throw new Error(`Unsupported SDK control method: ${method}`)
    return this._withQuery({ cwd, sdk, timeoutMs }, async (q) => {
      if (typeof q?.[method] !== 'function') {
        throw new Error(`SDK control method is not available: ${method}`)
      }
      const list = Array.isArray(args) ? args : [args]
      if (method === 'setPermissionMode') return q.setPermissionMode(mapSdkPermissionMode(list[0]))
      return q[method](...list)
    })
  }

  /** Restore file checkpoints created for one streamed user message (requires resumed session). */
  async rewindFiles({ cwd = '/home/claude', sdk = {}, sessionId, userMessageUuid, dryRun = false, timeoutMs = 30_000 } = {}) {
    if (!isUuid(sessionId)) throw Object.assign(new Error('缺少有效的 Claude 会话 ID'), { statusCode: 400 })
    if (!isUuid(userMessageUuid)) throw Object.assign(new Error('缺少有效的用户消息 UUID，无法回滚'), { statusCode: 400 })
    if (sdk?.enableFileCheckpointing === false) {
      throw Object.assign(new Error('SDK 设置已关闭 enableFileCheckpointing，无法回滚文件'), { statusCode: 400 })
    }
    return this._withQuery(
      { cwd, sdk, timeoutMs, resumeSessionId: sessionId, enableFileCheckpointing: true },
      async (q) => {
        if (typeof q?.rewindFiles !== 'function') {
          throw Object.assign(new Error('当前 SDK 不支持 rewindFiles'), { statusCode: 501 })
        }
        if (!dryRun) {
          // Real SDK rewinds omit change statistics; preview first so callers can persist/display them.
          const preview = await q.rewindFiles(userMessageUuid, { dryRun: true })
          if (!preview?.canRewind) return preview
          const applied = await q.rewindFiles(userMessageUuid, { dryRun: false })
          return {
            ...preview,
            ...applied,
            filesChanged: applied?.filesChanged ?? preview.filesChanged,
            insertions: applied?.insertions ?? preview.insertions,
            deletions: applied?.deletions ?? preview.deletions,
          }
        }
        return q.rewindFiles(userMessageUuid, { dryRun: true })
      },
    )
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