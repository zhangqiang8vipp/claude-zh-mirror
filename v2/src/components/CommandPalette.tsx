import { useEffect, useState } from 'react'
import { Command } from 'cmdk'
import {
  Blocks,
  ExternalLink,
  FolderTree,
  MessageSquarePlus,
  Moon,
  PanelLeft,
  Search,
  Settings2,
  Sun,
  TerminalSquare,
} from 'lucide-react'
import { postHostMessage } from './desktop/DesktopScreenPane'
import { switchThemeWithTransition, useWorkbench } from '../store/useWorkbench'
import { useDesktop } from '../store/useDesktop'
import { cn, formatTime } from '../lib/utils'
import { DialogShell } from './ui/DialogShell'

/**
 * Global command palette powered by cmdk.
 * Opens with Ctrl/Cmd+K; sessions are searchable alongside workbench actions.
 */
export function CommandPalette() {
  const open = useWorkbench((state) => state.commandOpen)
  const setOpen = useWorkbench((state) => state.setCommandOpen)
  const sessions = useWorkbench((state) => state.sessions)
  const activeId = useWorkbench((state) => state.activeId)
  const settings = useWorkbench((state) => state.settings)
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen)
  const inspectorOpen = useWorkbench((state) => state.inspectorOpen)
  const terminalOpen = useWorkbench((state) => state.terminalOpen)
  const newSession = useWorkbench((state) => state.newSession)
  const openSession = useWorkbench((state) => state.openSession)
  const setSidebarOpen = useWorkbench((state) => state.setSidebarOpen)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const setTerminalOpen = useWorkbench((state) => state.setTerminalOpen)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const setSdkOpen = useWorkbench((state) => state.setSdkOpen)

  const channel = useDesktop((state) => state.channel)
  const desktopSessions = useDesktop((state) => state.sessions)
  const desktopActiveUuid = useDesktop((state) => state.activeUuid)
  const desktopNewChat = useDesktop((state) => state.newChat)
  const desktopOpenSession = useDesktop((state) => state.openSession)
  const quickComposerHotkey = useDesktop((state) => state.quickComposerHotkey)
  const isDesktop = channel === 'desktop'
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  const dark = settings?.theme === 'dark'

  function run(action: () => void) {
    setOpen(false)
    action()
  }

  return (
    <DialogShell
      open={open}
      onClose={() => setOpen(false)}
      className="cmdk-dialog"
      backdropClassName="cmdk-backdrop"
      ariaLabel="命令面板"
    >
        <Command label="命令面板" loop>
          <div className="cmdk-input-row">
            <Search size={15} />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="搜索会话或输入命令…"
              spellCheck={false}
            />
            <kbd>ESC</kbd>
          </div>
          <Command.List className="cmdk-list">
            <Command.Empty className="cmdk-empty">没有匹配的命令或会话</Command.Empty>

            <Command.Group heading="操作" className="cmdk-group">
              <Command.Item
                value="新建会话 new session"
                className={cn('cmdk-item')}
                onSelect={() => run(() => { if (isDesktop) void desktopNewChat(); else void newSession() })}
              >
                <MessageSquarePlus size={14} />
                <span>{isDesktop ? '新建桌面对话' : '新建会话'}</span>
                <kbd>Ctrl N</kbd>
              </Command.Item>
              <Command.Item
                value="切换侧栏 sidebar"
                className="cmdk-item"
                onSelect={() => run(() => setSidebarOpen(!sidebarOpen))}
              >
                <PanelLeft size={14} />
                <span>{sidebarOpen ? '收起侧栏' : '展开侧栏'}</span>
                <kbd>Ctrl B</kbd>
              </Command.Item>
              <Command.Item
                value="切换工作区 workspace files"
                className="cmdk-item"
                onSelect={() => run(() => setInspectorOpen(!inspectorOpen))}
              >
                <FolderTree size={14} />
                <span>{inspectorOpen ? '关闭 WSL 工作区' : '打开 WSL 工作区'}</span>
                <kbd>Ctrl E</kbd>
              </Command.Item>
              <Command.Item
                value="git diff status 改动"
                className="cmdk-item"
                onSelect={() => run(() => useWorkbench.getState().openGitPanelTab('changes'))}
              >
                <FolderTree size={14} />
                <span>打开 Git 改动面板</span>
                <kbd>Ctrl Shift G</kbd>
              </Command.Item>
              <Command.Item
                value="切换通道 cli desktop 桌面版"
                className="cmdk-item"
                onSelect={() => run(() => useDesktop.getState().setChannel(isDesktop ? 'cli' : 'desktop'))}
              >
                <ExternalLink size={14} />
                <span>{isDesktop ? '切回 CLI 通道' : '切到桌面 Claude 通道'}</span>
                <kbd>Ctrl Shift D</kbd>
              </Command.Item>
              <Command.Item
                value="环境体检 env check wsl"
                className="cmdk-item"
                onSelect={() => run(() => window.dispatchEvent(new CustomEvent('claude-zh:toggle-env')))}
              >
                <Settings2 size={14} />
                <span>打开环境体检</span>
                <kbd>Ctrl Shift E</kbd>
              </Command.Item>
              <Command.Item
                value="切换终端 terminal"
                className="cmdk-item"
                onSelect={() => run(() => setTerminalOpen(!terminalOpen))}
              >
                <TerminalSquare size={14} />
                <span>{terminalOpen ? '关闭 WSL 终端' : '打开 WSL 终端'}</span>
                <kbd>Ctrl `</kbd>
              </Command.Item>
              <Command.Item
                value="呼出桌面快捷输入框 quick desktop composer ctrl alt space"
                className="cmdk-item"
                onSelect={() => run(() => useDesktop.getState().toggleQuickComposer())}
              >
                <MessageSquarePlus size={14} />
                <span>呼出桌面快捷输入框（翻译发往 :99）</span>
                <kbd>{quickComposerHotkey}</kbd>
              </Command.Item>
              <Command.Item
                value="独立窗口 弹出 :99 画面 screen popout"
                className="cmdk-item"
                onSelect={() =>
                  run(() => {
                    if (!postHostMessage({ type: 'open-screen-window' })) {
                      window.open('/?window=screen', 'claude-zh-screen', 'width=1280,height=780')
                    }
                  })
                }
              >
                <ExternalLink size={14} />
                <span>弹出 :99 画面独立窗口</span>
              </Command.Item>
              <Command.Item
                value="打开设置 settings"
                className="cmdk-item"
                onSelect={() => run(() => setSettingsOpen(true))}
              >
                <Settings2 size={14} />
                <span>打开设置</span>
                <kbd>Ctrl ,</kbd>
              </Command.Item>
              <Command.Item
                value="sdk console mcp usage subagents 控制台 用量"
                className="cmdk-item"
                onSelect={() => run(() => setSdkOpen(true))}
              >
                <Blocks size={14} />
                <span>打开 SDK 控制台（MCP / 会话 / 用量 / 控制）</span>
                <kbd>Ctrl Shift S</kbd>
              </Command.Item>
              <Command.Item
                value="切换主题 theme dark light"
                className="cmdk-item"
                onSelect={() =>
                  run(() => {
                    switchThemeWithTransition(dark ? 'light' : 'dark')
                  })
                }
              >
                {dark ? <Sun size={14} /> : <Moon size={14} />}
                <span>{dark ? '切换到浅色主题' : '切换到深色主题'}</span>
              </Command.Item>
            </Command.Group>

            {!isDesktop && sessions.length > 0 && (
              <Command.Group heading="会话" className="cmdk-group">
                {sessions.map((session) => (
                  <Command.Item
                    key={session.id}
                    value={`${session.title || 'New session'} ${session.cwd} ${session.id}`}
                    className={cn('cmdk-item', session.id === activeId && 'is-active')}
                    onSelect={() => run(() => void openSession(session.id))}
                  >
                    <span className="cmdk-session-dot" />
                    <span className="cmdk-item-main">
                      <span className="cmdk-item-title">{session.title || 'New session'}</span>
                      <span className="cmdk-item-sub">{session.cwd}</span>
                    </span>
                    <time>{formatTime(session.updatedAt)}</time>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {isDesktop && desktopSessions.length > 0 && (
              <Command.Group heading="桌面会话" className="cmdk-group">
                {desktopSessions.map((item) => (
                  <Command.Item
                    key={item.uuid}
                    value={`${item.nameZh || item.name || '新对话'} ${item.uuid}`}
                    className={cn('cmdk-item', item.uuid === desktopActiveUuid && 'is-active')}
                    onSelect={() => run(() => void desktopOpenSession(item.uuid))}
                  >
                    <span className="cmdk-session-dot" />
                    <span className="cmdk-item-main">
                      <span className="cmdk-item-title">{item.nameZh || item.name || '新对话'}</span>
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
          <div className="cmdk-foot">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> 选择
            </span>
            <span>
              <kbd>Enter</kbd> 执行
            </span>
            <span>
              <kbd>Esc</kbd> 关闭
            </span>
          </div>
        </Command>
    </DialogShell>
  )
}