import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { decodeWslText } from './claude-bridge.mjs'
import { disposeWslRunner } from './wsl-runner.mjs'

const execFileAsync = promisify(execFile)
const DISTRO_RE = /^[A-Za-z0-9._-]+$/
const STATUS_CACHE_TTL_MS = 3_000
const statusCache = new Map()
const statusInflight = new Map()

function invalidateWslStatusCache(distro) {
  const key = String(distro || '').trim().toLowerCase()
  if (key) {
    statusCache.delete(key)
    statusInflight.delete(key)
  }
}

export function assertValidDistro(distro) {
  const name = String(distro || '').trim()
  if (!name || !DISTRO_RE.test(name)) {
    throw Object.assign(new Error(`非法 WSL 发行版名称：${name || '(空)'}`), { statusCode: 400 })
  }
  return name
}

/**
 * Parse `wsl.exe -l -v` output into a structured status for a single distro.
 * Passive: never wakes a stopped VM.
 */
export function parseWslListVerbose(text, targetDistro) {
  const distro = assertValidDistro(targetDistro)
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\0/g, '').trim())
    .filter(Boolean)

  for (const line of lines) {
    // Skip table header ("NAME STATE VERSION" or localized equivalents with 3 non-numeric columns).
    const match = line.match(/^(\*\s+)?(\S+)\s+(\S+)\s+(\d+)$/)
    if (!match) continue
    const [, defaultMark, name, state, versionStr] = match
    if (name.toLowerCase() === distro.toLowerCase()) {
      return {
        distro: name,
        exists: true,
        isDefault: Boolean(defaultMark),
        running: /^running$/i.test(state),
        state,
        version: Number(versionStr) || null,
      }
    }
  }
  return {
    distro,
    exists: false,
    isDefault: false,
    running: false,
    state: 'NotFound',
    version: null,
  }
}

export function parseWslDistroList(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\0/g, '').trim())
    .filter(Boolean)
  const items = []
  for (const line of lines) {
    const match = line.match(/^(\*\s+)?(\S+)\s+(\S+)\s+(\d+)$/)
    if (!match) continue
    const [, defaultMark, name, state, versionStr] = match
    items.push({
      distro: name,
      isDefault: Boolean(defaultMark),
      running: /^running$/i.test(state),
      state,
      version: Number(versionStr) || null,
    })
  }
  return items
}

export async function listWslDistros() {
  if (process.platform !== 'win32') return []
  try {
    const { stdout } = await execFileAsync('wsl.exe', ['-l', '-v'], {
      encoding: 'buffer',
      timeout: 8000,
      windowsHide: true,
    })
    return parseWslDistroList(decodeWslText(stdout))
  } catch {
    return []
  }
}

export async function getWslDistroStatus(distro, { force = false } = {}) {
  const safeDistro = assertValidDistro(distro)
  if (process.platform !== 'win32') {
    return { distro: safeDistro, exists: false, isDefault: false, running: false, state: 'Unsupported', version: null }
  }
  const key = safeDistro.toLowerCase()
  if (!force) {
    const cached = statusCache.get(key)
    if (cached && Date.now() - cached.at < STATUS_CACHE_TTL_MS) return cached.value
    if (statusInflight.has(key)) return statusInflight.get(key)
  }
  const pending = (async () => {
    try {
      const { stdout } = await execFileAsync('wsl.exe', ['-l', '-v'], {
        encoding: 'buffer',
        timeout: 8000,
        windowsHide: true,
      })
      const parsed = parseWslListVerbose(decodeWslText(stdout), safeDistro)
      statusCache.set(key, { at: Date.now(), value: parsed })
      return parsed
    } catch (error) {
      const raw = error?.stderr?.length ? error.stderr : error?.stdout?.length ? error.stdout : ''
      const detail = raw ? decodeWslText(raw) : String(error?.message || '')
      throw Object.assign(new Error(`读取 WSL 状态失败：${detail.trim().slice(0, 180) || 'unknown error'}`), { statusCode: 502 })
    } finally {
      if (statusInflight.get(key) === pending) statusInflight.delete(key)
    }
  })()
  statusInflight.set(key, pending)
  return pending
}

export async function startWslDistro(distro) {
  const safeDistro = assertValidDistro(distro)
  if (process.platform !== 'win32') {
    throw Object.assign(new Error('仅支持在 Windows 上控制 WSL 发行版'), { statusCode: 501 })
  }
  invalidateWslStatusCache(safeDistro)
  try {
    await execFileAsync('wsl.exe', ['-d', safeDistro, '--exec', 'true'], {
      encoding: 'buffer',
      timeout: 30_000,
      windowsHide: true,
    })
  } catch (error) {
    const raw = error?.stderr?.length ? error.stderr : error?.stdout?.length ? error.stdout : ''
    const detail = raw ? decodeWslText(raw) : String(error?.message || '')
    throw Object.assign(new Error(`启动 WSL ${safeDistro} 失败：${detail.trim().slice(0, 220) || 'timeout/error'}`), {
      statusCode: 502,
    })
  }
  invalidateWslStatusCache(safeDistro)
  return getWslDistroStatus(safeDistro, { force: true })
}

export async function stopWslDistro(distro) {
  const safeDistro = assertValidDistro(distro)
  if (process.platform !== 'win32') {
    throw Object.assign(new Error('仅支持在 Windows 上控制 WSL 发行版'), { statusCode: 501 })
  }
  invalidateWslStatusCache(safeDistro)
  disposeWslRunner(safeDistro)
  try {
    // Only terminate the target distro; never run `wsl --shutdown` which stops docker-desktop and other distros.
    await execFileAsync('wsl.exe', ['--terminate', safeDistro], {
      encoding: 'buffer',
      timeout: 15_000,
      windowsHide: true,
    })
  } catch (error) {
    const raw = error?.stderr?.length ? error.stderr : error?.stdout?.length ? error.stdout : ''
    const detail = raw ? decodeWslText(raw) : String(error?.message || '')
    throw Object.assign(new Error(`停止 WSL ${safeDistro} 失败：${detail.trim().slice(0, 220) || 'error'}`), {
      statusCode: 502,
    })
  }
  invalidateWslStatusCache(safeDistro)
  return getWslDistroStatus(safeDistro, { force: true })
}
