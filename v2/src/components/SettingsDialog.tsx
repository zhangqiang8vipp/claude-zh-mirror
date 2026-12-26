import { useEffect, useState } from 'react'
import {
  Check,
  CircleAlert,
  Languages,
  LoaderCircle,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  TerminalSquare,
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
  { value: 'zh', label: '中文优先', desc: '默认显示中文译文，可随时切回原文' },
  { value: 'bilingual', label: '中英对照', desc: '中文与英文原文同时显示' },
  { value: 'en', label: '仅英文原文', desc: '不默认显示中文译文' },
]


export function SettingsDialog() {
  const open = useWorkbench((state) => state.settingsOpen)
  const settings = useWorkbench((state) => state.settings)
  const health = useWorkbench((state) => state.health)
  const models = useWorkbench((state) => state.models)
  const modelsSource = useWorkbench((state) => state.modelsSource)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const refreshHealth = useWorkbench((state) => state.refreshHealth)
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
    <DialogShell open={open} onClose={() => setSettingsOpen(false)} className="settings-modal" ariaLabel="设置">
        <div className="settings-head">
          <div>
            <div className="settings-kicker">Claude ZH 2.0</div>
            <h2 className="settings-title">工作台设置</h2>
          </div>
          <Tooltip content="关闭">
            <button type="button" className="icon-btn" onClick={() => setSettingsOpen(false)}>
              <X size={16} />
            </button>
          </Tooltip>
        </div>

        <div className="settings-scroll">
          <section className="settings-section">
            <div className="settings-section-head">
              <div className="settings-section-title">架构状态</div>
              <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => void probe()} disabled={probing}>
                <RefreshCw size={12} className={probing ? 'animate-spin' : ''} /> 重新检测
              </button>
            </div>
            <div className="status-grid">
              <div className="status-card">
                <div className="status-card-top">
                  <span className={cn('runtime-dot', claude?.available ? 'is-ok' : 'is-down')} />
                  <span>WSL 原版 Claude Code</span>
                </div>
                <div className="status-card-value">{claude?.available ? claude.version : claude?.error || '检测中…'}</div>
                <div className="status-card-sub">
                  {claude?.distro} · {claude?.claudeBin}
                </div>
              </div>
              <div className="status-card">
                <div className="status-card-top">
                  <span className={cn('runtime-dot', translation?.available ? 'is-ok' : 'is-warn')} />
                  <span>Windows 翻译引擎</span>
                </div>
                <div className="status-card-value">
                  {translation?.available ? `${translation.providers.filter((item) => item.configured).length} 个模型池可用` : '未检测到可用模型池'}
                </div>
                <div className="status-card-sub">
                  输入 {settings?.translateInput ? '中→英' : '直通'} · 输出 {settings?.translateOutput ? '英→中' : '不译'}
                </div>
              </div>
            </div>
            <div className="clean-banner">
              <ShieldCheck size={16} />
              <div>
                <strong>WSL 保持纯干净</strong>
                <p>
                  Windows 侧运行官方 <code>@anthropic-ai/claude-agent-sdk</code>，通过其 <code>spawnClaudeCodeProcess</code> 官方钩子经 <code>wsl.exe</code> 启动原版 Claude Code CLI（<strong>不是 ACP</strong>）。不装 Kettu daemon、不启用 <code>kettu.service</code>、不在 WSL 安装任何 npm 包、不开端口、不挂载 Windows 目录；SDK、会话、翻译与界面状态都留在 Windows。
                </p>
              </div>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-section-title">外观与阅读</div>
            <div className="field">
              <div className="field-label">主题</div>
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
            </div>
            <div className="field">
              <div className="field-label">默认回答显示</div>
              <div className="choice-column">
                {DISPLAY_MODES.map((mode) => (
                  <button
                    key={mode.value}
                    type="button"
                    className={cn('choice-row-card', draft.displayMode === mode.value && 'is-active')}
                    onClick={() => set('displayMode', mode.value)}
                  >
                    <span className="choice-radio">{draft.displayMode === mode.value && <Check size={11} />}</span>
                    <span>
                      <span className="choice-title">{mode.label}</span>
                      <span className="choice-desc">{mode.desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <ToggleRow
              label="显示 Claude 的思考过程"
              desc="显示时会在折叠区域里保留原生 thinking 内容"
              checked={draft.showThinking}
              onChange={(value) => set('showThinking', value)}
            />
          </section>

          <section className="settings-section">
            <div className="settings-section-title">
              <Languages size={14} className="mr-1.5 inline" /> 中文翻译
            </div>
            <ToggleRow
              label="发送前：中文改写为英文"
              desc="翻译失败时不会把中文发给 Claude，而是直接拦截本次发送"
              checked={draft.translateInput}
              onChange={(value) => set('translateInput', value)}
            />
            <ToggleRow
              label="回答后：英文翻译为中文"
              desc="保留 Markdown、代码块、路径和命令不变，仅翻译自然语言"
              checked={draft.translateOutput}
              onChange={(value) => set('translateOutput', value)}
            />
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
                  <CircleAlert size={13} /> 未读取到 config.json 中的模型池；仍然可用英文直接对话。
                </div>
              )}
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-section-title">
              <TerminalSquare size={14} className="mr-1.5 inline" /> Claude Code 通道
            </div>
            <div className="field">
              <div className="field-label">
                默认模型
                <span className="field-inline-hint">{modelsSource === 'wsl-cli-catalog' ? 'WSL Claude Code 原生目录' : 'Claude Code 模型'}</span>
              </div>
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
            </div>
            <div className="field">
              <div className="field-label">默认思考强度（Effort）</div>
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
            </div>
            <div className="field">
              <ToggleRow
                label="Fast mode（新会话默认开启）"
                desc="输出更快，用量更多；仅 Claude Code 支持 Fast mode 的模型生效。"
                checked={Boolean(draft.fastMode)}
                onChange={(value) => set('fastMode', value)}
              />
            </div>
            <div className="field">
              <ToggleRow
                label="Ultracode（新会话默认开启）"
                desc="Claude Code 动态工作流编排；按任务自动派生并行子代理，会明显增加 token 消耗与耗时。"
                checked={Boolean(draft.ultracode)}
                onChange={(value) => set('ultracode', value)}
              />
            </div>
            <div className="field">
              <div className="field-label">默认权限模式</div>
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
            </div>
            <div className="field-grid">
              <label className="field">
                <span className="field-label">WSL 发行版</span>
                <input className="field-input" value={draft.distro} onChange={(event) => set('distro', event.target.value)} placeholder="claude" />
              </label>
              <label className="field">
                <span className="field-label">WSL 中的 Claude CLI 路径</span>
                <input
                  className="field-input"
                  value={draft.claudeBin}
                  onChange={(event) => set('claudeBin', event.target.value)}
                  placeholder="/home/claude/.local/bin/claude"
                />
              </label>
              <label className="field col-span-2">
                <span className="field-label">新会话默认工作目录</span>
                <input
                  className="field-input"
                  value={draft.defaultCwd}
                  onChange={(event) => set('defaultCwd', event.target.value)}
                  placeholder="/home/claude/projects"
                />
                <span className="field-hint">WSL 内任意目录均可使用（已屏蔽 /mnt 等 Windows 挂载和 /proc、/sys 等虚拟目录）；当前 {compactPath(draft.defaultCwd || '/home/claude')}</span>
              </label>
            </div>
            <p className="settings-note">
              每次发送由 Windows 侧的官方 <code>@anthropic-ai/claude-agent-sdk</code>（<code>query()</code>）经 <code>wsl.exe</code> 启动一个原版 Claude Code 进程，按 SDK 协议传入
              <code>resume</code>/<code>sessionId</code>、完整模型 ID（如 <code>claude-sonnet-5-6</code>）、思考强度（<code>effort</code>）与权限模式；进程退出即回收，WSL 不留常驻服务、也不安装 SDK 包。模型清单只读复用 WSL 内 Claude Code 自带的原生模型目录，通道协议是官方 Agent SDK 的 Query 协议（<strong>不是 ACP</strong>）。
            </p>
          </section>
        </div>

        <div className="settings-foot">
          <span className="settings-foot-note">{dirty ? '有未保存的修改' : '所有修改仅保存在本机 v2-data 中'}</span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => setSettingsOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={saving || !dirty}>
              {saving && <LoaderCircle size={13} className="animate-spin" />}
              {saving ? '保存中…' : '保存设置'}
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