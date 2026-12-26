import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Blocks,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  Languages,
  LoaderCircle,
  MessageSquareText,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Stethoscope,
  Sun,
  TerminalSquare,
  Trash2,
  WifiOff,
  Workflow,
  Zap,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { useDesktop } from '../store/useDesktop'
import { cn, formatTime } from '../lib/utils'
import { ClaudeCodeIcon } from './ClaudeCodeIcon'
import { Button } from './ui/Button'
import { DialogShell } from './ui/DialogShell'
import { Tooltip } from './ui/Tooltip'
import { DesktopSessionList } from './DesktopSessionList'
import { DesktopRuntimeCard } from './DesktopWorkspace'
import { EnvironmentDialog } from './EnvironmentDialog'

function folderName(cwd?: string | null) {
  if (!cwd) return '未选择文件夹'
  if (cwd === '/home/claude') return '主目录'
  if (cwd === '/home/claude/projects') return 'projects'
  return cwd.split('/').filter(Boolean).pop() || cwd
}

export function Sidebar() {
  const sessions = useWorkbench((state) => state.sessions)
  const activeId = useWorkbench((state) => state.activeId)
  const health = useWorkbench((state) => state.health)
  const settings = useWorkbench((state) => state.settings)
  const openSession = useWorkbench((state) => state.openSession)
  const newSession = useWorkbench((state) => state.newSession)
  const deleteSession = useWorkbench((state) => state.deleteSession)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const setSdkOpen = useWorkbench((state) => state.setSdkOpen)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const channel = useDesktop((state) => state.channel)
  const setChannel = useDesktop((state) => state.setChannel)
  const desktopSessions = useDesktop((state) => state.sessions)
  const desktopSessionsLoading = useDesktop((state) => state.sessionsLoading)
  const desktopSessionsLoaded = useDesktop((state) => state.sessionsLoaded)
  const desktopNewChat = useDesktop((state) => state.newChat)
  const desktopNewChatBusy = useDesktop((state) => state.newChatBusy)
  const refreshDesktopSessions = useDesktop((state) => state.refreshSessions)
  const [query, setQuery] = useState('')
  const [desktopQuery, setDesktopQuery] = useState('')
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set())
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null)
  const [envOpen, setEnvOpen] = useState(false)

  useEffect(() => {
    if (!pendingDelete) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPendingDelete(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [pendingDelete])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sessions
    return sessions.filter((session) => `${session.title} ${session.preview || ''} ${session.cwd}`.toLowerCase().includes(q))
  }, [sessions, query])

  const groups = useMemo(() => {
    const map = new Map<string, typeof filtered>()
    for (const session of filtered) {
      const key = session.cwd || '/home/claude'
      const list = map.get(key) || []
      list.push(session)
      map.set(key, list)
    }
    return Array.from(map.entries())
  }, [filtered])

  function toggleProject(cwd: string) {
    setCollapsedProjects((current) => {
      const next = new Set(current)
      if (next.has(cwd)) next.delete(cwd)
      else next.add(cwd)
      return next
    })
  }

  const claudeAvailable = health?.claude.available
  const translationAvailable = health?.translation.available

  async function handleNew() {
    await newSession()
  }

  function handleDelete(id: string, title: string) {
    setPendingDelete({ id, title: title || 'New session' })
  }

  async function confirmDelete() {
    const target = pendingDelete
    if (!target) return
    setPendingDelete(null)
    await deleteSession(target.id)
  }

  function toggleTheme() {
    const next = settings?.theme === 'dark' ? 'light' : 'dark'
    void updateSettings({ theme: next })
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <img src="/claude-zh-icon.svg" alt="" draggable={false} />
          </div>
          <div className="brand-text">
            <div className="brand-name">Claude ZH</div>
            <div className="brand-version">2.0 · dual channel</div>
          </div>
        </div>

        <div className="channel-switch" role="tablist" aria-label="工作通道">
          <Tooltip content="CLI 通道：WSL 原版 Claude Code · Agent SDK">
            <button
              type="button"
              role="tab"
              aria-selected={channel === 'cli'}
              className={cn('channel-switch-btn', channel === 'cli' && 'is-active')}
              onClick={() => setChannel('cli')}
            >
              <TerminalSquare size={13} />
              <span>CLI</span>
            </button>
          </Tooltip>
          <Tooltip content="桌面 Claude：复用旧版 :99、VNC、AT-SPI、剪贴板与 OCR">
            <button
              type="button"
              role="tab"
              aria-selected={channel === 'desktop'}
              className={cn('channel-switch-btn', channel === 'desktop' && 'is-active')}
              onClick={() => setChannel('desktop')}
            >
              <Monitor size={13} />
              <span>桌面 Claude</span>
            </button>
          </Tooltip>
        </div>

        {channel === 'cli' ? (
          <button type="button" className="new-session-btn" onClick={() => void handleNew()}>
            <span className="new-session-icon">
              <Plus size={15} />
            </span>
            <span>新会话</span>
            <kbd>Ctrl N</kbd>
          </button>
        ) : (
          <button
            type="button"
            className="new-session-btn"
            disabled={desktopNewChatBusy}
            onClick={() => void desktopNewChat()}
          >
            <span className="new-session-icon">
              {desktopNewChatBusy ? <LoaderCircle size={15} className="animate-spin" /> : <Monitor size={15} />}
            </span>
            <span>桌面新对话</span>
            <kbd>Ctrl N</kbd>
          </button>
        )}

        {channel === 'cli' ? (
          <div className="sidebar-search">
            <Search size={13} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索会话"
              spellCheck={false}
              aria-label="搜索会话"
            />
          </div>
        ) : (
          <div className="sidebar-search">
            <Search size={13} />
            <input
              value={desktopQuery}
              onChange={(event) => setDesktopQuery(event.target.value)}
              placeholder="搜索桌面会话"
              spellCheck={false}
              aria-label="搜索桌面会话"
            />
            <Tooltip content="刷新 :99 会话列表">
              <button
                type="button"
                className="sidebar-search-refresh"
                disabled={desktopSessionsLoading}
                onClick={() => void refreshDesktopSessions({ force: true })}
              >
                <RefreshCw size={12} className={cn(desktopSessionsLoading && 'animate-spin')} />
              </button>
            </Tooltip>
          </div>
        )}
      </div>

      <div className="sidebar-scroll">
        {channel === 'cli' ? (
          <>
            <div className="sidebar-section-label">
              <span>最近会话</span>
              <span className="sidebar-count">{filtered.length}</span>
            </div>
            {filtered.length === 0 ? (
              <div className="sidebar-empty">{query ? '没有匹配的会话' : '还没有会话，点击上方新建。'}</div>
            ) : (
              <div className="project-list">
                {groups.map(([cwd, items]) => {
                  const collapsed = collapsedProjects.has(cwd)
                  return (
                    <div key={cwd} className="sidebar-project">
                      <Tooltip content={cwd}>
                        <button type="button" className="sidebar-project-head" onClick={() => toggleProject(cwd)}>
                          {collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                          <Folder size={11} />
                          <span className="sidebar-project-name">{folderName(cwd)}</span>
                          <span className="sidebar-project-count">{items.length}</span>
                        </button>
                      </Tooltip>
                      {!collapsed && (
                        <div className="session-list">
                          {items.map((session) => {
                            const active = session.id === activeId
                            const running = ['running', 'translating_input', 'translating_output', 'cancelling'].includes(
                              session.status,
                            )
                            return (
                              <div
                                key={session.id}
                                className={cn('session-item', active && 'is-active')}
                                role="button"
                                tabIndex={0}
                                onClick={() => void openSession(session.id)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter' || event.key === ' ') void openSession(session.id)
                                }}
                              >
                                <span className="session-icon-wrap">
                                  <ClaudeCodeIcon size={18} />
                                  {(running || session.status === 'error') && (
                                    <span
                                      className={cn(
                                        'session-status-dot',
                                        running && 'is-running',
                                        session.status === 'error' && 'is-error',
                                      )}
                                    />
                                  )}
                                </span>
                                <div className="session-main">
                                  <div className="session-title-row">
                                    <span className="session-title">{session.title || 'New session'}</span>
                                    {session.fastMode && (
                                      <Tooltip content="Fast mode 已开启">
                                        <span className="session-fast">
                                          <Zap size={11} />
                                        </span>
                                      </Tooltip>
                                    )}
                                    {session.ultracode && (
                                      <Tooltip content="Ultracode 已开启">
                                        <span className="session-ultracode">
                                          <Workflow size={11} />
                                        </span>
                                      </Tooltip>
                                    )}
                                    <span className="session-time">{formatTime(session.updatedAt)}</span>
                                  </div>
                                </div>
                                <Tooltip content="删除会话">
                                  <button
                                    type="button"
                                    className="session-delete"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      void handleDelete(session.id, session.title)
                                    }}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </Tooltip>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="sidebar-section-label">
              <span>:99 桌面会话</span>
              <span className="sidebar-count">
                {desktopSessionsLoading && !desktopSessionsLoaded ? '…' : desktopSessions.length}
              </span>
            </div>
            <DesktopSessionList query={desktopQuery} />
          </>
        )}
      </div>

      <div className="sidebar-bottom">
        {channel === 'cli' ? (
          <div className="runtime-card">
            <div className="runtime-row">
              <span className={cn('runtime-dot', claudeAvailable ? 'is-ok' : 'is-down')} />
              <span className="runtime-label">WSL Claude Code</span>
              <span className="runtime-value">
                {claudeAvailable ? health?.claude.version?.split(' ')[0] : health?.claude.error ? '不可用' : '检测中'}
              </span>
            </div>
            <div className="runtime-row">
              <span className={cn('runtime-dot', translationAvailable ? 'is-ok' : 'is-warn')} />
              <span className="runtime-label">中文翻译引擎</span>
              <span className="runtime-value">{translationAvailable ? '就绪' : '未配置'}</span>
            </div>
            <div className="runtime-note">
              {claudeAvailable ? (
                <>
                  <Check size={11} /> 原版 CLI 直连 · WSL 无服务
                </>
              ) : (
                <>
                  <WifiOff size={11} /> 无法连接 WSL 发行版
                </>
              )}
            </div>
          </div>
        ) : (
          <DesktopRuntimeCard />
        )}
        <div className="sidebar-footer">
          {channel === 'cli' && (
            <Tooltip content="Agent SDK 控制台：Options / 权限 / MCP / Hooks / Query 控制">
              <button type="button" className="footer-btn" onClick={() => setSdkOpen(true)}>
                <Blocks size={14} />
                <span>SDK</span>
              </button>
            </Tooltip>
          )}
          <Tooltip content="美区环境体检、WSL 美区浏览器与一键初始化修复">
            <button type="button" className="footer-btn" onClick={() => setEnvOpen(true)}>
              <Stethoscope size={14} />
              <span>环境</span>
            </button>
          </Tooltip>
          <button type="button" className="footer-btn" onClick={() => void openSettings()}>
            <Settings2 size={14} />
            <span>设置</span>
          </button>
          <Tooltip content="切换明暗主题">
            <button type="button" className="footer-btn" onClick={toggleTheme}>
              {settings?.theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              <span>{settings?.theme === 'dark' ? '浅色' : '深色'}</span>
            </button>
          </Tooltip>
        </div>
      </div>

      <DialogShell
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        className="confirm-modal"
        backdropClassName="modal-backdrop confirm-backdrop"
        role="alertdialog"
        ariaLabel="删除会话"
      >
        <div className="confirm-icon">
          <Trash2 size={18} />
        </div>
        <h3 className="confirm-title">删除这个会话？</h3>
        <p className="confirm-desc">
          “{pendingDelete?.title || 'New session'}”的本地对话记录将被移除，WSL 中的 Claude 会话文件不会受影响。
        </p>
        <div className="confirm-actions">
          <Button variant="ghost" onClick={() => setPendingDelete(null)}>
            取消
          </Button>
          <Button variant="danger" onClick={() => void confirmDelete()}>
            删除会话
          </Button>
        </div>
      </DialogShell>

      <EnvironmentDialog open={envOpen} onClose={() => setEnvOpen(false)} />
    </aside>
  )

  function openSettings() {
    setSettingsOpen(true)
  }
}

export function SidebarRailButton() {
  return <MessageSquareText size={14} />
}