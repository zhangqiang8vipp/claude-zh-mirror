import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import {
  ALLOWED_HOME,
  ALLOWED_PROJECTS,
  DEFAULT_DISTRO,
  isBlockedPosix,
  isSafeCwd,
  isWindows,
  normalizePosix,
  toUncFilePath,
  toWslUnc,
} from './paths.mjs'

const IMAGE_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
}
const VIDEO_MIME_MAP = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
}
const AUDIO_MIME_MAP = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
}
const SAFE_OPEN_EXTS = new Set([
  ...Object.keys(IMAGE_MIME_MAP),
  ...Object.keys(VIDEO_MIME_MAP),
  ...Object.keys(AUDIO_MIME_MAP),
  '.pdf',
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.tsv',
  '.docx',
  '.pptx',
  '.xlsx',
  '.blend',
  '.glb',
  '.gltf',
  '.obj',
  '.hdr',
  '.exr',
  '.tif',
  '.tiff',
  '.zip',
])

const RAW_PREVIEW_MIME_MAP = {
  ...IMAGE_MIME_MAP,
  ...VIDEO_MIME_MAP,
  ...AUDIO_MIME_MAP,
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'text/plain; charset=utf-8',
  '.hdr': 'application/octet-stream',
  '.exr': 'image/x-exr',
  '.zip': 'application/zip',
  '.db': 'application/x-sqlite3',
  '.sqlite': 'application/x-sqlite3',
  '.sqlite3': 'application/x-sqlite3',
}

const PREVIEW_KIND_MAP = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.pptx': 'pptx',
  '.xlsx': 'xlsx',
  '.csv': 'csv',
  '.tsv': 'csv',
  '.glb': 'model3d',
  '.gltf': 'model3d',
  '.obj': 'model3d',
  '.hdr': 'envmap',
  '.exr': 'envmap',
  '.zip': 'zip',
  '.db': 'sqlite',
  '.sqlite': 'sqlite',
  '.sqlite3': 'sqlite',
}

const CODE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.json', '.jsonc', '.md', '.mdx',
  '.css', '.scss', '.less', '.html', '.htm', '.xml', '.yaml', '.yml', '.toml', '.ini', '.conf',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.sql', '.rs', '.go', '.java', '.kt', '.c', '.h',
  '.cpp', '.hpp', '.cs', '.rb', '.php', '.lua', '.r', '.vue', '.svelte', '.graphql', '.env',
  '.log', '.txt', '.gitignore', '.dockerfile',
])

const BINARY_PREVIEW_KINDS = new Set(['image', 'video', 'audio', 'pdf', 'docx', 'pptx', 'xlsx', 'model3d', 'envmap', 'zip', 'sqlite'])
const MAX_STAT_BATCH = 40

export function getMediaInfo(posixPath) {
  const ext = path.posix.extname(String(posixPath || '')).toLowerCase()
  if (ext in IMAGE_MIME_MAP) return { mediaKind: 'image', mimeType: IMAGE_MIME_MAP[ext] }
  if (ext in VIDEO_MIME_MAP) return { mediaKind: 'video', mimeType: VIDEO_MIME_MAP[ext] }
  if (ext in AUDIO_MIME_MAP) return { mediaKind: 'audio', mimeType: AUDIO_MIME_MAP[ext] }
  return { mediaKind: null, mimeType: null }
}

export function getPreviewInfo(posixPath) {
  const base = path.posix.basename(String(posixPath || '')).toLowerCase()
  const ext = path.posix.extname(base)
  const { mediaKind, mimeType: mediaMime } = getMediaInfo(posixPath)
  if (mediaKind) {
    return { mediaKind, previewKind: mediaKind, mimeType: mediaMime }
  }
  if (ext in PREVIEW_KIND_MAP) {
    return { mediaKind: null, previewKind: PREVIEW_KIND_MAP[ext], mimeType: RAW_PREVIEW_MIME_MAP[ext] || 'application/octet-stream' }
  }
  if (CODE_EXTS.has(ext) || base === 'dockerfile' || base === 'makefile' || base === 'readme') {
    return { mediaKind: null, previewKind: 'code', mimeType: 'text/plain; charset=utf-8' }
  }
  return { mediaKind: null, previewKind: null, mimeType: null }
}

