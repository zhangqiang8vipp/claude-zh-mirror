import { useEffect, useState } from 'react'
import {
  Check,
  Command as CommandIcon,
  FolderTree,
  Languages,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Settings2,
  TerminalSquare,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { cn, STATUS_LABELS } from '../lib/utils'
import type { DisplayMode } from '../types'

export function TopBar() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const health = useWorkbench((state) => state.health)
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen)
  const inspectorOpen = useWorkbench((state) => state.inspectorOpen)
  const setSidebarOpen = useWorkbench((state) => state.setSidebarOpen)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const terminalOpen = useWorkbench((state) => state.terminalOpen)
  const setTerminalOpen = useWorkbench((state) => state.setTerminalOpen)
  const commandOpen = useWorkbench((state) => state.commandOpen)
  const setCommandOpen = useWorkbench((state) => state.setCommandOpen)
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
            <button type="button" className="title-button group" onClick={() => setEditingTitle(true)} title="点击重命名">
              <span>{session.title || 'New session'}</span>
              <Pencil size={11} className="title-pencil" />
            </button>
          )}
          <span className={cn('status-pill', busy && 'is-busy', session.status === 'error' && 'is-error')}>
            {busy && <span className="pulse-dot" />}
            {STATUS_LABELS[session.status] || session.status}
          </span>
        </div>
      </div>

      <div className="topbar-right">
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
          <span
            className="clean-badge hide-lg"
            title={`官方 Claude Agent SDK · 自定义 spawn → wsl.exe → 原版 Claude Code ${health.claude.version} · WSL 无新增服务`}
          >
            <Check size={11} /> Agent SDK
          </span>
        )}

        <button
          type="button"
          className={cn('icon-btn', commandOpen && 'is-active')}
          title="命令面板 (Ctrl K)"
          onClick={() => setCommandOpen(true)}
        >
          <CommandIcon size={16} />
        </button>
        <button
          type="button"
          className={cn('icon-btn', inspectorOpen && 'is-active')}
          title={inspectorOpen ? '关闭文件面板' : '打开 WSL 文件面板'}
          onClick={() => setInspectorOpen(!inspectorOpen)}
        >
          <FolderTree size={16} />
        </button>
        <button
          type="button"
          className={cn('icon-btn', terminalOpen && 'is-active')}
          title={terminalOpen ? '关闭 WSL 终端' : '打开 WSL 终端'}
          onClick={() => setTerminalOpen(!terminalOpen)}
        >
          <TerminalSquare size={16} />
        </button>
        <button type="button" className="icon-btn" title="设置 (Ctrl ,)" onClick={() => setSettingsOpen(true)}>
          <Settings2 size={16} />
        </button>
      </div>
    </header>
  )
}