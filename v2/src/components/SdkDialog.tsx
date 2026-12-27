import { useEffect, useState } from 'react'
import {
  Check,
  CircleAlert,
  LoaderCircle,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  TerminalSquare,
  Wrench,
  X,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { api } from '../lib/api'
import { buildModelChoices, PERMISSION_OPTIONS } from '../lib/agent-options'
import { cn } from '../lib/utils'
import type { PermissionMode, SdkMethodResult } from '../types'
import { SdkSessionsTab } from './SdkSessionsTab'
import { Button } from './ui/Button'
import { DialogShell } from './ui/DialogShell'
import { Tooltip } from './ui/Tooltip'
import { Select } from './ui/Select'

type SdkTab = 'overview' | 'sessions' | 'options' | 'control'

const INSPECT_ORDER = [
  'supportedModels',
  'supportedCommands',
  'supportedAgents',
  'mcpServerStatus',
  'accountInfo',
  'initializationResult',
]

const INSPECT_LABELS: Record<string, string> = {
  supportedModels: '官方模型 supportedModels()',
  supportedCommands: '斜杠命令 supportedCommands()',
  supportedAgents: '子代理 supportedAgents()',
  mcpServerStatus: 'MCP 状态 mcpServerStatus()',
  getContextUsage: '上下文用量 getContextUsage()',
  accountInfo: '账户信息 accountInfo()',
  initializationResult: '初始化结果 initializationResult()',
}

const CONTROL_METHODS = [
  'interrupt',
  'setModel',
  'setPermissionMode',
  'setMaxThinkingTokens',
  'setMcpPermissionModeOverride',
  'applyFlagSettings',
  'updateSettings',
  'reinitialize',
  'supportedModels',
  'supportedCommands',
  'supportedAgents',
  'mcpServerStatus',
  'getContextUsage',
  'readFile',
  'reloadPlugins',
  'reloadSkills',
  'reloadOutputStyles',
  'accountInfo',
  'rewindFiles',
  'seedReadState',
  'reconnectMcpServer',
  'toggleMcpServer',
  'readMcpResource',
  'setMcpServers',
  'stopTask',
  'backgroundTasks',
]

const DEFAULT_ARGS: Record<string, string> = {
  interrupt: '[]',
  setModel: '["claude-sonnet-5-6"]',
  setPermissionMode: '["acceptEdits"]',
  setMaxThinkingTokens: '[8192, "summarized"]',
  setMcpPermissionModeOverride: '["serverName", "default"]',
  reloadPlugins: '[]',
  reloadSkills: '[]',
  reloadOutputStyles: '[]',
  getContextUsage: '[]',
  readFile: '["/home/claude/file.txt"]',
  toggleMcpServer: '["serverName", true]',
  reconnectMcpServer: '["serverName"]',
  readMcpResource: '["serverName", "uri"]',
  setMcpServers: '[{}]',
  rewindFiles: '["user-message-uuid", { "dryRun": true }]',
}

const OPTION_SAMPLE = `{
  "interactivePermissions": true,
  "observeHooks": false,
  "maxThinkingTokens": null,
  "additionalDirectories": [],
  "allowedTools": [],
  "disallowedTools": [],
  "tools": { "type": "preset", "preset": "claude_code" },
  "agents": {},
  "mcpServers": {},
  "plugins": [],
  "skills": "all",
  "settingSources": ["user", "project", "local"],
  "fallbackModel": "",
  "maxTurns": null,
  "maxBudgetUsd": null,
  "enableFileCheckpointing": true,
  "forkSession": false,
  "persistSession": true,
  "promptSuggestions": false,
  "agentProgressSummaries": false,
  "forwardSubagentText": false,
  "sandbox": {},
  "systemPrompt": "",
  "planModeInstructions": ""
}`

export function SdkDialog() {
  const open = useWorkbench((state) => state.sdkOpen)
  const settings = useWorkbench((state) => state.settings)
  const session = useWorkbench((state) => state.session)
  const models = useWorkbench((state) => state.models)
  const capabilities = useWorkbench((state) => state.sdkCapabilities)
  const loading = useWorkbench((state) => state.sdkLoading)
  const sdkError = useWorkbench((state) => state.sdkError)
  const setSdkOpen = useWorkbench((state) => state.setSdkOpen)
  const loadSdkCapabilities = useWorkbench((state) => state.loadSdkCapabilities)
  const sdkControl = useWorkbench((state) => state.sdkControl)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const toast = useWorkbench((state) => state.toast)

  const [tab, setTab] = useState<SdkTab>('overview')
  const [optionsText, setOptionsText] = useState('{}')
  const [optionsError, setOptionsError] = useState<string | null>(null)
  const [savingOptions, setSavingOptions] = useState(false)
  const [modelDraft, setModelDraft] = useState('')
  const [permissionDraft, setPermissionDraft] = useState<PermissionMode>('manual')
  const [thinkingDraft, setThinkingDraft] = useState('')
  const [controlMethod, setControlMethod] = useState('setModel')
  const [controlArgs, setControlArgs] = useState(DEFAULT_ARGS.setModel)
  const [controlBusy, setControlBusy] = useState<string | null>(null)
  const [controlError, setControlError] = useState<string | null>(null)
  const [controlResult, setControlResult] = useState<unknown>(null)
  const [authBusy, setAuthBusy] = useState(false)
  const [authInfo, setAuthInfo] = useState<{
    ok: boolean
    loggedIn: boolean
    authMethod?: string | null
    apiProvider?: string | null
    subscriptionType?: string | null
    error?: string
  } | null>(null)

  async function checkLocalAuth() {
    if (authBusy) return
    setAuthBusy(true)
    try {
      const res = await api.claudeAuthStatus()
      setAuthInfo(res)
    } catch (error) {
      setAuthInfo({ ok: false, loggedIn: false, error: error instanceof Error ? error.message : '检查登录态失败' })
    } finally {
      setAuthBusy(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setOptionsText(JSON.stringify(settings?.sdk || {}, null, 2))
    setOptionsError(null)
  }, [open, settings?.sdk])

  useEffect(() => {
    if (!open) return
    setModelDraft(session?.model || '')
    setPermissionDraft(session?.permissionMode || 'manual')
    const thinking = settings?.sdk?.maxThinkingTokens
    setThinkingDraft(thinking === null || thinking === undefined ? '' : String(thinking))
  }, [open, session?.id, session?.model, session?.permissionMode, settings?.sdk?.maxThinkingTokens])

  useEffect(() => {
    if (!open) return
    const order: SdkTab[] = ['overview', 'sessions', 'control', 'options']
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSdkOpen(false)
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        const idx = ['1', '2', '3', '4'].indexOf(event.key)
        if (idx >= 0 && order[idx]) {
          event.preventDefault()
          setTab(order[idx])
        }
        return
      }
      const target = event.target as HTMLElement | null
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
      if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        setTab((cur) => {
          const i = order.indexOf(cur)
          if (i < 0) return cur
          const next = event.key === 'ArrowRight' ? (i + 1) % order.length : (i - 1 + order.length) % order.length
          return order[next]
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setSdkOpen])

  if (!settings) return null

  const sdkSettings = settings.sdk || {}
  const interactivePermissions = sdkSettings.interactivePermissions !== false
  const observeHooks = Boolean(sdkSettings.observeHooks)

  async function saveOptions() {
    if (savingOptions) return
    let parsed: unknown
    try {
      parsed = JSON.parse(optionsText || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('高级配置必须是 JSON 对象')
    } catch (error) {
      setOptionsError(error instanceof Error ? error.message : 'JSON 解析失败')
      return
    }
    setOptionsError(null)
    setSavingOptions(true)
    const ok = await updateSettings({ sdk: parsed as Record<string, unknown> })
    setSavingOptions(false)
    if (ok) toast('SDK 高级配置已保存，下一轮对话生效', 'success')
    else setOptionsError('保存失败，请检查字段类型（详见右下角提示）')
  }

  function toggleFlag(key: 'interactivePermissions' | 'observeHooks') {
    try {
      const parsed = JSON.parse(optionsText || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('高级配置必须是 JSON 对象')
      parsed[key] = !(key === 'interactivePermissions' ? parsed[key] !== false : Boolean(parsed[key]))
      setOptionsText(JSON.stringify(parsed, null, 2))
      setOptionsError(null)
    } catch (error) {
      setOptionsError(error instanceof Error ? error.message : 'JSON 解析失败')
    }
  }

  async function runControl(action: string, args: unknown[] = []) {
    if (controlBusy) return
    setControlBusy(action)
    setControlError(null)
    setControlResult(null)
    const res = await sdkControl(action, args)
    setControlBusy(null)
    if (res.ok) setControlResult(res)
    else setControlError(res.error || '执行失败')
  }

  async function runGenericControl() {
    let parsedArgs: unknown
    try {
      parsedArgs = JSON.parse(controlArgs || '[]')
      if (!Array.isArray(parsedArgs)) throw new Error('参数必须是 JSON 数组')
    } catch (error) {
      setControlError(error instanceof Error ? error.message : '参数 JSON 解析失败')
      return
    }
    await runControl(controlMethod, parsedArgs)
  }

  async function runSdkHelper(label: string, fn: () => Promise<unknown>) {
    if (controlBusy) return
    setControlBusy(label)
    setControlError(null)
    setControlResult(null)
    try {
      const result = await fn()
      setControlResult({ ok: true, action: label, result })
    } catch (error) {
      setControlError(error instanceof Error ? error.message : '执行失败')
    } finally {
      setControlBusy(null)
    }
  }

  function applyThinking() {
    const raw = thinkingDraft.trim()
    if (!raw) {
      void runControl('setMaxThinkingTokens', [null])
      return
    }
    const tokenCount = Number(raw)
    if (!Number.isInteger(tokenCount) || tokenCount < 0) {
      setControlError('maxThinkingTokens 必须是 >= 0 的整数或留空')
      return
    }
    void runControl('setMaxThinkingTokens', [tokenCount])
  }

  const tabs: Array<[SdkTab, string]> = [
    ['overview', '能力概览'],
    ['sessions', 'CLI 会话'],
    ['control', '实时控制'],
    ['options', '高级配置'],
  ]

  return (
    <DialogShell open={open} onClose={() => setSdkOpen(false)} className="settings-modal sdk-modal" ariaLabel="SDK 控制台">
        <div className="settings-head">
          <div>
            <div className="settings-kicker">Official Claude Agent SDK · v2.0</div>
            <h2 className="settings-title">SDK 控制台</h2>
            <div className="sdk-subtitle">
              Options 全量透传 · canUseTool 审批 · Query 控制 · MCP · Hooks · 官方元数据
            </div>
          </div>
          <Tooltip content="关闭">
            <button type="button" className="icon-btn" onClick={() => setSdkOpen(false)}>
              <X size={16} />
            </button>
          </Tooltip>
        </div>

        <div className="sdk-tabs" role="tablist">
          {tabs.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              className={cn('sdk-tab', tab === value && 'is-active')}
              onClick={() => setTab(value)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="settings-scroll sdk-scroll">
          {tab === 'overview' && (
            <>
              <section className="sdk-summary-row">
                <div className="sdk-summary-card">
                  <div className="sdk-summary-label">当前通道</div>
                  <div className="sdk-summary-value">官方 Agent SDK → spawn → WSL CLI</div>
                  <div className="sdk-summary-sub">WSL 不装包、不常驻、不开端口</div>
                </div>
                <div className="sdk-summary-card">
                  <div className="sdk-summary-label">交互权限审批</div>
                  <div className="sdk-summary-value">{interactivePermissions ? '已启用 canUseTool' : '已关闭（permissionPrompts=none）'}</div>
                  <div className="sdk-summary-sub">手动确认模式会在消息内弹出审批卡片</div>
                </div>
                <div className="sdk-summary-card">
                  <div className="sdk-summary-label">Hooks 观察</div>
                  <div className="sdk-summary-value">{observeHooks ? '已开启' : '未开启'}</div>
                  <div className="sdk-summary-sub">CLI hook 事件与宿主回调都会进入事件流</div>
                </div>
              </section>

              <div className="settings-section-head">
                <div className="settings-section-title">
                  <ShieldCheck size={14} className="shrink-0 opacity-80" />
                  <span>官方 SDK 元数据</span>
                  {capabilities?.at && <span className="field-inline-hint">检测于 {new Date(capabilities.at).toLocaleTimeString()}</span>}
                </div>
                <div className="inline-flex items-center gap-3">
                  <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => void checkLocalAuth()} disabled={authBusy}>
                    {authBusy ? <LoaderCircle size={12} className="animate-spin" /> : <ShieldCheck size={12} />}
                    {authInfo?.ok
                      ? authInfo.loggedIn
                        ? `已登录${authInfo.subscriptionType ? ` · ${authInfo.subscriptionType.toUpperCase()}` : ''}`
                        : '未登录'
                      : '查登录态'}
                  </button>
                  <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => void loadSdkCapabilities()} disabled={loading}>
                    <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> {capabilities ? '重新检测' : '开始检测'}
                  </button>
                </div>
              </div>
              {authInfo && (
                <div className={cn('sdk-auth-note', authInfo.ok && authInfo.loggedIn ? 'text-[var(--text-muted)]' : 'text-[var(--danger)]')} style={{ fontSize: 11.5, marginTop: -4, marginBottom: 8 }}>
                  {authInfo.ok
                    ? authInfo.loggedIn
                      ? `WSL 隔离登录态正常（零网络本地校验）：${[authInfo.authMethod, authInfo.apiProvider, authInfo.subscriptionType?.toUpperCase()].filter(Boolean).join(' · ')}`
                      : 'WSL Claude CLI 当前未登录，请先在隔离终端执行登录。'
                    : `登录态检查失败：${authInfo.error || '未知错误'}`}
                </div>
              )}

              {loading && !capabilities && (
                <div className="sdk-empty">
                  <LoaderCircle size={16} className="animate-spin" /> 正在通过临时 Query 读取官方 supportedModels / supportedCommands / supportedAgents / mcpServerStatus / accountInfo…
                </div>
              )}
              {sdkError && (
                <div className="sdk-error-box">
                  <CircleAlert size={14} /> {sdkError}
                </div>
              )}
              {capabilities && (
                <div className="sdk-cap-grid">
                  {INSPECT_ORDER.map((method) => (
                    <CapabilityCard key={method} method={method} result={capabilities.methods?.[method]} />
                  ))}
                </div>
              )}
              {!capabilities && !loading && !sdkError && (
                <div className="sdk-empty">默认不自动检测（避免额外启动 WSL claude 进程）；点击上方「开始检测」再读取 SDK 官方能力。</div>
              )}
            </>
          )}

          {tab === 'sessions' && <SdkSessionsTab />}

          {tab === 'options' && (
            <>
              <section className="settings-section">
                <div className="settings-section-title">快捷开关</div>
                <div className="choice-row choice-wrap">
                  <button
                    type="button"
                    className={cn('choice-chip', interactivePermissions && 'is-active')}
                    onClick={() => toggleFlag('interactivePermissions')}
                  >
                    交互审批：{interactivePermissions ? '开' : '关'}
                  </button>
                  <button type="button" className={cn('choice-chip', observeHooks && 'is-active')} onClick={() => toggleFlag('observeHooks')}>
                    Hooks 观察：{observeHooks ? '开' : '关'}
                  </button>
                </div>
                <p className="settings-note">
                  快捷开关只修改下方 JSON，点击“保存高级配置”后写入本机 v2-data；下一轮对话生效。交互审批关闭时向 SDK 传
                  <code>permissionPrompts: "none"</code>；Hooks 观察会注册宿主观察回调并打开 <code>includeHookEvents</code>，不会阻断 CLI 原有 hooks。
                </p>
              </section>

              <section className="settings-section">
                <div className="settings-section-head">
                  <div className="settings-section-title">
                    <Wrench size={14} className="shrink-0 opacity-80" />
                    <span>SDK Options 全量 JSON</span>
                  </div>
                  <button type="button" className="mini-link" onClick={() => setOptionsText(OPTION_SAMPLE)}>
                    载入示例字段
                  </button>
                </div>
                <textarea
                  className="sdk-editor"
                  value={optionsText}
                  onChange={(event) => setOptionsText(event.target.value)}
                  spellCheck={false}
                  rows={18}
                  aria-label="SDK 高级配置 JSON"
                />
                {optionsError && (
                  <div className="sdk-error-box">
                    <CircleAlert size={13} /> {optionsError}
                  </div>
                )}
                <div className="sdk-option-hints">
                  <span><code>interactivePermissions</code> · canUseTool 审批</span>
                  <span><code>observeHooks</code> · 宿主 Hook 观察</span>
                  <span><code>mcpServers</code> · MCP 配置（在 WSL CLI 执行）</span>
                  <span><code>plugins</code> / <code>skills</code> · 插件与技能</span>
                  <span><code>agents</code> / <code>agent</code> · 子代理</span>
                  <span><code>allowedTools</code> / <code>disallowedTools</code> / <code>tools</code></span>
                  <span><code>additionalDirectories</code> · 额外目录</span>
                  <span><code>sandbox</code> / <code>settings</code> / <code>settingSources</code></span>
                  <span><code>systemPrompt</code> / <code>fallbackModel</code></span>
                  <span><code>maxTurns</code> / <code>maxBudgetUsd</code> / <code>maxThinkingTokens</code></span>
                  <span><code>enableFileCheckpointing</code> / <code>forkSession</code> / <code>persistSession</code></span>
                  <span><code>promptSuggestions</code> / <code>agentProgressSummaries</code></span>
                  <span><code>forwardSubagentText</code> / <code>verbatimPrompts</code></span>
                  <span><code>permissionPrompts</code> / <code>strictMcpConfig</code></span>
                  <span><code>outputFormat</code> / <code>planModeInstructions</code></span>
                </div>
                <div className="sdk-actions-row">
                  <button type="button" className="btn-primary" onClick={() => void saveOptions()} disabled={savingOptions}>
                    {savingOptions ? <LoaderCircle size={13} className="animate-spin" /> : <Check size={13} />}
                    {savingOptions ? '保存中…' : '保存高级配置'}
                  </button>
                </div>
              </section>
            </>
          )}

          {tab === 'control' && (
            <>
              <section className="settings-section">
                <div className="settings-section-title">
                  <TerminalSquare size={14} className="shrink-0 opacity-80" />
                  <span>当前会话实时控制</span>
                </div>
                <div className="sdk-control-current">
                  会话：{session?.title || '—'} · 模型：{session?.model || session?.modelActual || '默认'} · 权限：{session?.permissionMode || '—'} · 状态：{session?.status || '—'}
                </div>

                <div className="field-grid">
                  <div className="field">
                    <span className="field-label">切换模型（Query.setModel）</span>
                    <Select
                      value={modelDraft}
                      onValueChange={setModelDraft}
                      ariaLabel="切换模型"
                      options={buildModelChoices(models).map((item) => ({
                        value: item.value,
                        label: item.label,
                        hint: item.hint,
                      }))}
                    />
                  </div>
                  <div className="field sdk-field-action">
                    <span className="field-label">&nbsp;</span>
                    <button type="button" className="btn-ghost" onClick={() => void runControl('setModel', [modelDraft])} disabled={Boolean(controlBusy)}>
                      {controlBusy === 'setModel' ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={13} />} 应用模型
                    </button>
                  </div>

                  <div className="field">
                    <span className="field-label">切换权限模式（Query.setPermissionMode）</span>
                    <Select
                      value={permissionDraft}
                      onValueChange={(value) => setPermissionDraft(value as PermissionMode)}
                      ariaLabel="切换权限模式"
                      options={PERMISSION_OPTIONS.map((item) => ({
                        value: item.value,
                        label: item.label,
                        hint: item.hint,
                      }))}
                    />
                  </div>
                  <div className="field sdk-field-action">
                    <span className="field-label">&nbsp;</span>
                    <button type="button" className="btn-ghost" onClick={() => void runControl('setPermissionMode', [permissionDraft])} disabled={Boolean(controlBusy)}>
                      {controlBusy === 'setPermissionMode' ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={13} />} 应用权限
                    </button>
                  </div>

                  <label className="field col-span-2">
                    <span className="field-label">思考 Token 上限（Query.setMaxThinkingTokens）</span>
                    <div className="sdk-inline-row">
                      <input
                        className="field-input"
                        value={thinkingDraft}
                        onChange={(event) => setThinkingDraft(event.target.value)}
                        placeholder="留空 = 使用模型默认 / null"
                        inputMode="numeric"
                      />
                      <button type="button" className="btn-ghost" onClick={applyThinking} disabled={Boolean(controlBusy)}>
                        {controlBusy === 'setMaxThinkingTokens' ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={13} />} 应用
                      </button>
                    </div>
                  </label>
                </div>

                <div className="choice-row choice-wrap">
                  <button type="button" className="choice-chip" onClick={() => void runControl('interrupt', [])} disabled={Boolean(controlBusy)}>
                    {controlBusy === 'interrupt' ? <LoaderCircle size={13} className="animate-spin" /> : <Square size={12} />} 中断当前生成
                  </button>
                  <button type="button" className="choice-chip" onClick={() => void runControl('reloadPlugins', [])} disabled={Boolean(controlBusy)}>
                    {controlBusy === 'reloadPlugins' ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={12} />} 重载插件
                  </button>
                  <button type="button" className="choice-chip" onClick={() => void runControl('reloadSkills', [])} disabled={Boolean(controlBusy)}>
                    {controlBusy === 'reloadSkills' ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={12} />} 重载技能
                  </button>
                  <button type="button" className="choice-chip" onClick={() => void runControl('reloadOutputStyles', [])} disabled={Boolean(controlBusy)}>
                    {controlBusy === 'reloadOutputStyles' ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={12} />} 重载输出样式
                  </button>
                  <button type="button" className="choice-chip" onClick={() => void runSdkHelper('mcpStatus', () => api.mcpStatus(session?.id, session?.cwd))} disabled={Boolean(controlBusy)}>
                    {controlBusy === 'mcpStatus' ? <LoaderCircle size={13} className="animate-spin" /> : <Wrench size={12} />} MCP 状态
                  </button>
                  <button type="button" className="choice-chip" onClick={() => void runSdkHelper('prewarm', () => api.sdkPrewarm(session?.cwd))} disabled={Boolean(controlBusy)}>
                    {controlBusy === 'prewarm' ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={12} />} 预热进程
                  </button>
                  <button type="button" className="choice-chip" onClick={() => void runSdkHelper('resolveSettings', () => api.sdkResolveSettings(session?.cwd))} disabled={Boolean(controlBusy)}>
                    {controlBusy === 'resolveSettings' ? <LoaderCircle size={13} className="animate-spin" /> : <ShieldCheck size={12} />} 解析有效设置
                  </button>
                  <button
                    type="button"
                    className="choice-chip"
                    onClick={() => void runSdkHelper('matchDeniedModels', () => api.sdkMatchDeniedModels(models.map((m) => m.id)))}
                    disabled={Boolean(controlBusy)}
                  >
                    {controlBusy === 'matchDeniedModels' ? <LoaderCircle size={13} className="animate-spin" /> : <Check size={12} />} 检查禁用模型
                  </button>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-title">通用 Query 方法执行器（全部 SDK 控制/查询方法）</div>
                <div className="field">
                  <span className="field-label">方法</span>
                  <Select
                    value={controlMethod}
                    onValueChange={(next) => {
                      setControlMethod(next)
                      setControlArgs(DEFAULT_ARGS[next] || '[]')
                    }}
                    ariaLabel="Query 方法"
                    options={CONTROL_METHODS.map((method) => ({ value: method, label: method }))}
                  />
                </div>
                <label className="field">
                  <span className="field-label">参数（JSON 数组，按 Query 方法签名顺序）</span>
                  <textarea
                    className="sdk-editor sdk-editor-small"
                    value={controlArgs}
                    onChange={(event) => setControlArgs(event.target.value)}
                    spellCheck={false}
                    rows={4}
                  />
                </label>
                <div className="sdk-actions-row">
                  <button type="button" className="btn-primary" onClick={() => void runGenericControl()} disabled={Boolean(controlBusy)}>
                    {controlBusy === controlMethod ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={13} />} 执行 {controlMethod}
                  </button>
                </div>
                <p className="settings-note">
                  有活动轮次时直接调用该轮次的官方 Query 实例；空闲时服务端会启动一个不发送 prompt 的临时 Query 执行该方法，完成后立即回收 WSL 进程。
                </p>
              </section>

              {controlError && (
                <div className="sdk-error-box">
                  <CircleAlert size={14} /> {controlError}
                </div>
              )}
              {controlResult != null && (
                <section className="settings-section">
                  <div className="settings-section-title">执行结果</div>
                  <pre className="sdk-json">{JSON.stringify(controlResult, null, 2)}</pre>
                </section>
              )}
            </>
          )}
        </div>

        <div className="settings-foot">
          <span className="settings-foot-note">
            Windows 官方 @anthropic-ai/claude-agent-sdk · 自定义 spawn → wsl.exe → WSL 原版 Claude Code · WSL 保持纯干净
          </span>
          <Button variant="ghost" onClick={() => setSdkOpen(false)}>
            关闭
          </Button>
        </div>
    </DialogShell>
  )
}

function CapabilityCard({ method, result }: { method: string; result?: SdkMethodResult }) {
  const label = INSPECT_LABELS[method] || method
  if (!result) {
    return (
      <div className="sdk-cap-card">
        <div className="sdk-cap-head">
          <span className="sdk-cap-title">{label}</span>
          <span className="sdk-cap-status">未检测</span>
        </div>
      </div>
    )
  }
  if (!result.ok) {
    return (
      <div className="sdk-cap-card">
        <div className="sdk-cap-head">
          <span className="sdk-cap-title">{label}</span>
          <span className="sdk-cap-status is-error">失败</span>
        </div>
        <div className="sdk-error">{result.error || '未知错误'}</div>
      </div>
    )
  }
  const value = result.value
  const list = Array.isArray(value) ? value : null
  return (
    <div className="sdk-cap-card">
      <div className="sdk-cap-head">
        <span className="sdk-cap-title">{label}</span>
        <span className="sdk-cap-status is-ok">{list ? `${list.length} 项` : 'OK'}</span>
      </div>
      {list ? (
        list.length ? (
          <div className="sdk-cap-list">
            {list.slice(0, 120).map((item, index) => {
              const summary = summarizeItem(item)
              return (
                <div key={`${summary.title}-${index}`} className="sdk-cap-item">
                  <div className="sdk-cap-item-title">{summary.title}</div>
                  {summary.sub && <div className="sdk-cap-item-sub">{summary.sub}</div>}
                </div>
              )
            })}
            {list.length > 120 && <div className="sdk-cap-item-sub">…还有 {list.length - 120} 项</div>}
          </div>
        ) : (
          <div className="sdk-cap-empty">空列表</div>
        )
      ) : (
        <pre className="sdk-json">{JSON.stringify(value ?? null, null, 2)}</pre>
      )}
    </div>
  )
}

function summarizeItem(item: unknown): { title: string; sub: string } {
  if (typeof item === 'string') return { title: item, sub: '' }
  if (!item || typeof item !== 'object') return { title: String(item), sub: '' }
  const record = item as Record<string, unknown>
  const title = String(record.displayName || record.name || record.value || record.id || record.model || '条目')
  const parts: string[] = []
  for (const key of ['description', 'argumentHint', 'status', 'model', 'value']) {
    const value = record[key]
    if (typeof value === 'string' && value && value !== title) parts.push(value)
  }
  if (typeof record.connected === 'boolean') parts.push(record.connected ? '已连接' : '未连接')
  if (Array.isArray(record.tools)) parts.push(`${record.tools.length} 个工具`)
  if (parts.length === 0) {
    const extra = JSON.stringify(record)
    if (extra && extra.length <= 160) parts.push(extra)
  }
  return { title, sub: parts.join(' · ') }
}