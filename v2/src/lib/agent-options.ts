import type { EffortLevel, PermissionMode } from '../types'

export interface ModelOption {
  value: string
  label: string
  short: string
  hint: string
  badge?: string
}

export const MODEL_OPTIONS: ModelOption[] = [
  { value: '', label: '默认模型', short: '默认模型', hint: '跟随 Claude Code 当前配置' },
  { value: 'fable', label: 'Claude Fable', short: 'Fable', hint: '最新前沿模型', badge: 'NEW' },
  { value: 'opus', label: 'Claude Opus', short: 'Opus', hint: '最强推理与复杂任务', badge: 'PRO' },
  { value: 'sonnet', label: 'Claude Sonnet', short: 'Sonnet', hint: '速度与质量均衡' },
  { value: 'haiku', label: 'Claude Haiku', short: 'Haiku', hint: '轻快响应' },
]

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

export function modelLabel(model?: string | null, modelActual?: string | null) {
  if (model) {
    const option = MODEL_OPTIONS.find((item) => item.value === model)
    if (option?.value) {
      if (modelActual && modelActual.toLowerCase().includes(model.toLowerCase())) {
        return formatActualModel(modelActual) || option.short
      }
      return option.short
    }
    return formatActualModel(model) || model
  }
  if (modelActual) return formatActualModel(modelActual) || '默认模型'
  return '默认模型'
}