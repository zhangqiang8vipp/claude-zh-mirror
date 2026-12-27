import { useEffect, useState } from 'react'
import {
  Command as CommandIcon,
  FolderTree,
  Languages,
  Monitor,
  MonitorOff,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Settings2,
  TerminalSquare,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { useDesktop } from '../store/useDesktop'
import { cn, STATUS_LABELS } from '../lib/utils'
import type { DisplayMode } from '../types'
import { Tooltip } from './ui/Tooltip'

/**
 * Unified top bar for both channels. Channel switching only swaps the chat
 * history pane; the runtime buttons below stay visible and clickable.
 */
export function TopBar() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen)
  const inspectorOpen = useWorkbench((state) => state.inspectorOpen)
  const terminalOpen = useWorkbench((state) => state.terminalOpen)
  const commandOpen = useWorkbench((state) => state.commandOpen)
  const setSidebarOpen = useWorkbench((state) => state.setSidebarOpen)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const setTerminalOpen = useWorkbench((state) => state.setTerminalOpen)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const setCommandOpen = useWorkbench((state) => state.setCommandOpen)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const updateActiveSession = useWorkbench((state) => state.updateActiveSession)

  const channel = useDesktop((state) => state.channel)
  const bridge = useDesktop((state) => state.bridge)
  const online = useDesktop((state) => state.online)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const desktopSending = useDesktop((state) => state.sending)
  const activeTitle = useDesktop((state) => state.activeTitle)
  const activeNameZh = useDesktop((state) => state.activeNameZh)
  const screenOpen = useDesktop((state) => state.screenOpen)
  const setScreenOpen = useDesktop((state) => state.setScreenOpen)

  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')

  useEffect(() => {
    setEditingTitle(false)
    setTitleDraft(session?.title || '')
  }, [session?.id, session?.title])

  const isDesktop = channel === 'desktop'
  const cliBusy = session ? ['running', 'translating_input', 'translating_output', 'cancelling'].includes(session.status) : false
  const desktopState = desktopStatus?.state
  const desktopBusy =
    desktopSending || desktopState === 'typing' || desktopState === 'generating' || desktopState === 'switching'
  const desktopLabel = bridge.starting
    ? '启动中…'
    : !bridge.ready
      ? '未启动'
      : desktopState === 'typing'
        ? '输入中'
        : desktopState === 'generating'
          ? '等待回复'
          : desktopState === 'switching'
            ? '切换中'
            : online
              ? '在线'
              : '离线'
  const desktopTitle = activeNameZh || activeTitle || '桌面 Claude'

  function commitTitle() {
    const next = titleDraft.trim()
    setEditingTitle(false)
    if (next && next !== session?.title) void updateActiveSession({ title: next })
  }

  return (
    <header className={cn('topbar', isDesktop && 'desktop-topbar')}>
      <div className="topbar-left">
        <Tooltip content={sidebarOpen ? '收起侧栏' : '展开侧栏'}>
          <button
            type="button"
            className="icon-btn"
            aria-label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
            onClick={() => setSidebarOpen(!sidebarOpen)}
          >
            {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
          </button>
        </Tooltip>
        <div className="topbar-title-wrap">
          {isDesktop ? (
            <>
              <Tooltip content={activeTitle && activeNameZh && activeTitle !== activeNameZh ? `原名：${activeTitle}` : '桌面会话'}>
                <span className="desktop-topbar-title">{desktopTitle}</span>
              </Tooltip>
              <span
                className={cn(
                  'status-pill',
                  desktopBusy && 'is-busy',
                  (bridge.starting || (!bridge.ready && bridge.checked)) && 'is-warn',
                  (bridge.checked && !bridge.ready) || (bridge.ready && !online && !bridge.starting) ? 'is-error' : '',
                )}
              >
                {desktopBusy && <span className="pulse-dot" />}
                {desktopLabel}
              </span>
            </>
          ) : session ? (
            <>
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
                <Tooltip content="点击重命名">
                  <button type="button" className="title-button group" onClick={() => setEditingTitle(true)}>
                    <span>{session.title || 'New session'}</span>
                    <Pencil size={11} className="title-pencil" />
                  </button>
                </Tooltip>
              )}
              <span className={cn('status-pill', cliBusy && 'is-busy', session.status === 'error' && 'is-error')}>
                {cliBusy && <span className="pulse-dot" />}
                {STATUS_LABELS[session.status] || session.status}
              </span>
            </>
          ) : (
            <span className="desktop-topbar-title">CLI</span>
          )}
        </div>
      </div>

      <div className="topbar-right">
        {settings && (
          <div className="mode-switch hide-sm" role="group" aria-label="回答显示模式">
            <Languages size={12} className="opacity-55" />
            {(
              [
                ['zh', '中'],
                ['en', '原'],
                ['bilingual', '对照'],
              ] as Array<[DisplayMode, string]>
            ).map(([mode, label]) => (
              <Tooltip key={mode} content={mode === 'zh' ? '仅中文' : mode === 'en' ? '仅原文' : '中英对照'}>
                <button
                  type="button"
                  className={cn('mode-switch-btn', settings.displayMode === mode && 'is-active')}
                  onClick={() => void updateSettings({ displayMode: mode })}
                >
                  {label}
                </button>
              </Tooltip>
            ))}
          </div>
        )}

        <span className="toolbar-divider hide-sm" aria-hidden="true" />
        <Tooltip content={inspectorOpen ? '关闭工作区' : '打开 WSL 工作区'}>
          <button
            type="button"
            className={cn('icon-btn', inspectorOpen && 'is-active')}
            aria-label={inspectorOpen ? '关闭工作区' : '打开 WSL 工作区'}
            aria-pressed={inspectorOpen}
            onClick={() => setInspectorOpen(!inspectorOpen)}
          >
            <FolderTree size={15} />
          </button>
        </Tooltip>
        <Tooltip content={terminalOpen ? '关闭 WSL 终端' : '打开 WSL 终端'}>
          <button
            type="button"
            className={cn('icon-btn', terminalOpen && 'is-active')}
            aria-label={terminalOpen ? '关闭 WSL 终端' : '打开 WSL 终端'}
            aria-pressed={terminalOpen}
            onClick={() => setTerminalOpen(!terminalOpen)}
          >
            <TerminalSquare size={15} />
          </button>
        </Tooltip>
        <Tooltip content={screenOpen ? '隐藏 :99 画面' : '显示 :99 画面'}>
          <button
            type="button"
            className={cn('icon-btn', screenOpen && 'is-active')}
            aria-label={screenOpen ? '隐藏 :99 画面' : '显示 :99 画面'}
            aria-pressed={screenOpen}
            onClick={() => setScreenOpen(!screenOpen)}
          >
            {screenOpen ? <Monitor size={15} /> : <MonitorOff size={15} />}
          </button>
        </Tooltip>
        <span className="toolbar-divider" aria-hidden="true" />
        <Tooltip content="命令面板 (Ctrl K)">
          <button
            type="button"
            className={cn('icon-btn', commandOpen && 'is-active')}
            aria-label="命令面板"
            onClick={() => setCommandOpen(true)}
          >
            <CommandIcon size={15} />
          </button>
        </Tooltip>
        <Tooltip content="设置 (Ctrl ,)">
          <button type="button" className="icon-btn" aria-label="设置" onClick={() => setSettingsOpen(true)}>
            <Settings2 size={15} />
          </button>
        </Tooltip>
      </div>
    </header>
  )
}