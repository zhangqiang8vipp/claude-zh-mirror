import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  ALLOWED_HOME,
  ALLOWED_PROJECTS,
  DEFAULT_DISTRO,
  isInsideProjects,
  isSafeCwd,
  normalizePosix,
  toUncFilePath,
  toWslUnc,
} from './paths.mjs'

const SKIP_NAMES = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build'])
const MAX_ENTRIES = 250
const MAX_PREVIEW_BYTES = 256 * 1024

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

  /** Browse WSL folders for the session cwd picker (only /home/claude and /home/claude/projects/**). */
  async listFolders(posixPath = ALLOWED_HOME) {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isSafeCwd(normalized)) throw new Error('folder must stay inside /home/claude/projects')

    if (normalized === ALLOWED_HOME) {
      const projectsUnc = toWslUnc(ALLOWED_PROJECTS, this.distro)
      let hasProjects = false
      try {
        hasProjects = (await fsp.stat(projectsUnc)).isDirectory()
      } catch {
        hasProjects = false
      }
      return {
        path: ALLOWED_HOME,
        parent: null,
        entries: hasProjects
          ? [{ name: 'projects', posixPath: ALLOWED_PROJECTS, uncPath: projectsUnc }]
          : [],
      }
    }

    const unc = toWslUnc(normalized, this.distro)
    let dirents = []
    try {
      dirents = await fsp.readdir(unc, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { path: normalized, parent: parentOf(normalized), entries: [] }
      }
      throw error
    }
    const entries = dirents
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_NAMES.has(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, MAX_ENTRIES)
      .map((entry) => {
        const child = `${normalized}/${entry.name}`
        return { name: entry.name, posixPath: child, uncPath: toWslUnc(child, this.distro) }
      })
    return { path: normalized, parent: parentOf(normalized), entries }
  }

  /** Create a new folder inside /home/claude/projects (never outside the project root). */
  async createFolder(parentPath, rawName) {
    const parent = normalizePosix(parentPath || ALLOWED_PROJECTS)
    if (!parent || !isInsideProjects(parent)) throw new Error('new folders must be created inside /home/claude/projects')
    const name = String(rawName ?? '').trim()
    if (!name || name.length > 80) throw new Error('folder name must be 1-80 characters')
    if (name === '.' || name === '..' || name.startsWith('.') || /[\/\\\0]/.test(name)) {
      throw new Error('invalid folder name')
    }
    const posixPath = parent === ALLOWED_PROJECTS ? `${ALLOWED_PROJECTS}/${name}` : `${parent}/${name}`
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isInsideProjects(normalized)) throw new Error('invalid folder path')
    const uncPath = toUncFilePath(normalized, this.distro)
    try {
      await fsp.mkdir(uncPath, { recursive: false })
    } catch (error) {
      if (error.code === 'EEXIST') throw Object.assign(new Error('folder already exists'), { statusCode: 409 })
      throw error
    }
    return { name, posixPath: normalized, uncPath, parent }
  }

  async listTree(posixPath = ALLOWED_PROJECTS) {
    const normalized = normalizePosix(posixPath)
    if (!normalized || !isInsideProjects(normalized)) throw new Error('path must stay inside /home/claude/projects')
    const unc = toUncFilePath(normalized, this.distro)
    const entries = await fsp.readdir(unc, { withFileTypes: true })
    const mapped = entries
      .filter((entry) => !SKIP_NAMES.has(entry.name))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .slice(0, MAX_ENTRIES)
    const result = []
    for (const entry of mapped) {
      const childPosix = normalized === ALLOWED_PROJECTS ? `${ALLOWED_PROJECTS}/${entry.name}` : `${normalized}/${entry.name}`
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
    if (!normalized || !isInsideProjects(normalized)) throw new Error('path must stay inside /home/claude/projects')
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
}

function parentOf(posixPath) {
  if (posixPath === ALLOWED_HOME) return null
  if (posixPath === ALLOWED_PROJECTS) return ALLOWED_HOME
  if (posixPath.startsWith(`${ALLOWED_PROJECTS}/`)) return path.posix.dirname(posixPath)
  return ALLOWED_HOME
}

export function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 1024))
  for (const byte of sample) {
    if (byte === 0) return true
  }
  return false
}