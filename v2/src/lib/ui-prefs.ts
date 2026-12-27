export function readStringPref(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeStringPref(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // ignore storage quota / privacy failures
  }
}

export function readBoolPref(key: string, fallback: boolean): boolean {
  const raw = readStringPref(key)
  if (raw === '1' || raw === 'true') return true
  if (raw === '0' || raw === 'false') return false
  return fallback
}

export function writeBoolPref(key: string, value: boolean) {
  writeStringPref(key, value ? '1' : '0')
}

export function readStringSetPref(key: string): Set<string> {
  const raw = readStringPref(key)
  if (!raw) return new Set()
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === 'string'))
    }
  } catch {
    // ignore corrupted value
  }
  return new Set()
}

export function writeStringSetPref(key: string, value: Set<string>) {
  writeStringPref(key, JSON.stringify([...value]))
}
