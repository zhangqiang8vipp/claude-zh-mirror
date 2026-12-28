import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { DATA_DIR, ALLOWED_HOME, DEFAULT_DISTRO, DEFAULT_CLAUDE_BIN } from './paths.mjs'
import { normalizeSdkOptions, SDK_CONTROL_DEFAULTS } from './sdk-options.mjs'

export const PERMISSION_MODES = ['manual', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions']
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

export const DEFAULT_SETTINGS = {
  theme: 'system',
  displayMode: 'zh', // zh | en | bilingual
  translateInput: true,
  translateOutput: true,
  model: '',
  effort: 'high',
  fastMode: false,
  ultracode: false,
  permissionMode: 'manual',
  distro: DEFAULT_DISTRO,
  claudeBin: DEFAULT_CLAUDE_BIN,
  defaultCwd: ALLOWED_HOME,
  showThinking: false,
  onboardingDone: false,
  sdk: { ...SDK_CONTROL_DEFAULTS },
}

const STATE_VERSION = 2
const MAX_SESSIONS = 200

export function createId(prefix = 's') {
  return `${prefix}_${crypto.randomUUID()}`
}

export class WorkbenchStore {
  constructor({ dataDir = DATA_DIR, now = () => Date.now(), persistDelayMs = 180 } = {}) {
    this.dataDir = dataDir
    this.statePath = path.join(dataDir, 'state.json')
    this.now = now
    this.persistDelayMs = Math.max(0, Number(persistDelayMs) || 0)
    this.state = { version: STATE_VERSION, settings: { ...DEFAULT_SETTINGS }, sessions: [] }
    this.saveChain = Promise.resolve()
    this.persistTimer = null
    this.dirty = false
    this.loaded = false
  }

  async load() {
    if (this.loaded) return this
    await fsp.mkdir(this.dataDir, { recursive: true })
    try {
      const raw = await fsp.readFile(this.statePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && parsed.version === STATE_VERSION) {
        this.state.settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...(parsed.settings || {}) })
        this.state.sessions = Array.isArray(parsed.sessions)
          ? parsed.sessions.map(normalizeSession).filter((session) => hasConversation(session) || session.status === 'running')
          : []
        this.state.lastQuota = parsed.lastQuota && typeof parsed.lastQuota === 'object' ? parsed.lastQuota : null
        this.state.lastSdkCatalog = parsed.lastSdkCatalog && typeof parsed.lastSdkCatalog === 'object' ? parsed.lastSdkCatalog : null
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('[store] failed to read state:', error.message)
    }
    this.loaded = true
    return this
  }

  get settings() {
    return this.state.settings
  }

  getLastQuota() {
    return this.state.lastQuota || null
  }

  setLastQuota(snapshot) {
    this.state.lastQuota = snapshot && typeof snapshot === 'object' ? snapshot : null
    this.persist()
    return this.state.lastQuota
  }

  getLastSdkCatalog() {
    return this.state.lastSdkCatalog || null
  }

  setLastSdkCatalog(snapshot) {
    this.state.lastSdkCatalog = snapshot && typeof snapshot === 'object' ? snapshot : null
    this.persist()
    return this.state.lastSdkCatalog
  }

  updateSettings(patch) {
    const allowed = Object.keys(DEFAULT_SETTINGS)
    for (const key of allowed) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) {
        const value = patch[key]
        if (key === 'sdk') {
          this.state.settings.sdk = normalizeSdkOptions(value, { strict: true })
          continue
        }
        if (key === 'displayMode' && !['zh', 'en', 'bilingual'].includes(value)) continue
        if (key === 'permissionMode' && !PERMISSION_MODES.includes(value)) continue
        if (key === 'effort' && !EFFORT_LEVELS.includes(value)) continue
        if (typeof DEFAULT_SETTINGS[key] === 'boolean' && typeof value !== 'boolean') continue
        if (typeof DEFAULT_SETTINGS[key] === 'string') {
          if (typeof value !== 'string' || value.length > 500) continue
        }
        this.state.settings[key] = value
      }
    }
    this.persist()
    return this.state.settings
  }

  listSessions() {
    return [...this.state.sessions]
      .filter((session) => hasConversation(session))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((session) => summarizeSession(session))
  }

  getSession(id) {
    return this.state.sessions.find((session) => session.id === id) || null
  }

  createSession({ title, cwd, model, effort, fastMode, ultracode, permissionMode } = {}) {
    const now = this.now()
    const session = {
      id: createId('sess'),
      title: sanitizeTitle(title) || 'New session',
      createdAt: now,
      updatedAt: now,
      cwd: cwd || this.state.settings.defaultCwd || ALLOWED_HOME,
      model: model ?? this.state.settings.model ?? '',
      effort: normalizeEffort(effort ?? this.state.settings.effort),
      fastMode: normalizeBoolean(fastMode, this.state.settings.fastMode),
      ultracode: normalizeBoolean(ultracode, this.state.settings.ultracode),
      permissionMode: normalizePermissionMode(permissionMode || this.state.settings.permissionMode),
      modelActual: null,
      claudeSessionId: null,
      sdk: {},
      status: 'idle',
      messages: [],
    }
    this.state.sessions.unshift(session)
    if (this.state.sessions.length > MAX_SESSIONS) {
      this.state.sessions.splice(MAX_SESSIONS)
    }
    this.persist()
    return session
  }

  updateSession(id, patch) {
    const session = this.getSession(id)
    if (!session) return null
    const allowed = ['title', 'cwd', 'model', 'effort', 'fastMode', 'ultracode', 'permissionMode', 'status', 'claudeSessionId', 'modelActual', 'sdk']
    for (const key of allowed) {
      if (!patch || !Object.prototype.hasOwnProperty.call(patch, key)) continue
      if (patch[key] === undefined) continue
      if (key === 'permissionMode') session[key] = normalizePermissionMode(patch[key])
      else if (key === 'effort') session[key] = normalizeEffort(patch[key])
      else if (key === 'fastMode') session[key] = normalizeBoolean(patch[key], false)
      else if (key === 'ultracode') session[key] = normalizeBoolean(patch[key], false)
      else if (key === 'sdk') session[key] = normalizeSdkOptions(patch[key], { strict: true })
      else session[key] = patch[key]
    }
    session.updatedAt = this.now()
    this.persist()
    return session
  }

  deleteSession(id) {
    const index = this.state.sessions.findIndex((session) => session.id === id)
    if (index < 0) return false
    this.state.sessions.splice(index, 1)
    this.persist()
    return true
  }

  _scheduleWrite() {
    this.saveChain = this.saveChain
      .then(async () => {
        if (!this.dirty) return
        this.dirty = false
        // Serialize only when writing so burst mutations coalesce into one JSON.stringify + rename.
        const snapshot = JSON.stringify(this.state)
        await fsp.mkdir(this.dataDir, { recursive: true })
        const tmp = `${this.statePath}.${process.pid}.tmp`
        await fsp.writeFile(tmp, snapshot, 'utf8')
        await renameWithRetry(tmp, this.statePath)
      })
      .catch((error) => {
        this.dirty = true
        console.error('[store] persist failed:', error.message)
      })
    return this.saveChain
  }

  persist({ immediate = false } = {}) {
    this.dirty = true
    if (immediate || this.persistDelayMs === 0) {
      if (this.persistTimer) {
        clearTimeout(this.persistTimer)
        this.persistTimer = null
      }
      return this._scheduleWrite()
    }
    if (!this.persistTimer) {
      this.persistTimer = setTimeout(() => {
        this.persistTimer = null
        void this._scheduleWrite()
      }, this.persistDelayMs)
      this.persistTimer.unref?.()
    }
    return this.saveChain
  }

  async flush() {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (this.dirty) {
      await this._scheduleWrite()
    }
    await this.saveChain
    return this
  }
}

