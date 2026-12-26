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

export function formatTurnDuration(ms?: number | null) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `用时 ${Math.round(ms)} 毫秒`
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `用时 ${sec} 秒`
  const mins = Math.floor(sec / 60)
  const rem = sec % 60
  return rem ? `用时 ${mins} 分 ${rem} 秒` : `用时 ${mins} 分钟`
}

export function formatRelativeTime(ts?: number | null) {
  if (!ts || !Number.isFinite(ts)) return ''
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} 天前`
  return formatTime(ts)
}

export function formatTokenCount(n?: number | null) {
  if (n == null || !Number.isFinite(n)) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`
  return String(Math.round(n))
}

export function formatTurnCost(amount?: number | null, estimated = true) {
  if (amount == null || !Number.isFinite(amount)) return ''
  const prefix = estimated ? '~$' : '$'
  if (amount === 0) return `${prefix}0`
  if (amount < 0.001) return `${prefix}${amount.toFixed(4)}`
  if (amount < 0.1) return `${prefix}${amount.toFixed(3)}`
  return `${prefix}${amount.toFixed(2)}`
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