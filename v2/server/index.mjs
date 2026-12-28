import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
const gzipAsync = promisify(zlib.gzip)
import { DIST_DIR, ROOT_DIR, ALLOWED_PROJECTS, DEFAULT_DISTRO, isSafeCwd } from './paths.mjs'
import { WorkbenchStore, createId, sanitizeTitle, PERMISSION_MODES, EFFORT_LEVELS, normalizePermissionMode } from './store.mjs'
import { SessionEventBus } from './events.mjs'
import {
  Translator,
  TranslationError,
  createIncrementalMarkdownTranslator,
  requiresOutgoingTranslation,
  translateMarkdownSegments,
} from './translate.mjs'
import { CLAUDE_BRIDGE_CHANNEL } from './claude-bridge.mjs'
import {
  createClaudeBridge,
  CLAUDE_SDK_PROTOCOL,
  SDK_CONTROL_METHODS,
  SDK_INSPECT_METHODS,
} from './claude-sdk-bridge.mjs'
import { normalizeSdkOptions } from './sdk-options.mjs'
import { WorkspaceFiles } from './files.mjs'
import { WslGitService } from './git.mjs'
import { ClaudeSessionManager } from './claude-sessions.mjs'
import { createTerminalManager, openWslTerminal as defaultOpenWslTerminal } from './terminal.mjs'
import { createDesktopBridge } from './desktop-bridge.mjs'
import { getWslDistroStatus, listWslDistros, startWslDistro, stopWslDistro } from './wsl-control.mjs'
import { disposeWslRunner } from './wsl-runner.mjs'
import {
  computeQuotaBackoffMs,
  hasExpiredQuotaWindow,
  hashAccountKey,
  mergeQuotaSnapshot,
  mergeRateLimitEvent,
  normalizeUsageQuota,
} from './quota.mjs'

