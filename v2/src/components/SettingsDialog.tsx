import { useEffect, useState, type ComponentType } from 'react'
import {
  Check,
  CircleAlert,
  Cpu,
  Languages,
  LoaderCircle,
  Monitor,
  Moon,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  Wrench,
  X,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { compactPath, cn } from '../lib/utils'
import { buildModelChoices, EFFORT_OPTIONS, PERMISSION_OPTIONS, resolveModelValue } from '../lib/agent-options'
import type { DisplayMode, EffortLevel, PermissionMode, Settings, ThemeMode } from '../types'
import { Button } from './ui/Button'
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
      if (event.key === 'Escape') setSettingsOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setSettingsOpen])

  if (!draft) return null

  const dirty = settings ? JSON.stringify(draft) !== JSON.stringify(settings) : false
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setDraft((current) => (current ? { ...current, [key]: value } : current))

  async function save() {
    if (!draft || !settings || saving) return
    setSaving(true)
    const patch: Partial<Settings> = {}
    for (const key of Object.keys(draft) as Array<keyof Settings>) {
      if (draft[key] !== settings[key]) (patch as Record<string, unknown>)[key] = draft[key]
    }
    await updateSettings(patch)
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
                      <CircleAlert size={13} /> 未配置翻译服务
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
          <Button variant="primary" onClick={() => void save()} disabled={saving || !dirty}>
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
    <button type="button" className="toggle-row" onClick={() => onChange(!checked)} role="switch" aria-checked={checked}>
      <span className="toggle-copy">
        <span className="toggle-label">{label}</span>
        <span className="toggle-desc">{desc}</span>
      </span>
      <span className={cn('toggle-track', checked && 'is-on')}>
        <span className="toggle-thumb" />
      </span>
    </button>
  )
}