import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const V2_DIR = path.resolve(here, '..')
export const ROOT_DIR = path.resolve(V2_DIR, '..')
export const DIST_DIR = path.join(V2_DIR, 'dist')
export const DATA_DIR = process.env.CLAUDE_ZH_V2_DATA
  ? path.resolve(process.env.CLAUDE_ZH_V2_DATA)
  : path.join(ROOT_DIR, 'v2-data')

export const ALLOWED_HOME = '/home/claude'
export const ALLOWED_PROJECTS = '/home/claude/projects'
export const DEFAULT_DISTRO = 'claude'
export const DEFAULT_CLAUDE_BIN = '/home/claude/.local/bin/claude'

// Pseudo filesystems and Windows/removable mounts are never valid working directories.
const BLOCKED_PREFIXES = ['/proc', '/sys', '/dev', '/run', '/mnt', '/media']

export function isBlockedPosix(posixPath) {
  const normalized = normalizePosix(posixPath)
  if (!normalized) return true
  return BLOCKED_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
}

export function isWindows() {
  return process.platform === 'win32'
}

export function windowsSystemExe(name) {
  const systemRoot = process.env.SystemRoot?.trim() || process.env.WINDIR?.trim() || 'C:\\Windows'
  return path.win32.join(systemRoot, 'System32', `${name}.exe`)
}

/** Convert any allowed POSIX path inside the isolated WSL distribution to its Windows UNC twin. */
export function toWslUnc(posixPath, distro = DEFAULT_DISTRO) {
  const normalized = normalizePosix(posixPath)
  if (!normalized || isBlockedPosix(normalized)) {
    throw new Error('path must be an accessible WSL directory')
  }
  // \\wsl.localhost\<distro>\home\claude\... ; root maps to \\wsl.localhost\<distro>\
  const suffix = normalized.replaceAll('/', '\\')
  return `\\\\wsl.localhost\\${distro}${suffix}`
}

/** Convert a Windows \\wsl.localhost UNC path back to a POSIX path; other Windows paths are rejected. */
export function fromWslUnc(input, distro = DEFAULT_DISTRO) {
  if (typeof input !== 'string') return null
  const prefix = `\\\\wsl.localhost\\${distro}\\`
  if (!input.toLowerCase().startsWith(prefix.toLowerCase())) return null
  const rest = input.slice(prefix.length).replaceAll('\\', '/')
  return normalizePosix(`/${rest}`)
}

/** Normalize and validate a POSIX absolute path (no traversal, no nulls, no Windows mount paths). */
export function normalizePosix(input) {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) return null
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('//')) return null
  if (!trimmed.startsWith('/')) return null
  if (trimmed === '/') return '/'
  const parts = []
  for (const part of trimmed.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return null
    parts.push(part)
  }
  return `/${parts.join('/')}`
}

export function isInsideProjects(posixPath) {
  const normalized = normalizePosix(posixPath)
  if (!normalized) return false
  return normalized === ALLOWED_PROJECTS || normalized.startsWith(`${ALLOWED_PROJECTS}/`)
}

export function isSafeCwd(posixPath) {
  const normalized = normalizePosix(posixPath)
  if (!normalized) return false
  return !isBlockedPosix(normalized)
}

export function toUncFilePath(posixPath, distro = DEFAULT_DISTRO) {
  const normalized = normalizePosix(posixPath)
  if (!normalized || isBlockedPosix(normalized)) throw new Error('path must be an accessible WSL directory')
  return toWslUnc(normalized, distro)
}

export function defaultDataDir() {
  return DATA_DIR || path.join(os.tmpdir(), 'claude-zh-v2')
}