const IMAGE_EXTS: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
}

const VIDEO_EXTS: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
}

const AUDIO_EXTS: Record<string, string> = {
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

const KNOWN_FILE_EXT_RE = /\.[a-z0-9]{1,8}$/i
const BLOCKED_PREFIXES = ['/proc', '/sys', '/dev', '/run', '/mnt', '/media']

export type MediaKind = 'image' | 'video' | 'audio'

export interface ReplyFileRef {
  /** Normalized POSIX path inside WSL (no trailing slash unless root). */
  posixPath: string
  /** Display name shown on chips/captions. */
  name: string
  /** Whether the text explicitly ended with `/` (folder hint). */
  isDirHint: boolean
  mediaKind: MediaKind | null
}

function extOf(p: string): string {
  const clean = p.split(/[?#]/)[0]
  const base = clean.slice(clean.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

export function mediaKindOfPath(posixPath: string): MediaKind | null {
  const ext = extOf(posixPath)
  if (ext in IMAGE_EXTS) return 'image'
  if (ext in VIDEO_EXTS) return 'video'
  if (ext in AUDIO_EXTS) return 'audio'
  return null
}

export function normalizeSafePosix(raw: string): string | null {
  const trimmed = String(raw || '').trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) return null
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('//')) return null
  if (!trimmed.startsWith('/')) return null
  const parts: string[] = []
  for (const part of trimmed.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return null
    parts.push(part)
  }
  const normalized = parts.length ? `/${parts.join('/')}` : '/'
  if (BLOCKED_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) {
    return null
  }
  return normalized
}

/** 仅允许看起来像真实路径或带扩展名的单文件名，排除命令串和代码字面量。 */
function cleanCandidate(raw: string): string | null {
  let val = String(raw || '').trim()
  if (!val || val.includes('\n') || val.length > 260) return null
  // Strip wrapping quotes or trailing punctuation sometimes captured around paths.
  val = val.replace(/^['"]|['"]$/g, '').replace(/[.,;:!?。，；：！？）)]+$/g, '')
  if (!val || val.startsWith('#') || val.startsWith('//') || val.startsWith('http://') || val.startsWith('https://')) {
    return null
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(val) && !/^file:/i.test(val)) return null
  if (/^file:\/\//i.test(val)) {
    val = val.replace(/^file:\/\//i, '')
  }
  // Commands like `ffmpeg -i a.mp4` contain whitespace without starting as a path.
  const startsAsPath = /^(?:\/(?!\/)|\.\.?\/|~\/)/.test(val)
  if (/\s/.test(val) && !startsAsPath) return null
  return val
}

function isBareFilenameWithExt(val: string): boolean {
  if (val.includes('/') || val.includes('\\') || /\s/.test(val)) return false
  if (val.startsWith('.') || val.includes('..')) return false
  return KNOWN_FILE_EXT_RE.test(val) && !/\.(?:com|org|net|io|ai|dev|app|gov|edu|co|cn|localhost)$/i.test(val)
}

function resolveCandidate(raw: string, lastDir: string | null, baseDir: string): { ref: ReplyFileRef; folderSeen: string | null } | null {
  const cleaned = cleanCandidate(raw)
  if (!cleaned) return null
  const isDirHint = cleaned.endsWith('/') && cleaned.length > 1
  if (cleaned.startsWith('/')) {
    const norm = normalizeSafePosix(cleaned)
    if (!norm || norm === '/') return null
    const baseName = norm.slice(norm.lastIndexOf('/') + 1)
    if (isDirHint) {
      return {
        folderSeen: norm,
        ref: { posixPath: norm, name: baseName, isDirHint: true, mediaKind: null },
      }
    }
    if (!KNOWN_FILE_EXT_RE.test(baseName) && !norm.includes('/projects/')) return null
    const parent = norm.slice(0, norm.lastIndexOf('/')) || '/'
    return {
      folderSeen: KNOWN_FILE_EXT_RE.test(baseName) ? (parent === '/' ? null : parent) : norm,
      ref: { posixPath: norm, name: baseName, isDirHint: false, mediaKind: mediaKindOfPath(norm) },
    }
  }
  if (cleaned.startsWith('./') || cleaned.startsWith('../')) {
    const root = lastDir || baseDir
    const joined = `${root.replace(/\/$/, '')}/${cleaned}`
    if (joined.includes('..')) return null
    const norm = normalizeSafePosix(joined)
    if (!norm) return null
    const baseName = norm.slice(norm.lastIndexOf('/') + 1)
    return {
      folderSeen: isDirHint ? norm : null,
      ref: { posixPath: norm, name: baseName, isDirHint, mediaKind: isDirHint ? null : mediaKindOfPath(norm) },
    }
  }
  if (isBareFilenameWithExt(cleaned)) {
    const root = lastDir || baseDir
    if (!root || !root.startsWith('/')) return null
    const norm = normalizeSafePosix(`${root.replace(/\/$/, '')}/${cleaned}`)
    if (!norm) return null
    return {
      folderSeen: null,
      ref: { posixPath: norm, name: cleaned, isDirHint: false, mediaKind: mediaKindOfPath(norm) },
    }
  }
  return null
}

function stripFencedCodeBlocks(markdown: string): string {
  const out: string[] = []
  let fenceChar = ''
  let fenceLen = 0
  for (const line of markdown.split('\n')) {
    if (!fenceChar) {
      const open = line.match(/^[ \t]*(`{3,}|~{3,})/)
      if (open) {
        fenceChar = open[1][0]
        fenceLen = open[1].length
        continue
      }
      out.push(line)
    } else {
      const close = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/)
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = ''
        fenceLen = 0
      }
    }
  }
  return out.join('\n')
}

/**
 * Extract safe WSL file/folder references from assistant Markdown replies.
 * Tracks the most recently mentioned folder prefix (for example `/home/claude/.../im-home/`)
 * so bare inline code names such as `still-smile.png` or `im-home-5s.mp4` resolve cleanly.
 */
export function extractReplyFileRefs(markdown: string, baseDir = '/home/claude', maxRefs = 24): ReplyFileRef[] {
  if (!markdown) return []
  const refs: ReplyFileRef[] = []
  const seen = new Set<string>()
  let lastDir: string | null = null

  const withoutFences = stripFencedCodeBlocks(markdown)
  const tokenRe = /\[[^\]\n]*\]\(([^)\s]+)\)|`([^`\n]+)`/g
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(withoutFences)) !== null) {
    const raw = match[1] || match[2] || ''
    const resolved = resolveCandidate(raw, lastDir, baseDir)
    if (!resolved) continue
    if (resolved.folderSeen) lastDir = resolved.folderSeen
    if (seen.has(resolved.ref.posixPath)) continue
    seen.add(resolved.ref.posixPath)
    refs.push(resolved.ref)
    if (refs.length >= maxRefs) break
  }
  return refs
}

/** Resolve a single clicked inline-code string against the message's known refs or baseDir. */
export function resolveClickedCodePath(
  codeText: string,
  knownRefs: readonly ReplyFileRef[],
  baseDir = '/home/claude',
): string | null {
  const cleaned = cleanCandidate(codeText)
  if (!cleaned) return null
  if (cleaned.startsWith('/')) {
    const norm = normalizeSafePosix(cleaned)
    return norm && norm !== '/' ? norm : null
  }
  const byName = knownRefs.find((ref) => ref.name === cleaned)
  if (byName) return byName.posixPath
  const resolved = resolveCandidate(cleaned, null, baseDir)
  return resolved?.ref.posixPath || null
}

export function mediaUrlOf(posixPath: string, { download = false } = {}): string {
  const base = `/api/files/media?path=${encodeURIComponent(posixPath)}`
  return download ? `${base}&download=1` : base
}

export function rawPreviewUrlOf(posixPath: string, { download = false } = {}): string {
  const base = `/api/files/raw?path=${encodeURIComponent(posixPath)}`
  return download ? `${base}&download=1` : base
}

export function isFolderPath(posixPath: string, isDirHint: boolean): boolean {
  return isDirHint || (!KNOWN_FILE_EXT_RE.test(posixPath.slice(posixPath.lastIndexOf('/') + 1)) && posixPath.includes('/'))
}
