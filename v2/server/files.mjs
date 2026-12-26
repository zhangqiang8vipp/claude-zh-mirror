import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  ALLOWED_HOME,
  ALLOWED_PROJECTS,
  DEFAULT_DISTRO,
  isBlockedPosix,
  isSafeCwd,
  normalizePosix,
  toUncFilePath,
  toWslUnc,
} from './paths.mjs'

const execFileAsync = promisify(execFile)
const MAX_GIT_DIFF_BYTES = 200_000
const SKIP_NAMES = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build'])
const SKIP_SEARCH_NAMES = new Set([...SKIP_NAMES, 'colab-cli-venv', 'site-packages', 'include', 'snap'])
const MAX_ENTRIES = 500
const MAX_PREVIEW_BYTES = 256 * 1024
const MODEL_CATALOG_DIR = '/home/claude/.claude/cache/model-catalog'

const FALLBACK_MODELS = [
  { id: 'claude-opus-5-6', name: 'Opus 5.6', shortName: 'Opus', description: 'For complex work and everyday tasks', section: 'main', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', shortName: 'Sonnet', description: 'Most efficient for simpler tasks', section: 'main', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-fable-5-2', name: 'Fable 5.2', shortName: 'Fable', description: 'For your toughest challenges', section: 'main', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', shortName: 'Haiku', description: 'Fastest for quick answers', section: 'main', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-opus-5-5', name: 'Opus 5.5', shortName: 'Opus', description: 'Previous flagship Opus', section: 'overflow', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', shortName: 'Sonnet', description: 'Previous balanced Sonnet', section: 'overflow', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
]

export class WorkspaceFiles {
  constructor({ distro = DEFAULT_DISTRO } = {}) {
    this.distro = distro
  }

  setDistro(distro) {
    if (distro) this.distro = distro
  }

  async listProjects() {
    const unc = toUncFilePath(ALLOWED_PROJECTS, this.distro)
    try {
      const entries = await fsp.readdir(unc, { withFileTypes: true })
      return entries
        .filter((entry) => entry.isDirectory() && !SKIP_NAMES.has(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 100)
        .map((entry) => {
          const posixPath = `${ALLOWED_PROJECTS}/${entry.name}`
          return { name: entry.name, posixPath, uncPath: toUncFilePath(posixPath, this.distro) }
        })
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'ENOTDIR') return []
      throw error
    }
  }

  /** Browse WSL folders for the session cwd picker: any accessible real directory in the distro. */
  async listFolders(posixPath = ALLOWED_HOME) {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) {
      throw Object.assign(new Error('该目录不可用（系统虚拟目录或 Windows 挂载被禁止）'), { statusCode: 400 })
    }
    const unc = toWslUnc(normalized, this.distro)
    let dirents = []
    try {
      dirents = await fsp.readdir(unc, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { path: normalized, parent: parentOf(normalized), entries: [] }
      }
      if (error.code === 'EACCES' || error.code === 'EPERM') {
        throw Object.assign(new Error(`没有权限读取该目录：${normalized}`), { statusCode: 403 })
      }
      throw error
    }
    const entries = dirents
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => ({ entry, child: normalized === '/' ? `/${entry.name}` : `${normalized}/${entry.name}` }))
      .filter(({ entry }) => normalized !== '/' || !entry.name.startsWith('.'))
      .filter(({ child }) => !isBlockedPosix(child))
      .sort((a, b) => a.entry.name.localeCompare(b.entry.name))
      .slice(0, MAX_ENTRIES)
      .map(({ entry, child }) => ({ name: entry.name, posixPath: child, uncPath: toWslUnc(child, this.distro) }))
    return { path: normalized, parent: parentOf(normalized), entries }
  }

  /** Bounded, breadth-first folder search for fast keyboard navigation in the cwd picker. */
  async searchFolders(rawQuery, { root = ALLOWED_HOME, limit = 30 } = {}) {
    const query = String(rawQuery ?? '').trim().toLowerCase()
    const normalizedRoot = normalizePosix(root || ALLOWED_HOME) || ALLOWED_HOME
    if (!isSafeCwd(normalizedRoot)) {
      throw Object.assign(new Error('该目录不可用（系统虚拟目录或 Windows 挂载被禁止）'), { statusCode: 400 })
    }
    const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 60))
    if (!query) return { root: normalizedRoot, results: [], truncated: false, scanned: 0 }

    const startedAt = Date.now()
    const maxDepth = 5
    const maxScanned = 1800
    const timeBudgetMs = 1400
    const queue = [{ dir: normalizedRoot, depth: 0 }]
    const results = []
    let scanned = 0
    let truncated = false

    while (queue.length) {
      if (Date.now() - startedAt > timeBudgetMs || scanned >= maxScanned) {
        truncated = true
        break
      }
      const { dir, depth } = queue.shift()
      let dirents
      try {
        dirents = await fsp.readdir(toWslUnc(dir, this.distro), { withFileTypes: true })
      } catch {
        continue
      }
      scanned += 1
      const dirs = dirents
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_SEARCH_NAMES.has(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 250)
      for (const entry of dirs) {
        const child = dir === '/' ? `/${entry.name}` : `${dir}/${entry.name}`
        if (isBlockedPosix(child)) continue
        const lower = entry.name.toLowerCase()
        const index = lower.indexOf(query)
        if (index >= 0) {
          const rootDepth = normalizedRoot === '/' ? 0 : normalizedRoot.split('/').length
          const depthDelta = child.split('/').length - rootDepth - 1
          const score =
            lower === query
              ? 1000
              : lower.startsWith(query)
                ? 700 - Math.min(lower.length - query.length, 50)
                : 500 - Math.min(index, 60) - Math.max(depthDelta, 0) * 8
          results.push({
            name: entry.name,
            posixPath: child,
            uncPath: toWslUnc(child, this.distro),
            score,
            depth: Math.max(depthDelta, 0),
          })
        }
        if (depth + 1 < maxDepth && dirs.length <= 200) queue.push({ dir: child, depth: depth + 1 })
      }
    }

    results.sort(
      (a, b) =>
        b.score - a.score ||
        a.posixPath.length - b.posixPath.length ||
        a.posixPath.localeCompare(b.posixPath),
    )
    return {
      root: normalizedRoot,
      results: results.slice(0, safeLimit).map(({ score, ...rest }) => rest),
      truncated: truncated || results.length > safeLimit,
      scanned,
    }
  }

  /** Create a new folder in any writable WSL directory (never root). */
  async createFolder(parentPath, rawName) {
    const parent = normalizePosix(parentPath || ALLOWED_PROJECTS)
    if (!parent || !isSafeCwd(parent) || parent === '/') {
      throw Object.assign(new Error('请先进入一个可写目录再新建文件夹'), { statusCode: 400 })
    }
    const name = String(rawName ?? '').trim()
    if (!name || name.length > 80) throw new Error('folder name must be 1-80 characters')
    if (name === '.' || name === '..' || name.startsWith('.') || /[\/\\\0]/.test(name)) {
      throw new Error('invalid folder name')
    }
    const posixPath = `${parent}/${name}`
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) throw new Error('invalid folder path')
    const uncPath = toUncFilePath(normalized, this.distro)
    try {
      await fsp.mkdir(uncPath, { recursive: false })
    } catch (error) {
      if (error.code === 'EEXIST') throw Object.assign(new Error('文件夹已存在'), { statusCode: 409 })
      if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS') {
        throw Object.assign(new Error('当前目录没有写入权限'), { statusCode: 403 })
      }
      throw error
    }
    return { name, posixPath: normalized, uncPath, parent }
  }

  async listTree(posixPath = ALLOWED_PROJECTS) {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) throw new Error('path must be an accessible WSL directory')
    const unc = toUncFilePath(normalized, this.distro)
    const entries = await fsp.readdir(unc, { withFileTypes: true })
    const mapped = entries
      .map((entry) => ({ entry, childPosix: normalized === '/' ? `/${entry.name}` : `${normalized}/${entry.name}` }))
      .filter(({ childPosix }) => !isBlockedPosix(childPosix))
      .filter(({ entry }) => !SKIP_NAMES.has(entry.name))
      .sort((a, b) => Number(b.entry.isDirectory()) - Number(a.entry.isDirectory()) || a.entry.name.localeCompare(b.entry.name))
      .slice(0, MAX_ENTRIES)
    const result = []
    for (const { entry, childPosix } of mapped) {
      let size = null
      let mtime = null
      try {
        const stat = await fsp.stat(toUncFilePath(childPosix, this.distro))
        size = stat.size
        mtime = stat.mtimeMs
      } catch {
        // Broken symlink or permission edge case: still list the entry.
      }
      result.push({
        name: entry.name,
        type: entry.isDirectory() ? 'directory' : 'file',
        posixPath: childPosix,
        uncPath: toUncFilePath(childPosix, this.distro),
        size,
        mtime,
      })
    }
    return { path: normalized, entries: result, truncated: entries.length > MAX_ENTRIES }
  }

  async readText(posixPath) {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) throw new Error('path must be an accessible WSL directory')
    const unc = toUncFilePath(normalized, this.distro)
    const stat = await fsp.stat(unc)
    if (!stat.isFile()) throw new Error('not a regular file')
    if (stat.size > MAX_PREVIEW_BYTES) {
      return { path: normalized, uncPath: unc, size: stat.size, binary: false, truncated: true, text: '' }
    }
    const buffer = await fsp.readFile(unc)
    const binary = looksBinary(buffer)
    return {
      path: normalized,
      uncPath: unc,
      size: stat.size,
      binary,
      truncated: false,
      text: binary ? '' : buffer.toString('utf8'),
    }
  }

  /**
   * Read Claude Code's own cached model catalog (the same catalog the CLI/SDK uses for /model).
   * Read-only from WSL: nothing is installed or modified in the distro.
   */
  async _git(cwd, args, { timeout = 8000 } = {}) {
    const { stdout } = await execFileAsync(
      'wsl.exe',
      ['-d', this.distro, '--', 'git', '-C', cwd, '--no-pager', ...args],
      {
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' },
      },
    )
    return stdout
  }

  /** Read-only working tree summary + unified diff via WSL git (never writes to the workspace). */
  async gitDiff(rawCwd, { scope = 'all' } = {}) {
    const cwd = normalizePosix(rawCwd)
    if (!cwd || !isSafeCwd(cwd)) {
      throw Object.assign(new Error('该目录不可用（系统虚拟目录或 Windows 挂载被禁止）'), { statusCode: 400 })
    }
    const mode = ['all', 'staged', 'unstaged'].includes(scope) ? scope : 'all'
    try {
      const toplevel = (await this._git(cwd, ['rev-parse', '--show-toplevel'])).trim()
      if (!toplevel || !isSafeCwd(toplevel)) {
        return { isRepo: false, cwd, toplevel: null, scope: mode, branch: null, diff: '', status: [], untracked: [], truncated: false }
      }
      const [branchRaw, statusRaw] = await Promise.all([
        this._git(toplevel, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ''),
        this._git(toplevel, ['status', '--short', '--untracked-files=all']),
      ])
      const statusLines = statusRaw.split(/\r?\n/).filter(Boolean).slice(0, 400)
      const untracked = statusLines.filter((line) => line.startsWith('??')).map((line) => line.slice(3)).slice(0, 100)
      let diffArgs
      if (mode === 'staged') diffArgs = ['diff', '--no-color', '--cached', '--']
      else if (mode === 'unstaged') diffArgs = ['diff', '--no-color', '--']
      else diffArgs = ['diff', '--no-color', 'HEAD', '--']
      let diff = ''
      try {
        diff = await this._git(toplevel, diffArgs)
      } catch (error) {
        if (mode === 'all') {
          // Unborn HEAD (repo without commits): compare index + worktree against the empty tree.
          diff = await this._git(toplevel, ['diff', '--no-color', '--']).catch(() => '')
        } else {
          throw error
        }
      }
      let truncated = false
      if (Buffer.byteLength(diff, 'utf8') > MAX_GIT_DIFF_BYTES) {
        diff = Buffer.from(diff, 'utf8').subarray(0, MAX_GIT_DIFF_BYTES).toString('utf8')
        truncated = true
      }
      return {
        isRepo: true,
        cwd,
        toplevel,
        scope: mode,
        branch: branchRaw.trim() || null,
        diff,
        status: statusLines,
        untracked,
        truncated,
      }
    } catch (error) {
      if (error.code === 'ETIMEDOUT' || error.killed) {
        throw Object.assign(new Error('读取 git diff 超时'), { statusCode: 504 })
      }
      const stderr = String(error.stderr || error.message || '')
      if (/not a git repository/i.test(stderr)) {
        return { isRepo: false, cwd, toplevel: null, scope: mode, branch: null, diff: '', status: [], untracked: [], truncated: false }
      }
      if (/ENOENT|not recognized|not found/i.test(stderr) && /wsl|git/i.test(stderr)) {
        throw Object.assign(new Error(`WSL 中无法执行 git：${stderr.slice(0, 160)}`), { statusCode: 502 })
      }
      throw Object.assign(new Error(`读取 git 信息失败：${stderr.trim().slice(0, 240) || 'unknown error'}`), { statusCode: 502 })
    }
  }

  async readModelCatalog() {
    const dirUnc = toWslUnc(MODEL_CATALOG_DIR, this.distro)
    try {
      const names = await fsp.readdir(dirUnc)
      const candidates = names.filter((name) => name.endsWith('-cc.json') && !name.endsWith('.badges.json'))
      let newest = null
      for (const name of candidates) {
        try {
          const stat = await fsp.stat(`${dirUnc}\\${name}`)
          if (!newest || stat.mtimeMs > newest.mtimeMs) newest = { name, mtimeMs: stat.mtimeMs }
        } catch {
          // ignore unreadable cache file
        }
      }
      if (!newest) return { source: 'fallback', models: FALLBACK_MODELS, fetchedAt: null }
      const raw = await fsp.readFile(`${dirUnc}\\${newest.name}`, 'utf8')
      const parsed = JSON.parse(raw)
      const catalogModels = parsed?.catalog?.config?.models
      if (!Array.isArray(catalogModels) || catalogModels.length === 0) {
        return { source: 'fallback', models: FALLBACK_MODELS, fetchedAt: parsed?.fetchedAt || null }
      }
      // The desktop catalog variant carries `fast_mode` metadata that the CLI catalog omits.
      // Read it as a best-effort fallback; the live SDK supportedModels() result overrides it.
      const fastModeIds = new Set()
      try {
        const ccdNames = names.filter((name) => name.endsWith('-ccd.json'))
        let newestCcd = null
        for (const name of ccdNames) {
          const stat = await fsp.stat(`${dirUnc}\\${name}`)
          if (!newestCcd || stat.mtimeMs > newestCcd.mtimeMs) newestCcd = { name, mtimeMs: stat.mtimeMs }
        }
        if (newestCcd) {
          const ccd = JSON.parse(await fsp.readFile(`${dirUnc}\\${newestCcd.name}`, 'utf8'))
          const ccdModels = ccd?.catalog?.config?.models
          if (Array.isArray(ccdModels)) {
            for (const model of ccdModels) {
              if (model && typeof model.id === 'string' && model.fast_mode) fastModeIds.add(model.id)
            }
          }
        }
      } catch {
        // fast_mode metadata is optional
      }
      const models = catalogModels
        .filter((model) => model && typeof model.id === 'string' && model.section !== 'deprecated')
        .map((model) => {
          const effortOptions = Array.isArray(model.thinking?.effort_options)
            ? model.thinking.effort_options.map((item) => item?.id).filter((id) => typeof id === 'string')
            : []
          const efforts = Array.isArray(model.runtime?.effort_levels) && model.runtime.effort_levels.length
            ? model.runtime.effort_levels.filter((id) => typeof id === 'string')
            : effortOptions
          return {
            id: model.id,
            name: model.name || model.id,
            shortName: model.short_name || model.name || model.id,
            description: model.description || '',
            section: model.section || 'overflow',
            efforts,
            defaultEffort: model.runtime?.default_effort || (efforts.includes('high') ? 'high' : efforts[0] || ''),
            family: model.runtime?.family || model.id.split('-')[1] || '',
            supportsFastMode: fastModeIds.has(model.id) || Boolean(model.fast_mode),
          }
        })
      return { source: 'wsl-cli-catalog', cacheFile: newest.name, fetchedAt: parsed?.fetchedAt || null, models }
    } catch (error) {
      return { source: 'fallback', models: FALLBACK_MODELS, fetchedAt: null, warning: error.message }
    }
  }
}

function parentOf(posixPath) {
  if (posixPath === '/') return null
  const parent = path.posix.dirname(posixPath)
  return parent === '.' ? '/' : parent
}

export function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 1024))
  for (const byte of sample) {
    if (byte === 0) return true
  }
  return false
}