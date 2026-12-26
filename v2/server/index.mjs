import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DIST_DIR, ROOT_DIR, ALLOWED_PROJECTS, DEFAULT_DISTRO, isSafeCwd } from './paths.mjs'
import { WorkbenchStore, createId, sanitizeTitle, PERMISSION_MODES, EFFORT_LEVELS, normalizePermissionMode } from './store.mjs'
import { SessionEventBus } from './events.mjs'
import { Translator, TranslationError, requiresOutgoingTranslation, takeStableMarkdownChunk } from './translate.mjs'
import { CLAUDE_BRIDGE_CHANNEL } from './claude-bridge.mjs'
import {
  createClaudeBridge,
  CLAUDE_SDK_PROTOCOL,
  SDK_CONTROL_METHODS,
  SDK_INSPECT_METHODS,
} from './claude-sdk-bridge.mjs'
import { normalizeSdkOptions } from './sdk-options.mjs'
import { WorkspaceFiles } from './files.mjs'
import { ClaudeSessionManager } from './claude-sessions.mjs'
import { createTerminalManager, openWslTerminal as defaultOpenWslTerminal } from './terminal.mjs'
import { createDesktopBridge } from './desktop-bridge.mjs'

const MAX_BODY_BYTES = 2 * 1024 * 1024
const V2_VERSION = '2.0.0'
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
}

