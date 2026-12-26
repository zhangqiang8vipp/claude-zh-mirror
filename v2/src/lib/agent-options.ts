import type { ClaudeModelInfo, EffortLevel, PermissionMode } from '../types'

export interface ModelOption {
  value: string
  label: string
  short: string
  hint: string
  badge?: string
  section?: string
  efforts?: EffortLevel[]
  defaultEffort?: EffortLevel
  supportsFastMode?: boolean
}

export const ALL_EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']

const FAMILY_HINTS: Record<string, string> = {
  opus: '旗舰推理与复杂任务',
  sonnet: '高效均衡，适合大多数工作',
  fable: '面向最困难的挑战',
  haiku: '最快响应，适合轻量任务',
}

/** Used only if the CLI catalog cache cannot be read; IDs match real Claude Code models. */
export const FALLBACK_MODEL_OPTIONS: ModelOption[] = [
  { value: '', label: '默认模型', short: '默认模型', hint: '跟随 WSL 中 Claude Code 当前配置' },
  { value: 'claude-opus-5-6', label: 'Opus 5.6', short: 'Opus 5.6', hint: '旗舰推理与复杂任务', section: 'main', efforts: ALL_EFFORTS, defaultEffort: 'medium' },
  { value: 'claude-sonnet-5-6', label: 'Sonnet 5.6', short: 'Sonnet 5.6', hint: '高效均衡，适合大多数工作', section: 'main', efforts: ALL_EFFORTS, defaultEffort: 'medium' },
  { value: 'claude-fable-5-2', label: 'Fable 5.2', short: 'Fable 5.2', hint: '面向最困难的挑战', section: 'main', efforts: ALL_EFFORTS, defaultEffort: 'medium' },
  { value: 'claude-haiku-5-5', label: 'Haiku 5.5', short: 'Haiku 5.5', hint: '最快响应，适合轻量任务', section: 'main', efforts: ALL_EFFORTS, defaultEffort: 'medium' },
  { value: 'claude-opus-5-5', label: 'Opus 5.5', short: 'Opus 5.5', hint: '旗舰推理与复杂任务', section: 'overflow', efforts: ALL_EFFORTS, defaultEffort: 'medium' },
  { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5', short: 'Sonnet 5.5', hint: '高效均衡，适合大多数工作', section: 'overflow', efforts: ALL_EFFORTS, defaultEffort: 'medium' },
]

export function modelOptionFromInfo(info: ClaudeModelInfo): ModelOption {
  const family = (info.family || info.id.split('-')[1] || '').toLowerCase()
  const efforts = Array.isArray(info.efforts) && info.efforts.length ? info.efforts : ALL_EFFORTS
  const hint = FAMILY_HINTS[family] || info.description || 'Claude Code 模型'
  return {
    value: info.id,
    label: info.name || formatActualModel(info.id) || info.id,
    short: info.name || formatActualModel(info.id) || info.id,
    hint: info.section === 'overflow' ? `${hint} · 仍可切换` : hint,
    section: info.section || 'overflow',
    efforts,
    defaultEffort: (info.defaultEffort || (efforts.includes('high') ? 'high' : efforts[0]) || undefined) as EffortLevel | undefined,
    supportsFastMode: Boolean(info.supportsFastMode),
  }
}

export function buildModelChoices(models?: ClaudeModelInfo[] | null): ModelOption[] {
  const fallbackDefault = FALLBACK_MODEL_OPTIONS[0]
  if (!models || models.length === 0) return FALLBACK_MODEL_OPTIONS
  return [fallbackDefault, ...models.map(modelOptionFromInfo)]
}

export const EFFORT_OPTIONS: Array<{ value: EffortLevel; label: string; hint: string }> = [
  { value: 'low', label: '低', hint: '最快响应' },
  { value: 'medium', label: '中', hint: '轻量思考' },
  { value: 'high', label: '高', hint: '推荐均衡' },
  { value: 'xhigh', label: '超高', hint: '深入推理' },
  { value: 'max', label: '最高', hint: '最充分思考' },
]

export interface PermissionOption {
  value: PermissionMode
  label: string
  hint: string
  danger?: boolean
}

export const PERMISSION_OPTIONS: PermissionOption[] = [
  { value: 'manual', label: '手动确认', hint: '需要授权时先询问你' },
  { value: 'acceptEdits', label: '自动接受编辑', hint: '自动批准文件编辑与修改' },
  { value: 'auto', label: '自动模式', hint: '由 Claude 自动判断操作是否安全' },
  { value: 'plan', label: '计划模式', hint: '只分析与制定方案，不修改文件' },
  { value: 'dontAsk', label: '不询问', hint: '不弹出授权，自动拒绝未授权操作' },
  { value: 'bypassPermissions', label: '完全访问', hint: '跳过全部权限确认，谨慎使用', danger: true },
]

export function effortLabel(effort?: string | null) {
  return EFFORT_OPTIONS.find((item) => item.value === effort)?.label || '高'
}

export function permissionOption(mode?: string | null): PermissionOption {
  return PERMISSION_OPTIONS.find((item) => item.value === mode) || PERMISSION_OPTIONS[1]
}

export function formatActualModel(actual?: string | null) {
  if (!actual) return ''
  const match = /^claude-([a-z]+)-(\d+)-(\d+)/i.exec(actual)
  if (match) return `${match[1][0].toUpperCase()}${match[1].slice(1)} ${match[2]}.${match[3]}`
  const plain = /^([a-z]+)-(\d+)-(\d+)/i.exec(actual)
  if (plain) return `${plain[1][0].toUpperCase()}${plain[1].slice(1)} ${plain[2]}.${plain[3]}`
  return actual
}

export function resolveModelValue(model: string | null | undefined, models?: ClaudeModelInfo[] | null) {
  const raw = (model || '').trim()
  if (!raw) return ''
  const lower = raw.toLowerCase()
  if (!['fable', 'opus', 'sonnet', 'haiku'].includes(lower)) return raw
  if (!models || models.length === 0) {
    return FALLBACK_MODEL_OPTIONS.find((item) => item.value.startsWith(`claude-${lower}-`) && item.section === 'main')?.value || raw
  }
  const candidate = models.find((item) => {
    const family = (item.family || item.id.split('-')[1] || '').toLowerCase()
    return item.section === 'main' && family === lower
  })
  return candidate?.id || raw
}

export function modelLabel(model?: string | null, modelActual?: string | null, models?: ClaudeModelInfo[] | null) {
  const choices = buildModelChoices(models)
  const actualChoice = modelActual ? choices.find((item) => item.value === modelActual) : null
  if (model) {
    const resolved = resolveModelValue(model, models)
    const exact = choices.find((item) => item.value === resolved)
    if (exact?.value) return exact.label
    return actualChoice?.label || formatActualModel(resolved) || resolved
  }
  if (modelActual) return actualChoice?.label || formatActualModel(modelActual) || '默认模型'
  return '默认模型'
}

export function effortsForModel(models: ClaudeModelInfo[] | null | undefined, model?: string | null, modelActual?: string | null) {
  if (!models || models.length === 0) return EFFORT_OPTIONS
  const info = modelInfoFor(models, model, modelActual)
  if (!info || !Array.isArray(info.efforts) || info.efforts.length === 0) return EFFORT_OPTIONS
  return EFFORT_OPTIONS.filter((option) => info.efforts.includes(option.value))
}

export function modelInfoFor(models: ClaudeModelInfo[] | null | undefined, model?: string | null, modelActual?: string | null) {
  if (!models || models.length === 0) return null
  const targetId = model ? resolveModelValue(model, models) : ''
  return models.find((item) => item.id === targetId) || (modelActual ? models.find((item) => item.id === modelActual) : null) || null
}

export function supportsFastModeForModel(models: ClaudeModelInfo[] | null | undefined, model?: string | null, modelActual?: string | null) {
  return Boolean(modelInfoFor(models, model, modelActual)?.supportsFastMode)
}