const execFileAsync = promisify(execFile)
const MAX_GIT_DIFF_BYTES = 200_000
const SKIP_NAMES = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build'])
const SKIP_SEARCH_NAMES = new Set([...SKIP_NAMES, 'colab-cli-venv', 'site-packages', 'include', 'snap'])
const MAX_ENTRIES = 500
const MAX_PREVIEW_BYTES = 256 * 1024
const MAX_CODE_PREVIEW_BYTES = 2 * 1024 * 1024
const MAX_RAW_PREVIEW_BYTES = 150 * 1024 * 1024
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

  /**
   * Bounded BFS file and folder search under a workspace root for @path composer mentions.
   * Skips heavy build/vendor directories and stays strictly inside safe WSL paths.
   */
  async searchFiles(rawQuery, { root = ALLOWED_HOME, limit = 30 } = {}) {
    const query = String(rawQuery ?? '').trim().toLowerCase().replace(/^@+/, '')
    const normalizedRoot = normalizePosix(root || ALLOWED_HOME) || ALLOWED_HOME
    if (!isSafeCwd(normalizedRoot)) {
      throw Object.assign(new Error('该目录不可用（系统虚拟目录或 Windows 挂载被禁止）'), { statusCode: 400 })
    }
    const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 60))
    const startedAt = Date.now()
    const maxDepth = 5
    const maxScanned = 1200
    const timeBudgetMs = 1000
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
      const visible = dirents
        .filter((entry) => !entry.name.startsWith('.') && !SKIP_SEARCH_NAMES.has(entry.name))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, 250)
      for (const entry of visible) {
        const child = dir === '/' ? `/${entry.name}` : `${dir}/${entry.name}`
        if (isBlockedPosix(child)) continue
        const relPath = normalizedRoot === '/' ? child.slice(1) : child.slice(normalizedRoot.length + 1)
        const lowerName = entry.name.toLowerCase()
        const lowerRel = relPath.toLowerCase()
        if (!query || lowerName.includes(query) || lowerRel.includes(query)) {
          const isDir = entry.isDirectory()
          const score = !query
            ? (depth === 0 ? 500 : 300 - depth * 40) + (isDir ? 10 : 0)
            : lowerName === query
              ? 1000
              : lowerName.startsWith(query)
                ? 800 - Math.min(lowerName.length - query.length, 40)
                : lowerRel.startsWith(query)
                  ? 700
                  : 500 - depth * 12
          results.push({
            name: entry.name,
            relPath: isDir ? `${relPath}/` : relPath,
            posixPath: child,
            type: isDir ? 'directory' : 'file',
            score,
          })
          if (!query && results.length >= safeLimit && depth >= 1) {
            truncated = true
            break
          }
        }
        if (entry.isDirectory() && depth + 1 < maxDepth && visible.length <= 200) {
          queue.push({ dir: child, depth: depth + 1 })
        }
      }
      if (truncated) break
    }

    results.sort((a, b) => b.score - a.score || a.relPath.length - b.relPath.length || a.relPath.localeCompare(b.relPath))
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
    const { mediaKind, previewKind, mimeType } = getPreviewInfo(normalized)
    if (previewKind && BINARY_PREVIEW_KINDS.has(previewKind)) {
      return {
        path: normalized,
        uncPath: unc,
        size: stat.size,
        binary: true,
        truncated: stat.size > MAX_RAW_PREVIEW_BYTES,
        text: '',
        mediaKind,
        previewKind,
        mimeType,
      }
    }
    const maxBytes = previewKind === 'code' || previewKind === 'csv' ? MAX_CODE_PREVIEW_BYTES : MAX_PREVIEW_BYTES
    if (stat.size > maxBytes) {
      return {
        path: normalized,
        uncPath: unc,
        size: stat.size,
        binary: false,
        truncated: true,
        text: '',
        mediaKind: null,
        previewKind: previewKind || 'text',
        mimeType: mimeType || 'text/plain; charset=utf-8',
      }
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
      mediaKind: null,
      previewKind: binary ? null : (previewKind || 'text'),
      mimeType: binary ? null : (mimeType || 'text/plain; charset=utf-8'),
    }
  }

  /** Validate and locate any safe previewable file (Office, PDF, 3D, Zip, SQLite, CSV, media) for /api/files/raw. */
  async resolveRawPreviewFile(posixPath) {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) {
      throw Object.assign(new Error('path must be an accessible WSL file'), { statusCode: 400 })
    }
    const ext = path.posix.extname(normalized).toLowerCase()
    const mimeType = RAW_PREVIEW_MIME_MAP[ext]
    if (!mimeType) {
      throw Object.assign(new Error('unsupported preview file type'), { statusCode: 415 })
    }
    const { mediaKind, previewKind } = getPreviewInfo(normalized)
    const uncPath = toUncFilePath(normalized, this.distro)
    let stat
    try {
      stat = await fsp.stat(uncPath)
    } catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('file not found'), { statusCode: 404 })
      throw error
    }
    if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { statusCode: 400 })
    if (stat.size > MAX_RAW_PREVIEW_BYTES) {
      throw Object.assign(new Error('file exceeds 150 MB preview limit'), { statusCode: 413 })
    }
    return { path: normalized, uncPath, size: stat.size, mediaKind, previewKind, mimeType, mtimeMs: stat.mtimeMs }
  }

  /** Batch stat safe WSL paths so assistant replies only show existing files and media cards. */
  async statBatch(rawPaths) {
    const list = Array.isArray(rawPaths) ? rawPaths.slice(0, MAX_STAT_BATCH) : []
    const seen = new Set()
    const items = []
    for (const raw of list) {
      const normalized = normalizePosix(typeof raw === 'string' ? raw : '')
      if (!normalized || !isSafeCwd(normalized) || seen.has(normalized)) continue
      seen.add(normalized)
      const uncPath = toUncFilePath(normalized, this.distro)
      try {
        const stat = await fsp.stat(uncPath)
        const isDir = stat.isDirectory()
        const isFile = stat.isFile()
        if (!isDir && !isFile) {
          items.push({ path: normalized, exists: false, kind: null, size: null, mtime: null, mediaKind: null, mimeType: null, uncPath })
          continue
        }
        const { mediaKind, mimeType } = isFile ? getMediaInfo(normalized) : { mediaKind: null, mimeType: null }
        items.push({
          path: normalized,
          exists: true,
          kind: isDir ? 'directory' : 'file',
          size: isFile ? stat.size : null,
          mtime: stat.mtimeMs,
          mediaKind,
          mimeType,
          uncPath,
        })
      } catch {
        items.push({ path: normalized, exists: false, kind: null, size: null, mtime: null, mediaKind: null, mimeType: null, uncPath })
      }
    }
    return { items }
  }

  /** Validate and locate a readable image/video/audio file for streaming over /api/files/media. */
  async resolveMediaFile(posixPath) {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) {
      throw Object.assign(new Error('path must be an accessible WSL file'), { statusCode: 400 })
    }
    const { mediaKind, mimeType } = getMediaInfo(normalized)
    if (!mediaKind || !mimeType) {
      throw Object.assign(new Error('unsupported media file type'), { statusCode: 415 })
    }
    const uncPath = toUncFilePath(normalized, this.distro)
    let stat
    try {
      stat = await fsp.stat(uncPath)
    } catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('file not found'), { statusCode: 404 })
      throw error
    }
    if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { statusCode: 400 })
    return { path: normalized, uncPath, size: stat.size, mediaKind, mimeType, mtimeMs: stat.mtimeMs }
  }

  /** Reveal a WSL file/folder in Windows Explorer, or open a safe non-executable file in its default app. */
  async revealOrOpen(posixPath, action = 'reveal') {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) {
      throw Object.assign(new Error('path must be an accessible WSL path'), { statusCode: 400 })
    }
    const uncPath = toUncFilePath(normalized, this.distro)
    let stat
    try {
      stat = await fsp.stat(uncPath)
    } catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('目标路径不存在'), { statusCode: 404 })
      throw error
    }
    if (!isWindows()) {
      throw Object.assign(new Error('仅支持在 Windows 上打开资源管理器'), { statusCode: 501 })
    }
    const mode = action === 'open' ? 'open' : 'reveal'
    if (mode === 'open') {
      if (!stat.isFile()) {
        const child = spawn('explorer.exe', [uncPath], { detached: true, stdio: 'ignore', windowsHide: false })
        child.unref()
        return { action: 'reveal', path: normalized, uncPath }
      }
      const ext = path.posix.extname(normalized).toLowerCase()
      if (!SAFE_OPEN_EXTS.has(ext)) {
        throw Object.assign(new Error(`出于安全考虑，不支持直接运行 ${ext || '该类型'} 文件，请改用「在资源管理器定位」`), { statusCode: 403 })
      }
      const child = spawn('explorer.exe', [uncPath], { detached: true, stdio: 'ignore', windowsHide: true })
      child.unref()
      return { action: 'open', path: normalized, uncPath }
    }
    if (stat.isDirectory()) {
      const child = spawn('explorer.exe', [uncPath], { detached: true, stdio: 'ignore', windowsHide: false })
      child.unref()
    } else {
      const arg = uncPath.includes(' ') ? `/select,"${uncPath}"` : `/select,${uncPath}`
      const child = spawn('explorer.exe', [arg], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        windowsVerbatimArguments: uncPath.includes(' '),
      })
      child.unref()
    }
    return { action: 'reveal', path: normalized, uncPath }
  }

  /**
   * Read Claude Code's own cached model catalog (the same catalog the CLI/SDK uses for /model).
   * Read-only from WSL: nothing is installed or modified in the distro.
   */
  async _git(cwd, args, { timeout = 15_000 } = {}) {
    const { stdout } = await execFileAsync(
      'wsl.exe',
      // 必须用 --exec 直连 execvp，避免 wsl.exe -- 把含括号或特殊字符的路径/参数拼接进 /bin/bash -c
      ['-d', this.distro, '--exec', 'git', '-C', cwd, '--no-pager', ...args],
      {
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env: {
          ...process.env,
          WSLENV: [process.env.WSLENV, 'GIT_TERMINAL_PROMPT:GIT_OPTIONAL_LOCKS:GIT_PAGER']
            .filter(Boolean)
            .join(':'),
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_PAGER: 'cat',
        },
      },
    )
    return stdout
  }

  /** Read-only working tree summary + unified diff via a single WSL git invocation (never writes to the workspace). */
  async gitDiff(rawCwd, { scope = 'all', skipStatus = false } = {}) {
    const cwd = normalizePosix(rawCwd)
    if (!cwd || !isSafeCwd(cwd)) {
      throw Object.assign(new Error('该目录不可用（系统虚拟目录或 Windows 挂载被禁止）'), { statusCode: 400 })
    }
    const mode = ['all', 'staged', 'unstaged'].includes(scope) ? scope : 'all'
    const script = [
      'if ! top=$(git -C "$1" --no-pager rev-parse --show-toplevel 2>&1); then',
      '  case "$top" in',
      '    *"not a git repository"*) printf "NOT_REPO\\n"; exit 0 ;;',
      '    *) printf "%s\\n" "$top" >&2; exit 1 ;;',
      '  esac',
      'fi',
      'printf "%s\\n" "$top"',
      'printf "\\036__CZH_D1__\\036\\n"',
      'if [ "$3" != "1" ]; then',
      '  git -C "$top" --no-pager rev-parse --abbrev-ref HEAD 2>/dev/null || true',
      'fi',
      'printf "\\036__CZH_D2__\\036\\n"',
      'if [ "$3" != "1" ]; then',
      '  git -C "$top" --no-pager status --short --untracked-files=normal',
      'fi',
      'printf "\\036__CZH_D3__\\036\\n"',
      'if [ "$2" = "staged" ]; then',
      '  git -C "$top" --no-pager diff --no-color --cached --',
      'elif [ "$2" = "unstaged" ]; then',
      '  git -C "$top" --no-pager diff --no-color --',
      'else',
      '  git -C "$top" --no-pager diff --no-color HEAD -- 2>/dev/null || git -C "$top" --no-pager diff --no-color -- 2>/dev/null || true',
      'fi',
    ].join('\n')
    try {
      const { stdout } = await execFileAsync(
        'wsl.exe',
        ['-d', this.distro, '--exec', '/bin/sh', '-c', script, '_', cwd, mode, skipStatus ? '1' : '0'],
        {
          timeout: 15_000,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8',
          env: {
            ...process.env,
            WSLENV: [process.env.WSLENV, 'GIT_TERMINAL_PROMPT:GIT_OPTIONAL_LOCKS:GIT_PAGER']
              .filter(Boolean)
              .join(':'),
            GIT_TERMINAL_PROMPT: '0',
            GIT_OPTIONAL_LOCKS: '0',
            GIT_PAGER: 'cat',
          },
        },
      )
      const d1 = stdout.indexOf('\x1e__CZH_D1__\x1e\n')
      if (d1 < 0) {
        return { isRepo: false, cwd, toplevel: null, scope: mode, branch: null, diff: '', status: [], untracked: [], truncated: false }
      }
      const toplevel = stdout.slice(0, d1).trim()
      if (!toplevel || !isSafeCwd(toplevel)) {
        return { isRepo: false, cwd, toplevel: null, scope: mode, branch: null, diff: '', status: [], untracked: [], truncated: false }
      }
      const d1End = d1 + '\x1e__CZH_D1__\x1e\n'.length
      const d2 = stdout.indexOf('\x1e__CZH_D2__\x1e\n', d1End)
      const d2End = d2 + '\x1e__CZH_D2__\x1e\n'.length
      const d3 = stdout.indexOf('\x1e__CZH_D3__\x1e\n', d2End)
      const d3End = d3 + '\x1e__CZH_D3__\x1e\n'.length
      const branchRaw = d2 >= 0 ? stdout.slice(d1End, d2) : ''
      const statusRaw = d2 >= 0 && d3 >= 0 ? stdout.slice(d2End, d3) : ''
      let diff = d3 >= 0 ? stdout.slice(d3End) : ''
      const statusLines = statusRaw.split(/\r?\n/).filter(Boolean).slice(0, 400)
      const untracked = statusLines.filter((line) => line.startsWith('??')).map((line) => line.slice(3)).slice(0, 100)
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