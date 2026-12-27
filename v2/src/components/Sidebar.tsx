import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import {
  Blocks,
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
  Stethoscope,
  Sun,
  TerminalSquare,
  Trash2,
  Workflow,
  Zap,
} from 'lucide-react'
import { switchThemeWithTransition, useWorkbench } from '../store/useWorkbench'
import { useDesktop } from '../store/useDesktop'
import { cn, formatTime, getThemeOriginFromEvent } from '../lib/utils'
import { readStringSetPref, writeStringSetPref } from '../lib/ui-prefs'
import { ClaudeBrandIcon } from './ClaudeBrandIcon'

const COLLAPSED_PROJECTS_KEY = 'claude-zh-collapsed-projects'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { Checkbox } from './ui/Checkbox'
import { Tooltip } from './ui/Tooltip'
import { DesktopSessionList } from './DesktopSessionList'
import { SidebarRuntimeCard } from './SidebarRuntimeCard'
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
  const settings = useWorkbench((state) => state.settings)
  const openSession = useWorkbench((state) => state.openSession)
  const newSession = useWorkbench((state) => state.newSession)
  const deleteSession = useWorkbench((state) => state.deleteSession)
  const setSdkOpen = useWorkbench((state) => state.setSdkOpen)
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
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() =>
    readStringSetPref(COLLAPSED_PROJECTS_KEY),
  )
  const [pendingDelete, setPendingDelete] = useState<{
    id: string
    title: string
    claudeSessionId?: string | null
  } | null>(null)
  const [alsoDeleteWslFile, setAlsoDeleteWslFile] = useState(false)
  const [envOpen, setEnvOpen] = useState(false)

  useEffect(() => {
    const onToggleEnv = () => setEnvOpen((prev) => !prev)
    window.addEventListener('claude-zh:toggle-env', onToggleEnv)
    return () => window.removeEventListener('claude-zh:toggle-env', onToggleEnv)
  }, [])

  useEffect(() => {
    if (!pendingDelete?.claudeSessionId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.key.toLowerCase() === 'd') {
        event.preventDefault()
        setAlsoDeleteWslFile((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pendingDelete?.claudeSessionId])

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
      writeStringSetPref(COLLAPSED_PROJECTS_KEY, next)
      return next
    })
  }

  async function handleNew() {
    await newSession()
  }

  function handleDelete(id: string, title: string, claudeSessionId?: string | null) {
    setAlsoDeleteWslFile(false)
    setPendingDelete({ id, title: title || 'New session', claudeSessionId: claudeSessionId || null })
  }

  async function confirmDelete() {
    const target = pendingDelete
    if (!target) return
    const deleteWsl = Boolean(target.claudeSessionId && alsoDeleteWslFile)
    setPendingDelete(null)
    setAlsoDeleteWslFile(false)
    await deleteSession(target.id, { deleteClaudeFile: deleteWsl })
  }

  function toggleTheme(event: MouseEvent<HTMLButtonElement>) {
    const next = settings?.theme === 'dark' ? 'light' : 'dark'
    switchThemeWithTransition(next, getThemeOriginFromEvent(event))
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
              id="sidebar-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  if (query) setQuery('')
                  else event.currentTarget.blur()
                }
              }}
              placeholder="搜索会话 (Ctrl+Shift+L)"
              spellCheck={false}
              aria-label="搜索会话"
            />
          </div>
        ) : (
          <div className="sidebar-search">
            <Search size={13} />
            <input
              id="sidebar-search-input"
              value={desktopQuery}
              onChange={(event) => setDesktopQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  if (desktopQuery) setDesktopQuery('')
                  else event.currentTarget.blur()
                }
              }}
              placeholder="搜索桌面会话 (Ctrl+Shift+L)"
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
                                  if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault()
                                    void openSession(session.id)
                                    return
                                  }
                                  if (event.key === 'Delete') {
                                    event.preventDefault()
                                    handleDelete(session.id, session.title, session.claudeSessionId)
                                    return
                                  }
                                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
                                    event.preventDefault()
                                    const all = Array.from(document.querySelectorAll('.sidebar .session-item')) as HTMLElement[]
                                    const cur = all.indexOf(event.currentTarget)
                                    if (cur < 0 || !all.length) return
                                    const nextIdx = event.key === 'Home'
                                      ? 0
                                      : event.key === 'End'
                                        ? all.length - 1
                                        : event.key === 'ArrowDown'
                                          ? (cur + 1) % all.length
                                          : (cur - 1 + all.length) % all.length
                                    all[nextIdx]?.focus()
                                    all[nextIdx]?.scrollIntoView({ block: 'nearest' })
                                  }
                                }}
                              >
                                <span className="session-icon-wrap">
                                  <ClaudeBrandIcon size={18} />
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
                                      void handleDelete(session.id, session.title, session.claudeSessionId)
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
        <SidebarRuntimeCard />
        <div className="sidebar-footer">
          {channel === 'cli' && (
            <Tooltip content="SDK 控制台：MCP、历史会话、用量统计、子代理与实时控制">
              <button type="button" className="footer-btn" onClick={() => setSdkOpen(true)}>
                <Blocks size={13} />
                <span>SDK</span>
              </button>
            </Tooltip>
          )}
          <Tooltip content="环境体检与按需服务">
            <button type="button" className="footer-btn" onClick={() => setEnvOpen(true)}>
              <Stethoscope size={13} />
              <span>环境</span>
            </button>
          </Tooltip>
          <Tooltip content="切换明暗主题">
            <button type="button" className="footer-btn" onClick={toggleTheme}>
              <span key={settings?.theme === 'dark' ? 'dark' : 'light'} className="theme-icon-pop">
                {settings?.theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
              </span>
              <span>{settings?.theme === 'dark' ? '浅色' : '深色'}</span>
            </button>
          </Tooltip>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        tone="danger"
        icon="trash"
        title="删除这个会话？"
        target={pendingDelete?.title || 'New session'}
        description={
          pendingDelete?.claudeSessionId
            ? alsoDeleteWslFile
              ? '将同时移除工作台记录与 WSL 原始会话文件。'
              : '默认仅移除工作台里的本地对话记录。'
            : '仅移除工作台里的本地对话记录。'
        }
        impacts={
          pendingDelete?.claudeSessionId
            ? [
                alsoDeleteWslFile
                  ? { text: 'WSL 中的 Claude 原始会话文件将被永久删除，无法恢复', tone: 'danger' }
                  : { text: 'WSL 中的 Claude 原始会话文件不会受影响', tone: 'safe' },
              ]
            : [{ text: '此会话未关联 WSL 中的 Claude 原始会话文件', tone: 'neutral' }]
        }
        confirmLabel={pendingDelete?.claudeSessionId && alsoDeleteWslFile ? '一并彻底删除' : '删除会话'}
        onCancel={() => {
          setPendingDelete(null)
          setAlsoDeleteWslFile(false)
        }}
        onConfirm={() => void confirmDelete()}
      >
        {pendingDelete?.claudeSessionId && (
          <label className="confirm-option-row" htmlFor="delete-wsl-session-file">
            <Checkbox
              id="delete-wsl-session-file"
              checked={alsoDeleteWslFile}
              onCheckedChange={setAlsoDeleteWslFile}
              ariaLabel="同时删除 WSL 中的 Claude 原始会话文件"
            />
            <span>同时删除 WSL 中的 Claude 原始会话文件</span>
            <kbd className="confirm-kbd ml-auto">D</kbd>
          </label>
        )}
      </ConfirmDialog>

      <EnvironmentDialog open={envOpen} onClose={() => setEnvOpen(false)} />
    </aside>
  )
}

export function SidebarRailButton() {
  return <MessageSquareText size={14} />
}