export async function createWorkbenchServer({
  port = Number(process.env.CLAUDE_ZH_V2_PORT || 18780),
  host = '127.0.0.1',
  dataDir,
  translator,
  bridge,
  files,
  claudeSessions,
  openTerminal = defaultOpenWslTerminal,
  terminal,
  desktopBridge,
  distDir = DIST_DIR,
  log = console,
} = {}) {
  const store = await new WorkbenchStore({ dataDir }).load()
  const bus = new SessionEventBus()
  const translatorImpl = translator || new Translator({ log })
  let settings = store.settings
  const bridgeImpl = bridge || createClaudeBridge({ distro: settings.distro || DEFAULT_DISTRO, claudeBin: settings.claudeBin })
  const filesImpl = files || new WorkspaceFiles({ distro: settings.distro || DEFAULT_DISTRO })
  const claudeSessionsImpl = claudeSessions || new ClaudeSessionManager({ distro: settings.distro || DEFAULT_DISTRO, log })
  const terminalImpl = terminal || createTerminalManager({ distro: settings.distro || DEFAULT_DISTRO, log })
  const desktopImpl = desktopBridge || createDesktopBridge({ repoRoot: ROOT_DIR, log })
  const activeTurns = new Map()
  const sseClients = new Set()
  const slashCommandCache = new Map()
  const slashCommandInflight = new Map()
  const SLASH_COMMAND_TTL_MS = 5 * 60_000
  let fastModeSupportCache = null
  const FAST_MODE_SUPPORT_TTL_MS = 10 * 60_000

  function normalizeSlashCommands(raw) {
    if (!Array.isArray(raw)) return []
    const seen = new Set()
    const commands = []
    for (const item of raw) {
      if (!item || typeof item.name !== 'string') continue
      const name = item.name.trim().replace(/^\/+/, '')
      if (!name || seen.has(name)) continue
      seen.add(name)
      const description = typeof item.menuDescription === 'string' && item.menuDescription.trim()
        ? item.menuDescription.trim()
        : typeof item.description === 'string'
          ? item.description.trim()
          : ''
      commands.push({
        name,
        description: description.length > 220 ? `${description.slice(0, 219)}…` : description,
        argumentHint: typeof item.argumentHint === 'string' ? item.argumentHint.trim() : '',
        aliases: Array.isArray(item.aliases) ? item.aliases.filter((alias) => typeof alias === 'string' && alias.trim()).map((alias) => alias.trim()) : [],
        builtin: Boolean(item.builtin),
      })
    }
    return commands
  }

  async function getSlashCommands(cwd, { refresh = false } = {}) {
    const key = `${settings.distro}|${settings.claudeBin}|${cwd}`
    const cached = slashCommandCache.get(key)
    if (!refresh && cached && Date.now() - cached.at < SLASH_COMMAND_TTL_MS) {
      return { ...cached, cached: true }
    }
    if (slashCommandInflight.has(key)) return slashCommandInflight.get(key)
    const pending = (async () => {
      if (typeof bridgeImpl.inspectSdk !== 'function') {
        throw Object.assign(new Error('Slash commands require the official Agent SDK bridge.'), { statusCode: 501 })
      }
      const result = await bridgeImpl.inspectSdk({
        cwd,
        sdk: settings.sdk || {},
        methods: ['supportedCommands'],
        timeoutMs: 15_000,
      })
      const entry = result?.methods?.supportedCommands
      if (!entry?.ok) {
        throw Object.assign(new Error(entry?.error || 'Failed to read Claude Code slash commands.'), { statusCode: 502 })
      }
      const record = {
        at: Date.now(),
        cwd,
        source: 'sdk-supported-commands',
        commands: normalizeSlashCommands(entry.value),
      }
      slashCommandCache.set(key, record)
      return { ...record, cached: false }
    })()
    slashCommandInflight.set(key, pending)
    try {
      return await pending
    } finally {
      slashCommandInflight.delete(key)
    }
  }

  /**
   * Read which models support Claude Code's Fast mode from the live SDK (`supportedModels()`).
   * The CLI's on-disk catalog does not always carry `supportsFastMode`, so this is the source of
   * truth for showing the Fast mode switch. Cached per distro/claudeBin/cwd; failures are non-fatal.
   */
  async function getFastModeSupport() {
    const cwd = isSafeCwd(settings.defaultCwd) ? settings.defaultCwd : '/home/claude'
    const key = `${settings.distro}|${settings.claudeBin}|${cwd}`
    if (fastModeSupportCache && fastModeSupportCache.key === key && Date.now() - fastModeSupportCache.at < FAST_MODE_SUPPORT_TTL_MS) {
      return fastModeSupportCache
    }
    if (typeof bridgeImpl.inspectSdk !== 'function') return null
    try {
      const result = await bridgeImpl.inspectSdk({
        cwd,
        sdk: settings.sdk || {},
        methods: ['supportedModels'],
        timeoutMs: 15_000,
      })
      const entry = result?.methods?.supportedModels
      if (!entry?.ok || !Array.isArray(entry.value)) return null
      const fastIds = new Set()
      for (const item of entry.value) {
        if (!item || !item.supportsFastMode) continue
        if (typeof item.value === 'string' && item.value) fastIds.add(item.value)
        if (typeof item.resolvedModel === 'string' && item.resolvedModel) fastIds.add(item.resolvedModel)
      }
      const record = { key, at: Date.now(), modelIds: [...fastIds] }
      fastModeSupportCache = record
      return record
    } catch {
      return null
    }
  }

  async function probeHealth({ force = false } = {}) {
    const claude = await bridgeImpl.probe({ force })
    const translation = await translatorImpl.describe()
    return {
      ok: true,
      version: V2_VERSION,
      arch: 'windows-shell + @anthropic-ai/claude-agent-sdk -> wsl.exe -> official Claude Code CLI',
      channel: bridgeImpl.channel || CLAUDE_BRIDGE_CHANNEL,
      protocol: bridgeImpl.protocol || CLAUDE_SDK_PROTOCOL,
      wslClean: true,
      claude,
      translation,
      settings: publicSettings(settings),
      activeTurns: activeTurns.size,
    }
  }

  function publicSettings(value) {
    return {
      theme: value.theme,
      displayMode: value.displayMode,
      translateInput: value.translateInput,
      translateOutput: value.translateOutput,
      model: value.model,
      effort: value.effort,
      fastMode: Boolean(value.fastMode),
      ultracode: Boolean(value.ultracode),
      permissionMode: value.permissionMode,
      distro: value.distro,
      claudeBin: value.claudeBin,
      defaultCwd: value.defaultCwd,
      showThinking: value.showThinking,
      sdk: value.sdk || {},
    }
  }

  const CORE_EVENT_TYPES = new Set([
    'claude.init',
    'assistant.delta',
    'assistant.thinking',
    'tool.started',
    'tool.updated',
    'tool.completed',
    'result',
  ])
  const MAX_TELEMETRY_EVENTS = 300

  function emit(sessionId, event) {
    return bus.publish(sessionId, event)
  }

  function touchSession(session) {
    session.updatedAt = Date.now()
    store.persist()
    emit(session.id, { type: 'session.updated', session: { id: session.id, title: session.title, status: session.status, updatedAt: session.updatedAt } })
  }

  function autoTitle(session, userMessage) {
    if (session.title && session.title !== 'New session') return
    const source = userMessage.textZh || userMessage.textEn || ''
    const title = sanitizeTitle(source)
    if (title) session.title = title.length > 32 ? `${title.slice(0, 32)}…` : title
  }

  /**
   * Incremental Markdown-aware translation for one streaming assistant turn.
   * Stable paragraphs (outside unclosed code fences) are translated while the response is still
   * streaming via translation.delta events; remaining text is completed on finalization.
   */
  function createStreamTranslator(session, placeholder) {
    const enabled = settings.translateOutput !== false
    const state = {
      rawText: '',
      cursor: 0,
      translated: '',
      anyTranslated: false,
      queue: [],
      pumping: null,
      failed: false,
      error: null,
      finalized: false,
    }

    function syncPlaceholder() {
      placeholder.textZh = state.translated || null
      placeholder.translationStatus = state.anyTranslated ? 'translating' : 'pending'
      placeholder.updatedAt = Date.now()
    }

    function appendPiece(piece) {
      if (!piece) return
      state.translated = state.translated ? `${state.translated}\n\n${piece}` : piece
    }

    function pump() {
      if (state.pumping) return state.pumping
      state.pumping = (async () => {
        while (state.queue.length && !state.failed) {
          const chunk = state.queue.shift()
          try {
            const result = await translatorImpl.incoming(chunk)
            if (result.translated) {
              appendPiece(result.text)
              state.anyTranslated = true
            } else {
              appendPiece(chunk.trim())
            }
            syncPlaceholder()
            emit(session.id, {
              type: 'translation.delta',
              sessionId: session.id,
              messageId: placeholder.id,
              textZh: state.translated,
              status: 'translating',
            })
          } catch (error) {
            state.failed = true
            state.error = error instanceof TranslationError ? (error.details || []).slice(0, 2).join('; ') : error?.message || String(error)
            state.queue.length = 0
            log.warn?.('[translate] streaming chunk failed:', error?.message || error)
            break
          }
        }
      })().finally(() => {
        state.pumping = null
      })
      return state.pumping
    }

    function drainStable() {
      if (!enabled || state.finalized || state.failed) return
      while (true) {
        const next = takeStableMarkdownChunk(state.rawText, state.cursor)
        if (!next) break
        state.cursor = next.nextCursor
        const chunk = next.chunk.trim()
        if (chunk) state.queue.push(chunk)
      }
      if (state.queue.length) void pump()
    }

    function push(delta) {
      if (state.finalized) return
      const text = String(delta ?? '')
      if (!text) return
      state.rawText += text
      drainStable()
    }

    async function settle(finalMessage, status, errorMessage) {
      finalMessage.textZh = status === 'translated' ? state.translated || null : null
      finalMessage.translationStatus = status
      if (errorMessage) finalMessage.translationError = errorMessage
      emit(session.id, {
        type: 'translation.completed',
        sessionId: session.id,
        messageId: finalMessage.id,
        textZh: finalMessage.textZh,
        status,
        error: errorMessage || null,
      })
      session.updatedAt = Date.now()
      if (session.status === 'completed' || session.status === 'translating_output') session.status = 'idle'
      store.persist()
      emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
      emit(session.id, { type: 'message.updated', sessionId: session.id, message: finalMessage })
    }

    return {
      push,
      async finalize(finalMessage) {
        if (state.finalized) return
        state.finalized = true
        if (!enabled || finalMessage.status !== 'completed' || !finalMessage.textEn) {
          await settle(finalMessage, 'skipped')
          return
        }

        finalMessage.textZh = state.translated || null
        finalMessage.translationStatus = 'translating'
        emit(session.id, { type: 'translation.started', sessionId: session.id, messageId: finalMessage.id })

        try {
          while (state.queue.length && !state.failed) await pump()
          if (state.pumping) await state.pumping

          if (!state.failed) {
            if (state.rawText !== finalMessage.textEn) {
              // Block layout differed from the streamed delta concatenation; translate the final text as a whole.
              const whole = await translatorImpl.incoming(finalMessage.textEn)
              if (whole.translated) {
                state.translated = whole.text
                state.anyTranslated = true
              } else {
                state.translated = ''
              }
            } else {
              const tail = finalMessage.textEn.slice(state.cursor).trim()
              if (tail) {
                const result = await translatorImpl.incoming(tail)
                if (result.translated) {
                  appendPiece(result.text)
                  state.anyTranslated = true
                } else {
                  appendPiece(tail)
                }
              }
            }
          }

          if (state.failed) {
            await settle(finalMessage, 'failed', state.error || '翻译服务暂不可用')
          } else if (state.anyTranslated && state.translated) {
            await settle(finalMessage, 'translated')
          } else {
            await settle(finalMessage, 'skipped')
          }
        } catch (error) {
          const message = error instanceof TranslationError ? (error.details || []).slice(0, 2).join('; ') : error?.message || String(error)
          log.warn?.('[translate] assistant translation failed:', message)
          await settle(finalMessage, 'failed', message)
        }
      },
    }
  }

  async function translateAssistantMessage(session, message) {
    if (message.status !== 'completed' || !message.textEn) {
      message.translationStatus = 'skipped'
      return
    }
    if (settings.translateOutput === false) {
      message.translationStatus = 'skipped'
      return
    }
    message.translationStatus = 'translating'
    session.updatedAt = Date.now()
    emit(session.id, { type: 'translation.started', sessionId: session.id, messageId: message.id })
    store.persist()
    try {
      const result = await translatorImpl.incoming(message.textEn)
      if (result.translated) {
        message.textZh = result.text
        message.translationStatus = 'translated'
      } else {
        message.textZh = null
        message.translationStatus = 'skipped'
      }
      emit(session.id, {
        type: 'translation.completed',
        sessionId: session.id,
        messageId: message.id,
        textZh: message.textZh,
        status: message.translationStatus,
      })
    } catch (error) {
      message.translationStatus = 'failed'
      message.translationError = error instanceof TranslationError ? (error.details || []).slice(0, 2).join('; ') : error.message
      emit(session.id, {
        type: 'translation.completed',
        sessionId: session.id,
        messageId: message.id,
        textZh: null,
        status: 'failed',
        error: message.translationError,
      })
      log.warn?.('[translate] assistant translation failed:', error.message)
    }
    session.updatedAt = Date.now()
    if (session.status === 'completed' || session.status === 'translating_output') session.status = 'idle'
    store.persist()
    emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
    emit(session.id, { type: 'message.updated', sessionId: session.id, message })
  }

  async function startTurn(session, rawText) {
    if (activeTurns.has(session.id) || session.status === 'running' || session.status === 'translating_input' || session.status === 'cancelling') {
      const error = new Error('A turn is already running in this session.')
      error.statusCode = 409
      throw error
    }
    if (!isSafeCwd(session.cwd)) {
      const error = new Error(`Workspace is not an accessible WSL directory: ${session.cwd}`)
      error.statusCode = 400
      throw error
    }
    const text = String(rawText ?? '').trim()
    if (!text) {
      const error = new Error('Message is empty.')
      error.statusCode = 400
      throw error
    }
    if (text.length > 60_000) {
      const error = new Error('Message is too long (max 60000 characters).')
      error.statusCode = 413
      throw error
    }

    session.status = 'translating_input'
    emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
    store.persist()

    let textEn = text
    let translationStatus = 'original'
    // Keep a leading Claude Code slash command verbatim; only translate its arguments.
    const slashCommand = /^(\/[A-Za-z0-9:_-]+)(?:\s+([\s\S]*))?$/.exec(text)
    const translationTarget = slashCommand ? (slashCommand[2] || '') : text
    const needsTranslation = settings.translateInput !== false && Boolean(translationTarget) && requiresOutgoingTranslation(translationTarget)
    if (needsTranslation) {
      try {
        const translated = await translatorImpl.outgoing(translationTarget)
        if (!translated.translated || !translated.text) throw new Error('empty translation')
        textEn = slashCommand ? `${slashCommand[1]} ${translated.text}` : translated.text
        translationStatus = 'translated'
      } catch (error) {
        session.status = 'idle'
        store.persist()
        emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
        const wrapped = new Error(`Input translation failed, nothing was sent to Claude: ${error.message}`)
        wrapped.statusCode = 502
        throw wrapped
      }
    }

    const now = Date.now()
    const userMessageUuid = crypto.randomUUID()
    const userMessage = {
      id: createId('msg'),
      role: 'user',
      createdAt: now,
      textZh: text,
      textEn,
      translationStatus,
      uuid: userMessageUuid,
    }
    const assistantMessage = {
      id: createId('msg'),
      role: 'assistant',
      createdAt: now,
      updatedAt: now,
      status: 'streaming',
      textEn: '',
      textZh: null,
      translationStatus: 'pending',
      blocks: [],
      tools: [],
      permissions: [],
      telemetry: [],
      usage: null,
      costUsd: null,
      durationMs: null,
      error: null,
      userMessageUuid,
    }
    session.messages.push(userMessage, assistantMessage)
    autoTitle(session, userMessage)
    session.status = 'running'
    session.updatedAt = now
    store.persist()
    emit(session.id, { type: 'message.created', sessionId: session.id, message: userMessage })
    emit(session.id, { type: 'message.created', sessionId: session.id, message: assistantMessage })
    emit(session.id, { type: 'session.status', sessionId: session.id, status: 'running' })

    const isResume = Boolean(session.claudeSessionId)
    const cliSessionId = isResume ? '' : crypto.randomUUID()
    const turn = { cancelled: false, run: null, assistantMessageId: assistantMessage.id }
    const streamTranslator = createStreamTranslator(session, assistantMessage)
    activeTurns.set(session.id, turn)

    const runPromise = bridgeImpl.runTurn({
      prompt: textEn,
      messageId: assistantMessage.id,
      userMessageUuid,
      cwd: session.cwd,
      model: session.model || '',
      effort: session.effort || settings.effort || 'high',
      fastMode: session.fastMode ?? settings.fastMode ?? false,
      ultracode: session.ultracode ?? settings.ultracode ?? false,
      permissionMode: session.permissionMode || 'manual',
      resumeSessionId: session.claudeSessionId || '',
      sessionId: cliSessionId,
      sdk: { ...(settings.sdk || {}), ...(session.sdk || {}) },
      onEvent: (event) => {
        if (event.type === 'assistant.completed') return
        if (event.type === 'assistant.delta') streamTranslator.push(event.text)
        if (event.type === 'permission.request') {
          if (!Array.isArray(assistantMessage.permissions)) assistantMessage.permissions = []
          assistantMessage.permissions.push({
            id: event.requestId,
            requestId: event.requestId,
            toolName: event.toolName,
            input: event.input || {},
            title: event.title || null,
            displayName: event.displayName || null,
            description: event.description || null,
            decisionReason: event.decisionReason || null,
            blockedPath: event.blockedPath || null,
            mcpServer: event.mcpServer || null,
            suggestions: event.suggestions || [],
            defaultToNo: Boolean(event.defaultToNo),
            suppressAlwaysAllowRule: Boolean(event.suppressAlwaysAllowRule),
            autoModeUnchecked: Boolean(event.autoModeUnchecked),
            toolUseID: event.toolUseID || null,
            status: 'pending',
            createdAt: event.createdAt || Date.now(),
          })
          store.persist()
          emit(session.id, { ...event, sessionId: session.id })
          return
        }
        if (event.type === 'permission.resolved') {
          const permission = (assistantMessage.permissions || []).find((item) => item.requestId === event.requestId)
          if (permission) {
            permission.status = event.behavior === 'allow' ? 'allowed' : 'denied'
            permission.message = event.message || null
            permission.resolvedAt = Date.now()
          }
          store.persist()
          emit(session.id, { ...event, sessionId: session.id })
          return
        }
        if (event.type === 'claude.init') {
          if (event.model && session.modelActual !== event.model) {
            session.modelActual = event.model
            session.updatedAt = Date.now()
            store.persist()
          }
          emit(session.id, { ...event, sessionId: session.id, modelActual: session.modelActual || event.model || null })
          return
        }
        if (!CORE_EVENT_TYPES.has(event.type)) {
          if (!Array.isArray(assistantMessage.telemetry)) assistantMessage.telemetry = []
          assistantMessage.telemetry.push(event)
          if (assistantMessage.telemetry.length > MAX_TELEMETRY_EVENTS) {
            assistantMessage.telemetry.splice(0, assistantMessage.telemetry.length - MAX_TELEMETRY_EVENTS)
          }
        }
        emit(session.id, { ...event, sessionId: session.id })
      },
      onStderr: (chunk) => {
        const tail = String(chunk || '').trim()
        if (tail) emit(session.id, { type: 'claude.stderr', sessionId: session.id, messageId: assistantMessage.id, text: tail.slice(-400) })
      },
    })
    turn.run = runPromise

    // Background completion handler; HTTP response already returned to the UI.
    ;(async () => {
      try {
        const result = await runPromise.done
        const index = session.messages.findIndex((message) => message.id === assistantMessage.id)
        const previous = index >= 0 ? session.messages[index] : null
        const finalMessage = result.message
        if (previous) {
          finalMessage.permissions = previous.permissions || []
          finalMessage.telemetry = previous.telemetry || []
          finalMessage.userMessageUuid = previous.userMessageUuid || userMessageUuid
          finalMessage.textZh = previous.textZh || null
          finalMessage.translationStatus = previous.translationStatus || 'pending'
        }
        if (index >= 0) session.messages[index] = finalMessage
        if (finalMessage.claudeSessionId) session.claudeSessionId = finalMessage.claudeSessionId
        if (result.sessionId) session.claudeSessionId = result.sessionId
        if (turn.cancelled) finalMessage.status = 'cancelled'

        session.status = finalMessage.status === 'error' ? 'error' : finalMessage.status === 'cancelled' ? 'cancelled' : 'completed'
        session.updatedAt = Date.now()
        store.persist()
        emit(session.id, { type: 'assistant.completed', sessionId: session.id, messageId: finalMessage.id, message: finalMessage })
        emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })

        if (finalMessage.status === 'completed') {
          session.status = 'translating_output'
          emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
          await streamTranslator.finalize(finalMessage)
        } else {
          session.status = 'idle'
          session.updatedAt = Date.now()
          store.persist()
          emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
        }
      } catch (error) {
        log.error?.('[turn] unexpected completion error:', error)
        const index = session.messages.findIndex((message) => message.id === assistantMessage.id)
        const failed = index >= 0 ? session.messages[index] : assistantMessage
        failed.status = 'error'
        failed.error = error.message
        failed.translationStatus = 'skipped'
        failed.updatedAt = Date.now()
        session.status = 'idle'
        session.updatedAt = Date.now()
        store.persist()
        emit(session.id, { type: 'assistant.completed', sessionId: session.id, messageId: failed.id, message: failed })
        emit(session.id, { type: 'session.status', sessionId: session.id, status: 'idle' })
      } finally {
        activeTurns.delete(session.id)
      }
    })()

    return { userMessage, assistantMessage, assistantMessageId: assistantMessage.id }
  }

  async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      total += chunk.length
      if (total > maxBytes) {
        const error = new Error('Request body too large')
        error.statusCode = 413
        throw error
      }
      chunks.push(chunk)
    }
    if (!chunks.length) return {}
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      const error = new Error('Invalid JSON body')
      error.statusCode = 400
      throw error
    }
  }

  function sendJson(res, status, data) {
    const body = JSON.stringify(data)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(body)
  }

  function sendError(res, error) {
    const status = error.statusCode || 500
    if (status >= 500) log.error?.('[api]', error)
    sendJson(res, status, { ok: false, error: error.message || 'Internal error' })
  }

  function openSse(req, res, sessionId) {
    const requestUrl = new URL(req.url || '/', 'http://localhost')
    const lastId = Number(req.headers['last-event-id'] || requestUrl.searchParams.get('since') || 0) || 0
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write(': connected\n\n')
    const send = (event) => {
      res.write(`id: ${event.id}\n`)
      res.write(`event: message\n`)
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    }
    if (lastId > 0) {
      for (const event of bus.eventsAfter(sessionId, lastId)) send(event)
    }
    const unsubscribe = bus.subscribe(sessionId, send)
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000)
    const cleanup = () => {
      clearInterval(heartbeat)
      unsubscribe()
      sseClients.delete(res)
    }
    sseClients.add(res)
    req.on('close', cleanup)
    res.on('error', cleanup)
  }

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname)
    if (rel === '/' || rel === '') rel = '/index.html'
    const normalized = path.posix.normalize(rel)
    if (normalized.includes('..')) {
      res.writeHead(400)
      return res.end('Bad path')
    }
    let filePath = path.join(distDir, normalized.replace(/^\/+/, ''))
    if (!filePath.startsWith(distDir)) {
      res.writeHead(400)
      return res.end('Bad path')
    }
    try {
      let stat = await fsp.stat(filePath)
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html')
        stat = await fsp.stat(filePath)
      }
      const data = await fsp.readFile(filePath)
      const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
      res.writeHead(200, {
        'content-type': type,
        'cache-control': normalized.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff',
      })
      return res.end(data)
    } catch {
      // SPA fallback for client-side routes.
      if (!path.extname(normalized)) {
        try {
          const html = await fsp.readFile(path.join(distDir, 'index.html'))
          res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' })
          return res.end(html)
        } catch {
          // Fall through to build hint.
        }
      }
      res.writeHead(404, { 'content-type': MIME['.html'] })
      return res.end('<!doctype html><meta charset="utf-8"><title>Claude ZH 2.0</title><body style="font-family:system-ui;padding:40px;background:#faf7f2;color:#2b241e"><h1>Claude ZH 2.0</h1><p>Frontend build missing. Run <code>pnpm --dir v2 build</code> first.</p></body>')
    }
  }

  async function handleApi(req, res, url) {
    const { pathname } = url
    const method = req.method || 'GET'

    if (pathname === '/api/ping' && method === 'GET') {
      return sendJson(res, 200, { ok: true, service: 'claude-zh-v2', version: V2_VERSION })
    }
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, await probeHealth({ force: url.searchParams.get('force') === '1' }))
    }

    // ---------- Desktop channel (legacy Claude Desktop automation on :99) ----------
    if (pathname === '/api/desktop/status' && method === 'GET') {
      const status = await desktopImpl.pingLegacy()
      return sendJson(res, 200, { ok: true, ...status })
    }
    if (pathname === '/api/desktop/ensure' && method === 'POST') {
      const status = await desktopImpl.ensureLegacy()
      return sendJson(res, 200, { ok: Boolean(status.ready), ...status })
    }
    if (pathname === '/api/desktop/services' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = body.action === 'start' ? 'start' : 'stop'
      const waitStatus = async (predicate, timeoutMs) => {
        const deadline = Date.now() + timeoutMs
        let last = await desktopImpl.pingLegacy()
        while (!predicate(last) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 450))
          last = await desktopImpl.pingLegacy()
        }
        return last
      }
      let status
      if (action === 'stop') {
        desktopImpl.stopWslServices?.()
        status = await waitStatus((s) => !s.vncOk && !s.sseOk && !s.controlOk, 6000)
      } else {
        desktopImpl.startWslServices?.()
        status = await waitStatus((s) => s.vncOk && s.sseOk && s.controlOk, 20000)
      }
      const settled = action === 'stop'
        ? !status.vncOk && !status.sseOk && !status.controlOk
        : status.vncOk && status.sseOk && status.controlOk
      return sendJson(res, 200, { ok: settled, action, status })
    }
    if (pathname === '/api/desktop/events' && method === 'GET') {
      desktopImpl.relayEvents(req, res)
      return
    }
    if (pathname === '/api/desktop/sessions' && method === 'GET') {
      const params = new URLSearchParams()
      for (const key of ['refresh', 'force', 'local']) {
        const value = url.searchParams.get(key)
        if (value) params.set(key, value)
      }
      const qs = params.toString()
      const result = await desktopImpl.proxy(`/api/sessions${qs ? `?${qs}` : ''}`, { timeoutMs: 45_000 })
      return sendJson(res, result.status, result.data)
    }
    if (pathname === '/api/desktop/sessions/select' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await desktopImpl.proxy('/api/sessions/select', { method: 'POST', body, timeoutMs: 90_000 })
      return sendJson(res, result.status, result.data)
    }
    const desktopMessagesMatch = pathname.match(/^\/api\/desktop\/sessions\/([^/]+)\/messages$/)
    if (desktopMessagesMatch && method === 'GET') {
      const uuid = decodeURIComponent(desktopMessagesMatch[1])
      if (!uuid || uuid.includes('/')) return sendJson(res, 400, { ok: false, error: 'invalid session id' })
      const params = new URLSearchParams()
      for (const key of ['refresh', 'force']) {
        const value = url.searchParams.get(key)
        if (value) params.set(key, value)
      }
      const qs = params.toString()
      const result = await desktopImpl.proxy(`/api/sessions/${encodeURIComponent(uuid)}/messages${qs ? `?${qs}` : ''}`, { timeoutMs: 60_000 })
      return sendJson(res, result.status, result.data)
    }
    if (pathname === '/api/desktop/send' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await desktopImpl.proxy('/api/send', { method: 'POST', body, timeoutMs: 180_000 })
      return sendJson(res, result.status, result.data)
    }
    if (pathname === '/api/desktop/new-chat' && method === 'POST') {
      const result = await desktopImpl.proxy('/api/x99-new-chat', { method: 'POST', body: {}, timeoutMs: 60_000 })
      return sendJson(res, result.status, result.data)
    }
    const desktopActionMatch = pathname.match(/^\/api\/desktop\/action\/([^/]+)$/)
    if (desktopActionMatch && (method === 'POST' || method === 'GET')) {
      const name = decodeURIComponent(desktopActionMatch[1])
      const target = desktopImpl.actionPath(name)
      if (!target) return sendJson(res, 404, { ok: false, error: 'Unknown desktop action' })
      const params = new URLSearchParams()
      for (const key of ['engine', 't', 'mode', 'refresh']) {
        const value = url.searchParams.get(key)
        if (value) params.set(key, value)
      }
      const qs = params.toString()
      const body =
        method === 'POST'
          ? await readJsonBody(req, name === 'live-ocr' ? 20 * 1024 * 1024 : MAX_BODY_BYTES)
          : undefined
      const actionTimeouts = {
        'ocr-read': 300_000,
        'env-check': 120_000,
        'env-init': 240_000,
        'device-reset': 240_000,
        'ai-topic': 60_000,
        'open-wsl-chrome': 45_000,
        'close-wsl-chrome': 30_000,
        'x99-meta': 20_000,
        'x99-mode': 25_000,
        'x99-rename': 35_000,
        'x99-delete': 35_000,
        'a11y-mode': 45_000,
      }
      const coreOnlyActions = new Set(['env-check', 'open-wsl-chrome', 'close-wsl-chrome'])
      const useCoreProxy = coreOnlyActions.has(name) && typeof desktopImpl.coreProxy === 'function'
      const result = useCoreProxy
        ? await desktopImpl.coreProxy(`${target}${qs ? `?${qs}` : ''}`, {
            method,
            body,
            timeoutMs: actionTimeouts[name] || 120_000,
          })
        : await desktopImpl.proxy(`${target}${qs ? `?${qs}` : ''}`, {
            method,
            body,
            timeoutMs: actionTimeouts[name] || 120_000,
          })
      return sendJson(res, result.status, result.data)
    }
    if (pathname === '/api/claude/models' && method === 'GET') {
      const catalog = await filesImpl.readModelCatalog()
      const support = await getFastModeSupport()
      if (support) {
        const fastIds = new Set(support.modelIds)
        catalog.models = catalog.models.map((model) => ({ ...model, supportsFastMode: fastIds.has(model.id) }))
        catalog.fastModeSource = 'sdk-supported-models'
      } else {
        catalog.fastModeSource = catalog.models.some((model) => model.supportsFastMode) ? 'cli-catalog' : null
      }
      return sendJson(res, 200, { ok: true, ...catalog })
    }
    if (pathname === '/api/claude/commands' && method === 'GET') {
      const cwd = url.searchParams.get('cwd') || settings.defaultCwd || '/home/claude'
      if (!isSafeCwd(cwd)) return sendJson(res, 400, { ok: false, error: 'Invalid workspace path' })
      try {
        const record = await getSlashCommands(cwd, { refresh: url.searchParams.get('refresh') === '1' })
        return sendJson(res, 200, { ok: true, ...record })
      } catch (error) {
        return sendJson(res, error.statusCode || 502, { ok: false, error: error.message || String(error) })
      }
    }

    if (pathname === '/api/claude/sessions' && method === 'GET') {
      const sessions = await claudeSessionsImpl.listSessions({
        dir: url.searchParams.get('dir') || undefined,
        limit: url.searchParams.get('limit') || 60,
        offset: url.searchParams.get('offset') || 0,
        includeWorktrees: url.searchParams.get('includeWorktrees') !== '0',
        includeProgrammatic: url.searchParams.get('includeProgrammatic') !== '0',
      })
      return sendJson(res, 200, { ok: true, sessions })
    }
    if (pathname === '/api/claude/sessions/usage' && method === 'GET') {
      const usage = await claudeSessionsImpl.readUsageStats({
        recent: url.searchParams.get('recent') === '1',
        entrypoint: url.searchParams.get('entrypoint') || undefined,
        excludeInternal: url.searchParams.has('excludeInternal') ? url.searchParams.get('excludeInternal') === '1' : undefined,
      })
      return sendJson(res, 200, { ok: true, usage })
    }
    const claudeSessionActionMatch = pathname.match(/^\/api\/claude\/sessions\/([^/]+)\/(messages|fork|rename|tag|archive|unarchive|info)$/)
    if (claudeSessionActionMatch) {
      const cliSessionId = decodeURIComponent(claudeSessionActionMatch[1])
      const action = claudeSessionActionMatch[2]
      if (action === 'info' && method === 'GET') {
        const session = await claudeSessionsImpl.getSessionInfo(cliSessionId, { dir: url.searchParams.get('dir') || undefined })
        return sendJson(res, 200, { ok: true, session })
      }
      if (action === 'messages' && method === 'GET') {
        const messages = await claudeSessionsImpl.getSessionMessages(cliSessionId, {
          dir: url.searchParams.get('dir') || undefined,
          limit: url.searchParams.get('limit') || 80,
          offset: url.searchParams.get('offset') || 0,
          includeSystemMessages: url.searchParams.get('includeSystemMessages') === '1',
        })
        return sendJson(res, 200, { ok: true, messages })
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        if (action === 'fork') {
          const result = await claudeSessionsImpl.forkSession(cliSessionId, {
            dir: body.dir,
            upToMessageId: body.upToMessageId,
            title: body.title,
          })
          return sendJson(res, 200, { ok: true, sessionId: result?.sessionId || null, result })
        }
        if (action === 'rename') {
          const result = await claudeSessionsImpl.renameSession(cliSessionId, body.title, { dir: body.dir })
          return sendJson(res, 200, { ok: true, ...result })
        }
        if (action === 'tag') {
          const result = await claudeSessionsImpl.tagSession(cliSessionId, body.tag, { dir: body.dir })
          return sendJson(res, 200, { ok: true, ...result })
        }
        if (action === 'archive') {
          const result = await claudeSessionsImpl.archiveSession(cliSessionId, { dir: body.dir })
          return sendJson(res, 200, { ok: true, ...result })
        }
        if (action === 'unarchive') {
          const result = await claudeSessionsImpl.unarchiveSession(cliSessionId, { dir: body.dir })
          return sendJson(res, 200, { ok: true, ...result })
        }
      }
    }
    const claudeSessionMatch = pathname.match(/^\/api\/claude\/sessions\/([^/]+)$/)
    if (claudeSessionMatch) {
      const cliSessionId = decodeURIComponent(claudeSessionMatch[1])
      if (method === 'DELETE') {
        const result = await claudeSessionsImpl.deleteSession(cliSessionId, { dir: url.searchParams.get('dir') || undefined })
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (method === 'GET') {
        const session = await claudeSessionsImpl.getSessionInfo(cliSessionId, { dir: url.searchParams.get('dir') || undefined })
        return sendJson(res, 200, { ok: true, session })
      }
    }

    if (pathname === '/api/terminal/open' && method === 'POST') {
      const body = await readJsonBody(req)
      const session = body.sessionId ? store.getSession(body.sessionId) : null
      const cwd = session?.cwd || body.cwd || settings.defaultCwd || '/home/claude'
      try {
        const opened = openTerminal({ cwd, distro: settings.distro || DEFAULT_DISTRO })
        return sendJson(res, 200, { ok: true, ...opened })
      } catch (error) {
        error.statusCode = error.statusCode || 400
        throw error
      }
    }

    if (pathname === '/api/settings' && method === 'GET') {
      return sendJson(res, 200, { ok: true, settings: publicSettings(settings), translation: await translatorImpl.describe() })
    }
    if (pathname === '/api/settings' && method === 'PATCH') {
      const patch = await readJsonBody(req)
      if (patch.cwd !== undefined) patch.cwd = undefined
      if (patch.sdk !== undefined) {
        try {
          patch.sdk = normalizeSdkOptions(patch.sdk, { strict: true })
        } catch (error) {
          error.statusCode = 400
          throw error
        }
      }
      settings = store.updateSettings(patch)
      bridgeImpl.updateConfig({ distro: settings.distro, claudeBin: settings.claudeBin })
      filesImpl.setDistro(settings.distro)
      claudeSessionsImpl.setDistro?.(settings.distro)
      emit(null, { type: 'settings.updated', settings: publicSettings(settings) })
      return sendJson(res, 200, { ok: true, settings: publicSettings(settings) })
    }

    if (pathname === '/api/sdk/capabilities' && method === 'GET') {
      const cwd = url.searchParams.get('cwd') || settings.defaultCwd || '/home/claude'
      if (!isSafeCwd(cwd)) return sendJson(res, 400, { ok: false, error: 'Invalid workspace path' })
      if (typeof bridgeImpl.inspectSdk !== 'function') {
        return sendJson(res, 501, { ok: false, error: 'SDK inspection requires the official Agent SDK bridge.' })
      }
      const methodsParam = url.searchParams.get('methods')
      const methods = methodsParam ? methodsParam.split(',').map((item) => item.trim()).filter(Boolean) : SDK_INSPECT_METHODS
      const invalid = methods.filter((method) => !SDK_INSPECT_METHODS.includes(method))
      if (invalid.length) {
        return sendJson(res, 400, { ok: false, error: `Unsupported inspection methods: ${invalid.join(', ')}` })
      }
      const result = await bridgeImpl.inspectSdk({ cwd, sdk: settings.sdk, methods })
      return sendJson(res, 200, { ok: true, ...result })
    }

    if (pathname === '/api/sdk/control' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = String(body.action || '')
      if (!SDK_CONTROL_METHODS.has(action)) {
        return sendJson(res, 400, { ok: false, error: `Unsupported SDK control method: ${action}` })
      }
      const args = body.args === undefined ? [] : body.args
      if (!Array.isArray(args)) return sendJson(res, 400, { ok: false, error: 'args must be an array' })
      const session = body.sessionId ? store.getSession(String(body.sessionId)) : null
      if (body.sessionId && !session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const active = session ? activeTurns.get(session.id) : null
      let payload = args

      try {
        if (session && action === 'setModel') {
          const model = String(args[0] ?? '')
          store.updateSession(session.id, { model })
          if (!active) {
            emit(session.id, { type: 'session.updated', session })
            return sendJson(res, 200, { ok: true, deferred: true, session })
          }
        }
        if (session && action === 'setPermissionMode') {
          const next = normalizePermissionMode(args[0])
          if (!PERMISSION_MODES.includes(next)) return sendJson(res, 400, { ok: false, error: 'Invalid permission mode.' })
          payload = [next]
          store.updateSession(session.id, { permissionMode: next })
          if (!active) {
            emit(session.id, { type: 'session.updated', session })
            return sendJson(res, 200, { ok: true, deferred: true, session })
          }
        }
        if (action === 'setMaxThinkingTokens') {
          const nextSdk = normalizeSdkOptions({ ...(settings.sdk || {}), maxThinkingTokens: args[0] ?? null }, { strict: true })
          settings = store.updateSettings({ sdk: nextSdk })
          emit(null, { type: 'settings.updated', settings: publicSettings(settings) })
          if (!active) {
            return sendJson(res, 200, { ok: true, deferred: true, settings: publicSettings(settings) })
          }
        }
        if (action === 'interrupt' && !active) {
          return sendJson(res, 200, { ok: true, interrupted: false })
        }
        if (action === 'rewindFiles' && !active) {
          if (!session) return sendJson(res, 400, { ok: false, error: 'rewindFiles 需要选择带 Claude 会话历史的工作台会话。' })
          if (!session.claudeSessionId) return sendJson(res, 400, { ok: false, error: '当前工作台会话还没有 Claude 会话 ID，无法回滚。' })
          if (typeof bridgeImpl.rewindFiles !== 'function') return sendJson(res, 501, { ok: false, error: 'SDK controls require the official Agent SDK bridge.' })
          const uuid = String(args[0] || '')
          const options = args[1] && typeof args[1] === 'object' && !Array.isArray(args[1]) ? args[1] : {}
          result = await bridgeImpl.rewindFiles({
            cwd: session.cwd,
            sdk: { ...(settings.sdk || {}), ...(session.sdk || {}) },
            sessionId: session.claudeSessionId,
            userMessageUuid: uuid,
            dryRun: Boolean(options.dryRun),
          })
          emit(session.id, { type: 'session.updated', session })
          return sendJson(res, 200, { ok: true, action, result, session })
        }

        let result
        if (active) {
          if (typeof active.run?.control !== 'function') {
            return sendJson(res, 501, { ok: false, error: 'Active turn does not support SDK controls.' })
          }
          result = await active.run.control(action, payload)
        } else {
          if (action === 'setModel' || action === 'setPermissionMode' || action === 'setMaxThinkingTokens') {
            return sendJson(res, 200, { ok: true, deferred: true, session })
          }
          if (typeof bridgeImpl.callSdkMethod !== 'function') {
            return sendJson(res, 501, { ok: false, error: 'SDK controls require the official Agent SDK bridge.' })
          }
          const cwd = session?.cwd || body.cwd || settings.defaultCwd || '/home/claude'
          if (!isSafeCwd(cwd)) return sendJson(res, 400, { ok: false, error: 'Invalid workspace path' })
          result = await bridgeImpl.callSdkMethod({ cwd, sdk: settings.sdk, method: action, args: payload })
        }
        if (session) emit(session.id, { type: 'session.updated', session })
        return sendJson(res, 200, { ok: true, action, result, ...(session ? { session } : {}) })
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error?.message || String(error) })
      }
    }

    if (pathname === '/api/sessions' && method === 'GET') {
      return sendJson(res, 200, { ok: true, sessions: store.listSessions() })
    }
    if (pathname === '/api/sessions' && method === 'POST') {
      const body = await readJsonBody(req)
      const cwd = body.cwd || settings.defaultCwd || '/home/claude'
      if (!isSafeCwd(cwd)) throw Object.assign(new Error('Invalid workspace path'), { statusCode: 400 })
      const session = store.createSession({
        title: body.title,
        cwd,
        model: body.model !== undefined ? String(body.model) : settings.model,
        effort: body.effort || settings.effort,
        fastMode: typeof body.fastMode === 'boolean' ? body.fastMode : Boolean(settings.fastMode),
        ultracode: typeof body.ultracode === 'boolean' ? body.ultracode : Boolean(settings.ultracode),
        permissionMode: body.permissionMode || settings.permissionMode,
      })
      emit(session.id, { type: 'session.created', session })
      return sendJson(res, 201, { ok: true, session })
    }

    const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/)
    if (sessionMatch) {
      const session = store.getSession(sessionMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      if (method === 'GET') return sendJson(res, 200, { ok: true, session })
      if (method === 'PATCH') {
        const body = await readJsonBody(req)
        if (body.cwd !== undefined && !isSafeCwd(body.cwd)) throw Object.assign(new Error('Invalid workspace path'), { statusCode: 400 })
        if (body.permissionMode !== undefined && !PERMISSION_MODES.includes(body.permissionMode)) {
          throw Object.assign(new Error('Invalid permission mode'), { statusCode: 400 })
        }
        if (body.effort !== undefined && !EFFORT_LEVELS.includes(body.effort)) {
          throw Object.assign(new Error('Invalid effort level'), { statusCode: 400 })
        }
        if (body.fastMode !== undefined && typeof body.fastMode !== 'boolean') {
          throw Object.assign(new Error('fastMode must be a boolean'), { statusCode: 400 })
        }
        if (body.ultracode !== undefined && typeof body.ultracode !== 'boolean') {
          throw Object.assign(new Error('ultracode must be a boolean'), { statusCode: 400 })
        }
        if (body.sdk !== undefined) {
          try {
            body.sdk = normalizeSdkOptions(body.sdk, { strict: true })
          } catch (error) {
            error.statusCode = 400
            throw error
          }
        }
        const patch = {}
        if (body.title !== undefined) patch.title = sanitizeTitle(body.title) || session.title
        if (body.cwd !== undefined) {
          patch.cwd = body.cwd
          if (body.cwd !== session.cwd) patch.claudeSessionId = null
        }
        if (body.model !== undefined) patch.model = String(body.model)
        if (body.effort !== undefined) patch.effort = body.effort
        if (body.fastMode !== undefined) patch.fastMode = body.fastMode
        if (body.ultracode !== undefined) patch.ultracode = body.ultracode
        if (body.permissionMode !== undefined) patch.permissionMode = body.permissionMode
        if (body.sdk !== undefined) patch.sdk = body.sdk
        const updated = store.updateSession(session.id, patch)
        emit(session.id, { type: 'session.updated', session: updated })
        return sendJson(res, 200, { ok: true, session: updated })
      }
      if (method === 'DELETE') {
        const active = activeTurns.get(session.id)
        if (active) active.run?.cancel?.()
        activeTurns.delete(session.id)
        store.deleteSession(session.id)
        return sendJson(res, 200, { ok: true })
      }
    }

    const eventsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/events$/)
    if (eventsMatch && method === 'GET') {
      const session = store.getSession(eventsMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      return openSse(req, res, session.id)
    }

    const messagesMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/)
    if (messagesMatch && method === 'POST') {
      const session = store.getSession(messagesMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const body = await readJsonBody(req)
      const started = await startTurn(session, body.text)
      return sendJson(res, 202, { ok: true, ...started })
    }

    const forkMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/fork$/)
    if (forkMatch && method === 'POST') {
      const session = store.getSession(forkMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      if (activeTurns.has(session.id)) {
        return sendJson(res, 409, { ok: false, error: '当前会话正在执行，请等待完成后再分叉。' })
      }
      const body = await readJsonBody(req)
      const targetId = typeof body.messageId === 'string' ? body.messageId.trim() : ''
      const messages = Array.isArray(session.messages) ? session.messages : []
      let cutoff = messages.length - 1
      if (targetId) {
        const idx = messages.findIndex((msg) => msg.id === targetId)
        if (idx < 0) return sendJson(res, 404, { ok: false, error: '未找到要分叉的目标消息' })
        cutoff = idx
      }
      const clonedMessages = JSON.parse(JSON.stringify(messages.slice(0, cutoff + 1)))
      const targetMsg = messages[cutoff] || null
      const lastAssistantIdx = (() => {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.role === 'assistant') return i
        }
        return -1
      })()
      const upToMessageId =
        typeof body.upToMessageId === 'string' && body.upToMessageId.trim()
          ? body.upToMessageId.trim()
          : typeof targetMsg?.assistantUuid === 'string' && targetMsg.assistantUuid.trim()
            ? targetMsg.assistantUuid.trim()
            : undefined
      const baseTitle = sanitizeTitle(body.title) || sanitizeTitle(`${session.title || '会话'} · 分叉`) || '分叉会话'
      let forkedClaudeSessionId = null
      let sdkForked = false
      let warning = null
      if (session.claudeSessionId && (upToMessageId || cutoff >= lastAssistantIdx)) {
        try {
          const sdkRes = await claudeSessionsImpl.forkSession(session.claudeSessionId, {
            dir: session.cwd,
            ...(upToMessageId ? { upToMessageId } : {}),
            title: baseTitle,
          })
          if (sdkRes?.sessionId) {
            forkedClaudeSessionId = sdkRes.sessionId
            sdkForked = true
          } else {
            warning = 'SDK 未返回分叉会话 ID，已仅保留本地消息分支。'
          }
        } catch (error) {
          warning = `SDK 会话分叉失败（已仅保留本地消息分支）：${error.message}`
        }
      } else if (session.claudeSessionId) {
        warning = '该历史消息缺少 SDK 消息 UUID，已创建本地消息分支（继续提问将从新上下文开始）。'
      }
      const forked = store.createSession({
        title: baseTitle,
        cwd: session.cwd,
        model: session.model,
        effort: session.effort,
        fastMode: session.fastMode,
        ultracode: session.ultracode,
        permissionMode: session.permissionMode,
      })
      forked.messages = clonedMessages
      forked.claudeSessionId = forkedClaudeSessionId
      forked.status = 'idle'
      forked.updatedAt = Date.now()
      store.persist()
      emit(forked.id, { type: 'session.created', session: forked })
      return sendJson(res, 201, { ok: true, session: forked, sdkForked, ...(warning ? { warning } : {}) })
    }

    const rewindMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/rewind$/)
    if (rewindMatch && method === 'POST') {
      const session = store.getSession(rewindMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      if (activeTurns.has(session.id)) return sendJson(res, 409, { ok: false, error: '当前会话还在执行，请先停止或等待本轮完成后再回滚。' })
      if (!session.claudeSessionId) return sendJson(res, 400, { ok: false, error: '当前会话还没有 Claude 会话 ID，无法回滚。' })
      if (typeof bridgeImpl.rewindFiles !== 'function') {
        return sendJson(res, 501, { ok: false, error: '当前桥接通道不支持 SDK 文件检查点回滚。' })
      }
      const body = await readJsonBody(req)
      const dryRun = Boolean(body.dryRun)
      let targetMessage = null
      let userMessageUuid = typeof body.userMessageUuid === 'string' ? body.userMessageUuid.trim() : ''
      if (body.userMessageId) {
        const found = session.messages.find((message) => message.id === String(body.userMessageId))
        if (found?.role === 'user' && found.uuid) userMessageUuid = found.uuid
        if (found?.role === 'assistant' && found.userMessageUuid) userMessageUuid = found.userMessageUuid
        targetMessage = found || null
      }
      if (!userMessageUuid && targetMessage?.role === 'user' && targetMessage.uuid) userMessageUuid = targetMessage.uuid
      if (!userMessageUuid) return sendJson(res, 400, { ok: false, error: '缺少要回滚到的用户消息 UUID。' })

      const owner = session.messages.find((message) => message.role === 'assistant' && message.userMessageUuid === userMessageUuid) || null
      const assistantTarget = targetMessage?.role === 'assistant' ? targetMessage : owner
      try {
        const result = await bridgeImpl.rewindFiles({
          cwd: session.cwd,
          sdk: { ...(settings.sdk || {}), ...(session.sdk || {}) },
          sessionId: session.claudeSessionId,
          userMessageUuid,
          dryRun,
        })
        if (!result?.canRewind) {
          return sendJson(res, 409, { ok: false, error: result?.error || '没有可用的文件检查点，或检查点已被清理。', result })
        }
        if (!dryRun && assistantTarget) {
          assistantTarget.rewind = {
            status: 'rewound',
            at: Date.now(),
            filesChanged: Array.isArray(result.filesChanged) ? result.filesChanged : [],
            insertions: Number(result.insertions || 0),
            deletions: Number(result.deletions || 0),
          }
          session.updatedAt = Date.now()
          store.persist()
          emit(session.id, { type: 'message.updated', sessionId: session.id, message: assistantTarget })
        }
        return sendJson(res, 200, { ok: true, dryRun, result, ...(assistantTarget ? { message: assistantTarget } : {}) })
      } catch (error) {
        return sendJson(res, error.statusCode || 400, { ok: false, error: error?.message || String(error) })
      }
    }

    const cancelMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/cancel$/)
    if (cancelMatch && method === 'POST') {
      const session = store.getSession(cancelMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const active = activeTurns.get(session.id)
      if (!active) return sendJson(res, 200, { ok: true, cancelled: false })
      active.cancelled = true
      session.status = 'cancelling'
      emit(session.id, { type: 'session.status', sessionId: session.id, status: 'cancelling' })
      active.run?.cancel?.()
      return sendJson(res, 200, { ok: true, cancelled: true })
    }

    const permissionMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/permissions\/([^/]+)$/)
    if (permissionMatch && method === 'POST') {
      const session = store.getSession(permissionMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const active = activeTurns.get(session.id)
      if (!active || typeof active.run?.resolvePermission !== 'function') {
        return sendJson(res, 409, { ok: false, error: 'No active turn with pending permissions.' })
      }
      const body = await readJsonBody(req)
      const decision = {
        behavior: body.behavior === 'allow' ? 'allow' : 'deny',
        alwaysAllow: Boolean(body.alwaysAllow),
        updatedInput: body.updatedInput && typeof body.updatedInput === 'object' ? body.updatedInput : undefined,
        updatedPermissions: Array.isArray(body.updatedPermissions) ? body.updatedPermissions : undefined,
        message: body.message,
        interrupt: Boolean(body.interrupt),
      }
      const result = active.run.resolvePermission(permissionMatch[2], decision)
      if (!result) return sendJson(res, 404, { ok: false, error: 'Permission request not found or already resolved.' })
      return sendJson(res, 200, { ok: true, result })
    }

    if (pathname === '/api/files/workspaces' && method === 'GET') {
      const projects = await filesImpl.listProjects()
      return sendJson(res, 200, {
        ok: true,
        projects,
        defaultCwd: ALLOWED_PROJECTS,
        root: ALLOWED_PROJECTS,
      })
    }
    if (pathname === '/api/files/folders' && method === 'GET') {
      const target = url.searchParams.get('path') || '/home/claude'
      const listing = await filesImpl.listFolders(target)
      return sendJson(res, 200, { ok: true, ...listing })
    }
    if (pathname === '/api/files/folders/search' && method === 'GET') {
      const query = url.searchParams.get('q') || ''
      const root = url.searchParams.get('root') || ALLOWED_PROJECTS
      const limit = Number(url.searchParams.get('limit') || 30)
      const result = await filesImpl.searchFolders(query, { root, limit })
      return sendJson(res, 200, { ok: true, ...result })
    }
    if (pathname === '/api/files/mkdir' && method === 'POST') {
      const body = await readJsonBody(req)
      const created = await filesImpl.createFolder(body.parent || ALLOWED_PROJECTS, body.name)
      return sendJson(res, 201, { ok: true, ...created })
    }
    if (pathname === '/api/files/tree' && method === 'GET') {
      const target = url.searchParams.get('path') || ALLOWED_PROJECTS
      const tree = await filesImpl.listTree(target)
      return sendJson(res, 200, { ok: true, ...tree })
    }
    if (pathname === '/api/files/read' && method === 'GET') {
      const target = url.searchParams.get('path')
      if (!target) return sendJson(res, 400, { ok: false, error: 'path required' })
      const file = await filesImpl.readText(target)
      return sendJson(res, 200, { ok: true, ...file })
    }
    if (pathname === '/api/files/git-diff' && method === 'GET') {
      const requestedSession = url.searchParams.get('sessionId') ? store.getSession(url.searchParams.get('sessionId')) : null
      const target = url.searchParams.get('path') || requestedSession?.cwd || settings.defaultCwd || ALLOWED_PROJECTS
      if (typeof filesImpl.gitDiff !== 'function') return sendJson(res, 501, { ok: false, error: 'Git diff is unavailable.' })
      const result = await filesImpl.gitDiff(target, { scope: url.searchParams.get('scope') || 'all' })
      return sendJson(res, 200, { ok: true, ...result })
    }

    if (pathname === '/api/shutdown' && method === 'POST') {
      let body = {}
      try {
        body = await readJsonBody(req)
      } catch {
        body = {}
      }
      sendJson(res, 200, { ok: true })
      setTimeout(() => {
        for (const res of sseClients) {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
        Promise.resolve(desktopImpl.stop?.({ stopDesktop: body.stopDesktop !== false }))
          .catch(() => {})
          .finally(() => {
            server.close(() => process.exit(0))
            setTimeout(() => process.exit(0), 800).unref?.()
          })
      }, 80)
      return
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' })
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || host}`)
      if (url.pathname.startsWith('/api/')) {
        res.setHeader('access-control-allow-origin', 'null')
        await handleApi(req, res, url)
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405)
        return res.end('Method not allowed')
      }
      await serveStatic(req, res, url.pathname)
    } catch (error) {
      if (!res.headersSent) sendError(res, error)
      else {
        try {
          res.end()
        } catch {
          // ignore
        }
      }
    }
  })

  server.on('clientError', (error, socket) => {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    } catch {
      // ignore
    }
  })

  server.on('upgrade', (req, socket, head) => {
    const url = String(req.url || '')
    if (url.startsWith('/api/terminal/ws')) {
      terminalImpl.handleUpgrade(req, socket, head)
      return
    }
    socket.destroy()
  })

  return {
    server,
    store,
    bus,
    translator: translatorImpl,
    bridge: bridgeImpl,
    files: filesImpl,
    claudeSessions: claudeSessionsImpl,
    terminal: terminalImpl,
    activeTurns,
    probeHealth,
    start: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          log.log?.(`[claude-zh-v2] listening on http://${host}:${port}`)
          resolve({ port, host })
        })
      }),
    stop: async () => {
      for (const turn of activeTurns.values()) turn.run?.cancel?.()
      for (const res of sseClients) {
        try {
          res.end()
        } catch {
          // ignore
        }
      }
      try {
        desktopImpl.stop?.()
      } catch {
        // ignore
      }
      try {
        terminalImpl.close?.()
      } catch {
        // ignore
      }
      try {
        claudeSessionsImpl.close?.()
      } catch {
        // ignore
      }
      await new Promise((resolve) => server.close(() => resolve()))
      await store.flush()
    },
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const app = await createWorkbenchServer()
  await app.start()
  const shutdown = async () => {
    await app.stop()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}