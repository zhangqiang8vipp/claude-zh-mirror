import { useState } from 'react'
import {
  Asterisk,
  Check,
  ChevronDown,
  FilePenLine,
  ListTree,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
} from 'lucide-react'
import { PickerShell } from './PickerShell'
import {
  EFFORT_OPTIONS,
  MODEL_OPTIONS,
  PERMISSION_OPTIONS,
  effortLabel,
  modelLabel,
  permissionOption,
} from '../lib/agent-options'
import { cn } from '../lib/utils'
import type { EffortLevel, PermissionMode } from '../types'

const PERMISSION_ICONS = {
  manual: Shield,
  acceptEdits: FilePenLine,
  auto: ShieldCheck,
  plan: ListTree,
  dontAsk: ShieldOff,
  bypassPermissions: ShieldAlert,
} as const

export function PermissionPicker({
  value,
  disabled,
  onChange,
}: {
  value: PermissionMode
  disabled?: boolean
  onChange: (mode: PermissionMode) => void
}) {
  const [open, setOpen] = useState(false)
  const current = permissionOption(value)
  const Icon = PERMISSION_ICONS[current.value]

  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button
          type="button"
          className={cn('tool-pill permission-pill', current.danger && 'is-danger', open && 'is-open')}
          onClick={() => setOpen((next) => !next)}
          disabled={disabled}
          title="选择权限模式"
        >
          <Icon size={14} />
          <span className="tool-pill-label">{current.label}</span>
          <ChevronDown size={12} className="tool-chevron" />
        </button>
      }
    >
      <div className="picker-head">
        <span>权限模式</span>
        <span className="picker-head-hint">Claude Code · 原版权限</span>
      </div>
      <div className="picker-list">
        {PERMISSION_OPTIONS.map((option) => {
          const OptionIcon = PERMISSION_ICONS[option.value]
          const active = option.value === value
          return (
            <button
              key={option.value}
              type="button"
              className={cn('picker-item', active && 'is-selected', option.danger && 'is-danger')}
              onClick={() => {
                onChange(option.value)
                setOpen(false)
              }}
            >
              <span className="picker-icon">
                <OptionIcon size={15} />
              </span>
              <span className="picker-copy">
                <span className="picker-title">{option.label}</span>
                <span className="picker-desc">{option.hint}</span>
              </span>
              {active && <Check size={14} className="picker-check" />}
            </button>
          )
        })}
      </div>
      <div className="picker-foot-note">切换后立即作用于当前会话，并沿用到后续新会话。</div>
    </PickerShell>
  )
}

export function ModelPicker({
  model,
  effort,
  modelActual,
  disabled,
  onModelChange,
  onEffortChange,
}: {
  model: string
  effort: EffortLevel
  modelActual?: string | null
  disabled?: boolean
  onModelChange: (model: string) => void
  onEffortChange: (effort: EffortLevel) => void
}) {
  const [open, setOpen] = useState(false)
  const currentLabel = modelLabel(model, modelActual)

  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      align="right"
      trigger={
        <button
          type="button"
          className={cn('tool-pill model-pill', open && 'is-open')}
          onClick={() => setOpen((next) => !next)}
          disabled={disabled}
          title="选择模型与思考强度"
        >
          <Asterisk size={14} strokeWidth={2.4} className="model-star" />
          <span className="tool-pill-label">{currentLabel}</span>
          <span className="effort-chip">{effortLabel(effort)}</span>
          <ChevronDown size={12} className="tool-chevron" />
        </button>
      }
    >
      <div className="picker-head">
        <span>模型</span>
        <span className="picker-head-hint">通过原版 CLI 传入</span>
      </div>
      <div className="picker-list">
        {MODEL_OPTIONS.map((option) => {
          const active = option.value === model
          const display = option.value && modelActual && modelActual.toLowerCase().includes(option.value)
            ? modelLabel(option.value, modelActual)
            : option.label
          return (
            <button
              key={option.value || 'default'}
              type="button"
              className={cn('picker-item', active && 'is-selected')}
              onClick={() => onModelChange(option.value)}
            >
              <span className="picker-icon picker-icon-model">
                <Sparkles size={14} />
              </span>
              <span className="picker-copy">
                <span className="picker-title">
                  {display}
                  {option.badge && <span className="model-badge">{option.badge}</span>}
                </span>
                <span className="picker-desc">{option.hint}</span>
              </span>
              {active && <Check size={14} className="picker-check" />}
            </button>
          )
        })}
      </div>
      <div className="effort-panel">
        <div className="effort-head">
          <span>思考强度</span>
          <span className="picker-head-hint">Effort</span>
        </div>
        <div className="effort-grid">
          {EFFORT_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={cn('effort-btn', option.value === effort && 'is-active')}
              onClick={() => onEffortChange(option.value)}
              title={option.hint}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="picker-foot-note">模型与思考强度会随每一轮请求传给 WSL 里的原版 Claude Code。</div>
      </div>
    </PickerShell>
  )
}