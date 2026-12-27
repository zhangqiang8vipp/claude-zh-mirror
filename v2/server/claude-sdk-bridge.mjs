import crypto from 'node:crypto'
import { query, prewarm as sdkPrewarm } from '@anthropic-ai/claude-agent-sdk'
import {
  ClaudeBridge as LegacyClaudeBridge,
  NONESSENTIAL_CLAUDE_ENV,
  buildWslArgs,
} from './claude-bridge.mjs'
import { ClaudeTurnParser, stderrTail } from './claude-parser.mjs'
import { buildSdkQueryExtras } from './sdk-options.mjs'

export const CLAUDE_SDK_CHANNEL = 'claude-agent-sdk'
export const CLAUDE_SDK_PROTOCOL = 'claude-agent-sdk+custom-wsl-spawn'

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const VALID_PRIORITIES = new Set(['now', 'next', 'later'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function createAsyncPushQueue() {
  const buffer = []
  const waiters = []
  let closed = false
  return {
    push(item) {
      if (closed) return false
      if (waiters.length > 0) waiters.shift()({ value: item, done: false })
      else buffer.push(item)
      return true
    },
    close() {
      if (closed) return
      closed = true
      while (waiters.length > 0) waiters.shift()({ value: undefined, done: true })
    },
    get closed() {
      return closed
    },
    get pending() {
      return buffer.length
    },
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (buffer.length > 0) return Promise.resolve({ value: buffer.shift(), done: false })
          if (closed) return Promise.resolve({ value: undefined, done: true })
          return new Promise((resolve) => waiters.push(resolve))
        },
      }
    },
  }
}

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim())
}

const MAX_IGNORED_EMPTY_RESULTS = 2
const SYNTHETIC_EMPTY_MAX_DURATION_MS = 2000

/** 识别恢复会话时由后台任务回放产生的系统通知（不代表用户本轮结束）。 */
function isTaskNotificationMessage(message) {
  if (!message || typeof message !== 'object') return false
  if (message.type === 'system' && message.subtype === 'task_notification') return true
  if (message.type === 'user') {
    const content = message.message?.content
    if (typeof content === 'string' && content.includes('<task-notification>')) return true
    if (Array.isArray(content)) {
      return content.some((block) => typeof block?.text === 'string' && block.text.includes('<task-notification>'))
    }
  }
  return false
}

/** 返回 result 是否归属当前 user_message_uuid；无回显字段时返回 null。 */
function resultMatchesUuid(message, currentUuid) {
  const ids = []
  if (typeof message?.user_message_uuid === 'string' && message.user_message_uuid.trim()) {
    ids.push(message.user_message_uuid.trim())
  }
  if (Array.isArray(message?.user_message_uuids)) {
    for (const id of message.user_message_uuids) {
      if (typeof id === 'string' && id.trim()) ids.push(id.trim())
    }
  }
  if (ids.length === 0) return null
  return ids.includes(currentUuid)
}

function shouldIgnoreEmptyResultBoundary({ message, parser, matchedUuid, sawTaskNotification, ignoredEmptyResults }) {
  if (ignoredEmptyResults >= MAX_IGNORED_EMPTY_RESULTS) return false
  if (message?.subtype !== 'success' || message?.is_error) return false
  if (parser.sawText || parser.tools.length > 0 || String(message?.result || '').trim()) return false
  if (matchedUuid === false) return true
  if (matchedUuid === null && sawTaskNotification) {
    return typeof message.duration_ms !== 'number' || message.duration_ms < SYNTHETIC_EMPTY_MAX_DURATION_MS
  }
  return false
}

function buildUserContent(prompt, contentBlocks) {
  const text = String(prompt ?? '')
  if (!Array.isArray(contentBlocks) || contentBlocks.length === 0) return text
  const blocks = [...contentBlocks]
  if (text.trim()) blocks.push({ type: 'text', text })
  return blocks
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
  'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET',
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
  'stopTask',
  'backgroundTasks',
])

