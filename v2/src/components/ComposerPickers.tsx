import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Asterisk,
  Check,
  ChevronDown,
  FilePenLine,
  ListTree,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Workflow,
  X,
  Zap,
} from 'lucide-react'
import { PickerShell } from './PickerShell'
import { Switch } from './ui/Switch'
import { Tooltip } from './ui/Tooltip'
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
import { type TypeaheadItem, useTypeahead } from '../lib/useTypeahead'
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

type PermissionOption = (typeof PERMISSION_OPTIONS)[number]

function useCenteredActive(open: boolean, searching: boolean, activeId: string | undefined) {
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  useEffect(() => {
    if (!open || !searching || !activeId) return
    const element = itemRefs.current.get(activeId)
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [open, searching, activeId])
  return itemRefs
}

function PickerSearchBox({
  query,
  setQuery,
  placeholder,
  ariaLabel,
}: {
  query: string
  setQuery: (value: string) => void
  placeholder: string
  ariaLabel: string
}) {
  return (
    <div className="picker-search">
      <Search size={12} />
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
      />
      {query ? (
        <button type="button" className="picker-search-clear" onClick={() => setQuery('')} aria-label="清除搜索">
          <X size={11} />
        </button>
      ) : (
        <span className="picker-search-hint">直接输入搜索</span>
      )}
    </div>
  )
}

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
  const items = useMemo<Array<TypeaheadItem & { option: PermissionOption }>>(
    () =>
      PERMISSION_OPTIONS.map((option) => ({
        id: option.value,
        label: option.label,
        hint: option.hint,
        keywords: option.value,
        option,
      })),
    [],
  )
  const typeahead = useTypeahead({
    open,
    items,
    onChoose: (item) => {
      onChange(item.option.value)
      setOpen(false)
    },
  })
  const searching = typeahead.query.trim().length > 0
  const itemRefs = useCenteredActive(open, searching, typeahead.activeItem?.id)
  const shown = searching ? typeahead.matches : items

  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Tooltip content="选择权限模式">
          <button
            type="button"
            className={cn('tool-pill permission-pill', current.danger && 'is-danger', open && 'is-open')}
            onClick={() => setOpen((next) => !next)}
            disabled={disabled}
          >
            <Icon size={14} />
            <span className="tool-pill-label">{current.label}</span>
            <ChevronDown size={12} className="tool-chevron" />
          </button>
        </Tooltip>
      }
    >
      <div className="picker-head">
        <span>权限模式</span>
        <span className="picker-head-hint">Claude Code · 原版权限</span>
      </div>
      <PickerSearchBox
        query={typeahead.query}
        setQuery={typeahead.setQuery}
        placeholder="搜索权限模式…"
        ariaLabel="搜索权限模式"
      />
      <div className="picker-list">
        {shown.length === 0 ? (
          <div className="picker-empty">没有匹配的权限模式</div>
        ) : (
          shown.map((item, index) => {
            const option = item.option
            const OptionIcon = PERMISSION_ICONS[option.value]
            const selected = option.value === value
            const active = searching && index === typeahead.activeIndex
            return (
              <button
                key={option.value}
                type="button"
                ref={(element) => {
                  if (element) itemRefs.current.set(item.id, element)
                  else itemRefs.current.delete(item.id)
                }}
                className={cn(
                  'picker-item',
                  selected && 'is-selected',
                  active && 'is-active',
                  option.danger && 'is-danger',
                )}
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
                {selected && <Check size={14} className="picker-check" />}
              </button>
            )
          })
        )}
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
  const choices = useMemo(() => buildModelChoices(models), [models])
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
      const next =
        option.defaultEffort && option.efforts.includes(option.defaultEffort)
          ? option.defaultEffort
          : option.efforts[0]
      if (next) onEffortChange(next)
    }
  }

  const items = useMemo<Array<TypeaheadItem & { option: ModelOption }>>(
    () =>
      choices.map((option) => ({
        id: option.value || '__default__',
        label: option.label,
        hint: option.hint,
        keywords: `${option.value || 'default'} ${option.badge || ''} ${option.efforts?.join(' ') || ''}`,
        option,
      })),
    [choices],
  )
  const typeahead = useTypeahead({
    open,
    items,
    onChoose: (item) => {
      chooseModel(item.option)
      typeahead.setQuery('')
    },
  })
  const searching = typeahead.query.trim().length > 0
  const itemRefs = useCenteredActive(open, searching, typeahead.activeItem?.id)

  function renderOption(option: ModelOption) {
    const id = option.value || '__default__'
    const selected = option.value ? option.value === selectedValue : !model
    const active = searching && typeahead.activeItem?.id === id
    return (
      <button
        key={id}
        type="button"
        ref={(element) => {
          if (element) itemRefs.current.set(id, element)
          else itemRefs.current.delete(id)
        }}
        className={cn('picker-item', selected && 'is-selected', active && 'is-active')}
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
        {selected && <Check size={14} className="picker-check" />}
      </button>
    )
  }

  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      align="right"
      trigger={
        <Tooltip content="选择模型版本、思考强度、Fast mode 与 Ultracode">
          <button
            type="button"
            className={cn('tool-pill model-pill', open && 'is-open')}
            onClick={() => setOpen((next) => !next)}
            disabled={disabled}
          >
            <Asterisk size={14} strokeWidth={2.4} className="model-star" />
            <span className="tool-pill-label">{currentLabel}</span>
            <span className="effort-chip">{effortLabel(effort)}</span>
            {fastMode && <Zap size={13} className="fast-trigger-icon" aria-label="Fast mode 已开启" />}
            {ultracode && <Workflow size={13} className="ultracode-trigger-icon" aria-label="Ultracode 已开启" />}
            <ChevronDown size={12} className="tool-chevron" />
          </button>
        </Tooltip>
      }
    >
      <div className="picker-head">
        <span>模型版本</span>
        <span className="picker-head-hint">
          {modelsSource === 'wsl-cli-catalog' ? 'WSL Claude Code 原生目录' : 'Claude Code 模型列表'}
        </span>
      </div>
      <PickerSearchBox
        query={typeahead.query}
        setQuery={typeahead.setQuery}
        placeholder="搜索模型…"
        ariaLabel="搜索模型"
      />
      {searching ? (
        <div className="picker-list model-picker-list">
          <div className="picker-group-label">搜索结果 · {typeahead.matches.length}</div>
          {typeahead.matches.length === 0 ? (
            <div className="picker-empty">没有匹配的模型</div>
          ) : (
            typeahead.matches.map((item) => renderOption(item.option))
          )}
        </div>
      ) : (
        <div className="picker-list model-picker-list">
          {renderOption(defaultChoice)}
          {currentChoices.length > 0 && <div className="picker-group-label">当前版本</div>}
          {currentChoices.map(renderOption)}
          {legacyChoices.length > 0 && (
            <div className="picker-group-label">更多版本（5.5 / 5.1 / 上一代）</div>
          )}
          {legacyChoices.map(renderOption)}
        </div>
      )}
      <div className="effort-panel">
        <div className="effort-head">
          <span>思考强度</span>
          <span className="picker-head-hint">Effort</span>
        </div>
        <div className="effort-grid">
          {effortOptions.map((option) => (
            <Tooltip key={option.value} content={option.hint}>
              <button
                type="button"
                className={cn('effort-btn', option.value === effort && 'is-active')}
                onClick={() => onEffortChange(option.value)}
              >
                {option.label}
              </button>
            </Tooltip>
          ))}
        </div>
        <Tooltip
          content={
            fastModeSupported
              ? 'Fast mode：输出更快，用量更多'
              : 'Fast mode：当前模型不支持（可选 Fable 5.2 / Opus 5.5 等）'
          }
        >
          <div
            className={cn(
              'feature-row fast-row',
              fastMode && fastModeSupported && 'is-on',
              !fastModeSupported && 'is-disabled',
            )}
            onClick={() => {
              if (!fastModeSupported) {
                useWorkbench
                  .getState()
                  .toast('当前模型不支持 Fast mode，可切换 Fable 5.2 / Opus 5.5 等支持模型', 'info')
                return
              }
              onFastModeChange(!fastMode)
            }}
          >
            <span className="feature-row-icon">
              <Zap size={16} />
            </span>
            <span className="feature-row-title">Fast mode</span>
            <Switch
              checked={fastMode && fastModeSupported}
              disabled={!fastModeSupported}
              aria-label="Fast mode"
              onClick={(event) => event.stopPropagation()}
              onCheckedChange={(checked) => {
                if (!fastModeSupported) return
                onFastModeChange(checked)
              }}
            />
          </div>
        </Tooltip>
        <Tooltip content="Ultracode：Claude Code 动态工作流编排，按任务自动派生并行子代理（消耗更多 token）">
          <div
            className={cn('feature-row ultra-row', ultracode && 'is-on')}
            onClick={() => onUltracodeChange(!ultracode)}
          >
            <span className="feature-row-icon">
              <Workflow size={16} />
            </span>
            <span className="feature-row-title">Ultracode</span>
            <Switch
              checked={ultracode}
              aria-label="Ultracode"
              onClick={(event) => event.stopPropagation()}
              onCheckedChange={onUltracodeChange}
            />
          </div>
        </Tooltip>
        <div className="picker-foot-note">
          官方 Agent SDK · 通过 wsl.exe 调用原版 Claude Code；模型目录只读自 CLI 原生缓存，包含 5.6 / 5.5 等完整 ID。
        </div>
      </div>
    </PickerShell>
  )
}