import { useEffect, useState, type ComponentType, type MouseEvent } from 'react'
import { toast } from 'sonner'
import {
  Check,
  CircleAlert,
  Cpu,
  Keyboard,
  Languages,
  LoaderCircle,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Wrench,
  X,
} from 'lucide-react'
import { switchThemeWithTransition, useWorkbench } from '../store/useWorkbench'
import { useDesktop } from '../store/useDesktop'
import { DEFAULT_QUICK_HOTKEY, formatHotkeyFromEvent } from '../lib/hotkey'
import { compactPath, cn, getThemeOriginFromEvent } from '../lib/utils'
import { buildModelChoices, EFFORT_OPTIONS, PERMISSION_OPTIONS, resolveModelValue } from '../lib/agent-options'
import type { DisplayMode, EffortLevel, PermissionMode, Settings, ThemeMode } from '../types'
import { Button } from './ui/Button'
import { Switch } from './ui/Switch'
import { DialogShell } from './ui/DialogShell'
import { Tooltip } from './ui/Tooltip'

const THEMES: Array<{ value: ThemeMode; label: string; icon: typeof Sun }> = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
]

const DISPLAY_MODES: Array<{ value: DisplayMode; label: string; desc: string }> = [
  { value: 'zh', label: '中文', desc: '默认显示译文' },
  { value: 'bilingual', label: '中英对照', desc: '译文与原文同时显示' },
  { value: 'en', label: '原文', desc: '仅显示英文' },
]

type SettingsTab = 'general' | 'translation' | 'model' | 'advanced'

const TABS: Array<{ value: SettingsTab; label: string; icon: ComponentType<{ size?: number }> }> = [
  { value: 'general', label: '通用', icon: SlidersHorizontal },
  { value: 'translation', label: '翻译', icon: Languages },
  { value: 'model', label: '模型', icon: Cpu },
  { value: 'advanced', label: '高级', icon: Wrench },
]

