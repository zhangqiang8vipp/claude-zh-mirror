import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatTime(ts?: number | null) {
  if (!ts) return ''
  const date = new Date(ts)
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  if (sameDay) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  const diff = now.getTime() - date.getTime()
  if (diff < 7 * 24 * 60 * 60 * 1000) {
    return date.toLocaleDateString('zh-CN', { weekday: 'short' })
  }
  return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

export function formatBytes(bytes?: number | null) {
  if (bytes == null) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function formatDuration(ms?: number | null) {
  if (ms == null) return ''
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
}

export function compactPath(posixPath: string) {
  const home = '/home/claude'
  if (posixPath === home) return '~'
  if (posixPath.startsWith(`${home}/`)) return `~${posixPath.slice(home.length)}`
  return posixPath
}

export function shortModel(model: string) {
  if (!model) return '默认模型'
  if (/opus/i.test(model)) return 'Opus'
  if (/sonnet/i.test(model)) return 'Sonnet'
  if (/haiku/i.test(model)) return 'Haiku'
  return model
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  }
}

export function applyTheme(theme: 'system' | 'light' | 'dark') {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  try {
    localStorage.setItem('claude-zh-v2-theme', theme)
  } catch {
    // ignore
  }
}

export function summarizeToolInput(input: Record<string, unknown> | undefined) {
  if (!input) return ''
  const preferred = ['file_path', 'path', 'command', 'pattern', 'query', 'url', 'description']
  for (const key of preferred) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) {
      const oneLine = value.replace(/\s+/g, ' ').trim()
      return oneLine.length > 86 ? `${oneLine.slice(0, 86)}…` : oneLine
    }
  }
  try {
    const raw = JSON.stringify(input)
    return raw.length > 86 ? `${raw.slice(0, 86)}…` : raw
  } catch {
    return ''
  }
}

export const STATUS_LABELS: Record<string, string> = {
  idle: '就绪',
  running: '执行中',
  translating_input: '翻译输入',
  translating_output: '翻译回答',
  cancelling: '正在停止',
  completed: '已完成',
  error: '出错',
  cancelled: '已停止',
}