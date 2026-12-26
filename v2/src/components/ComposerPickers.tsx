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
  Workflow,
  Zap,
} from 'lucide-react'
import { PickerShell } from './PickerShell'
import {
  buildModelChoices,
  effortsForModel,
  effortLabel,
  modelLabel,
  permissionOption,
  PERMISSION_OPTIONS,
  resolveModelValue,
  supportsFastModeForModel,
  type ModelOption,
} from '../lib/agent-options'
import { cn } from '../lib/utils'
import { useWorkbench } from '../store/useWorkbench'
import type { ClaudeModelInfo, EffortLevel, PermissionMode } from '../types'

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
  fastMode,
  ultracode,
  modelActual,
  models,
  modelsSource,
  disabled,
  onModelChange,
  onEffortChange,
  onFastModeChange,
  onUltracodeChange,
}: {
  model: string
  effort: EffortLevel
  fastMode: boolean
  ultracode: boolean
  modelActual?: string | null
  models: ClaudeModelInfo[]
  modelsSource?: string
  disabled?: boolean
  onModelChange: (model: string) => void
  onEffortChange: (effort: EffortLevel) => void
  onFastModeChange: (fastMode: boolean) => void
  onUltracodeChange: (ultracode: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const choices = buildModelChoices(models)
  const defaultChoice = choices[0]
  const currentChoices = choices.filter((option) => option.value && option.section === 'main')
  const legacyChoices = choices.filter((option) => option.value && option.section !== 'main')
  const effortOptions = effortsForModel(models, model, modelActual)
  const currentLabel = modelLabel(model, modelActual, models)
  const selectedValue = model ? resolveModelValue(model, models) : ''
  const fastModeSupported = supportsFastModeForModel(models, model, modelActual)

  function chooseModel(option: ModelOption) {
    onModelChange(option.value)
    if (fastMode && !supportsFastModeForModel(models, option.value, option.value ? null : modelActual)) {
      onFastModeChange(false)
    }
    if (option.value && option.efforts?.length && !option.efforts.includes(effort)) {
      const next = option.defaultEffort && option.efforts.includes(option.defaultEffort)
        ? option.defaultEffort
        : option.efforts[0]
      if (next) onEffortChange(next)
    }
  }

  function renderOption(option: ModelOption) {
    const active = option.value ? option.value === selectedValue : !model
    return (
      <button
        key={option.value || 'default'}
        type="button"
        className={cn('picker-item', active && 'is-selected')}
        onClick={() => chooseModel(option)}
      >
        <span className="picker-icon picker-icon-model">
          <Sparkles size={14} />
        </span>
        <span className="picker-copy">
          <span className="picker-title">
            {option.label}
            {option.badge && <span className="model-badge">{option.badge}</span>}
          </span>
          <span className="picker-desc">{option.hint}</span>
        </span>
        {active && <Check size={14} className="picker-check" />}
      </button>
    )
  }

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
          title="选择模型版本、思考强度、Fast mode 与 Ultracode"
        >
          <Asterisk size={14} strokeWidth={2.4} className="model-star" />
          <span className="tool-pill-label">{currentLabel}</span>
          <span className="effort-chip">{effortLabel(effort)}</span>
          {fastMode && <Zap size={13} className="fast-trigger-icon" aria-label="Fast mode 已开启" />}
          {ultracode && <Workflow size={13} className="ultracode-trigger-icon" aria-label="Ultracode 已开启" />}
          <ChevronDown size={12} className="tool-chevron" />
        </button>
      }
    >
      <div className="picker-head">
        <span>模型版本</span>
        <span className="picker-head-hint">
          {modelsSource === 'wsl-cli-catalog' ? 'WSL Claude Code 原生目录' : 'Claude Code 模型列表'}
        </span>
      </div>
      <div className="picker-list model-picker-list">
        {renderOption(defaultChoice)}
        {currentChoices.length > 0 && <div className="picker-group-label">当前版本</div>}
        {currentChoices.map(renderOption)}
        {legacyChoices.length > 0 && <div className="picker-group-label">更多版本（5.5 / 5.1 / 上一代）</div>}
        {legacyChoices.map(renderOption)}
      </div>
      <div className="effort-panel">
        <div className="effort-head">
          <span>思考强度</span>
          <span className="picker-head-hint">Effort</span>
        </div>
        <div className="effort-grid">
          {effortOptions.map((option) => (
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
        <button
          type="button"
          role="switch"
          aria-checked={fastMode && fastModeSupported}
          aria-disabled={!fastModeSupported || undefined}
          className={cn('feature-row fast-row', fastMode && fastModeSupported && 'is-on', !fastModeSupported && 'is-disabled')}
          onClick={() => {
            if (!fastModeSupported) {
              useWorkbench.getState().toast('当前模型不支持 Fast mode，可切换 Fable 5.2 / Opus 5.5 等支持模型', 'info')
              return
            }
            onFastModeChange(!fastMode)
          }}
          title={fastModeSupported ? 'Fast mode：输出更快，用量更多' : 'Fast mode：当前模型不支持（可选 Fable 5.2 / Opus 5.5 等）'}
        >
          <span className="feature-row-icon">
            <Zap size={16} />
          </span>
          <span className="feature-row-title">Fast mode</span>
          <span className={cn('toggle-track', fastMode && fastModeSupported && 'is-on')} aria-hidden="true">
            <span className="toggle-thumb" />
          </span>
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={ultracode}
          className={cn('feature-row ultra-row', ultracode && 'is-on')}
          onClick={() => onUltracodeChange(!ultracode)}
          title="Ultracode：Claude Code 动态工作流编排，按任务自动派生并行子代理（消耗更多 token）"
        >
          <span className="feature-row-icon">
            <Workflow size={16} />
          </span>
          <span className="feature-row-title">Ultracode</span>
          <span className={cn('toggle-track', ultracode && 'is-on')} aria-hidden="true">
            <span className="toggle-thumb" />
          </span>
        </button>
        <div className="picker-foot-note">
          官方 Agent SDK · 通过 wsl.exe 调用原版 Claude Code；模型目录只读自 CLI 原生缓存，包含 5.6 / 5.5 等完整 ID。
        </div>
      </div>
    </PickerShell>
  )
}