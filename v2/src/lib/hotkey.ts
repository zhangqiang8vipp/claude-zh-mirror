export const DEFAULT_QUICK_HOTKEY = 'Ctrl+T'
export const QUICK_HOTKEY_STORAGE_KEY = 'claude-zh-quick-composer-hotkey'

export interface ParsedHotkey {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  key: string
  canonical: string
}

const KEY_ALIAS_MAP: Record<string, string> = {
  ' ': 'Space',
  space: 'Space',
  spacebar: 'Space',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  backquote: '`',
  '`': '`',
  slash: '/',
  '/': '/',
  comma: ',',
  ',': ',',
  period: '.',
  '.': '.',
  minus: '-',
  '-': '-',
  equal: '=',
  '=': '=',
  semicolon: ';',
  ';': ';',
  quote: "'",
  "'": "'",
  bracketleft: '[',
  '[': '[',
  bracketright: ']',
  ']': ']',
  backslash: '\\',
  '\\': '\\',
}

function normalizeMainKey(raw: string): string | null {
  const s = String(raw || '').trim()
  if (!s) return null
  const low = s.toLowerCase()
  if (low in KEY_ALIAS_MAP) return KEY_ALIAS_MAP[low]
  if (/^key[a-z]$/.test(low)) return low.slice(3).toUpperCase()
  if (/^digit[0-9]$/.test(low)) return low.slice(5)
  if (/^[a-z]$/.test(low)) return low.toUpperCase()
  if (/^[0-9]$/.test(low)) return low
  if (/^f([1-9]|1[0-2])$/.test(low)) return low.toUpperCase()
  return null
}

function isFunctionKey(key: string): boolean {
  return /^F([1-9]|1[0-2])$/.test(key)
}

export function parseHotkey(spec: string | null | undefined): ParsedHotkey | null {
  const text = String(spec || '').trim()
  if (!text) return null
  let ctrl = false
  let alt = false
  let shift = false
  let meta = false
  let mainKey: string | null = null

  for (const part of text.split('+')) {
    const token = part.trim()
    if (!token) continue
    const low = token.toLowerCase()
    if (low === 'ctrl' || low === 'control') ctrl = true
    else if (low === 'alt' || low === 'option') alt = true
    else if (low === 'shift') shift = true
    else if (low === 'win' || low === 'meta' || low === 'super' || low === 'cmd') meta = true
    else {
      if (mainKey) return null
      mainKey = normalizeMainKey(token)
      if (!mainKey) return null
    }
  }

  if (!mainKey) return null
  if (!ctrl && !alt && !shift && !meta && !isFunctionKey(mainKey)) return null

  const parts: string[] = []
  if (ctrl) parts.push('Ctrl')
  if (alt) parts.push('Alt')
  if (shift) parts.push('Shift')
  if (meta) parts.push('Win')
  parts.push(mainKey)
  return { ctrl, alt, shift, meta, key: mainKey, canonical: parts.join('+') }
}

export function normalizeHotkey(spec: string | null | undefined): string {
  return parseHotkey(spec)?.canonical || DEFAULT_QUICK_HOTKEY
}

export function formatHotkeyFromEvent(event: KeyboardEvent): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return null
  const mainKey = normalizeMainKey(event.code) || normalizeMainKey(event.key)
  if (!mainKey) return null
  const ctrl = event.ctrlKey
  const alt = event.altKey
  const shift = event.shiftKey
  const meta = event.metaKey
  if (!ctrl && !alt && !shift && !meta && !isFunctionKey(mainKey)) return null
  const parts: string[] = []
  if (ctrl) parts.push('Ctrl')
  if (alt) parts.push('Alt')
  if (shift) parts.push('Shift')
  if (meta) parts.push('Win')
  parts.push(mainKey)
  return parts.join('+')
}

export function matchesHotkey(event: KeyboardEvent, spec: string | null | undefined): boolean {
  const parsed = parseHotkey(spec)
  if (!parsed) return false
  if (event.ctrlKey !== parsed.ctrl) return false
  if (event.altKey !== parsed.alt) return false
  if (event.shiftKey !== parsed.shift) return false
  if (event.metaKey !== parsed.meta) return false
  const evKey = normalizeMainKey(event.code) || normalizeMainKey(event.key)
  return evKey === parsed.key
}

export function readQuickHotkeyPref(): string {
  try {
    const raw = localStorage.getItem(QUICK_HOTKEY_STORAGE_KEY)
    return raw ? normalizeHotkey(raw) : DEFAULT_QUICK_HOTKEY
  } catch {
    return DEFAULT_QUICK_HOTKEY
  }
}

export function writeQuickHotkeyPref(spec: string): string {
  const canonical = normalizeHotkey(spec)
  try {
    localStorage.setItem(QUICK_HOTKEY_STORAGE_KEY, canonical)
  } catch {
    // ignore storage errors
  }
  return canonical
}