export function hasConversation(session) {
  if (!session || !Array.isArray(session.messages)) return false
  // A created-but-unspoken draft is not a real session yet.
  return session.messages.some((message) => message && message.role === 'user')
}

export function summarizeSession(session) {
  const last = session.messages?.[session.messages.length - 1]
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    cwd: session.cwd,
    model: session.model || '',
    effort: normalizeEffort(session.effort),
    fastMode: Boolean(session.fastMode),
    ultracode: Boolean(session.ultracode),
    modelActual: session.modelActual || null,
    claudeSessionId: session.claudeSessionId || null,
    permissionMode: normalizePermissionMode(session.permissionMode),
    status: session.status,
    messageCount: session.messages?.length || 0,
    preview: previewOf(last),
  }
}

function previewOf(message) {
  if (!message) return ''
  const text = message.textZh || message.textEn || message.text || ''
  return text.replace(/[#>*`\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90)
}

export function normalizePermissionMode(value) {
  if (value === 'default') return 'manual'
  return PERMISSION_MODES.includes(value) ? value : 'manual'
}

export function normalizeEffort(value) {
  return EFFORT_LEVELS.includes(value) ? value : 'high'
}

function normalizeBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : Boolean(fallback)
}

function normalizeSettings(settings) {
  let sdk = { ...SDK_CONTROL_DEFAULTS }
  try {
    sdk = normalizeSdkOptions(settings.sdk, { strict: false })
  } catch {
    // keep defaults
  }
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    permissionMode: normalizePermissionMode(settings.permissionMode),
    effort: normalizeEffort(settings.effort),
    fastMode: normalizeBoolean(settings.fastMode, DEFAULT_SETTINGS.fastMode),
    ultracode: normalizeBoolean(settings.ultracode, DEFAULT_SETTINGS.ultracode),
    sdk,
  }
}

function normalizeSession(session) {
  return {
    ...session,
    title: sanitizeTitle(session.title) || 'New session',
    cwd: session.cwd || ALLOWED_HOME,
    model: session.model || '',
    effort: normalizeEffort(session.effort),
    fastMode: Boolean(session.fastMode),
    ultracode: Boolean(session.ultracode),
    modelActual: session.modelActual || null,
    permissionMode: normalizePermissionMode(session.permissionMode),
    claudeSessionId: session.claudeSessionId || null,
    sdk: session.sdk && typeof session.sdk === 'object' && !Array.isArray(session.sdk) ? session.sdk : {},
    status: session.status || 'idle',
    messages: Array.isArray(session.messages) ? session.messages : [],
  }
}

export function sanitizeTitle(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, 80)
}

async function renameWithRetry(tmpPath, targetPath, retries = 4) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await fsp.rename(tmpPath, targetPath)
      return
    } catch (error) {
      const transient = error?.code === 'EPERM' || error?.code === 'EBUSY' || error?.code === 'EACCES'
      if (!transient || attempt === retries) throw error
      await new Promise((resolve) => setTimeout(resolve, 15 * 2 ** attempt))
    }
  }
}

export function makeDataDirForTests(prefix = 'claude-zh-v2-test-') {
  return fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || '/tmp', prefix))
}