const MAX_BODY_BYTES = 2 * 1024 * 1024
const V2_VERSION = '2.1.0'
// Restrict browser fetches, frames, images, fonts, and sockets to loopback origins only so nothing leaks off Windows.
const LOOPBACK_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob: http://127.0.0.1:18780 http://127.0.0.1:18765 http://127.0.0.1:6080 http://localhost:6080",
  "font-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data: blob: http://127.0.0.1:18780 http://127.0.0.1:18765 http://127.0.0.1:6080 http://localhost:6080 ws://127.0.0.1:18780 ws://127.0.0.1:18765 ws://127.0.0.1:6080 ws://localhost:6080",
  "frame-src 'self' blob: http://127.0.0.1:6080 http://localhost:6080 http://127.0.0.1:18765",
  "worker-src 'self' blob:",
  "child-src 'self' blob: http://127.0.0.1:6080 http://localhost:6080",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')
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
  // Clean up orphaned transient turn states persisted before a server crash or restart.
  {
    const transientSessionStatuses = new Set(['running', 'translating_input', 'translating_output', 'cancelling'])
    const now = Date.now()
    let reconciled = 0
    for (const session of store.state.sessions || []) {
      let changed = false
      if (Array.isArray(session.messages)) {
        for (const msg of session.messages) {
          if (!msg || typeof msg !== 'object') continue
          if (msg.role === 'user' && msg.queued) {
            msg.queued = false
            changed = true
          }
          if (msg.role === 'assistant') {
            if (msg.status === 'streaming') {
              msg.status = 'cancelled'
              if (!msg.error) msg.error = '服务已重启，该回合已中断'
              msg.updatedAt = now
              changed = true
            }
            if (msg.translationStatus === 'translating') {
              msg.translationStatus = msg.textZh ? 'translated' : 'skipped'
              msg.updatedAt = now
              changed = true
            }
            if (Array.isArray(msg.tools)) {
              for (const tool of msg.tools) {
                if (tool && tool.status === 'running') {
                  tool.status = 'error'
                  tool.isError = true
                  if (!tool.result) tool.result = 'Interrupted by server restart'
                  changed = true
                }
              }
            }
            if (Array.isArray(msg.permissions)) {
              for (const perm of msg.permissions) {
                if (perm && perm.status === 'pending') {
                  perm.status = 'denied'
                  perm.message = '服务已重启，待审批已失效'
                  perm.resolvedAt = now
                  changed = true
                }
              }
            }
            if (Array.isArray(msg.elicitations)) {
              for (const el of msg.elicitations) {
                if (el && el.status === 'pending') {
                  el.status = 'cancel'
                  el.resolvedAt = now
                  changed = true
                }
              }
            }
            if (Array.isArray(msg.userDialogs)) {
              for (const dlg of msg.userDialogs) {
                if (dlg && dlg.status === 'pending') {
                  dlg.status = 'cancelled'
                  dlg.resolvedAt = now
                  changed = true
                }
              }
            }
          }
        }
      }
      if (transientSessionStatuses.has(session.status)) {
        session.status = 'idle'
        session.updatedAt = now
        changed = true
      }
      if (changed) reconciled += 1
    }
    if (reconciled > 0) {
      await store.persist({ immediate: true })
      log.warn?.(`[server] reconciled ${reconciled} interrupted session(s) on startup`)
    }
  }
  const bus = new SessionEventBus()
  const translatorImpl = translator || new Translator({ log })
  let settings = store.settings
  const bridgeImpl = bridge || createClaudeBridge({ distro: settings.distro || DEFAULT_DISTRO, claudeBin: settings.claudeBin })
  const filesImpl = files || new WorkspaceFiles({ distro: settings.distro || DEFAULT_DISTRO })
  const gitImpl = new WslGitService({ distro: settings.distro || DEFAULT_DISTRO })
  const claudeSessionsImpl = claudeSessions || new ClaudeSessionManager({ distro: settings.distro || DEFAULT_DISTRO, log })
  const terminalImpl = terminal || createTerminalManager({ distro: settings.distro || DEFAULT_DISTRO, log })
  const desktopImpl = desktopBridge || createDesktopBridge({ repoRoot: ROOT_DIR, wslDistro: settings.distro || DEFAULT_DISTRO, log })
  const activeTurns = new Map()
  const sseClients = new Set()
  const slashCommandCache = new Map()
  const slashCommandInflight = new Map()
  const SLASH_COMMAND_TTL_MS = 5 * 60_000
  const PERSISTED_CATALOG_TTL_MS = 24 * 60 * 60_000
  const GZIP_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json'])
  const GZIP_MIN_BYTES = 1024
  const GZIP_MAX_BYTES = 2 * 1024 * 1024
  const GZIP_CACHE_MAX_ENTRIES = 40
  const gzipAssetCache = new Map()

  function createTimedCache({ ttlMs, maxEntries = 64 }) {
    const entries = new Map()
    const inflight = new Map()
    let generation = 0
    return {
      async getOrLoad(key, loader, { force = false } = {}) {
        const now = Date.now()
        if (!force) {
          const hit = entries.get(key)
          if (hit && now - hit.at < ttlMs) return hit.value
          if (inflight.has(key)) return inflight.get(key)
        }
        const myGen = generation
        const pending = Promise.resolve()
          .then(loader)
          .then((value) => {
            if (myGen === generation) {
              entries.delete(key)
              entries.set(key, { at: Date.now(), value })
              if (entries.size > maxEntries) {
                const oldest = entries.keys().next().value
                entries.delete(oldest)
              }
            }
            return value
          })
          .finally(() => {
            if (inflight.get(key) === pending) inflight.delete(key)
          })
        inflight.set(key, pending)
        return pending
      },
      clear() {
        generation += 1
        entries.clear()
        inflight.clear()
      },
    }
  }

  const usageStatsCache = createTimedCache({ ttlMs: 30_000, maxEntries: 16 })
  const cliSessionsCache = createTimedCache({ ttlMs: 8_000, maxEntries: 32 })
  const modelCatalogCache = createTimedCache({ ttlMs: 30_000, maxEntries: 8 })
  const workspacesCache = createTimedCache({ ttlMs: 15_000, maxEntries: 8 })
  const gitReadCache = createTimedCache({ ttlMs: 2_000, maxEntries: 32 })

  function invalidateTurnCaches() {
    gitReadCache.clear()
    cliSessionsCache.clear()
    usageStatsCache.clear()
  }
  const QUOTA_METHOD = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'
  // Live turns push usage_report / rate_limit_event automatically; keep passive probes rare (30 min),
  // popover opens responsive (2 min), and expired-window refreshes unlocked after a 10s debounce.
  const QUOTA_PASSIVE_TTL_MS = 30 * 60_000
  const QUOTA_POPOVER_TTL_MS = 2 * 60_000
  const QUOTA_EXPIRED_DEBOUNCE_MS = 10_000
  let apiResponseSeq = 0
  let quotaCache = store.getLastQuota?.() || null
  let quotaInflight = null
  let coreQuotaInflight = null
  let quotaBackoffUntil = 0
  let quotaFailureCount = 0
  let quotaLastExpiredAttemptAt = 0

  function markApiResponse(turn, at = Date.now()) {
    if (!turn) return
    turn.lastApiResponseAt = at
    turn.responseSeq = ++apiResponseSeq
  }

  function pickFreshestActiveTurn(preferredSessionId = null) {
    let best = null
    for (const [id, candidate] of activeTurns.entries()) {
      if (!candidate || typeof candidate.run?.control !== 'function') continue
      const seq = candidate.responseSeq || 0
      const bestSeq = best?.responseSeq || 0
      if (!best || seq > bestSeq || (seq === bestSeq && preferredSessionId && id === preferredSessionId)) {
        best = candidate
      }
    }
    return best
  }

  function syncQuotaAccountOwner(account) {
    const key = hashAccountKey(account)
    if (!key) return null
    if (quotaCache?.accountKey && quotaCache.accountKey !== key) {
      quotaCache = null
      store.setLastQuota?.(null)
    } else if (quotaCache && !quotaCache.accountKey) {
      quotaCache = { ...quotaCache, accountKey: key }
      store.setLastQuota?.(quotaCache)
    }
    return key
  }

  function isQuotaFresh(ttlMs = QUOTA_PASSIVE_TTL_MS, now = Date.now()) {
    if (!quotaCache) return false
    if (hasExpiredQuotaWindow(quotaCache, now)) return false
    const refAt = quotaCache.responseAt || quotaCache.updatedAt || 0
    return refAt > 0 && now - refAt < ttlMs
  }

  function updateQuotaSnapshot(next, sessionId = null) {
    if (!next) return null
    const merged = mergeQuotaSnapshot(quotaCache, next, { now: Date.now() })
    if (!merged) return null
    quotaCache = merged
    store.setLastQuota?.(merged)
    if (sessionId) emit(sessionId, { type: 'quota.updated', sessionId, quota: merged })
    return merged
  }

  function applyQuotaRaw(raw, sessionId = null, { responseAt = Date.now(), source = 'sdk-usage' } = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const normalized = normalizeUsageQuota(raw, {
      now: Date.now(),
      responseAt,
      source,
      accountKey: quotaCache?.accountKey || null,
    })
    if (normalized) return updateQuotaSnapshot(normalized, sessionId || null)
    return null
  }

  async function fetchLiveQuota({ force = false, reason = 'passive', sessionId = null } = {}) {
    const now = Date.now()
    const expired = hasExpiredQuotaWindow(quotaCache, now)
    const ttlMs = reason === 'popover' ? QUOTA_POPOVER_TTL_MS : QUOTA_PASSIVE_TTL_MS
    if (!force) {
      if (now < quotaBackoffUntil) {
        return {
          ok: false,
          quota: quotaCache,
          cached: Boolean(quotaCache),
          stale: true,
          expired,
          backoffUntil: quotaBackoffUntil,
          error: '额度查询退避中，请稍后重试',
        }
      }
      if (expired) {
        if (now - quotaLastExpiredAttemptAt < QUOTA_EXPIRED_DEBOUNCE_MS) {
          return { ok: Boolean(quotaCache), quota: quotaCache, cached: true, stale: true, expired: true }
        }
      } else if (isQuotaFresh(ttlMs, now)) {
        return { ok: true, quota: quotaCache, cached: true, stale: false, expired: false }
      }
    }
    if (quotaInflight) return quotaInflight
    if (!force && coreQuotaInflight) {
      await coreQuotaInflight.catch(() => null)
      if (isQuotaFresh(ttlMs, Date.now())) {
        return { ok: true, quota: quotaCache, cached: false, stale: false, expired: false }
      }
    }
    const active = pickFreshestActiveTurn(sessionId)
    if (!force && !active) {
      // Passive check: never wake a stopped WSL VM just to fetch quota bars.
      const wsl = await getWslDistroStatus(settings.distro || DEFAULT_DISTRO).catch(() => null)
      if (!wsl?.running) {
        return { ok: Boolean(quotaCache), quota: quotaCache, cached: true, stale: true, expired, error: 'WSL 已停止' }
      }
    }
    if (expired) quotaLastExpiredAttemptAt = now
    quotaInflight = (async () => {
      try {
        let raw = null
        let responseAt = Date.now()
        // Include local `behaviors` usage insights on manual refresh; keep passive checks lightweight.
        const usageArgs = force ? [] : [{ skipBehaviors: true }]
        if (active && typeof active.run?.control === 'function') {
          raw = await active.run.control(QUOTA_METHOD, usageArgs)
          responseAt = active.lastApiResponseAt || responseAt
        } else if (typeof bridgeImpl.callSdkMethod === 'function') {
          raw = await bridgeImpl.callSdkMethod({
            cwd: settings.defaultCwd || '/home/claude',
            sdk: { ...(settings.sdk || {}) },
            method: QUOTA_METHOD,
            args: usageArgs,
            timeoutMs: 25_000,
          })
          responseAt = Date.now()
        }
        const normalized = applyQuotaRaw(raw, sessionId || null, { responseAt, source: 'sdk-usage' })
        const gotLiveWindows = Boolean(raw?.rate_limits) && Array.isArray(normalized?.windows) && normalized.windows.length > 0
        if (normalized && gotLiveWindows) {
          quotaFailureCount = 0
          quotaBackoffUntil = 0
          return { ok: true, quota: normalized, cached: false, stale: false, expired: hasExpiredQuotaWindow(normalized, Date.now()) }
        }
        if (normalized) {
          // Idle CLI processes can return `rate_limits: null` even when `rate_limits_available: true`.
          // Surface the honest stale state while keeping any prior valid windows + freshly fetched `behaviors`.
          return {
            ok: Boolean(normalized.windows?.length),
            quota: normalized,
            cached: Boolean(normalized.windows?.length),
            stale: true,
            expired: hasExpiredQuotaWindow(normalized, Date.now()),
            error: '当前空闲 CLI 暂未返回实时 5h/7d 窗口（完成一轮对话后自动实时更新）',
          }
        }
        quotaFailureCount += 1
        quotaBackoffUntil = Date.now() + computeQuotaBackoffMs(quotaFailureCount)
        return {
          ok: false,
          quota: quotaCache,
          cached: Boolean(quotaCache),
          stale: true,
          expired,
          backoffUntil: quotaBackoffUntil,
          error: '当前账号未返回额度数据',
        }
      } catch (error) {
        quotaFailureCount += 1
        quotaBackoffUntil = Date.now() + computeQuotaBackoffMs(quotaFailureCount)
        return {
          ok: false,
          quota: quotaCache,
          cached: Boolean(quotaCache),
          stale: true,
          expired,
          backoffUntil: quotaBackoffUntil,
          error: error?.message || String(error),
        }
      } finally {
        quotaInflight = null
      }
    })()
    return quotaInflight
  }

  /**
   * Guard against CLI versions clamping `rawMaxTokens` / `maxTokens` down to `autoCompactWindow`:
   * remember the widest reported window per model so the percentage reflects true model capacity.
   */
  function normalizeContextUsage(raw, session) {
    if (!raw || typeof raw !== 'object') return null
    const modelKey = String(raw.model || session?.modelActual || session?.model || 'default').trim().toLowerCase()
    const rawMax = typeof raw.rawMaxTokens === 'number' && Number.isFinite(raw.rawMaxTokens) && raw.rawMaxTokens > 0
      ? raw.rawMaxTokens
      : null
    const reportedMax = typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens > 0
      ? raw.maxTokens
      : null
    const autoCompact = typeof raw.autoCompactWindow === 'number' && Number.isFinite(raw.autoCompactWindow) && raw.autoCompactWindow > 0
      ? raw.autoCompactWindow
      : null
    const prevMap = session?.observedMaxTokensByModel && typeof session.observedMaxTokensByModel === 'object'
      ? session.observedMaxTokensByModel
      : {}
    const prevKnown = typeof prevMap[modelKey] === 'number' ? prevMap[modelKey] : 0
    const candidate = Math.max(rawMax || 0, reportedMax || 0)
    const clampedToCompact = Boolean(autoCompact && candidate > 0 && candidate === autoCompact && prevKnown > autoCompact)
    const effectiveMax = clampedToCompact ? prevKnown : Math.max(candidate, prevKnown)
    if (session && candidate > prevKnown && (!autoCompact || candidate > autoCompact || prevKnown === 0)) {
      session.observedMaxTokensByModel = { ...prevMap, [modelKey]: candidate }
    }
    const totalTokens = typeof raw.totalTokens === 'number' && Number.isFinite(raw.totalTokens) ? raw.totalTokens : null
    const percentage = totalTokens !== null && effectiveMax > 0
      ? Math.max(0, Math.min(100, Math.round((totalTokens / effectiveMax) * 100)))
      : (typeof raw.percentage === 'number' ? raw.percentage : undefined)
    return {
      ...raw,
      ...(effectiveMax > 0 ? { maxTokens: effectiveMax, rawMaxTokens: effectiveMax } : {}),
      ...(autoCompact ? { autoCompactWindow: autoCompact } : {}),
      ...(clampedToCompact ? { clamped: true } : {}),
      ...(percentage !== undefined ? { percentage } : {}),
    }
  }
  let fastModeSupportCache = null
  let fastModeSupportInflight = null
  let coreCatalogInflight = new Map()
  const FAST_MODE_SUPPORT_TTL_MS = 10 * 60_000
  // Hydrate persisted SDK catalog on startup so restarting the desktop shell avoids a cold WSL claude spawn.
  {
    const persisted = store.getLastSdkCatalog?.()
    if (persisted && typeof persisted === 'object' && Date.now() - (persisted.at || 0) < PERSISTED_CATALOG_TTL_MS) {
      const modelKey = `${persisted.distro || ''}|${persisted.claudeBin || ''}`
      if (Array.isArray(persisted.fastModeModelIds)) {
        fastModeSupportCache = { key: modelKey, at: persisted.at || Date.now(), modelIds: persisted.fastModeModelIds }
      }
      if (persisted.cwd && Array.isArray(persisted.commands) && persisted.commands.length > 0) {
        slashCommandCache.set(`${modelKey}|${persisted.cwd}`, {
          at: persisted.at || Date.now(),
          cwd: persisted.cwd,
          source: 'persisted-sdk-cache',
          commands: persisted.commands,
        })
      }
    }
  }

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

  function cacheFastModeSupport(key, entry) {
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
  }

  function isFastModeCacheFresh(modelKey) {
    return Boolean(fastModeSupportCache && fastModeSupportCache.key === modelKey && Date.now() - fastModeSupportCache.at < FAST_MODE_SUPPORT_TTL_MS)
  }

  /**
   * Fetch initializationResult() (commands + models + account in one RPC) and optionally live quota
   * in a single temporary SDK Query, avoiding back-to-back wsl.exe cold starts and extra RPCs.
   */
  async function inspectCoreCatalog(cwd, { useInit = false, includeCommands = true, includeModels = true, includeQuota = false } = {}) {
    if (typeof bridgeImpl.inspectSdk !== 'function') return null
    const baseKey = `${settings.distro}|${settings.claudeBin}`
    const methods = []
    const methodArgs = {}
    if (useInit) {
      methods.push('initializationResult')
    } else {
      if (includeCommands) methods.push('supportedCommands')
      if (includeModels) methods.push('supportedModels')
    }
    if (includeQuota) {
      methods.push(QUOTA_METHOD)
      methodArgs[QUOTA_METHOD] = [{ skipBehaviors: true }]
    }
    if (!methods.length) return null
    const flightKey = `${baseKey}|${cwd}|${methods.join(',')}`
    if (coreCatalogInflight.has(flightKey)) return coreCatalogInflight.get(flightKey)
    const pending = bridgeImpl.inspectSdk({
      cwd,
      sdk: settings.sdk || {},
      methods,
      methodArgs,
      timeoutMs: includeQuota ? 25_000 : 15_000,
    })
    coreCatalogInflight.set(flightKey, pending)
    if (includeQuota) coreQuotaInflight = pending
    try {
      return await pending
    } finally {
      coreCatalogInflight.delete(flightKey)
      if (coreQuotaInflight === pending) coreQuotaInflight = null
    }
  }

  async function getSlashCommands(cwd, { refresh = false } = {}) {
    const modelKey = `${settings.distro}|${settings.claudeBin}`
    const key = `${modelKey}|${cwd}`
    const cached = slashCommandCache.get(key)
    if (!refresh && cached && Date.now() - cached.at < SLASH_COMMAND_TTL_MS) {
      return {
        ...cached,
        cached: true,
        fastModeModelIds: isFastModeCacheFresh(modelKey) ? fastModeSupportCache.modelIds : undefined,
        quota: quotaCache || null,
      }
    }
    if (slashCommandInflight.has(key)) return slashCommandInflight.get(key)
    const pending = (async () => {
      if (typeof bridgeImpl.inspectSdk !== 'function') {
        throw Object.assign(new Error('Slash commands require the official Agent SDK bridge.'), { statusCode: 501 })
      }
      const modelsCold = !isFastModeCacheFresh(modelKey)
      const quotaCold = !isQuotaFresh() && !quotaInflight && !coreQuotaInflight
      const initResult = await inspectCoreCatalog(cwd, {
        useInit: true,
        includeCommands: false,
        includeModels: false,
        includeQuota: quotaCold,
      })
      const initEntry = initResult?.methods?.initializationResult
      const initObj = initEntry?.ok && initEntry.value && typeof initEntry.value === 'object' && !Array.isArray(initEntry.value)
        ? initEntry.value
        : null
      if (initObj?.account) syncQuotaAccountOwner(initObj.account)
      if (quotaCold && initResult?.methods?.[QUOTA_METHOD]?.ok) {
        applyQuotaRaw(initResult.methods[QUOTA_METHOD].value, null)
      }
      let commandsRaw = Array.isArray(initObj?.commands) && initObj.commands.length > 0 ? initObj.commands : null
      let source = 'sdk-initialization-result'
      const hasInitModels = Array.isArray(initObj?.models) && initObj.models.length > 0
      if (hasInitModels) {
        cacheFastModeSupport(modelKey, { ok: true, value: initObj.models })
      }
      if (!commandsRaw) {
        // Fallback for older CLI builds or test mocks without populated initializationResult().commands.
        const fallback = await inspectCoreCatalog(cwd, {
          includeCommands: true,
          includeModels: modelsCold && !hasInitModels,
          includeQuota: false,
        })
        if (modelsCold && !hasInitModels && fallback?.methods?.supportedModels) {
          cacheFastModeSupport(modelKey, fallback.methods.supportedModels)
        }
        const entry = fallback?.methods?.supportedCommands
        if (!entry?.ok) {
          throw Object.assign(new Error(entry?.error || initEntry?.error || 'Failed to read Claude Code slash commands.'), { statusCode: 502 })
        }
        commandsRaw = entry.value
        source = 'sdk-supported-commands'
      }
      const record = {
        at: Date.now(),
        cwd,
        source,
        commands: normalizeSlashCommands(commandsRaw),
      }
      slashCommandCache.set(key, record)
      const fastModeModelIds = isFastModeCacheFresh(modelKey) ? fastModeSupportCache.modelIds : undefined
      store.setLastSdkCatalog?.({
        distro: settings.distro,
        claudeBin: settings.claudeBin,
        cwd,
        at: record.at,
        commands: record.commands,
        fastModeModelIds: fastModeModelIds || null,
      })
      return {
        ...record,
        cached: false,
        fastModeModelIds,
        quota: quotaCache || null,
      }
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
   * Deduplicated and cached per distro/claudeBin (independent of cwd).
   */
  async function getFastModeSupport({ cachedOnly = false } = {}) {
    const cwd = isSafeCwd(settings.defaultCwd) ? settings.defaultCwd : '/home/claude'
    const modelKey = `${settings.distro}|${settings.claudeBin}`
    if (isFastModeCacheFresh(modelKey)) return fastModeSupportCache
    if (cachedOnly) return fastModeSupportCache?.key === modelKey ? fastModeSupportCache : null
    if (fastModeSupportInflight && fastModeSupportInflight.key === modelKey) return fastModeSupportInflight.promise
    if (typeof bridgeImpl.inspectSdk !== 'function') return null
    const promise = (async () => {
      try {
        const result = await inspectCoreCatalog(cwd, { includeCommands: false, includeModels: true })
        return cacheFastModeSupport(modelKey, result?.methods?.supportedModels)
      } catch {
        return null
      } finally {
        if (fastModeSupportInflight?.promise === promise) fastModeSupportInflight = null
      }
    })()
    fastModeSupportInflight = { key: modelKey, promise }
    return promise
  }

  async function probeHealth({ force = false, claudeOverride = null } = {}) {
    const claude = claudeOverride || (await bridgeImpl.probe({ force }))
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
      onboardingDone: Boolean(value.onboardingDone),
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
   * Finalize incremental paragraph translation (or translate completed text when no live
   * translator ran). Code fences stay verbatim; failed segments keep the original English.
   */
  async function translateCompletedMessage(session, message, liveTranslator = null, { updateSessionStatus = true } = {}) {
    if (message.status !== 'completed' || !message.textEn) {
      liveTranslator?.abort?.()
      message.translationStatus = 'skipped'
      return { skipped: true, attempted: 0, succeeded: 0, failed: 0, failures: [] }
    }
    if (settings.translateOutput === false) {
      liveTranslator?.abort?.()
      message.translationStatus = 'skipped'
      return { skipped: true, attempted: 0, succeeded: 0, failed: 0, failures: [] }
    }
    message.translationStatus = 'translating'
    message.translationError = undefined
    session.updatedAt = Date.now()
    emit(session.id, { type: 'translation.started', sessionId: session.id, messageId: message.id })
    store.persist()
    let outcome = { attempted: 0, succeeded: 0, failed: 0, failures: [] }
    try {
      const onProgress = (assembled) => {
        message.textZh = assembled
        message.updatedAt = Date.now()
        emit(session.id, {
          type: 'translation.delta',
          sessionId: session.id,
          messageId: message.id,
          textZh: assembled,
          status: 'translating',
        })
      }
      outcome = liveTranslator && !liveTranslator.isAborted?.()
        ? await liveTranslator.finalize(message.textEn)
        : await translateMarkdownSegments(message.textEn, translatorImpl, { onProgress, concurrency: 3 })
      if (outcome.aborted) {
        outcome = await translateMarkdownSegments(message.textEn, translatorImpl, { onProgress, concurrency: 3 })
      }
      if (outcome.succeeded > 0 && outcome.text) {
        message.textZh = outcome.text
        message.translationStatus = 'translated'
        if (outcome.failed > 0) {
          message.translationError = `${outcome.failed}/${outcome.attempted} 段未翻译，已保留英文原文`
        }
      } else if (outcome.attempted > 0) {
        // Keep already-translated live text instead of wiping it to null on finalize failure.
        if (!message.textZh) message.textZh = null
        message.translationStatus = 'failed'
        message.translationError = outcome.failures.slice(0, 2).join('; ') || '翻译服务暂不可用'
      } else {
        message.textZh = null
        message.translationStatus = 'skipped'
      }
    } catch (error) {
      message.textZh = null
      message.translationStatus = 'failed'
      message.translationError = error instanceof TranslationError ? (error.details || []).slice(0, 2).join('; ') : error?.message || String(error)
      log.warn?.('[translate] assistant translation failed:', message.translationError)
    }
    emit(session.id, {
      type: 'translation.completed',
      sessionId: session.id,
      messageId: message.id,
      textZh: message.textZh || null,
      status: message.translationStatus,
      error: message.translationError || null,
    })
    session.updatedAt = Date.now()
    if (updateSessionStatus && (session.status === 'completed' || session.status === 'translating_output')) {
      session.status = 'idle'
    }
    store.persist()
    if (updateSessionStatus) {
      emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
    }
    emit(session.id, { type: 'message.updated', sessionId: session.id, message })
    return outcome
  }

  async function translateAssistantMessage(session, message) {
    return translateCompletedMessage(session, message)
  }

  function publicQueue(turn) {
    if (!turn || !Array.isArray(turn.queue)) return []
    return turn.queue.map((item) => ({
      id: item.userMessage.id,
      uuid: item.userMessage.uuid,
      textZh: item.userMessage.textZh,
      priority: item.priority,
      pushedToSdk: Boolean(item.pushedToSdk),
      createdAt: item.userMessage.createdAt,
    }))
  }

  function createAssistantPlaceholder(now, userMessageUuid) {
    return {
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
  }

  const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
  const MAX_ATTACHMENTS = 8
  const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
  const MAX_ATTACHMENTS_TOTAL_BYTES = 18 * 1024 * 1024

  function protectAtMentions(text) {
    const tokens = []
    const masked = String(text || '').replace(/(^|[\s([{"'`])(@[A-Za-z0-9._\-\/]+)/g, (match, prefix, token) => {
      if (token.length <= 1) return match
      const idx = tokens.length
      tokens.push(token)
      return `${prefix}__AT_REF_${idx}__`
    })
    return { masked, tokens }
  }

  function restoreAtMentions(text, tokens) {
    if (!tokens.length) return text
    return String(text || '').replace(/__AT_REF_(\d+)__/g, (match, index) => {
      const value = tokens[Number(index)]
      return value !== undefined ? value : match
    })
  }

  function normalizeAttachments(rawAttachments) {
    if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
      return { contentBlocks: [], previews: [] }
    }
    if (rawAttachments.length > MAX_ATTACHMENTS) {
      throw Object.assign(new Error(`最多支持同时附带 ${MAX_ATTACHMENTS} 个附件`), { statusCode: 400 })
    }
    const contentBlocks = []
    const previews = []
    let totalBytes = 0
    for (const raw of rawAttachments) {
      if (!raw || typeof raw !== 'object') continue
      const name = String(raw.name || 'attachment').replace(/[\r\n\0]/g, '').slice(0, 120)
      const mediaType = String(raw.mediaType || raw.type || '').toLowerCase().trim()
      const dataBase64 = typeof raw.data === 'string' ? raw.data.replace(/^data:[^;]+;base64,/, '').trim() : ''
      if (!dataBase64) continue
      const approxBytes = Math.floor((dataBase64.length * 3) / 4)
      if (approxBytes > MAX_ATTACHMENT_BYTES) {
        throw Object.assign(new Error(`附件 ${name} 超过 10MB 上限`), { statusCode: 413 })
      }
      totalBytes += approxBytes
      if (totalBytes > MAX_ATTACHMENTS_TOTAL_BYTES) {
        throw Object.assign(new Error('附件总大小超过 18MB 上限'), { statusCode: 413 })
      }
      const id = createId('att')
      if (ALLOWED_IMAGE_TYPES.has(mediaType)) {
        contentBlocks.push({
          type: 'image',
          source: { type: 'base64', media_type: mediaType, data: dataBase64 },
        })
        previews.push({
          id,
          name,
          mediaType,
          size: approxBytes,
          kind: 'image',
          // Cap inline stored thumbnail so state.json stays compact.
          thumbDataUrl: typeof raw.thumbDataUrl === 'string' && raw.thumbDataUrl.startsWith('data:image/') && raw.thumbDataUrl.length < 180_000
            ? raw.thumbDataUrl
            : approxBytes <= 90_000
              ? `data:${mediaType};base64,${dataBase64}`
              : null,
        })
      } else if (mediaType === 'application/pdf' || name.toLowerCase().endsWith('.pdf')) {
        contentBlocks.push({
          type: 'document',
          source: { type: 'base64', media_type: 'application/pdf', data: dataBase64 },
          title: name,
        })
        previews.push({ id, name, mediaType: 'application/pdf', size: approxBytes, kind: 'document' })
      } else {
        const decoded = Buffer.from(dataBase64, 'base64').toString('utf8')
        contentBlocks.push({
          type: 'text',
          text: `[Attached file: ${name}]\n${decoded.slice(0, 60_000)}`,
        })
        previews.push({ id, name, mediaType: mediaType || 'text/plain', size: approxBytes, kind: 'text' })
      }
    }
    return { contentBlocks, previews }
  }

  async function translateOutgoingText(rawText, { allowEmpty = false } = {}) {
    const text = String(rawText ?? '').trim()
    if (!text) {
      if (allowEmpty) return { text: '', textEn: '', translationStatus: 'original' }
      const error = new Error('Message is empty.')
      error.statusCode = 400
      throw error
    }
    if (text.length > 60_000) {
      const error = new Error('Message is too long (max 60000 characters).')
      error.statusCode = 413
      throw error
    }
    let textEn = text
    let translationStatus = 'original'
    // Keep a leading Claude Code slash command verbatim; only translate its arguments.
    const slashCommand = /^(\/[A-Za-z0-9:_-]+)(?:\s+([\s\S]*))?$/.exec(text)
    const translationTarget = slashCommand ? (slashCommand[2] || '') : text
    const { masked, tokens } = protectAtMentions(translationTarget)
    const needsTranslation = settings.translateInput !== false && Boolean(masked) && requiresOutgoingTranslation(masked)
    if (needsTranslation) {
      try {
        const translated = await translatorImpl.outgoing(masked)
        if (!translated.translated || !translated.text) throw new Error('empty translation')
        const restored = restoreAtMentions(translated.text, tokens)
        textEn = slashCommand ? `${slashCommand[1]} ${restored}` : restored
        translationStatus = 'translated'
      } catch (error) {
        const wrapped = new Error(`Input translation failed, nothing was sent to Claude: ${error.message}`)
        wrapped.statusCode = 502
        throw wrapped
      }
    }
    return { text, textEn, translationStatus }
  }

  async function enqueueOnActiveTurn(session, turn, rawText, { mode = 'queue', priority = 'next', attachments = [] } = {}) {
    if (!isSafeCwd(session.cwd)) {
      const error = new Error(`Workspace is not an accessible WSL directory: ${session.cwd}`)
      error.statusCode = 400
      throw error
    }
    const { contentBlocks, previews } = normalizeAttachments(attachments)
    // Always finish Chinese -> English translation before queueing or interrupting Claude.
    const { text, textEn, translationStatus } = await translateOutgoingText(rawText, { allowEmpty: contentBlocks.length > 0 })
    // If the running turn finished while translation was in flight, start a fresh turn cleanly.
    const liveTurn = activeTurns.get(session.id)
    if (!liveTurn) {
      return startTurn(session, text, {
        pretranslated: { text, textEn, translationStatus },
        contentBlocks,
        attachmentPreviews: previews,
      })
    }
    turn = liveTurn
    if (turn.hardCancelled) {
      const error = new Error('Session turn is cancelling.')
      error.statusCode = 409
      throw error
    }
    const now = Date.now()
    const validPriority = ['now', 'next', 'later'].includes(priority) ? priority : 'next'
    const userMessageUuid = crypto.randomUUID()
    const userMessage = {
      id: createId('msg'),
      role: 'user',
      createdAt: now,
      textZh: text,
      textEn,
      translationStatus,
      uuid: userMessageUuid,
      queued: true,
      priority: mode === 'interrupt' ? 'now' : validPriority,
      ...(previews.length ? { attachments: previews } : {}),
    }
    const assistantMessage = createAssistantPlaceholder(now, userMessageUuid)
    const entry = {
      userMessage,
      assistantMessage,
      textEn,
      contentBlocks,
      priority: userMessage.priority,
      pushedToSdk: false,
      createdAt: now,
    }

    if (mode === 'interrupt') {
      turn.interruptedCurrent = true
      turn.liveTranslator?.abort?.()
      const intResult = typeof turn.run?.interrupt === 'function'
        ? await turn.run.interrupt()
        : { ok: false, supported: false, receipt: null }
      if (intResult.ok && typeof turn.run?.pushMessage === 'function') {
        const pushed = turn.run.pushMessage({ prompt: textEn, contentBlocks, userMessageUuid, priority: 'now' })
        entry.pushedToSdk = Boolean(pushed.ok)
        turn.queue.unshift(entry)
      } else {
        // Fallback when the active bridge/CLI cannot interrupt gracefully: hard-cancel and resume next.
        turn.queue.unshift(entry)
        turn.run?.cancel?.()
      }
      session.messages.push(userMessage)
      session.updatedAt = now
      store.persist()
      emit(session.id, { type: 'message.created', sessionId: session.id, message: userMessage })
      emit(session.id, { type: 'queue.updated', sessionId: session.id, queue: publicQueue(turn) })
      return {
        queued: true,
        interrupted: true,
        nativeInterrupt: Boolean(intResult.ok),
        nativeStreamInput: entry.pushedToSdk,
        priority: entry.priority,
        receipt: intResult.receipt ?? null,
        userMessage,
        assistantMessageId: assistantMessage.id,
        queue: publicQueue(turn),
      }
    }

    if (typeof turn.run?.pushMessage === 'function') {
      const pushed = turn.run.pushMessage({ prompt: textEn, contentBlocks, userMessageUuid, priority: validPriority })
      entry.pushedToSdk = Boolean(pushed.ok)
    }
    turn.queue.push(entry)
    session.messages.push(userMessage)
    session.updatedAt = now
    store.persist()
    emit(session.id, { type: 'message.created', sessionId: session.id, message: userMessage })
    emit(session.id, { type: 'queue.updated', sessionId: session.id, queue: publicQueue(turn) })
    return {
      queued: true,
      nativeStreamInput: entry.pushedToSdk,
      priority: entry.priority,
      userMessage,
      assistantMessageId: assistantMessage.id,
      queue: publicQueue(turn),
    }
  }

  async function startTurn(
    session,
    rawText,
    {
      pretranslated = null,
      existingUserMessage = null,
      existingAssistantMessage = null,
      attachments = [],
      contentBlocks: prebuiltBlocks = null,
      attachmentPreviews: prebuiltPreviews = null,
    } = {},
  ) {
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

    const normalizedAttachments = prebuiltBlocks
      ? { contentBlocks: prebuiltBlocks, previews: prebuiltPreviews || [] }
      : normalizeAttachments(attachments)
    const contentBlocks = normalizedAttachments.contentBlocks
    const attachmentPreviews = normalizedAttachments.previews

    let text
    let textEn
    let translationStatus
    if (pretranslated) {
      ;({ text, textEn, translationStatus } = pretranslated)
    } else {
      const trimmed = String(rawText ?? '').trim()
      if (!trimmed && contentBlocks.length === 0) {
        const error = new Error('Message is empty.')
        error.statusCode = 400
        throw error
      }
      if (trimmed.length > 60_000) {
        const error = new Error('Message is too long (max 60000 characters).')
        error.statusCode = 413
        throw error
      }
      session.status = 'translating_input'
      emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
      store.persist()
      try {
        ;({ text, textEn, translationStatus } = await translateOutgoingText(trimmed, { allowEmpty: contentBlocks.length > 0 }))
      } catch (error) {
        session.status = 'idle'
        store.persist()
        emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
        throw error
      }
    }

    const now = Date.now()
    const userMessageUuid = existingUserMessage?.uuid || crypto.randomUUID()
    const userMessage = existingUserMessage
      ? { ...existingUserMessage, queued: false }
      : {
          id: createId('msg'),
          role: 'user',
          createdAt: now,
          textZh: text,
          textEn,
          translationStatus,
          uuid: userMessageUuid,
          ...(attachmentPreviews.length ? { attachments: attachmentPreviews } : {}),
        }
    const assistantMessage = existingAssistantMessage || createAssistantPlaceholder(now, userMessageUuid)
    if (existingUserMessage) {
      const idx = session.messages.findIndex((m) => m.id === existingUserMessage.id)
      if (idx >= 0) session.messages[idx] = userMessage
      else session.messages.push(userMessage)
    } else {
      session.messages.push(userMessage)
    }
    session.messages.push(assistantMessage)
    autoTitle(session, userMessage)
    session.status = 'running'
    session.updatedAt = now
    store.persist()
    if (existingUserMessage) {
      emit(session.id, { type: 'message.updated', sessionId: session.id, message: userMessage })
    } else {
      emit(session.id, { type: 'message.created', sessionId: session.id, message: userMessage })
    }
    emit(session.id, { type: 'message.created', sessionId: session.id, message: assistantMessage })
    emit(session.id, { type: 'session.status', sessionId: session.id, status: 'running' })

    const isResume = Boolean(session.claudeSessionId)
    const cliSessionId = isResume ? '' : crypto.randomUUID()
    const turn = {
      cancelled: false,
      hardCancelled: false,
      interruptedCurrent: false,
      run: null,
      liveTranslator: null,
      assistantMessageId: assistantMessage.id,
      currentAssistant: assistantMessage,
      currentUserMessageUuid: userMessageUuid,
      queue: [],
      capabilities: [],
    }
    const liveMessageRef = { current: assistantMessage }
    const makeLiveTranslator = (targetRef) => (
      settings.translateOutput !== false
        ? createIncrementalMarkdownTranslator(translatorImpl, {
            concurrency: 3,
            onProgress: (assembled) => {
              if (turn.cancelled) return
              const target = targetRef.current
              target.textZh = assembled
              target.translationStatus = 'translating'
              target.updatedAt = Date.now()
              emit(session.id, {
                type: 'translation.delta',
                sessionId: session.id,
                messageId: target.id,
                textZh: assembled,
                status: 'translating',
              })
            },
          })
        : null
    )
    turn.liveTranslator = makeLiveTranslator(liveMessageRef)
    const deltaState = { pending: '', liveText: '', timer: null, flushedAt: 0 }
    const thinkingState = { pending: '', replace: false, timer: null, flushedAt: 0 }
    const flushThinking = () => {
      if (thinkingState.timer) {
        clearTimeout(thinkingState.timer)
        thinkingState.timer = null
      }
      const chunk = thinkingState.pending
      const replace = thinkingState.replace
      thinkingState.pending = ''
      thinkingState.replace = false
      if (!chunk) return
      thinkingState.flushedAt = Date.now()
      const currentAssistant = turn.currentAssistant
      currentAssistant.thinkingText = replace ? chunk : `${currentAssistant.thinkingText || ''}${chunk}`
      emit(session.id, { type: 'assistant.thinking', sessionId: session.id, messageId: currentAssistant.id, text: chunk, replace })
    }
    const queueThinking = (event) => {
      if (!event?.text) return
      if (event.replace) {
        thinkingState.pending = event.text
        thinkingState.replace = true
      } else {
        thinkingState.pending += event.text
      }
      if (thinkingState.flushedAt === 0 || event.replace) {
        flushThinking()
        return
      }
      if (!thinkingState.timer) {
        thinkingState.timer = setTimeout(() => {
          thinkingState.timer = null
          flushThinking()
        }, 28)
      }
    }
    const flushDelta = () => {
      if (deltaState.timer) {
        clearTimeout(deltaState.timer)
        deltaState.timer = null
      }
      const chunk = deltaState.pending
      deltaState.pending = ''
      if (!chunk) return
      deltaState.flushedAt = Date.now()
      const currentAssistant = turn.currentAssistant
      currentAssistant.textEn = deltaState.liveText
      currentAssistant.updatedAt = Date.now()
      emit(session.id, { type: 'assistant.delta', sessionId: session.id, messageId: currentAssistant.id, text: chunk })
      turn.liveTranslator?.feed(deltaState.liveText)
    }
    const queueDelta = (chunk) => {
      if (!chunk) return
      deltaState.liveText += chunk
      deltaState.pending += chunk
      turn.currentAssistant.textEn = deltaState.liveText
      // Emit the first token immediately for crisp TTFT, then coalesce at ~18ms (~55-60Hz).
      if (deltaState.flushedAt === 0) {
        flushDelta()
        return
      }
      if (!deltaState.timer) {
        deltaState.timer = setTimeout(() => {
          deltaState.timer = null
          flushDelta()
        }, 18)
      }
    }
    const upsertLiveTool = (tool) => {
      if (!tool?.id) return
      const tools = turn.currentAssistant.tools
      const index = tools.findIndex((item) => item.id === tool.id)
      if (index >= 0) tools[index] = tool
      else tools.push(tool)
    }
    const clearFoldedQueueItems = (userMessageUuids) => {
      if (!Array.isArray(userMessageUuids) || !userMessageUuids.length || !turn.queue.length) return
      const delivered = new Set(userMessageUuids)
      const kept = []
      let changed = false
      for (const item of turn.queue) {
        if (delivered.has(item.userMessage.uuid)) {
          changed = true
          item.userMessage.queued = false
          item.userMessage.folded = true
          emit(session.id, { type: 'message.updated', sessionId: session.id, message: item.userMessage })
        } else {
          kept.push(item)
        }
      }
      if (changed) {
        turn.queue = kept
        emit(session.id, { type: 'queue.updated', sessionId: session.id, queue: publicQueue(turn) })
      }
    }
    const finalizeTurnMessage = (rawMessage, { forceCancelled = false, sessionId: resultSessionId = null } = {}) => {
      flushThinking()
      flushDelta()
      if (deltaState.timer) {
        clearTimeout(deltaState.timer)
        deltaState.timer = null
      }
      if (thinkingState.timer) {
        clearTimeout(thinkingState.timer)
        thinkingState.timer = null
      }
      const activeMsg = turn.currentAssistant
      const index = session.messages.findIndex((message) => message.id === activeMsg.id)
      const previous = index >= 0 ? session.messages[index] : null
      const finalMessage = rawMessage
      if (previous) {
        finalMessage.permissions = previous.permissions || []
        finalMessage.telemetry = previous.telemetry || []
        finalMessage.userMessageUuid = previous.userMessageUuid || turn.currentUserMessageUuid
        finalMessage.textZh = previous.textZh || null
        finalMessage.translationStatus = previous.translationStatus || 'pending'
      }
      if (index >= 0) session.messages[index] = finalMessage
      liveMessageRef.current = finalMessage
      if (finalMessage.claudeSessionId) session.claudeSessionId = finalMessage.claudeSessionId
      if (resultSessionId) session.claudeSessionId = resultSessionId
      if (forceCancelled || turn.cancelled) {
        finalMessage.status = 'cancelled'
        finalMessage.error = null
      }
      session.updatedAt = Date.now()
      store.persist()
      emit(session.id, { type: 'assistant.completed', sessionId: session.id, messageId: finalMessage.id, message: finalMessage })
      return finalMessage
    }
    activeTurns.set(session.id, turn)

    let handledByBoundary = false
    let lastBoundaryMessage = null
    let lastBoundaryTranslator = null
    const runPromise = bridgeImpl.runTurn({
      prompt: textEn,
      contentBlocks,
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
      onTurnBoundary: async ({ message: completedMsg, sessionId: resultSessionId, userMessageUuids, capabilities }) => {
        if (Array.isArray(capabilities) && capabilities.length) turn.capabilities = capabilities
        const wasInterrupted = turn.interruptedCurrent
        turn.interruptedCurrent = false
        const prevTranslator = turn.liveTranslator
        const finalMessage = finalizeTurnMessage(completedMsg, { forceCancelled: wasInterrupted, sessionId: resultSessionId })
        clearFoldedQueueItems(userMessageUuids)

        if (!turn.hardCancelled && turn.queue.length > 0 && turn.queue[0].pushedToSdk) {
          handledByBoundary = false
          // Finish translating the completed turn in the background while the next queued turn runs immediately.
          if (finalMessage.status === 'completed') {
            void translateCompletedMessage(session, finalMessage, prevTranslator, { updateSessionStatus: false })
          } else {
            prevTranslator?.abort()
          }
          const next = turn.queue.shift()
          next.userMessage.queued = false
          const nextAssistant = next.assistantMessage
          session.messages.push(nextAssistant)
          turn.currentAssistant = nextAssistant
          turn.assistantMessageId = nextAssistant.id
          turn.currentUserMessageUuid = next.userMessage.uuid
          const nextRef = { current: nextAssistant }
          turn.liveTranslator = makeLiveTranslator(nextRef)
          deltaState.pending = ''
          deltaState.liveText = ''
          deltaState.flushedAt = 0
          thinkingState.pending = ''
          thinkingState.replace = false
          thinkingState.flushedAt = 0
          session.status = 'running'
          session.updatedAt = Date.now()
          store.persist()
          emit(session.id, { type: 'message.updated', sessionId: session.id, message: next.userMessage })
          emit(session.id, { type: 'message.created', sessionId: session.id, message: nextAssistant })
          emit(session.id, { type: 'queue.updated', sessionId: session.id, queue: publicQueue(turn) })
          emit(session.id, { type: 'session.status', sessionId: session.id, status: 'running' })
          return { messageId: nextAssistant.id, userMessageUuid: next.userMessage.uuid }
        }

        handledByBoundary = true
        lastBoundaryMessage = finalMessage
        lastBoundaryTranslator = prevTranslator
        return null
      },
      onEvent: (event) => {
        if (event.type === 'assistant.completed') return
        const currentAssistant = turn.currentAssistant
        if (event.type === 'assistant.delta') {
          markApiResponse(turn)
          queueDelta(event.text)
          return
        }
        if (event.type === 'assistant.text') {
          markApiResponse(turn)
          flushThinking()
          flushDelta()
          deltaState.liveText = String(event.text || '')
          currentAssistant.textEn = deltaState.liveText
          currentAssistant.updatedAt = Date.now()
          emit(session.id, { type: 'assistant.text', sessionId: session.id, messageId: currentAssistant.id, text: deltaState.liveText })
          turn.liveTranslator?.feed(deltaState.liveText)
          return
        }
        if (event.type === 'assistant.thinking') {
          queueThinking(event)
          return
        }
        if (event.type === 'thinking.tokens') {
          currentAssistant.thinkingTokens = typeof event.estimatedTokens === 'number' ? event.estimatedTokens : currentAssistant.thinkingTokens
          emit(session.id, {
            type: 'thinking.tokens',
            sessionId: session.id,
            messageId: currentAssistant.id,
            estimatedTokens: event.estimatedTokens ?? null,
            delta: event.delta ?? null,
          })
          return
        }
        if (event.type === 'commands.changed') {
          slashCommandCache.delete(`${settings.distro}|${settings.claudeBin}|${session.cwd}`)
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'tool.started' || event.type === 'tool.updated' || event.type === 'tool.completed') {
          flushThinking()
          flushDelta()
          if (event.type === 'tool.started') {
            turn.liveTranslator?.flushPending?.(deltaState.liveText)
          }
          upsertLiveTool(event.tool)
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'tool.progress') {
          upsertLiveTool(event.tool)
          if (!Array.isArray(currentAssistant.telemetry)) currentAssistant.telemetry = []
          currentAssistant.telemetry.push(event)
          if (currentAssistant.telemetry.length > MAX_TELEMETRY_EVENTS) {
            currentAssistant.telemetry.splice(0, currentAssistant.telemetry.length - MAX_TELEMETRY_EVENTS)
          }
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'permission.request') {
          flushDelta()
          if (!Array.isArray(currentAssistant.permissions)) currentAssistant.permissions = []
          currentAssistant.permissions.push({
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
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'permission.resolved') {
          flushDelta()
          const permission = (currentAssistant.permissions || []).find((item) => item.requestId === event.requestId)
          if (permission) {
            permission.status = event.behavior === 'allow' ? 'allowed' : 'denied'
            permission.message = event.message || null
            permission.resolvedAt = Date.now()
          }
          store.persist()
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'elicitation.request') {
          flushDelta()
          if (!Array.isArray(currentAssistant.elicitations)) currentAssistant.elicitations = []
          currentAssistant.elicitations.push({
            id: event.requestId,
            requestId: event.requestId,
            serverName: event.serverName || 'mcp',
            message: event.message || '',
            mode: event.mode || 'form',
            url: event.url || null,
            elicitationId: event.elicitationId || null,
            requestedSchema: event.requestedSchema || null,
            title: event.title || null,
            displayName: event.displayName || null,
            description: event.description || null,
            status: 'pending',
            createdAt: event.createdAt || Date.now(),
          })
          store.persist()
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'elicitation.resolved') {
          const item = (currentAssistant.elicitations || []).find((el) => el.requestId === event.requestId)
          if (item) {
            item.status = event.action || 'decline'
            item.resolvedAt = Date.now()
          }
          store.persist()
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'elicitation.complete') {
          const matchTarget = (currentAssistant.elicitations || []).find(
            (el) =>
              el.status === 'pending' &&
              ((event.elicitationId && el.elicitationId === event.elicitationId) ||
                (!event.elicitationId && event.mcpServerName && el.serverName === event.mcpServerName)),
          )
          if (matchTarget) {
            matchTarget.status = 'accept'
            matchTarget.resolvedAt = Date.now()
            store.persist()
            emit(session.id, {
              type: 'elicitation.resolved',
              sessionId: session.id,
              messageId: currentAssistant.id,
              requestId: matchTarget.requestId,
              action: 'accept',
            })
          }
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'user_dialog.request') {
          flushDelta()
          if (!Array.isArray(currentAssistant.userDialogs)) currentAssistant.userDialogs = []
          currentAssistant.userDialogs.push({
            id: event.requestId,
            requestId: event.requestId,
            dialogKind: event.dialogKind || 'unknown',
            payload: event.payload || {},
            toolUseID: event.toolUseID || null,
            status: 'pending',
            createdAt: event.createdAt || Date.now(),
          })
          store.persist()
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'user_dialog.resolved') {
          const item = (currentAssistant.userDialogs || []).find((dlg) => dlg.requestId === event.requestId)
          if (item) {
            item.status = event.behavior === 'completed' ? 'completed' : 'cancelled'
            item.resolvedAt = Date.now()
          }
          store.persist()
          emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
          return
        }
        if (event.type === 'compact.boundary') {
          if (!Array.isArray(session.compactions)) session.compactions = []
          const notice = {
            id: createId('cmp'),
            at: Date.now(),
            afterMessageId: currentAssistant.id,
            trigger: event.metadata?.trigger || null,
            preTokens: typeof event.metadata?.pre_tokens === 'number' ? event.metadata.pre_tokens : null,
          }
          session.compactions.push(notice)
          if (session.compactions.length > 40) session.compactions.splice(0, session.compactions.length - 40)
          store.persist()
          emit(session.id, { type: 'compact.boundary', sessionId: session.id, compaction: notice })
          return
        }
        if (event.type === 'prompt.suggestion') {
          const suggestionEn = String(event.suggestion || '').trim()
          if (suggestionEn) {
            emit(session.id, { type: 'prompt.suggestion', sessionId: session.id, suggestionEn, suggestionZh: null })
            if (settings.translateOutput !== false) {
              void translatorImpl.incoming(suggestionEn)
                .then((res) => {
                  if (res?.translated && res.text) {
                    emit(session.id, { type: 'prompt.suggestion', sessionId: session.id, suggestionEn, suggestionZh: res.text })
                  }
                })
                .catch(() => {})
            }
          }
          return
        }
        if (event.type === 'rate.limit' && event.info) {
          markApiResponse(turn)
          const merged = mergeRateLimitEvent(quotaCache, event.info, Date.now())
          if (merged) updateQuotaSnapshot(merged, session.id)
        }
        if (event.type === 'result' && event.usageReport) {
          markApiResponse(turn)
          const fromReport = normalizeUsageQuota(
            {
              subscription_type: quotaCache?.subscriptionType || null,
              rate_limits_available: Boolean(event.usageReport.rate_limits),
              rate_limits: event.usageReport.rate_limits,
              session: event.usageReport.session,
            },
            { now: Date.now(), responseAt: Date.now(), source: 'usage-report', accountKey: quotaCache?.accountKey || null },
          )
          if (fromReport) {
            updateQuotaSnapshot(fromReport, session.id)
          }
        }
        if (event.type === 'claude.init') {
          if (Array.isArray(event.capabilities) && event.capabilities.length) turn.capabilities = event.capabilities
          if (event.model && session.modelActual !== event.model) {
            session.modelActual = event.model
            session.updatedAt = Date.now()
            store.persist()
          }
          emit(session.id, { ...event, sessionId: session.id, modelActual: session.modelActual || event.model || null })
          return
        }
        if (!CORE_EVENT_TYPES.has(event.type)) {
          if (!Array.isArray(currentAssistant.telemetry)) currentAssistant.telemetry = []
          currentAssistant.telemetry.push(event)
          if (currentAssistant.telemetry.length > MAX_TELEMETRY_EVENTS) {
            currentAssistant.telemetry.splice(0, currentAssistant.telemetry.length - MAX_TELEMETRY_EVENTS)
          }
        }
        emit(session.id, { ...event, sessionId: session.id, messageId: currentAssistant.id })
      },
      onStderr: (chunk) => {
        const tail = String(chunk || '').trim()
        if (tail) emit(session.id, { type: 'claude.stderr', sessionId: session.id, messageId: turn.currentAssistant.id, text: tail.slice(-400) })
      },
    })
    turn.run = runPromise

    // Background completion handler; HTTP response already returned to the UI.
    ;(async () => {
      let pendingFallback = null
      try {
        const result = await runPromise.done
        const finalMessage = handledByBoundary && lastBoundaryMessage
          ? lastBoundaryMessage
          : finalizeTurnMessage(result.message, { forceCancelled: turn.interruptedCurrent || turn.hardCancelled || turn.cancelled, sessionId: result.sessionId })
        const activeTranslator = handledByBoundary ? lastBoundaryTranslator : turn.liveTranslator

        if (!turn.hardCancelled && turn.queue.length > 0) {
          pendingFallback = turn.queue.shift()
          if (finalMessage.status === 'completed') {
            void translateCompletedMessage(session, finalMessage, activeTranslator, { updateSessionStatus: false })
          } else {
            activeTranslator?.abort()
          }
        } else {
          session.status = finalMessage.status === 'error' ? 'error' : finalMessage.status === 'cancelled' ? 'cancelled' : 'completed'
          session.updatedAt = Date.now()
          store.persist()
          emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })

          if (finalMessage.status === 'completed') {
            session.status = 'translating_output'
            emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
            await translateCompletedMessage(session, finalMessage, activeTranslator)
          } else {
            activeTranslator?.abort()
            session.status = 'idle'
            session.updatedAt = Date.now()
            store.persist()
            emit(session.id, { type: 'session.status', sessionId: session.id, status: session.status })
          }
        }
      } catch (error) {
        turn.liveTranslator?.abort()
        log.error?.('[turn] unexpected completion error:', error)
        const currentAssistant = turn.currentAssistant
        const index = session.messages.findIndex((message) => message.id === currentAssistant.id)
        const failed = index >= 0 ? session.messages[index] : currentAssistant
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
        if (deltaState.timer) {
          clearTimeout(deltaState.timer)
          deltaState.timer = null
        }
        if (thinkingState.timer) {
          clearTimeout(thinkingState.timer)
          thinkingState.timer = null
        }
        activeTurns.delete(session.id)
        invalidateTurnCaches()
        emit(session.id, { type: 'queue.updated', sessionId: session.id, queue: [] })
      }
      if (pendingFallback && !turn.hardCancelled) {
        try {
          await startTurn(session, pendingFallback.userMessage.textZh, {
            pretranslated: {
              text: pendingFallback.userMessage.textZh,
              textEn: pendingFallback.textEn,
              translationStatus: pendingFallback.userMessage.translationStatus,
            },
            existingUserMessage: pendingFallback.userMessage,
            existingAssistantMessage: pendingFallback.assistantMessage,
            contentBlocks: pendingFallback.contentBlocks || null,
            attachmentPreviews: pendingFallback.userMessage.attachments || null,
          })
          // Re-attach any remaining queued items from the exited process.
          const restarted = activeTurns.get(session.id)
          if (restarted && turn.queue.length > 0) {
            for (const item of turn.queue) {
              const pushed = typeof restarted.run?.pushMessage === 'function'
                ? restarted.run.pushMessage({
                    prompt: item.textEn,
                    contentBlocks: item.contentBlocks || [],
                    userMessageUuid: item.userMessage.uuid,
                    priority: item.priority,
                  })
                : { ok: false }
              item.pushedToSdk = Boolean(pushed.ok)
              restarted.queue.push(item)
            }
            emit(session.id, { type: 'queue.updated', sessionId: session.id, queue: publicQueue(restarted) })
          }
        } catch (error) {
          log.error?.('[turn] failed to start queued turn:', error)
        }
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
    const safeWrite = (chunk) => {
      if (res.writableEnded || res.destroyed) return
      try {
        res.write(chunk)
      } catch {
        // Disconnect cleanup runs on close/error.
      }
    }
    safeWrite(': connected\n\n')
    const send = (event) => {
      safeWrite(`id: ${event.id}\nevent: message\ndata: ${JSON.stringify(event)}\n\n`)
    }
    if (lastId > 0 && bus.canReplayFrom?.(sessionId, lastId)) {
      for (const missed of bus.eventsAfter(sessionId, lastId)) send(missed)
    } else {
      // Fall back to an authoritative snapshot when connecting fresh or after ring-buffer eviction.
      const snapshot = store.getSession(sessionId)
      if (snapshot) {
        safeWrite(`event: message\ndata: ${JSON.stringify({ type: 'session.snapshot', sessionId, session: snapshot })}\n\n`)
      }
    }
    const unsubscribe = bus.subscribe(sessionId, send)
    const heartbeat = setInterval(() => safeWrite(': ping\n\n'), 15_000)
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
      const ext = path.extname(filePath).toLowerCase()
      const type = MIME[ext] || 'application/octet-stream'
      const isHtml = ext === '.html'
      const isImmutable = normalized.startsWith('/assets/')
      const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))
      const canGzip = acceptsGzip && GZIP_EXTS.has(ext) && stat.size >= GZIP_MIN_BYTES && stat.size <= GZIP_MAX_BYTES
      const headers = {
        'content-type': type,
        'cache-control': isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff',
      }
      if (isHtml) headers['content-security-policy'] = LOOPBACK_CSP
      if (canGzip) {
        const cacheKey = `${filePath}:${stat.mtimeMs}:${stat.size}`
        let gz = isImmutable ? gzipAssetCache.get(cacheKey) : null
        if (!gz) {
          const rawBuf = await fsp.readFile(filePath)
          gz = await gzipAsync(rawBuf, { level: 6 })
          if (isImmutable) {
            gzipAssetCache.delete(cacheKey)
            gzipAssetCache.set(cacheKey, gz)
            if (gzipAssetCache.size > GZIP_CACHE_MAX_ENTRIES) {
              gzipAssetCache.delete(gzipAssetCache.keys().next().value)
            }
          }
        }
        headers['content-encoding'] = 'gzip'
        headers['vary'] = 'Accept-Encoding'
        headers['content-length'] = gz.length
        res.writeHead(200, headers)
        return req.method === 'HEAD' ? res.end() : res.end(gz)
      }
      headers['content-length'] = stat.size
      res.writeHead(200, headers)
      if (req.method === 'HEAD') return res.end()
      const stream = fs.createReadStream(filePath)
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
      res.on('close', () => stream.destroy())
      return stream.pipe(res)
    } catch {
      // SPA fallback for client-side routes.
      if (!path.extname(normalized)) {
        try {
          const html = await fsp.readFile(path.join(distDir, 'index.html'))
          res.writeHead(200, {
            'content-type': MIME['.html'],
            'cache-control': 'no-cache',
            'x-content-type-options': 'nosniff',
            'content-security-policy': LOOPBACK_CSP,
          })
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
    if (pathname === '/api/quota' && method === 'GET') {
      const force = url.searchParams.get('refresh') === '1'
      const reason = url.searchParams.get('reason') === 'popover' ? 'popover' : 'passive'
      const sessionId = url.searchParams.get('sessionId') || null
      return sendJson(res, 200, await fetchLiveQuota({ force, reason, sessionId }))
    }
    if (pathname === '/api/claude/auth-status' && method === 'GET') {
      if (typeof bridgeImpl.authStatus !== 'function') {
        return sendJson(res, 501, { ok: false, loggedIn: false, error: 'authStatus is unavailable on this bridge.' })
      }
      const status = await bridgeImpl.authStatus()
      if (status?.ok && status.loggedIn) syncQuotaAccountOwner(status)
      const { email: _omitEmail, ...publicAuth } = status || {}
      return sendJson(res, 200, publicAuth)
    }
    if (pathname === '/api/wsl/status' && method === 'GET') {
      const distro = settings.distro || DEFAULT_DISTRO
      const status = await getWslDistroStatus(distro)
      return sendJson(res, 200, { ok: true, ...status })
    }
    if (pathname === '/api/wsl/control' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = body.action === 'start' ? 'start' : body.action === 'stop' ? 'stop' : ''
      if (!action) return sendJson(res, 400, { ok: false, error: 'action must be start or stop' })
      const distro = settings.distro || DEFAULT_DISTRO
      if (action === 'stop') {
        if (activeTurns.size > 0) {
          return sendJson(res, 409, { ok: false, error: '当前有正在执行的 CLI 任务，请先停止后再关闭 WSL。' })
        }
        // Tear down legacy server.js + clip-watch.exe + WSL keepalive first so the distro stays stopped.
        desktopImpl.stop?.({ stopDesktop: false })
        const status = await stopWslDistro(distro)
        // Do not call bridgeImpl.probe({ force: true }) after stopping: running `wsl.exe ... --version` would immediately wake the VM back up.
        const stoppedClaude = status.running
          ? await bridgeImpl.probe({ force: true })
          : {
              available: false,
              version: null,
              error: 'WSL 已停止',
              distro,
              claudeBin: settings.claudeBin,
            }
        if (!status.running && bridgeImpl && 'probeCache' in bridgeImpl) {
          bridgeImpl.probeCache = { at: Date.now(), value: stoppedClaude }
        }
        const health = await probeHealth({ claudeOverride: stoppedClaude }).catch(() => null)
        return sendJson(res, 200, { ok: !status.running, action, status, health })
      }
      const status = await startWslDistro(distro)
      const health = await probeHealth({ force: true }).catch(() => null)
      return sendJson(res, 200, { ok: status.running, action, status, health })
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
    if (pathname === '/api/desktop/window/status' && method === 'GET') {
      const distro = settings.distro || DEFAULT_DISTRO
      const wslStatus = await getWslDistroStatus(distro)
      if (!wslStatus.running) {
        return sendJson(res, 200, {
          ok: true,
          wslRunning: false,
          windowActive: false,
          vncState: 'stopped',
          novncActive: false,
          sseActive: false,
          controlActive: false,
        })
      }
      const win = await desktopImpl.getWindowStatus?.()
      return sendJson(res, 200, { ok: true, wslRunning: true, ...(win || {}) })
    }
    if (pathname === '/api/desktop/window' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = body.action === 'start' || body.action === 'stop' || body.action === 'restart' ? body.action : ''
      if (!action) return sendJson(res, 400, { ok: false, error: 'action must be start, stop, or restart' })
      if (action === 'stop') {
        desktopImpl.stop?.({ stopDesktop: false })
      }
      const result = await desktopImpl.controlWindow?.(action)
      if (!result || result.ok === false) {
        return sendJson(res, 502, { ok: false, error: result?.error || '操作 Claude 桌面窗口失败' })
      }
      return sendJson(res, 200, result)
    }
    if (pathname === '/api/desktop/wslg-viewer' && method === 'GET') {
      const status = await desktopImpl.getWslgViewerStatus?.()
      return sendJson(res, 200, status || { ok: false, active: false })
    }
    if (pathname === '/api/desktop/wslg-viewer' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = body.action === 'start' || body.action === 'stop' ? body.action : ''
      if (!action) return sendJson(res, 400, { ok: false, error: 'action must be start or stop' })
      const result = await desktopImpl.controlWslgViewer?.(action)
      if (!result || result.ok === false) {
        return sendJson(res, 502, { ok: false, active: false, error: result?.error || '操作 WSLg 窗口失败' })
      }
      return sendJson(res, 200, result)
    }
    if (pathname === '/api/desktop/wslg-native' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = body.action === 'start' || body.action === 'stop' ? body.action : ''
      if (!action) return sendJson(res, 400, { ok: false, error: 'action must be start or stop' })
      if (action === 'start') {
        desktopImpl.stop?.({ stopDesktop: false })
      }
      const result = await desktopImpl.controlWslgNative?.(action)
      if (!result || result.ok === false) {
        return sendJson(res, 502, { ok: false, nativeActive: false, error: result?.error || '操作原生 WSLg 窗口失败' })
      }
      return sendJson(res, 200, result)
    }
    if (pathname === '/api/desktop/wsl-terminal' && method === 'POST') {
      const result = desktopImpl.openWslTerminal?.()
      if (!result || result.ok === false) {
        return sendJson(res, 502, { ok: false, error: result?.error || '打开 WSL 终端失败' })
      }
      return sendJson(res, 200, result)
    }
    if (pathname === '/api/desktop/gps' && method === 'GET') {
      const result = await desktopImpl.getGpsStatus?.()
      if (!result) return sendJson(res, 502, { ok: false, active: false, error: 'GPS status unavailable' })
      return sendJson(res, result.ok === false ? 502 : 200, result)
    }
    if (pathname === '/api/desktop/gps' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = body.action === 'start' || body.action === 'stop' ? body.action : ''
      if (!action) return sendJson(res, 400, { ok: false, error: 'action must be start or stop' })
      const result = await desktopImpl.controlGps?.(action)
      if (!result || result.ok === false) {
        return sendJson(res, 502, { ok: false, active: false, error: result?.error || '切换 GPS 模拟失败' })
      }
      return sendJson(res, 200, result)
    }
    if (pathname === '/api/desktop/gps/config' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await desktopImpl.saveGpsConfig?.(body)
      if (!result || result.ok === false) {
        return sendJson(res, 400, { ok: false, error: result?.error || '保存 GPS 配置失败' })
      }
      return sendJson(res, 200, result)
    }
    if (pathname === '/api/desktop/gps/detect-ip' && method === 'POST') {
      const result = await desktopImpl.detectGpsFromIp?.()
      if (!result || result.ok === false) {
        return sendJson(res, 502, { ok: false, error: result?.error || '按出口 IP 查询失败' })
      }
      return sendJson(res, 200, result)
    }
    if (pathname === '/api/desktop/services' && method === 'POST') {
      const body = await readJsonBody(req)
      const action = body.action === 'start' ? 'start' : 'stop'
      const waitStatus = async (predicate, timeoutMs) => {
        const deadline = Date.now() + timeoutMs
        let last = await desktopImpl.pingLegacy()
        while (!predicate(last) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 250))
          last = await desktopImpl.pingLegacy()
        }
        return last
      }
      let status
      if (action === 'stop') {
        desktopImpl.stopWslServices?.()
        status = await waitStatus((s) => !s.vncOk && !s.sseOk && !s.controlOk, 6000)
        // Reclaim legacy server.js + clip-watch.exe when the desktop stack is turned off;
        // future desktop / env-check / browser actions restart it lazily on demand.
        desktopImpl.stop?.({ stopDesktop: false })
        status = { ...status, ready: false }
      } else {
        if (body.source === 'auto') {
          if (desktopImpl.isAutoStartSuppressed?.()) {
            const current = await desktopImpl.pingLegacy()
            return sendJson(res, 200, { ok: false, skipped: 'native-stopped', action, status: current })
          }
          const wslg = await desktopImpl.getWslgViewerStatus?.()
          if (!wslg?.ok || wslg.nativeActive) {
            const current = await desktopImpl.pingLegacy()
            return sendJson(res, 200, { ok: false, skipped: wslg?.nativeActive ? 'native-active' : 'wslg-unknown', action, status: current })
          }
        }
        // Kick off WSL unit startup in parallel with the Windows legacy bridge so toggles settle quickly.
        desktopImpl.startWslServices?.()
        await desktopImpl.ensureCore?.()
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
      if (body?.mode === 'wsl-type' || body?.target === 'wslg') {
        const result = await desktopImpl.coreProxy('/api/send', {
          method: 'POST',
          body: {
            ...body,
            mode: body?.mode === 'clipboard' ? 'clipboard' : 'wsl-type',
            autoCopy: false,
          },
          timeoutMs: 180_000,
        })
        return sendJson(res, result.status, result.data)
      }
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
      const refresh = url.searchParams.get('refresh') === '1'
      const rawCatalog = await modelCatalogCache.getOrLoad(
        `${settings.distro}|${settings.claudeBin}`,
        () => filesImpl.readModelCatalog(),
        { force: refresh },
      )
      const catalog = { ...rawCatalog, models: Array.isArray(rawCatalog?.models) ? rawCatalog.models.map((m) => ({ ...m })) : [] }
      const cachedOnly = url.searchParams.get('cachedOnly') === '1'
      const support = await getFastModeSupport({ cachedOnly })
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
      const params = {
        dir: url.searchParams.get('dir') || undefined,
        limit: url.searchParams.get('limit') || 60,
        offset: url.searchParams.get('offset') || 0,
        includeWorktrees: url.searchParams.get('includeWorktrees') !== '0',
        includeProgrammatic: url.searchParams.get('includeProgrammatic') !== '0',
      }
      const key = `${params.dir || ''}|${params.limit}|${params.offset}|${params.includeWorktrees}|${params.includeProgrammatic}`
      const sessions = await cliSessionsCache.getOrLoad(
        key,
        () => claudeSessionsImpl.listSessions(params),
        { force: url.searchParams.get('refresh') === '1' },
      )
      return sendJson(res, 200, { ok: true, sessions })
    }
    if (pathname === '/api/claude/sessions/usage' && method === 'GET') {
      const params = {
        recent: url.searchParams.get('recent') === '1',
        entrypoint: url.searchParams.get('entrypoint') || undefined,
        excludeInternal: url.searchParams.has('excludeInternal') ? url.searchParams.get('excludeInternal') === '1' : undefined,
      }
      const key = `${params.recent}|${params.entrypoint || ''}|${params.excludeInternal ?? ''}`
      const usage = await usageStatsCache.getOrLoad(
        key,
        () => claudeSessionsImpl.readUsageStats(params),
        { force: url.searchParams.get('refresh') === '1' },
      )
      return sendJson(res, 200, { ok: true, usage })
    }
    const subagentsMatch = pathname.match(/^\/api\/claude\/sessions\/([^/]+)\/subagents$/)
    if (subagentsMatch && method === 'GET') {
      const cliSessionId = decodeURIComponent(subagentsMatch[1])
      if (typeof claudeSessionsImpl.listSubagents !== 'function') {
        return sendJson(res, 501, { ok: false, error: 'Subagent listing is unavailable.' })
      }
      const agents = await claudeSessionsImpl.listSubagents(cliSessionId, { dir: url.searchParams.get('dir') || undefined })
      return sendJson(res, 200, { ok: true, agents })
    }
    const subagentMsgsMatch = pathname.match(/^\/api\/claude\/sessions\/([^/]+)\/subagents\/([^/]+)\/messages$/)
    if (subagentMsgsMatch && method === 'GET') {
      const cliSessionId = decodeURIComponent(subagentMsgsMatch[1])
      const agentId = decodeURIComponent(subagentMsgsMatch[2])
      if (typeof claudeSessionsImpl.getSubagentMessages !== 'function') {
        return sendJson(res, 501, { ok: false, error: 'Subagent messages are unavailable.' })
      }
      const messages = await claudeSessionsImpl.getSubagentMessages(cliSessionId, agentId, {
        dir: url.searchParams.get('dir') || undefined,
        limit: url.searchParams.get('limit') || 120,
        offset: url.searchParams.get('offset') || 0,
      })
      return sendJson(res, 200, { ok: true, agentId, messages })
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
          cliSessionsCache.clear()
          return sendJson(res, 200, { ok: true, sessionId: result?.sessionId || null, result })
        }
        if (action === 'rename') {
          const result = await claudeSessionsImpl.renameSession(cliSessionId, body.title, { dir: body.dir })
          cliSessionsCache.clear()
          return sendJson(res, 200, { ok: true, ...result })
        }
        if (action === 'tag') {
          const result = await claudeSessionsImpl.tagSession(cliSessionId, body.tag, { dir: body.dir })
          cliSessionsCache.clear()
          return sendJson(res, 200, { ok: true, ...result })
        }
        if (action === 'archive') {
          const result = await claudeSessionsImpl.archiveSession(cliSessionId, { dir: body.dir })
          cliSessionsCache.clear()
          return sendJson(res, 200, { ok: true, ...result })
        }
        if (action === 'unarchive') {
          const result = await claudeSessionsImpl.unarchiveSession(cliSessionId, { dir: body.dir })
          cliSessionsCache.clear()
          return sendJson(res, 200, { ok: true, ...result })
        }
      }
    }
    const claudeSessionMatch = pathname.match(/^\/api\/claude\/sessions\/([^/]+)$/)
    if (claudeSessionMatch) {
      const cliSessionId = decodeURIComponent(claudeSessionMatch[1])
      if (method === 'DELETE') {
        const result = await claudeSessionsImpl.deleteSession(cliSessionId, { dir: url.searchParams.get('dir') || undefined })
        cliSessionsCache.clear()
        usageStatsCache.clear()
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
    if (pathname === '/api/wsl/distros' && method === 'GET') {
      const distros = await listWslDistros()
      return sendJson(res, 200, { ok: true, distros })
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
      store.persist({ immediate: true })
      bridgeImpl.updateConfig({ distro: settings.distro, claudeBin: settings.claudeBin })
      filesImpl.setDistro(settings.distro)
      gitImpl.setDistro(settings.distro)
      modelCatalogCache.clear()
      workspacesCache.clear()
      gitReadCache.clear()
      claudeSessionsImpl.setDistro?.(settings.distro)
      desktopImpl.setDistro?.(settings.distro)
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
      // Omit getContextUsage from the default idle probe because an empty temporary Query has no session history.
      const defaultInspectMethods = SDK_INSPECT_METHODS.filter((item) => item !== 'getContextUsage')
      const methods = methodsParam ? methodsParam.split(',').map((item) => item.trim()).filter(Boolean) : defaultInspectMethods
      const invalid = methods.filter((method) => !SDK_INSPECT_METHODS.includes(method))
      if (invalid.length) {
        return sendJson(res, 400, { ok: false, error: `Unsupported inspection methods: ${invalid.join(', ')}` })
      }
      const result = await bridgeImpl.inspectSdk({ cwd, sdk: settings.sdk, methods })
      if (result?.methods?.accountInfo?.ok) {
        syncQuotaAccountOwner(result.methods.accountInfo.value)
      } else if (typeof bridgeImpl.authStatus === 'function') {
        const localAuth = await bridgeImpl.authStatus().catch(() => null)
        if (localAuth) {
          if (localAuth.ok && localAuth.loggedIn) syncQuotaAccountOwner(localAuth)
          const { email: _omitEmail, ...publicAuth } = localAuth
          result.authStatus = publicAuth
        }
      }
      return sendJson(res, 200, { ok: true, ...result })
    }

    if (pathname === '/api/sdk/resolve-settings' && method === 'POST') {
      const body = await readJsonBody(req)
      const cwd = body.cwd || settings.defaultCwd || '/home/claude'
      if (!isSafeCwd(cwd)) return sendJson(res, 400, { ok: false, error: 'Invalid workspace path' })
      if (typeof claudeSessionsImpl.resolveSettings !== 'function') {
        return sendJson(res, 501, { ok: false, error: 'resolveSettings is unavailable.' })
      }
      const result = await claudeSessionsImpl.resolveSettings({ cwd, settingSources: body.settingSources })
      return sendJson(res, 200, { ok: true, ...result })
    }

    if (pathname === '/api/sdk/match-denied-models' && method === 'POST') {
      const body = await readJsonBody(req)
      if (typeof claudeSessionsImpl.matchDeniedModels !== 'function') {
        return sendJson(res, 501, { ok: false, error: 'matchDeniedModels is unavailable.' })
      }
      const result = await claudeSessionsImpl.matchDeniedModels(body.models || [], body.deniedModels)
      return sendJson(res, 200, { ok: true, result })
    }

    if (pathname === '/api/sdk/prewarm' && method === 'POST') {
      const body = await readJsonBody(req)
      const cwd = body.cwd || settings.defaultCwd || '/home/claude'
      if (!isSafeCwd(cwd)) return sendJson(res, 400, { ok: false, error: 'Invalid workspace path' })
      if (typeof bridgeImpl.prewarm !== 'function') {
        return sendJson(res, 501, { ok: false, error: 'SDK prewarm requires the official Agent SDK bridge.' })
      }
      const allowBypass = Boolean(body.allowBypass ?? settings.permissionMode === 'bypassPermissions')
      const result = await bridgeImpl.prewarm({ cwd, sdk: settings.sdk, allowBypass })
      return sendJson(res, 200, { ok: Boolean(result.ok), ...result })
    }

    const mcpMatch = pathname.match(/^\/api\/sdk\/mcp\/(status|toggle|reconnect|read-resource|set-servers|permission-override)$/)
    if (mcpMatch) {
      const op = mcpMatch[1]
      const body = method === 'POST' ? await readJsonBody(req) : {}
      const sessionId = method === 'GET' ? url.searchParams.get('sessionId') : body.sessionId
      const session = sessionId ? store.getSession(String(sessionId)) : null
      const active = session ? activeTurns.get(session.id) : null
      const runControl = async (action, args = []) => {
        if (active && typeof active.run?.control === 'function') return active.run.control(action, args)
        if (typeof bridgeImpl.callSdkMethod !== 'function') {
          throw Object.assign(new Error('SDK MCP controls require the official Agent SDK bridge.'), { statusCode: 501 })
        }
        const cwd = session?.cwd || body.cwd || url.searchParams.get('cwd') || settings.defaultCwd || '/home/claude'
        return bridgeImpl.callSdkMethod({ cwd, sdk: { ...(settings.sdk || {}), ...(session?.sdk || {}) }, method: action, args })
      }
      if (op === 'status' && method === 'GET') {
        return sendJson(res, 200, { ok: true, servers: await runControl('mcpServerStatus', []) })
      }
      if (op === 'toggle' && method === 'POST') {
        return sendJson(res, 200, { ok: true, result: await runControl('toggleMcpServer', [String(body.serverName || ''), Boolean(body.enabled)]) })
      }
      if (op === 'reconnect' && method === 'POST') {
        return sendJson(res, 200, { ok: true, result: await runControl('reconnectMcpServer', [String(body.serverName || '')]) })
      }
      if (op === 'read-resource' && method === 'POST') {
        return sendJson(res, 200, { ok: true, result: await runControl('readMcpResource', [String(body.serverName || ''), String(body.uri || '')]) })
      }
      if (op === 'set-servers' && method === 'POST') {
        if (!body.servers || typeof body.servers !== 'object' || Array.isArray(body.servers)) {
          return sendJson(res, 400, { ok: false, error: 'servers must be an object' })
        }
        return sendJson(res, 200, { ok: true, result: await runControl('setMcpServers', [body.servers]) })
      }
      if (op === 'permission-override' && method === 'POST') {
        const mode = body.mode === null ? null : String(body.mode || 'default')
        return sendJson(res, 200, { ok: true, result: await runControl('setMcpPermissionModeOverride', [String(body.serverName || ''), mode]) })
      }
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
          if (!active) {
            store.updateSession(session.id, { permissionMode: next })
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
          const rewound = await bridgeImpl.rewindFiles({
            cwd: session.cwd,
            sdk: { ...(settings.sdk || {}), ...(session.sdk || {}) },
            sessionId: session.claudeSessionId,
            userMessageUuid: uuid,
            dryRun: Boolean(options.dryRun),
          })
          emit(session.id, { type: 'session.updated', session })
          return sendJson(res, 200, { ok: true, action, result: rewound, session })
        }

        let result
        if (active) {
          if (typeof active.run?.control !== 'function') {
            return sendJson(res, 501, { ok: false, error: 'Active turn does not support SDK controls.' })
          }
          result = await active.run.control(action, payload)
          // Record the effective permission mode returned by the CLI rather than assuming the request succeeded verbatim.
          if (session && action === 'setPermissionMode') {
            const effectiveMode = result && typeof result === 'object' && typeof result.mode === 'string'
              ? normalizePermissionMode(result.mode)
              : normalizePermissionMode(payload[0])
            store.updateSession(session.id, { permissionMode: effectiveMode })
          }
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
        let updated = store.updateSession(session.id, patch)
        const active = activeTurns.get(session.id)
        if (active && typeof active.run?.control === 'function') {
          if (patch.model !== undefined) void active.run.control('setModel', [patch.model]).catch(() => {})
          if (patch.permissionMode !== undefined) {
            const applied = await active.run.control('setPermissionMode', [patch.permissionMode]).catch(() => null)
            if (applied && typeof applied === 'object' && typeof applied.mode === 'string') {
              const effectiveMode = normalizePermissionMode(applied.mode)
              if (PERMISSION_MODES.includes(effectiveMode) && effectiveMode !== updated.permissionMode) {
                updated = store.updateSession(session.id, { permissionMode: effectiveMode })
              }
            }
          }
          if (patch.sdk && Object.prototype.hasOwnProperty.call(patch.sdk, 'maxThinkingTokens')) {
            void active.run.control('setMaxThinkingTokens', [patch.sdk.maxThinkingTokens ?? null]).catch(() => {})
          }
        }
        emit(session.id, { type: 'session.updated', session: updated })
        return sendJson(res, 200, { ok: true, session: updated })
      }
      if (method === 'DELETE') {
        const deleteClaudeFile = url.searchParams.get('deleteClaudeFile') === '1'
        const linkedClaudeId = session.claudeSessionId || null
        const linkedCwd = session.cwd || undefined
        const active = activeTurns.get(session.id)
        if (active) {
          active.cancelled = true
          active.hardCancelled = true
          if (Array.isArray(active.queue)) active.queue.length = 0
          active.liveTranslator?.abort?.()
          active.run?.cancel?.()
        }
        activeTurns.delete(session.id)
        bus.clear?.(session.id)
        store.deleteSession(session.id)
        store.persist({ immediate: true })
        let deletedClaudeFile = false
        let wslDeleteError = null
        if (deleteClaudeFile && linkedClaudeId && typeof claudeSessionsImpl.deleteSession === 'function') {
          try {
            await claudeSessionsImpl.deleteSession(linkedClaudeId, { dir: linkedCwd })
            deletedClaudeFile = true
            cliSessionsCache.clear()
            usageStatsCache.clear()
          } catch (error) {
            wslDeleteError = error?.message || String(error)
          }
        }
        return sendJson(res, 200, { ok: true, deletedClaudeFile, ...(wslDeleteError ? { wslDeleteError } : {}) })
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
      const body = await readJsonBody(req, 20 * 1024 * 1024)
      const attachments = Array.isArray(body.attachments) ? body.attachments : []
      const active = activeTurns.get(session.id)
      if (active) {
        if (body.mode === 'strict') {
          return sendJson(res, 409, { ok: false, error: 'A turn is already running in this session.' })
        }
        const mode = body.mode === 'interrupt' ? 'interrupt' : 'queue'
        const priority = body.priority || (mode === 'interrupt' ? 'now' : 'next')
        const queued = await enqueueOnActiveTurn(session, active, body.text, { mode, priority, attachments })
        return sendJson(res, 202, { ok: true, ...queued })
      }
      const started = await startTurn(session, body.text, { attachments })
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
      active.hardCancelled = true
      if (Array.isArray(active.queue) && active.queue.length) {
        for (const item of active.queue) {
          item.userMessage.queued = false
          emit(session.id, { type: 'message.updated', sessionId: session.id, message: item.userMessage })
        }
        active.queue.length = 0
        emit(session.id, { type: 'queue.updated', sessionId: session.id, queue: [] })
      }
      active.liveTranslator?.abort?.()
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

    const elicitationMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/elicitations\/([^/]+)$/)
    if (elicitationMatch && method === 'POST') {
      const session = store.getSession(elicitationMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const active = activeTurns.get(session.id)
      if (!active || typeof active.run?.resolveElicitation !== 'function') {
        return sendJson(res, 409, { ok: false, error: 'No active turn with pending elicitations.' })
      }
      const body = await readJsonBody(req)
      const result = active.run.resolveElicitation(elicitationMatch[2], {
        action: body.action,
        content: body.content,
      })
      if (!result) return sendJson(res, 404, { ok: false, error: 'Elicitation request not found or already resolved.' })
      return sendJson(res, 200, { ok: true, result })
    }

    const userDialogMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/dialogs\/([^/]+)$/)
    if (userDialogMatch && method === 'POST') {
      const session = store.getSession(userDialogMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const active = activeTurns.get(session.id)
      if (!active || typeof active.run?.resolveUserDialog !== 'function') {
        return sendJson(res, 409, { ok: false, error: 'No active turn with pending dialogs.' })
      }
      const body = await readJsonBody(req)
      const result = active.run.resolveUserDialog(decodeURIComponent(userDialogMatch[2]), {
        behavior: body.behavior === 'completed' ? 'completed' : 'cancelled',
        result: body.result,
      })
      if (!result) return sendJson(res, 404, { ok: false, error: 'Dialog request not found or already resolved.' })
      return sendJson(res, 200, { ok: true, result })
    }

    const contextUsageMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context-usage$/)
    if (contextUsageMatch && method === 'GET') {
      const session = store.getSession(contextUsageMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const detail = url.searchParams.get('detail') === 'full' ? 'full' : 'summary'
      const live = url.searchParams.get('live') === '1'
      const active = activeTurns.get(session.id)
      try {
        let usage = null
        if (active && typeof active.run?.control === 'function') {
          const rawUsage = await active.run.control('getContextUsage', [{ detail }])
          usage = normalizeContextUsage(rawUsage, session)
          if (usage && typeof usage === 'object') {
            session.lastContextUsage = usage
            store.persist()
          }
          return sendJson(res, 200, { ok: true, usage, cached: false })
        }
        if (!live) {
          // Idle sessions return the cached snapshot without cold-starting a WSL claude CLI process.
          return sendJson(res, 200, { ok: true, usage: session.lastContextUsage || null, cached: true })
        }
        if (session.claudeSessionId && typeof bridgeImpl.callSdkMethod === 'function') {
          const rawUsage = await bridgeImpl.callSdkMethod({
            cwd: session.cwd,
            sdk: { ...(settings.sdk || {}), ...(session.sdk || {}) },
            method: 'getContextUsage',
            args: [{ detail }],
            resumeSessionId: session.claudeSessionId,
          })
          usage = normalizeContextUsage(rawUsage, session)
          if (usage && typeof usage === 'object') {
            session.lastContextUsage = usage
            store.persist()
          }
        }
        return sendJson(res, 200, { ok: true, usage, cached: false })
      } catch (error) {
        return sendJson(res, 200, { ok: false, usage: session.lastContextUsage || null, error: error?.message || String(error) })
      }
    }

    const stopTaskMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/tasks\/([^/]+)\/stop$/)
    if (stopTaskMatch && method === 'POST') {
      const session = store.getSession(stopTaskMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const active = activeTurns.get(session.id)
      if (!active || typeof active.run?.control !== 'function') {
        return sendJson(res, 409, { ok: false, error: '当前没有运行中的任务会话' })
      }
      await active.run.control('stopTask', [decodeURIComponent(stopTaskMatch[2])])
      return sendJson(res, 200, { ok: true })
    }

    const backgroundTaskMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/tasks\/background$/)
    if (backgroundTaskMatch && method === 'POST') {
      const session = store.getSession(backgroundTaskMatch[1])
      if (!session) return sendJson(res, 404, { ok: false, error: 'Session not found' })
      const active = activeTurns.get(session.id)
      if (!active || typeof active.run?.control !== 'function') {
        return sendJson(res, 409, { ok: false, error: '当前没有运行中的前台任务' })
      }
      const body = await readJsonBody(req)
      const args = typeof body.toolUseId === 'string' && body.toolUseId.trim() ? [body.toolUseId.trim()] : []
      const backgrounded = await active.run.control('backgroundTasks', args)
      return sendJson(res, 200, { ok: true, backgrounded: Boolean(backgrounded) })
    }

    if (pathname === '/api/translate/outgoing' && method === 'POST') {
      const body = await readJsonBody(req)
      const translated = await translateOutgoingText(body.text, { allowEmpty: true })
      return sendJson(res, 200, { ok: true, ...translated })
    }

    if (pathname === '/api/translate/test' && method === 'POST') {
      const started = Date.now()
      const sample = '你好，帮我检查一下服务状态。'
      try {
        const result = await translatorImpl.translate('outgoing', sample, { skipCache: true })
        return sendJson(res, 200, {
          ok: true,
          sample,
          output: result.text,
          provider: result.provider || 'unknown',
          model: result.model || '',
          latencyMs: Date.now() - started,
        })
      } catch (error) {
        return sendJson(res, 200, {
          ok: false,
          sample,
          error: error.message || '翻译测试失败',
          details: Array.isArray(error.details) ? error.details.slice(0, 6) : [],
          latencyMs: Date.now() - started,
        })
      }
    }

    if (pathname === '/api/files/workspaces' && method === 'GET') {
      const projects = await workspacesCache.getOrLoad(
        `${settings.distro}|${ALLOWED_PROJECTS}`,
        () => filesImpl.listProjects(),
        { force: url.searchParams.get('refresh') === '1' },
      )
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
    if (pathname === '/api/files/search' && method === 'GET') {
      const query = url.searchParams.get('q') || ''
      const root = url.searchParams.get('root') || settings.defaultCwd || ALLOWED_PROJECTS
      const limit = Number(url.searchParams.get('limit') || 30)
      const result = await filesImpl.searchFiles(query, { root, limit })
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
    if (pathname === '/api/files/stat' && method === 'POST') {
      const body = await readJsonBody(req)
      const result = await filesImpl.statBatch(body.paths)
      return sendJson(res, 200, { ok: true, ...result })
    }
    if ((pathname === '/api/files/media' || pathname === '/api/files/raw') && (method === 'GET' || method === 'HEAD')) {
      const target = url.searchParams.get('path')
      if (!target) return sendJson(res, 400, { ok: false, error: 'path required' })
      const media = pathname === '/api/files/raw'
        ? await filesImpl.resolveRawPreviewFile(target)
        : await filesImpl.resolveMediaFile(target)
      const download = url.searchParams.get('download') === '1'
      const asciiName = path.posix.basename(media.path).replace(/[^\x20-\x7E]|["\\]/g, '_')
      const baseHeaders = {
        'Content-Type': media.mimeType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(download ? { 'Content-Disposition': `attachment; filename="${asciiName}"` } : {}),
      }
      const rangeHeader = req.headers.range
      if (rangeHeader && typeof rangeHeader === 'string') {
        const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/)
        if (!match || (match[1] === '' && match[2] === '')) {
          res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${media.size}` })
          res.end()
          return
        }
        let start = match[1] === '' ? 0 : Number(match[1])
        let end = match[2] === '' ? media.size - 1 : Number(match[2])
        if (match[1] === '' && match[2] !== '') {
          const suffixLen = Number(match[2])
          if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
            res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${media.size}` })
            res.end()
            return
          }
          start = Math.max(0, media.size - suffixLen)
          end = media.size - 1
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= media.size) {
          res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${media.size}` })
          res.end()
          return
        }
        end = Math.min(end, media.size - 1)
        const chunkSize = end - start + 1
        res.writeHead(206, {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${media.size}`,
          'Content-Length': chunkSize,
        })
        if (method === 'HEAD') {
          res.end()
          return
        }
        const stream = fs.createReadStream(media.uncPath, { start, end })
        stream.on('error', () => {
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
        req.on('close', () => stream.destroy())
        stream.pipe(res)
        return
      }
      res.writeHead(200, { ...baseHeaders, 'Content-Length': media.size })
      if (method === 'HEAD') {
        res.end()
        return
      }
      const stream = fs.createReadStream(media.uncPath)
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
      req.on('close', () => stream.destroy())
      stream.pipe(res)
      return
    }
    if (pathname === '/api/files/reveal' && method === 'POST') {
      const body = await readJsonBody(req)
      if (!body.path) return sendJson(res, 400, { ok: false, error: 'path required' })
      const result = await filesImpl.revealOrOpen(body.path, body.action)
      return sendJson(res, 200, { ok: true, ...result })
    }
    if (pathname === '/api/files/git-diff' && method === 'GET') {
      const requestedSession = url.searchParams.get('sessionId') ? store.getSession(url.searchParams.get('sessionId')) : null
      const target = url.searchParams.get('path') || requestedSession?.cwd || settings.defaultCwd || ALLOWED_PROJECTS
      if (typeof filesImpl.gitDiff !== 'function') return sendJson(res, 501, { ok: false, error: 'Git diff is unavailable.' })
      const scope = url.searchParams.get('scope') || 'all'
      const skipStatus = url.searchParams.get('skipStatus') === '1'
      const result = await gitReadCache.getOrLoad(
        `diff|${target}|${scope}|${skipStatus}`,
        () => filesImpl.gitDiff(target, { scope, skipStatus }),
        { force: url.searchParams.get('refresh') === '1' },
      )
      return sendJson(res, 200, { ok: true, ...result })
    }
    if (pathname.startsWith('/api/git/')) {
      const getTarget = (explicitPath, sessionId) => {
        const s = sessionId ? store.getSession(sessionId) : null
        return explicitPath || s?.cwd || settings.defaultCwd || ALLOWED_PROJECTS
      }
      if (pathname === '/api/git/status' && method === 'GET') {
        const target = getTarget(url.searchParams.get('path'), url.searchParams.get('sessionId'))
        const result = await gitReadCache.getOrLoad(
          `status|${target}`,
          () => gitImpl.status(target),
          { force: url.searchParams.get('refresh') === '1' },
        )
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (pathname === '/api/git/branches' && method === 'GET') {
        const target = getTarget(url.searchParams.get('path'), url.searchParams.get('sessionId'))
        return sendJson(res, 200, { ok: true, ...(await gitImpl.branches(target)) })
      }
      if (pathname === '/api/git/log' && method === 'GET') {
        const target = getTarget(url.searchParams.get('path'), url.searchParams.get('sessionId'))
        const result = await gitImpl.log(target, {
          limit: Number(url.searchParams.get('limit') || 80),
          query: url.searchParams.get('query') || '',
          branch: url.searchParams.get('branch') || '',
        })
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (pathname === '/api/git/commit-diff' && method === 'GET') {
        const target = getTarget(url.searchParams.get('path'), url.searchParams.get('sessionId'))
        const hash = url.searchParams.get('hash') || ''
        return sendJson(res, 200, { ok: true, ...(await gitImpl.commitDiff(target, hash)) })
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const target = getTarget(body.path, body.sessionId)
        try {
          if (pathname === '/api/git/init') return sendJson(res, 200, { ok: true, ...(await gitImpl.init(target)) })
          if (pathname === '/api/git/stage') return sendJson(res, 200, { ok: true, ...(await gitImpl.stage(target, body)) })
          if (pathname === '/api/git/unstage') return sendJson(res, 200, { ok: true, ...(await gitImpl.unstage(target, body)) })
          if (pathname === '/api/git/discard') return sendJson(res, 200, { ok: true, ...(await gitImpl.discard(target, body)) })
          if (pathname === '/api/git/commit') return sendJson(res, 200, { ok: true, ...(await gitImpl.commit(target, body)) })
          if (pathname === '/api/git/checkout') return sendJson(res, 200, { ok: true, ...(await gitImpl.checkout(target, body.branch)) })
          if (pathname === '/api/git/branch-create') return sendJson(res, 200, { ok: true, ...(await gitImpl.createBranch(target, body)) })
          if (pathname === '/api/git/fetch') return sendJson(res, 200, { ok: true, ...(await gitImpl.fetch(target)) })
          if (pathname === '/api/git/pull') return sendJson(res, 200, { ok: true, ...(await gitImpl.pull(target)) })
          if (pathname === '/api/git/push') return sendJson(res, 200, { ok: true, ...(await gitImpl.push(target, body)) })
          if (pathname === '/api/git/stash') return sendJson(res, 200, { ok: true, ...(await gitImpl.stash(target, body)) })
        } finally {
          gitReadCache.clear()
        }
      }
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
            disposeWslRunner()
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
      try {
        await bridgeImpl.disposeSpare?.()
      } catch {
        // ignore
      }
      await new Promise((resolve) => server.close(() => resolve()))
      disposeWslRunner()
      await store.flush()
    },
  }
}

function canonicalEntryPath(p) {
  const resolved = path.resolve(p)
  let real = resolved
  try {
    real = fs.realpathSync(resolved)
  } catch {
    // Keep resolved path when realpath is unavailable
  }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

// Resolve symlinks/junctions and drive-letter casing so direct launches under redirected AppData still start.
const isMain =
  Boolean(process.argv[1]) &&
  canonicalEntryPath(process.argv[1]) === canonicalEntryPath(fileURLToPath(import.meta.url))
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