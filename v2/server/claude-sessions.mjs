import { spawn, execFile } from 'node:child_process'
import readline from 'node:readline'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { DEFAULT_DISTRO, isSafeCwd, normalizePosix, toWslUnc } from './paths.mjs'

const execFileAsync = promisify(execFile)

const WORKER_PATH = fileURLToPath(new URL('./session-worker.mjs', import.meta.url))
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_TIMEOUT_MS = 30_000

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 })
}

function requireUuid(value, label = 'sessionId') {
  const text = String(value || '').trim()
  if (!UUID_RE.test(text)) throw badRequest(`${label} 不是有效的 UUID`)
  return text
}

function cleanDir(dir) {
  if (dir == null || dir === '') return undefined
  const normalized = normalizePosix(String(dir))
  if (!normalized || !isSafeCwd(normalized)) throw badRequest('工作区目录不可用')
  return normalized
}

// Historical CLI transcripts created under disabled mounts (e.g. /mnt/d/...) still live inside
// ~/.claude/projects/; allow deleteSession to drop the unsafe dir hint and delete strictly by UUID.
function cleanDirOrIgnore(dir) {
  if (dir == null || dir === '') return undefined
  const normalized = normalizePosix(String(dir))
  return normalized && isSafeCwd(normalized) ? normalized : undefined
}

function cleanTitle(value, { optional = false } = {}) {
  if (value == null) {
    if (optional) return undefined
    throw badRequest('标题不能为空')
  }
  const title = String(value).replace(/\s+/g, ' ').trim()
  if (!title) {
    if (optional) return undefined
    throw badRequest('标题不能为空')
  }
  if (title.length > 200) throw badRequest('标题过长（最多 200 字符）')
  return title
}

function cleanTag(value) {
  if (value == null) return null
  const tag = String(value).trim()
  if (!tag) return null
  if (tag.length > 80) throw badRequest('标签过长（最多 80 字符）')
  return tag
}

function cleanInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(Math.trunc(n), max))
}

/**
 * Windows-side manager for the official SDK session exports (list/info/messages/fork/rename/
 * archive/tag/delete/usage). A dedicated worker with CLAUDE_CONFIG_DIR set to the WSL distro's
 * ~/.claude keeps env isolation intact, so mcp/claude CLI spawns never inherit the override.
 */
export class ClaudeSessionManager {
  constructor({ distro = DEFAULT_DISTRO, log = console } = {}) {
    this.distro = distro || DEFAULT_DISTRO
    this.log = log
    this.worker = null
    this.pending = new Map()
    this.seq = 0
  }

  setDistro(distro) {
    if (!distro || distro === this.distro) return
    this.distro = distro
    this.close()
  }

  _configDir() {
    return toWslUnc('/home/claude/.claude', this.distro)
  }

