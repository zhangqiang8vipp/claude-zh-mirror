import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DIST_DIR, ALLOWED_PROJECTS, DEFAULT_DISTRO, isSafeCwd } from './paths.mjs'
import { WorkbenchStore, createId, sanitizeTitle, PERMISSION_MODES, EFFORT_LEVELS } from './store.mjs'
import { SessionEventBus } from './events.mjs'
import { Translator, TranslationError, requiresOutgoingTranslation } from './translate.mjs'
import { CLAUDE_BRIDGE_CHANNEL } from './claude-bridge.mjs'
import { createClaudeBridge, CLAUDE_SDK_PROTOCOL } from './claude-sdk-bridge.mjs'
import { WorkspaceFiles } from './files.mjs'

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
  distDir = DIST_DIR,
  log = console,
} = {}) {
  const store = await new WorkbenchStore({ dataDir }).load()
  const bus = new SessionEventBus()
  const translatorImpl = translator || new Translator({ log })
  let settings = store.settings
  const bridgeImpl = bridge || createClaudeBridge({ distro: settings.distro || DEFAULT_DISTRO, claudeBin: settings.claudeBin })
  const filesImpl = files || new WorkspaceFiles({ distro: settings.distro || DEFAULT_DISTRO })
  const activeTurns = new Map()
  const sseClients = new Set()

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
      permissionMode: value.permissionMode,
      distro: value.distro,
      claudeBin: value.claudeBin,
      defaultCwd: value.defaultCwd,
      showThinking: value.showThinking,
    }
  }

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
    const needsTranslation = settings.translateInput !== false && requiresOutgoingTranslation(text)
    if (needsTranslation) {
      try {
        const translated = await translatorImpl.outgoing(text)
        if (!translated.translated || !translated.text) throw new Error('empty translation')
        textEn = translated.text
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
    const userMessage = {
      id: createId('msg'),
      role: 'user',
      createdAt: now,
      textZh: text,
      textEn,
      translationStatus,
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
      usage: null,
      costUsd: null,
      durationMs: null,
      error: null,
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
    activeTurns.set(session.id, turn)

    const runPromise = bridgeImpl.runTurn({
      prompt: textEn,
      messageId: assistantMessage.id,
      cwd: session.cwd,
      model: session.model || '',
      effort: session.effort || settings.effort || 'high',
      permissionMode: session.permissionMode || 'acceptEdits',
      resumeSessionId: session.claudeSessionId || '',
      sessionId: cliSessionId,
      onEvent: (event) => {
        if (event.type === 'assistant.completed') return
        if (event.type === 'claude.init') {
          if (event.model && session.modelActual !== event.model) {
            session.modelActual = event.model
            session.updatedAt = Date.now()
            store.persist()
          }
          emit(session.id, { ...event, sessionId: session.id, modelActual: session.modelActual || event.model || null })
          return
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
        const finalMessage = result.message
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
          await translateAssistantMessage(session, finalMessage)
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

  async function readJsonBody(req) {
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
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
    if (pathname === '/api/claude/models' && method === 'GET') {
      const catalog = await filesImpl.readModelCatalog()
      return sendJson(res, 200, { ok: true, ...catalog })
    }

    if (pathname === '/api/settings' && method === 'GET') {
      return sendJson(res, 200, { ok: true, settings: publicSettings(settings), translation: await translatorImpl.describe() })
    }
    if (pathname === '/api/settings' && method === 'PATCH') {
      const patch = await readJsonBody(req)
      if (patch.cwd !== undefined) patch.cwd = undefined
      settings = store.updateSettings(patch)
      bridgeImpl.updateConfig({ distro: settings.distro, claudeBin: settings.claudeBin })
      filesImpl.setDistro(settings.distro)
      emit(null, { type: 'settings.updated', settings: publicSettings(settings) })
      return sendJson(res, 200, { ok: true, settings: publicSettings(settings) })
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
        const patch = {}
        if (body.title !== undefined) patch.title = sanitizeTitle(body.title) || session.title
        if (body.cwd !== undefined) {
          patch.cwd = body.cwd
          if (body.cwd !== session.cwd) patch.claudeSessionId = null
        }
        if (body.model !== undefined) patch.model = String(body.model)
        if (body.effort !== undefined) patch.effort = body.effort
        if (body.permissionMode !== undefined) patch.permissionMode = body.permissionMode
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

    if (pathname === '/api/shutdown' && method === 'POST') {
      sendJson(res, 200, { ok: true })
      setTimeout(() => {
        for (const res of sseClients) {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
        server.close(() => process.exit(0))
        setTimeout(() => process.exit(0), 500).unref?.()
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

  return {
    server,
    store,
    bus,
    translator: translatorImpl,
    bridge: bridgeImpl,
    files: filesImpl,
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
    stop: () =>
      new Promise((resolve) => {
        for (const turn of activeTurns.values()) turn.run?.cancel?.()
        for (const res of sseClients) {
          try {
            res.end()
          } catch {
            // ignore
          }
        }
        server.close(() => resolve())
      }),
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