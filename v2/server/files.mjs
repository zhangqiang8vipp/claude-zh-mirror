import fsp from 'node:fs/promises'
import {
  ALLOWED_PROJECTS,
  DEFAULT_DISTRO,
  isInsideProjects,
  normalizePosix,
  toUncFilePath,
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

export function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 1024))
  for (const byte of sample) {
    if (byte === 0) return true
  }
  return false
}