/** The workbench exposes "manual"; the SDK's permission mode name for manual approval is "default". */
export function mapSdkPermissionMode(permissionMode) {
  if (permissionMode === 'manual' || permissionMode === 'default') return 'default'
  if (VALID_SDK_PERMISSION_MODES.has(permissionMode)) return permissionMode
  return 'default'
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
    this.sdkPrewarmImpl = options.sdkPrewarmImpl || sdkPrewarm
    this.hostCwd = options.hostCwd || process.cwd()
    this._spare = null
  }

  _spawnFor({ cwd, abortController, registerChild }) {
    return (spawnOptions = {}) => {
      const signal = spawnOptions.signal || abortController?.signal
      // The official SDK adds variables such as CLAUDE_CODE_ENTRYPOINT=sdk-ts that enable the
      // stdio permission prompt (canUseTool). WSL does not inherit arbitrary Windows env vars,
      // so pass only the SDK-changed variables inline through `/usr/bin/env`.
      // Disable non-essential CLI telemetry / auto-update / crash-report traffic without modifying WSL settings.json.
      const linuxEnv = { ...NONESSENTIAL_CLAUDE_ENV }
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
    contentBlocks = null,
    messageId,
    cwd = '/home/claude',
    model = '',
    effort = 'high',
    fastMode = false,
    ultracode = false,
    permissionMode = 'manual',
    resumeSessionId = '',
    sessionId = '',
    userMessageUuid = '',
    sdk = {},
    onEvent = () => {},
    onStderr = () => {},
    onTurnBoundary = null,
  }) {
    let parser = new ClaudeTurnParser({ messageId })
    let currentUuid = isUuid(userMessageUuid) ? userMessageUuid : crypto.randomUUID()
    const inputQueue = createAsyncPushQueue()
    inputQueue.push({
      type: 'user',
      message: { role: 'user', content: buildUserContent(prompt, contentBlocks) },
      parent_tool_use_id: null,
      uuid: currentUuid,
    })
    const abortController = new AbortController()
    let activeAbortController = abortController
    const effectiveEffort = VALID_EFFORTS.has(effort) ? effort : 'high'
    const sdkPermissionMode = mapSdkPermissionMode(permissionMode)
    let activeChild = null
    let queryRef = null
    let cancelled = false
    let stderr = ''
    let failure = null
    let capabilities = []
    let lastSessionId = resumeSessionId || sessionId || null
    const pendingPermissions = new Map()
    const pendingElicitations = new Map()
    const pendingDialogs = new Map()
    const SUPPORTED_DIALOG_KINDS = ['refusal_fallback_prompt']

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
      // Explicitly disable optional extra Anthropic calls unless the user turns them on in SDK options.
      promptSuggestions: extras.promptSuggestions === true,
      agentProgressSummaries: extras.agentProgressSummaries === true,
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
    const onElicitation = async (request, options = {}) => {
      if (!interactivePermissions || extras.permissionPrompts === 'none') {
        return { action: 'decline' }
      }
      const requestId = crypto.randomUUID()
      const payload = {
        requestId,
        serverName: request?.serverName || 'mcp',
        message: request?.message || '',
        mode: request?.mode === 'url' ? 'url' : 'form',
        url: request?.url || null,
        elicitationId: request?.elicitationId || null,
        requestedSchema: request?.requestedSchema || null,
        title: request?.title || null,
        displayName: request?.displayName || null,
        description: request?.description || null,
        createdAt: Date.now(),
      }
      return new Promise((resolve) => {
        const entry = { requestId, resolve, settled: false }
        pendingElicitations.set(requestId, entry)
        const onAbort = () => {
          if (entry.settled) return
          entry.settled = true
          pendingElicitations.delete(requestId)
          resolve({ action: 'cancel' })
          emit([{ type: 'elicitation.resolved', messageId: parser.messageId, requestId, action: 'cancel' }])
        }
        if (options?.signal?.aborted) onAbort()
        else options?.signal?.addEventListener('abort', onAbort, { once: true })
        emit([{ type: 'elicitation.request', messageId: parser.messageId, ...payload }])
      })
    }

    const resolveElicitation = (requestId, decision = {}) => {
      const entry = pendingElicitations.get(requestId)
      if (!entry || entry.settled) return null
      entry.settled = true
      pendingElicitations.delete(requestId)
      const action = decision.action === 'accept' ? 'accept' : decision.action === 'cancel' ? 'cancel' : 'decline'
      const result = action === 'accept' && decision.content && typeof decision.content === 'object'
        ? { action, content: decision.content }
        : { action }
      entry.resolve(result)
      emit([{ type: 'elicitation.resolved', messageId: parser.messageId, requestId, action }])
      return result
    }

    const onUserDialog = async (request, options = {}) => {
      const dialogKind = String(request?.dialogKind || '')
      if (!interactivePermissions || extras.permissionPrompts === 'none' || !SUPPORTED_DIALOG_KINDS.includes(dialogKind)) {
        return { behavior: 'cancelled' }
      }
      const requestId = String(options?.requestId || crypto.randomUUID())
      const payload = request?.payload && typeof request.payload === 'object' ? request.payload : {}
      return new Promise((resolve) => {
        const entry = { requestId, dialogKind, resolve, settled: false }
        pendingDialogs.set(requestId, entry)
        const onAbort = () => {
          if (entry.settled) return
          entry.settled = true
          pendingDialogs.delete(requestId)
          resolve({ behavior: 'cancelled' })
          emit([{ type: 'user_dialog.resolved', messageId: parser.messageId, requestId, behavior: 'cancelled' }])
        }
        if (options?.signal?.aborted) onAbort()
        else options?.signal?.addEventListener('abort', onAbort, { once: true })
        emit([{
          type: 'user_dialog.request',
          messageId: parser.messageId,
          requestId,
          dialogKind,
          payload,
          toolUseID: request?.toolUseID || null,
          createdAt: Date.now(),
        }])
      })
    }

    const resolveUserDialog = (requestId, decision = {}) => {
      const entry = pendingDialogs.get(requestId)
      if (!entry || entry.settled) return null
      entry.settled = true
      pendingDialogs.delete(requestId)
      const behavior = decision.behavior === 'completed' ? 'completed' : 'cancelled'
      const result = behavior === 'completed'
        ? { behavior: 'completed', result: decision.result }
        : { behavior: 'cancelled' }
      entry.resolve(result)
      emit([{ type: 'user_dialog.resolved', messageId: parser.messageId, requestId, behavior, result: behavior === 'completed' ? decision.result : null }])
      return result
    }

    if (interactivePermissions && sdkOptions.permissionPrompts !== 'none') {
      sdkOptions.canUseTool = canUseTool
      sdkOptions.onElicitation = onElicitation
      sdkOptions.onUserDialog = onUserDialog
      sdkOptions.supportedDialogKinds = SUPPORTED_DIALOG_KINDS
    } else if (!interactivePermissions && !sdkOptions.permissionPrompts) {
      sdkOptions.permissionPrompts = 'none'
    }
    if (sdkPermissionMode === 'bypassPermissions') sdkOptions.allowDangerouslySkipPermissions = true
    if (resumeSessionId) sdkOptions.resume = resumeSessionId
    else if (sessionId) sdkOptions.sessionId = sessionId

    let iterable = null
    let claimedSpare = null
    const wantInteractive = Boolean(interactivePermissions && sdkOptions.permissionPrompts !== 'none')
    const spareEntry = this._spare
    const canClaimSpare = Boolean(
      spareEntry &&
      !resumeSessionId &&
      !sessionId &&
      spareEntry.cwd === cwd &&
      !spareEntry.exited &&
      !spareEntry.child?.killed &&
      spareEntry.child?.exitCode == null &&
      spareEntry.interactivePermissions === wantInteractive &&
      (sdkPermissionMode !== 'bypassPermissions' || spareEntry.allowBypass) &&
      typeof spareEntry.spare?.claim === 'function',
    )
    if (canClaimSpare) {
      this._spare = null
      spareEntry.activeTurnHandlers = {
        canUseTool,
        onElicitation,
        onUserDialog,
        onStderr: (text) => {
          stderr += text
          if (stderr.length > 64_000) stderr = stderr.slice(-64_000)
          onStderr(text)
        },
      }
      const claimSettings = inlineSettings && typeof inlineSettings === 'object' && !Array.isArray(inlineSettings)
        ? inlineSettings
        : undefined
      try {
        iterable = spareEntry.spare.claim({
          prompt: inputQueue,
          options: {
            cwd,
            ...(model ? { model } : {}),
            permissionMode: sdkPermissionMode,
            ...(extras.additionalDirectories ? { additionalDirectories: extras.additionalDirectories } : {}),
            ...(claimSettings ? { settings: claimSettings } : {}),
          },
        })
        claimedSpare = spareEntry
        queryRef = iterable
        activeChild = spareEntry.child
        activeAbortController = spareEntry.abortController || abortController
        spareEntry.spare.claimed?.catch((claimError) => {
          const msg = claimError?.message || String(claimError)
          onStderr(`[workbench] prewarmed spare claim rejected: ${msg}\n`)
        })
      } catch (claimError) {
        onStderr(`[workbench] prewarmed spare claim failed, falling back to cold query: ${claimError?.message || String(claimError)}\n`)
        try { spareEntry.spare?.close?.() } catch { /* ignore */ }
        try { spareEntry.abortController?.abort() } catch { /* ignore */ }
        if (spareEntry.child) {
          try { this.killTree(spareEntry.child) } catch { /* ignore */ }
        }
        iterable = null
        claimedSpare = null
      }
    }
    if (!iterable) {
      try {
        iterable = this.sdkQueryImpl({ prompt: inputQueue, options: sdkOptions })
        queryRef = iterable
      } catch (error) {
        inputQueue.close()
        failure = error
        stderr += `${stderr ? '\n' : ''}${error.message || String(error)}`
      }
    }

    const done = (async () => {
      let lastCompletedMessage = null
      let sawTaskNotification = false
      let ignoredEmptyResults = 0
      if (iterable) {
        try {
          for await (const message of iterable) {
            if (message?.type === 'system' && message?.subtype === 'init') {
              if (Array.isArray(message.capabilities)) capabilities = message.capabilities
              if (message.session_id) lastSessionId = message.session_id
            }
            if (isTaskNotificationMessage(message)) sawTaskNotification = true
            if (message?.type === 'result') {
              const matchedUuid = resultMatchesUuid(message, currentUuid)
              const emptyResult = !parser.sawText && !String(message.result || '').trim()
              if (
                !cancelled &&
                !inputQueue.closed &&
                shouldIgnoreEmptyResultBoundary({ message, parser, matchedUuid, sawTaskNotification, ignoredEmptyResults })
              ) {
                ignoredEmptyResults += 1
                sawTaskNotification = false
                if (message.session_id) lastSessionId = message.session_id
                parser = new ClaudeTurnParser({ messageId: parser.messageId })
                parser.sessionId = lastSessionId
                onStderr(
                  `[workbench] ignored empty synthetic result boundary (subtype=${message.subtype || '-'}, durationMs=${message.duration_ms ?? '-'}, matchedUuid=${matchedUuid}, count=${ignoredEmptyResults})\n`,
                )
                continue
              }
              if (emptyResult) {
                onStderr(
                  `[workbench] empty result boundary (subtype=${message.subtype || '-'}, isError=${Boolean(message.is_error)}, durationMs=${message.duration_ms ?? '-'}, numTurns=${message.num_turns ?? '-'}, matchedUuid=${matchedUuid}, sawTaskNotif=${sawTaskNotification}, resumeReason=${message.resume_reason || '-'})\n`,
                )
              }
            }
            const events = parser.feed(message)
            if (events.length) emit(events)
            if (message?.type === 'result') {
              lastSessionId = parser.sessionId || lastSessionId
              if (typeof onTurnBoundary !== 'function') {
                inputQueue.close()
                continue
              }
              const turnEvents = parser.finish({ exitCode: 0, stderr })
              emit(turnEvents)
              lastCompletedMessage = turnEvents.find((event) => event.type === 'assistant.completed')?.message
                || parser.toMessage({ exitCode: 0, stderr })
              const nextTurn = await onTurnBoundary({
                message: lastCompletedMessage,
                sessionId: lastSessionId,
                userMessageUuid: currentUuid,
                result: message,
                userMessageUuids: Array.isArray(message.user_message_uuids) ? message.user_message_uuids : [],
                queuedTurnCount: typeof message.queued_turn_count === 'number' ? message.queued_turn_count : 0,
                capabilities: [...capabilities],
              })
              if (nextTurn && nextTurn.messageId && !cancelled && !inputQueue.closed) {
                currentUuid = isUuid(nextTurn.userMessageUuid) ? nextTurn.userMessageUuid : currentUuid
                parser = new ClaudeTurnParser({ messageId: nextTurn.messageId })
                parser.sessionId = lastSessionId
                sawTaskNotification = false
                ignoredEmptyResults = 0
                lastCompletedMessage = null
              } else {
                inputQueue.close()
              }
            }
          }
        } catch (error) {
          if (!cancelled) {
            failure = error
            stderr += `${stderr ? '\n' : ''}${error.message || String(error)}`
          }
        }
      }
      inputQueue.close()

      for (const entry of pendingPermissions.values()) {
        if (!entry.settled) {
          entry.settled = true
          entry.resolve({ behavior: 'deny', message: cancelled ? 'Turn cancelled.' : 'Turn ended before permission was resolved.' })
        }
      }
      pendingPermissions.clear()
      for (const entry of pendingElicitations.values()) {
        if (!entry.settled) {
          entry.settled = true
          entry.resolve({ action: 'cancel' })
        }
      }
      pendingElicitations.clear()

      // Finish any in-progress turn parser (if the stream ended without a final result boundary).
      const exitCode = cancelled ? 143 : failure ? 1 : 0
      let finalMessage = lastCompletedMessage
      if (!parser.finished) {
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
        finalMessage = finalEvents.find((event) => event.type === 'assistant.completed')?.message
          || parser.toMessage({ exitCode, stderr })
      }
      return {
        exitCode,
        stderr,
        message: finalMessage,
        cancelled,
        sessionId: parser.sessionId || lastSessionId,
        userMessageUuid: currentUuid,
        capabilities: [...capabilities],
      }
    })()

    const pushMessage = ({ prompt: nextPrompt, contentBlocks: nextBlocks = null, userMessageUuid: nextUuid, priority = 'next' } = {}) => {
      if (cancelled || inputQueue.closed) {
        return { ok: false, reason: cancelled ? 'cancelled' : 'closed' }
      }
      const validPriority = VALID_PRIORITIES.has(priority) ? priority : 'next'
      const uuid = isUuid(nextUuid) ? nextUuid : crypto.randomUUID()
      const accepted = inputQueue.push({
        type: 'user',
        message: { role: 'user', content: buildUserContent(nextPrompt, nextBlocks) },
        parent_tool_use_id: null,
        uuid,
        priority: validPriority,
      })
      return accepted ? { ok: true, userMessageUuid: uuid, priority: validPriority } : { ok: false, reason: 'closed' }
    }

    const interrupt = async () => {
      if (!queryRef || typeof queryRef.interrupt !== 'function') {
        return { ok: false, supported: false, receipt: null }
      }
      try {
        const receipt = await queryRef.interrupt()
        return {
          ok: true,
          supported: true,
          receipt: receipt ?? null,
          supportsReceipt: capabilities.includes('interrupt_receipt_v1'),
          supportsCancelQueued: capabilities.includes('interrupt_cancel_queued_v1'),
        }
      } catch (error) {
        return { ok: false, supported: true, error: error?.message || String(error), receipt: null }
      }
    }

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
      pushMessage,
      interrupt,
      closeInput: () => inputQueue.close(),
      getCapabilities: () => [...capabilities],
      resolvePermission,
      resolveElicitation,
      resolveUserDialog,
      pendingPermissions,
      pendingElicitations,
      pendingDialogs,
      cancel: () => {
        cancelled = true
        inputQueue.close()
        for (const entry of pendingPermissions.values()) {
          if (!entry.settled) {
            entry.settled = true
            entry.resolve({ behavior: 'deny', message: 'Turn cancelled.' })
          }
        }
        pendingPermissions.clear()
        for (const entry of pendingElicitations.values()) {
          if (!entry.settled) {
            entry.settled = true
            entry.resolve({ action: 'cancel' })
          }
        }
        pendingElicitations.clear()
        for (const entry of pendingDialogs.values()) {
          if (!entry.settled) {
            entry.settled = true
            entry.resolve({ behavior: 'cancelled' })
          }
        }
        pendingDialogs.clear()
        try {
          activeAbortController.abort()
        } catch {
          // ignore
        }
        if (claimedSpare) {
          try { claimedSpare.spare?.close?.() } catch { /* ignore */ }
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

  async inspectSdk({ cwd = '/home/claude', sdk = {}, methods = SDK_INSPECT_METHODS, methodArgs = {}, timeoutMs = 20_000 } = {}) {
    return this._withQuery({ cwd, sdk, timeoutMs }, async (q) => {
      const entries = await Promise.all(
        methods.map(async (method) => {
          if (typeof q?.[method] !== 'function') {
            return [method, { ok: false, error: 'Method not available in this SDK version.' }]
          }
          try {
            const args = Array.isArray(methodArgs?.[method]) ? methodArgs[method] : []
            return [method, { ok: true, value: await q[method](...args) }]
          } catch (error) {
            return [method, { ok: false, error: error?.message || String(error) }]
          }
        }),
      )
      return { at: Date.now(), cwd, methods: Object.fromEntries(entries) }
    })
  }

  async callSdkMethod({ cwd = '/home/claude', sdk = {}, method, args = [], timeoutMs = 20_000, resumeSessionId = '' } = {}) {
    if (!SDK_CONTROL_METHODS.has(method)) throw new Error(`Unsupported SDK control method: ${method}`)
    return this._withQuery({ cwd, sdk, timeoutMs, resumeSessionId }, async (q) => {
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

  /**
   * Prewarm a spare WSL Claude process using the official SDK `prewarm()` API so the next
   * fresh turn in the same `cwd` claims it and skips cold startup latency. Only one spare slot
   * is kept; `runTurn()` claims it automatically when compatible, or `disposeSpare()` discards it.
   */
  async prewarm({ cwd = '/home/claude', sdk = {}, allowBypass = false, initializeTimeoutMs = 30_000 } = {}) {
    if (typeof this.sdkPrewarmImpl !== 'function') {
      return { ok: false, supported: false, reason: 'SDK prewarm() is unavailable in this runtime.' }
    }
    await this.disposeSpare()
    let registeredChild = null
    const abortController = new AbortController()
    const { extras, interactivePermissions } = buildSdkQueryExtras(sdk)
    const wantInteractive = Boolean(interactivePermissions && extras.permissionPrompts !== 'none')
    const entry = {
      spare: null,
      child: null,
      abortController,
      cwd,
      at: Date.now(),
      allowBypass: Boolean(allowBypass),
      interactivePermissions: wantInteractive,
      exited: false,
      activeTurnHandlers: null,
    }
    const options = {
      ...extras,
      cwd: this.hostCwd,
      abortController,
      ...(allowBypass ? { allowDangerouslySkipPermissions: true } : {}),
      ...(wantInteractive
        ? {
            canUseTool: (toolName, input, opts) => {
              const fn = entry.activeTurnHandlers?.canUseTool
              return fn
                ? fn(toolName, input, opts)
                : Promise.resolve({ behavior: 'deny', message: 'Interactive permission handler not attached.' })
            },
            onElicitation: (request, opts) => {
              const fn = entry.activeTurnHandlers?.onElicitation
              return fn ? fn(request, opts) : Promise.resolve({ action: 'cancel' })
            },
            onUserDialog: (dialogKind, request, opts) => {
              const fn = entry.activeTurnHandlers?.onUserDialog
              return fn ? fn(dialogKind, request, opts) : Promise.resolve({ behavior: 'cancelled' })
            },
            supportedDialogKinds: ['refusal_fallback_prompt'],
          }
        : {}),
      stderr: (data) => {
        entry.activeTurnHandlers?.onStderr?.(String(data || ''))
      },
      spawnClaudeCodeProcess: this._spawnFor({
        cwd,
        abortController,
        registerChild: (child) => {
          registeredChild = child
          entry.child = child
        },
      }),
    }
    const spare = await this.sdkPrewarmImpl({ options, initializeTimeoutMs })
    entry.spare = spare
    entry.child = registeredChild
    spare?.exited?.then?.(
      () => {
        entry.exited = true
        if (this._spare === entry) this._spare = null
      },
      () => {
        entry.exited = true
        if (this._spare === entry) this._spare = null
      },
    )
    this._spare = entry
    return { ok: true, supported: true, warmedAt: entry.at, cwd, interactivePermissions: wantInteractive, allowBypass: entry.allowBypass }
  }

  async disposeSpare() {
    const entry = this._spare
    this._spare = null
    if (!entry) return false
    try {
      await entry.spare?.[Symbol.asyncDispose]?.()
    } catch {
      // ignore disposal errors
    }
    try {
      entry.abortController?.abort()
    } catch {
      // ignore
    }
    if (entry.child) {
      try {
        this.killTree(entry.child)
      } catch {
        // ignore
      }
    }
    return true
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