  _ensureWorker() {
    if (this.worker && !this.worker.killed && this.worker.exitCode == null) return this.worker
    const configDir = this._configDir()
    const child = spawn(process.execPath, [WORKER_PATH], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.worker = child
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      if (!line.trim()) return
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      const entry = this.pending.get(message.id)
      if (!entry) return
      this.pending.delete(message.id)
      clearTimeout(entry.timer)
      if (message.ok) entry.resolve(message.result)
      else {
        const error = new Error(message.error || 'Session operation failed')
        error.statusCode = /not found|no such|ENOENT/i.test(error.message) ? 404 : 502
        entry.reject(error)
      }
    })
    let stderr = ''
    child.stderr?.on('data', (data) => {
      stderr = `${stderr}${String(data || '')}`.slice(-2000)
    })
    const failAll = (reason) => {
      if (this.worker === child) this.worker = null
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer)
        entry.reject(Object.assign(new Error(reason), { statusCode: 502 }))
        this.pending.delete(id)
      }
    }
    child.on('error', (error) => failAll(`会话 worker 启动失败: ${error.message}`))
    child.on('exit', (code) => {
      if (this.pending.size > 0 || this.worker === child) {
        failAll(`会话 worker 已退出 (${code})${stderr.trim() ? `: ${stderr.trim().slice(-200)}` : ''}`)
      }
    })
    return child
  }

  _call(method, params = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const child = this._ensureWorker()
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Object.assign(new Error(`会话操作超时 (${method})`), { statusCode: 504 }))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(Object.assign(new Error(`无法写入会话 worker: ${error.message}`), { statusCode: 502 }))
      }
    })
  }

  async listSessions({ dir, limit = 60, offset = 0, includeWorktrees = true, includeProgrammatic = true } = {}) {
    const payload = {
      limit: cleanInt(limit, 60, 1, 200),
      offset: cleanInt(offset, 0, 0, 100_000),
      includeWorktrees: includeWorktrees !== false,
      includeProgrammatic: includeProgrammatic !== false,
    }
    const safeDir = cleanDir(dir)
    if (safeDir) payload.dir = safeDir
    const sessions = await this._call('listSessions', payload)
    return Array.isArray(sessions) ? sessions : []
  }

  async getSessionInfo(sessionId, { dir } = {}) {
    const id = requireUuid(sessionId)
    const options = {}
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    return (await this._call('getSessionInfo', { sessionId: id, options })) || null
  }

  async getSessionMessages(sessionId, { dir, limit = 80, offset = 0, includeSystemMessages = false } = {}) {
    const id = requireUuid(sessionId)
    const options = {
      limit: cleanInt(limit, 80, 1, 500),
      offset: cleanInt(offset, 0, 0, 100_000),
      includeSystemMessages: Boolean(includeSystemMessages),
    }
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    const messages = await this._call('getSessionMessages', { sessionId: id, options })
    return Array.isArray(messages) ? messages : []
  }

  async forkSession(sessionId, { dir, upToMessageId, title } = {}) {
    const id = requireUuid(sessionId)
    const options = {}
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    const cleanTitleValue = cleanTitle(title, { optional: true })
    if (cleanTitleValue) options.title = cleanTitleValue
    if (upToMessageId != null && String(upToMessageId).trim()) {
      const upTo = String(upToMessageId).trim()
      if (upTo.length > 200) throw badRequest('upToMessageId 过长')
      options.upToMessageId = upTo
    }
    return this._call('forkSession', { sessionId: id, options })
  }

  /**
   * Windows Node cannot always unlink the session directory over the \\wsl.localhost UNC share,
   * which leaves the SDK's deleteSession half-applied (transcript removed, folder left behind).
   * Remove any exact-UUID artifacts inside WSL as a verified fallback.
   */
  async _removeSessionArtifactsInWsl(sessionId) {
    const safeId = requireUuid(sessionId)
    const findMatchArgs = [
      '/home/claude/.claude/projects',
      '-mindepth',
      '2',
      '-maxdepth',
      '2',
      '(',
      '-name',
      safeId,
      '-o',
      '-name',
      `${safeId}.*`,
      ')',
    ]
    await execFileAsync(
      'wsl.exe',
      ['-d', this.distro, '--exec', 'find', ...findMatchArgs, '-prune', '-exec', 'rm', '-rf', '--', '{}', '+'],
      { timeout: 15_000, windowsHide: true },
    )
    const check = await execFileAsync(
      'wsl.exe',
      ['-d', this.distro, '--exec', 'find', ...findMatchArgs, '-print'],
      { timeout: 15_000, windowsHide: true },
    )
    return !String(check.stdout || '').trim()
  }

  async deleteSession(sessionId, { dir } = {}) {
    const id = requireUuid(sessionId)
    const safeDir = cleanDirOrIgnore(dir)
    const deleteWithOptions = (withDir) => this._call('deleteSession', { sessionId: id, options: withDir && safeDir ? { dir: safeDir } : {} })
    try {
      await deleteWithOptions(true)
    } catch (error) {
      const message = String(error?.message || '')
      // On Windows the SDK can mis-map `/tmp`-style project dirs; retry without dir and then clean exact UUID files in WSL.
      let lastError = error
      if (safeDir && /not found in project directory/i.test(message)) {
        try {
          await deleteWithOptions(false)
          return { deleted: true, sessionId: id }
        } catch (retryError) {
          lastError = retryError
        }
      }
      if (/still on disk|not found in project directory|ENOTEMPTY|EPERM|EACCES|EISDIR|EBUSY/i.test(String(lastError?.message || '')) || /not found in project directory/i.test(message)) {
        const cleared = await this._removeSessionArtifactsInWsl(id).catch(() => false)
        if (!cleared) throw lastError
        return { deleted: true, sessionId: id, cleanedResidual: true }
      }
      throw lastError
    }
    return { deleted: true, sessionId: id }
  }

  async renameSession(sessionId, title, { dir } = {}) {
    const id = requireUuid(sessionId)
    const options = {}
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    await this._call('renameSession', { sessionId: id, title: cleanTitle(title), options })
    return { renamed: true, sessionId: id }
  }

  async archiveSession(sessionId, { dir } = {}) {
    const id = requireUuid(sessionId)
    const options = {}
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    await this._call('archiveSession', { sessionId: id, options })
    return { archived: true, sessionId: id }
  }

  async unarchiveSession(sessionId, { dir } = {}) {
    const id = requireUuid(sessionId)
    const options = {}
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    await this._call('unarchiveSession', { sessionId: id, options })
    return { unarchived: true, sessionId: id }
  }

  async tagSession(sessionId, tag, { dir } = {}) {
    const id = requireUuid(sessionId)
    const options = {}
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    await this._call('tagSession', { sessionId: id, tag: cleanTag(tag), options })
    return { tagged: true, sessionId: id }
  }

  async listSubagents(sessionId, { dir } = {}) {
    const id = requireUuid(sessionId)
    const options = {}
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    const agents = await this._call('listSubagents', { sessionId: id, options })
    return Array.isArray(agents) ? agents : []
  }

  async getSubagentMessages(sessionId, agentId, { dir, limit = 120, offset = 0 } = {}) {
    const id = requireUuid(sessionId)
    const cleanAgent = String(agentId || '').trim()
    if (!cleanAgent || cleanAgent.length > 160 || /[\\/\0]/.test(cleanAgent)) {
      throw badRequest('agentId 无效')
    }
    const options = {
      limit: cleanInt(limit, 120, 1, 500),
      offset: cleanInt(offset, 0, 0, 100_000),
    }
    const safeDir = cleanDir(dir)
    if (safeDir) options.dir = safeDir
    const messages = await this._call('getSubagentMessages', { sessionId: id, agentId: cleanAgent, options })
    return Array.isArray(messages) ? messages : []
  }

  async resolveSettings({ cwd, settingSources } = {}) {
    const options = {}
    const safeDir = cleanDir(cwd)
    if (safeDir) options.cwd = safeDir
    if (Array.isArray(settingSources)) options.settingSources = settingSources.filter((s) => typeof s === 'string')
    return this._call('resolveSettings', { options })
  }

  async matchDeniedModels(models, deniedModels) {
    const list = Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m.trim()) : []
    const denied = Array.isArray(deniedModels) ? deniedModels.filter((m) => typeof m === 'string' && m.trim()) : undefined
    return this._call('matchDeniedModels', { models: list, deniedModels: denied })
  }

  async readUsageStats({ recent = false, entrypoint, excludeInternal } = {}) {
    const options = { recent: Boolean(recent) }
    if (entrypoint) options.entrypoint = String(entrypoint)
    if (typeof excludeInternal === 'boolean') options.excludeInternal = excludeInternal
    return this._call('readUsageStats', { options }, 40_000)
  }

  close() {
    const child = this.worker
    this.worker = null
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(Object.assign(new Error('会话 worker 已关闭'), { statusCode: 503 }))
      this.pending.delete(id)
    }
    if (child) {
      try {
        child.kill()
      } catch {
        // ignore
      }
    }
  }
}