import { useEffect, useState } from 'react'
import {
  Check,
  ChevronDown,
  FolderTree,
  Languages,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Settings2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { cn, compactPath, STATUS_LABELS, shortModel } from '../lib/utils'
import type { DisplayMode, PermissionMode } from '../types'

const MODELS = [
  { value: '', label: '默认模型' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
]

const PERMISSIONS: Array<{ value: PermissionMode; label: string }> = [
  { value: 'plan', label: '计划模式' },
  { value: 'acceptEdits', label: '自动接受编辑' },
  { value: 'default', label: '默认确认' },
]

export function TopBar() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const health = useWorkbench((state) => state.health)
  const workspaces = useWorkbench((state) => state.workspaces)
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen)
  const inspectorOpen = useWorkbench((state) => state.inspectorOpen)
  const setSidebarOpen = useWorkbench((state) => state.setSidebarOpen)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const updateActiveSession = useWorkbench((state) => state.updateActiveSession)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')

  useEffect(() => {
    setEditingTitle(false)
    setTitleDraft(session?.title || '')
  }, [session?.id, session?.title])

  if (!session || !settings) return <header className="topbar" />

  const busy = ['running', 'translating_input', 'translating_output', 'cancelling'].includes(session.status)
  const cwdOptions = Array.from(new Set([session.cwd, ...workspaces.map((item) => item.posixPath)]))
  const modelOptions = MODELS.some((item) => item.value === session.model) ? MODELS : [...MODELS, { value: session.model, label: session.model }]
  const permissionOptions = PERMISSIONS.some((item) => item.value === session.permissionMode)
    ? PERMISSIONS
    : [...PERMISSIONS, { value: session.permissionMode, label: session.permissionMode }]

  function commitTitle() {
    const next = titleDraft.trim()
    setEditingTitle(false)
    if (next && next !== session?.title) void updateActiveSession({ title: next })
  }

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn"
          title={sidebarOpen ? '收起侧栏' : '展开侧栏'}
          onClick={() => setSidebarOpen(!sidebarOpen)}
        >
          {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </button>
        <div className="topbar-title-wrap">
          {editingTitle ? (
            <input
              className="title-input"
              autoFocus
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitTitle()
                if (event.key === 'Escape') {
                  setTitleDraft(session.title)
                  setEditingTitle(false)
                }
              }}
              maxLength={80}
              aria-label="会话标题"
            />
          ) : (
            <button type="button" className="title-button" onClick={() => setEditingTitle(true)} title="点击重命名">
              <span>{session.title || 'New session'}</span>
              <Pencil size={11} className="opacity-0 transition-opacity group-hover:opacity-50" />
            </button>
          )}
          <span className={cn('status-pill', busy && 'is-busy', session.status === 'error' && 'is-error')}>
            {busy && <span className="pulse-dot" />}
            {STATUS_LABELS[session.status] || session.status}
          </span>
        </div>
      </div>

      <div className="topbar-right">
        <label className="pill-select" title="WSL 工作区（cwd）">
          <FolderTree size={13} />
          <select value={session.cwd} disabled={busy} onChange={(event) => void updateActiveSession({ cwd: event.target.value })}>
            {cwdOptions.map((cwd) => (
              <option key={cwd} value={cwd}>
                {compactPath(cwd)}
              </option>
            ))}
          </select>
          <ChevronDown size={12} className="select-chevron" />
        </label>

        <label className="pill-select" title="模型">
          <Sparkles size={13} />
          <select value={session.model} disabled={busy} onChange={(event) => void updateActiveSession({ model: event.target.value })}>
            {modelOptions.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <ChevronDown size={12} className="select-chevron" />
        </label>

        <label className="pill-select hide-md" title="权限模式">
          <ShieldCheck size={13} />
          <select
            value={session.permissionMode}
            disabled={busy}
            onChange={(event) => void updateActiveSession({ permissionMode: event.target.value })}
          >
            {permissionOptions.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <ChevronDown size={12} className="select-chevron" />
        </label>

        <div className="mode-switch hide-sm" role="group" aria-label="回答显示模式">
          <Languages size={12} className="opacity-55" />
          {(
            [
              ['zh', '中'],
              ['en', '原'],
              ['bilingual', '对照'],
            ] as Array<[DisplayMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={cn('mode-switch-btn', settings.displayMode === mode && 'is-active')}
              onClick={() => void updateSettings({ displayMode: mode })}
              title={mode === 'zh' ? '仅中文' : mode === 'en' ? '仅原文' : '中英对照'}
            >
              {label}
            </button>
          ))}
        </div>

        {health?.claude.available && (
          <span className="clean-badge hide-lg" title={`原版 Claude Code ${health.claude.version} · 无 WSL 服务`}>
            <Check size={11} /> WSL 原版直连
          </span>
        )}

        <button
          type="button"
          className={cn('icon-btn', inspectorOpen && 'is-active')}
          title={inspectorOpen ? '关闭文件面板' : '打开 WSL 文件面板'}
          onClick={() => setInspectorOpen(!inspectorOpen)}
        >
          <FolderTree size={16} />
        </button>
        <button type="button" className="icon-btn" title="设置 (Ctrl ,)" onClick={() => setSettingsOpen(true)}>
          <Settings2 size={16} />
        </button>
      </div>
    </header>
  )
}