export function SettingsDialog() {
  const open = useWorkbench((state) => state.settingsOpen)
  const settings = useWorkbench((state) => state.settings)
  const health = useWorkbench((state) => state.health)
  const models = useWorkbench((state) => state.models)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const setOnboardingOpen = useWorkbench((state) => state.setOnboardingOpen)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const refreshHealth = useWorkbench((state) => state.refreshHealth)
  const [tab, setTab] = useState<SettingsTab>('general')
  const [draft, setDraft] = useState<Settings | null>(settings)
  const [saving, setSaving] = useState(false)
  const [probing, setProbing] = useState(false)

  useEffect(() => {
    if (open) {
      setDraft(settings ? { ...settings, model: resolveModelValue(settings.model, models) } : settings)
    }
  }, [open, settings, models])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSettingsOpen(false)
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        const idx = ['1', '2', '3', '4'].indexOf(event.key)
        if (idx >= 0 && TABS[idx]) {
          event.preventDefault()
          setTab(TABS[idx].value)
        }
        return
      }
      const target = event.target as HTMLElement | null
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
      if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        setTab((cur) => {
          const i = TABS.findIndex((t) => t.value === cur)
          if (i < 0) return cur
          const next = event.key === 'ArrowRight' ? (i + 1) % TABS.length : (i - 1 + TABS.length) % TABS.length
          return TABS[next].value
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setSettingsOpen])

  if (!draft) return null

  const dirty = settings ? JSON.stringify(draft) !== JSON.stringify(settings) : false
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setDraft((current) => (current ? { ...current, [key]: value } : current))

  async function save(event?: MouseEvent<HTMLButtonElement>) {
    if (!draft || !settings || saving) return
    setSaving(true)
    const patch: Partial<Settings> = {}
    for (const key of Object.keys(draft) as Array<keyof Settings>) {
      if (draft[key] !== settings[key]) (patch as Record<string, unknown>)[key] = draft[key]
    }
    const nextTheme = patch.theme
    if (nextTheme) {
      delete patch.theme
      switchThemeWithTransition(nextTheme, getThemeOriginFromEvent(event))
    }
    if (Object.keys(patch).length > 0) {
      await updateSettings(patch)
    }
    setSaving(false)
    setSettingsOpen(false)
  }

  async function probe() {
    setProbing(true)
    await refreshHealth(true)
    setProbing(false)
  }

  const claude = health?.claude
  const translation = health?.translation

  return (
    <DialogShell open={open} onClose={() => setSettingsOpen(false)} className="settings-modal settings-modal-v2" ariaLabel="设置">
      <div className="settings-head settings-head-v2">
        <div>
          <h2 className="settings-title">工作台设置</h2>
        </div>
        <Tooltip content="关闭">
          <button type="button" className="icon-btn" onClick={() => setSettingsOpen(false)}>
            <X size={16} />
          </button>
        </Tooltip>
      </div>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          {TABS.map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.value}
                type="button"
                className={cn('settings-nav-btn', tab === item.value && 'is-active')}
                onClick={() => setTab(item.value)}
              >
                <Icon size={15} />
                <span>{item.label}</span>
              </button>
            )
          })}
        </nav>

        <div className="settings-scroll settings-pane">
          {tab === 'general' && (
            <>
              <div className="settings-health-row">
                <span className="settings-health-item">
                  <span className={cn('runtime-dot', claude?.available ? 'is-ok' : 'is-down')} />
                  Claude Code {claude?.available ? claude.version?.split(' ')[0] : '不可用'}
                </span>
                <span className="settings-health-item">
                  <span className={cn('runtime-dot', translation?.available ? 'is-ok' : 'is-warn')} />
                  翻译 {translation?.available ? '就绪' : '未配置'}
                </span>
                <button type="button" className="mini-link settings-health-refresh" onClick={() => void probe()} disabled={probing}>
                  <RefreshCw size={12} className={cn(probing && 'animate-spin')} />
                  检测
                </button>
                <button
                  type="button"
                  className="mini-link"
                  onClick={() => {
                    setSettingsOpen(false)
                    setOnboardingOpen(true)
                  }}
                >
                  首次引导
                </button>
              </div>

              <section className="settings-section">
                <div className="settings-section-title">外观</div>
                <div className="choice-row">
                  {THEMES.map((theme) => {
                    const Icon = theme.icon
                    return (
                      <button
                        key={theme.value}
                        type="button"
                        className={cn('choice-chip', draft.theme === theme.value && 'is-active')}
                        onClick={() => set('theme', theme.value)}
                      >
                        <Icon size={14} /> {theme.label}
                      </button>
                    )
                  })}
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-title">回答显示</div>
                <div className="settings-mode-grid">
                  {DISPLAY_MODES.map((mode) => (
                    <button
                      key={mode.value}
                      type="button"
                      className={cn('settings-mode-card', draft.displayMode === mode.value && 'is-active')}
                      onClick={() => set('displayMode', mode.value)}
                    >
                      <span className="settings-mode-title">{mode.label}</span>
                      <span className="settings-mode-desc">{mode.desc}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="settings-section">
                <ToggleRow
                  label="显示思考过程"
                  desc="在回复上方保留折叠的思考内容"
                  checked={draft.showThinking}
                  onChange={(value) => set('showThinking', value)}
                />
              </section>

              <section className="settings-section">
                <div className="settings-section-title">快捷键</div>
                <HotkeySettingRow />
              </section>
            </>
          )}

          {tab === 'translation' && (
            <>
              <section className="settings-section">
                <ToggleRow
                  label="发送前改写为英文"
                  desc="中文自动改写为英文后再发送"
                  checked={draft.translateInput}
                  onChange={(value) => set('translateInput', value)}
                />
                <ToggleRow
                  label="回答翻译为中文"
                  desc="英文回复自动翻译为中文"
                  checked={draft.translateOutput}
                  onChange={(value) => set('translateOutput', value)}
                />
              </section>

              <section className="settings-section">
                <div className="settings-section-title">翻译服务</div>
                <div className="provider-list">
                  {translation?.providers?.length ? (
                    translation.providers.map((provider) => (
                      <div key={provider.name} className="provider-row">
                        <span className={cn('runtime-dot', provider.configured ? 'is-ok' : 'is-warn')} />
                        <span className="provider-name">{provider.name}</span>
                        <span className="provider-models">{provider.models.slice(0, 3).join(' · ') || '无模型'}</span>
                      </div>
                    ))
                  ) : (
                    <div className="provider-empty">
                      <CircleAlert size={13} /> 未配置 LLM 翻译渠道
                    </div>
                  )}
                  {translation?.googleFallback && (
                    <div className="provider-row">
                      <span className="runtime-dot is-ok" />
                      <span className="provider-name">Google 免费翻译</span>
                      <span className="provider-models">免 Key 兜底（Windows 侧直连，不经 WSL）</span>
                    </div>
                  )}
                </div>
              </section>
            </>
          )}

          {tab === 'model' && (
            <>
              <section className="settings-section">
                <div className="settings-section-title">默认模型</div>
                <div className="choice-row choice-wrap">
                  {buildModelChoices(models).map((item) => (
                    <Tooltip key={item.value || 'default'} content={item.hint}>
                      <button
                        type="button"
                        className={cn('choice-chip', draft.model === item.value && 'is-active')}
                        onClick={() => set('model', item.value)}
                      >
                        {item.label}
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-title">思考强度</div>
                <div className="choice-row choice-wrap">
                  {EFFORT_OPTIONS.map((item) => (
                    <Tooltip key={item.value} content={item.hint}>
                      <button
                        type="button"
                        className={cn('choice-chip', draft.effort === item.value && 'is-active')}
                        onClick={() => set('effort', item.value as EffortLevel)}
                      >
                        {item.label}
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </section>

              <section className="settings-section">
                <ToggleRow
                  label="Fast mode"
                  desc="响应更快，用量更高"
                  checked={Boolean(draft.fastMode)}
                  onChange={(value) => set('fastMode', value)}
                />
                <ToggleRow
                  label="Ultracode"
                  desc="自动并行多个子代理，耗时与用量更高"
                  checked={Boolean(draft.ultracode)}
                  onChange={(value) => set('ultracode', value)}
                />
              </section>

              <section className="settings-section">
                <div className="settings-section-title">权限模式</div>
                <div className="choice-column">
                  {PERMISSION_OPTIONS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={cn('choice-row-card', draft.permissionMode === item.value && 'is-active', item.danger && 'is-danger')}
                      onClick={() => set('permissionMode', item.value as PermissionMode)}
                    >
                      <span className="choice-radio">{draft.permissionMode === item.value && <Check size={11} />}</span>
                      <span>
                        <span className="choice-title">{item.label}</span>
                        <span className="choice-desc">{item.hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}

          {tab === 'advanced' && (
            <section className="settings-section">
              <div className="settings-section-title">连接</div>
              <div className="field-grid">
                <label className="field">
                  <span className="field-label">WSL 发行版</span>
                  <input className="field-input" value={draft.distro} onChange={(event) => set('distro', event.target.value)} placeholder="claude" />
                </label>
                <label className="field">
                  <span className="field-label">Claude CLI 路径</span>
                  <input
                    className="field-input"
                    value={draft.claudeBin}
                    onChange={(event) => set('claudeBin', event.target.value)}
                    placeholder="/home/claude/.local/bin/claude"
                  />
                </label>
                <label className="field col-span-2">
                  <span className="field-label">默认工作目录</span>
                  <input
                    className="field-input"
                    value={draft.defaultCwd}
                    onChange={(event) => set('defaultCwd', event.target.value)}
                    placeholder="/home/claude/projects"
                  />
                  <span className="field-hint">当前 {compactPath(draft.defaultCwd || '/home/claude')}</span>
                </label>
              </div>
            </section>
          )}
        </div>
      </div>

      <div className="settings-foot">
        <span className="settings-foot-note">{dirty ? '有未保存的修改' : ''}</span>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => setSettingsOpen(false)}>
            取消
          </Button>
          <Button variant="primary" onClick={(event) => void save(event)} disabled={saving || !dirty}>
            {saving && <LoaderCircle size={13} className="animate-spin" />}
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </DialogShell>
  )
}

function ToggleRow({
  label,
  desc,
  checked,
  onChange,
}: {
  label: string
  desc: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className="toggle-row" onClick={() => onChange(!checked)}>
      <span className="toggle-copy">
        <span className="toggle-label">{label}</span>
        <span className="toggle-desc">{desc}</span>
      </span>
      <Switch
        checked={checked}
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
        onCheckedChange={onChange}
      />
    </div>
  )
}

function postHotkeyMsg(msg: Record<string, unknown>) {
  const wv = (window as unknown as { chrome?: { webview?: { postMessage?: (m: unknown) => void } } }).chrome?.webview
  wv?.postMessage?.(msg)
}

function HotkeySettingRow() {
  const hotkey = useDesktop((state) => state.quickComposerHotkey)
  const registered = useDesktop((state) => state.quickComposerHotkeyRegistered)
  const setHotkey = useDesktop((state) => state.setQuickComposerHotkey)
  const [recording, setRecording] = useState(false)

  useEffect(() => {
    if (!recording) {
      delete document.body.dataset.hotkeyRecording
      postHotkeyMsg({ type: 'hotkey-recording', active: false })
      return
    }
    document.body.dataset.hotkeyRecording = '1'
    postHotkeyMsg({ type: 'hotkey-recording', active: true })

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation?.()
      if (event.key === 'Escape') {
        setRecording(false)
        return
      }
      const combo = formatHotkeyFromEvent(event)
      if (!combo) return
      const saved = setHotkey(combo)
      setRecording(false)
      toast.success(`已设置快捷桌面输入框快捷键：${saved}`)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      delete document.body.dataset.hotkeyRecording
      postHotkeyMsg({ type: 'hotkey-recording', active: false })
    }
  }, [recording, setHotkey])

  const statusText =
    registered === true
      ? '程序内最高优先级（可穿透 :99 画面与终端）'
      : registered === false
        ? '系统级已被其他程序占用，当前仅程序内捕获优先'
        : '程序内最高优先级，保存即时生效'

  return (
    <div className="hotkey-row">
      <div className="hotkey-copy">
        <span className="hotkey-title">
          <Keyboard size={14} className="opacity-70 shrink-0" />
          <span>呼出桌面 Claude 快捷输入框</span>
        </span>
        <span className="toggle-desc">{statusText}</span>
      </div>
      <div className="hotkey-controls">
        <kbd className={cn('hotkey-kbd', recording && 'is-recording')}>
          {recording ? '请按下组合键…' : hotkey}
        </kbd>
        <button
          type="button"
          className={cn('btn-ghost btn-compact', recording && 'is-accent')}
          onClick={() => setRecording((v) => !v)}
        >
          {recording ? '取消' : '录制'}
        </button>
        {hotkey !== DEFAULT_QUICK_HOTKEY && (
          <Tooltip content={`恢复默认 ${DEFAULT_QUICK_HOTKEY}`}>
            <button
              type="button"
              className="mini-icon-btn"
              aria-label="恢复默认快捷键"
              onClick={() => {
                setHotkey(DEFAULT_QUICK_HOTKEY)
                toast.success(`已恢复默认快捷键：${DEFAULT_QUICK_HOTKEY}`)
              }}
            >
              <RotateCcw size={13} />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  )
}