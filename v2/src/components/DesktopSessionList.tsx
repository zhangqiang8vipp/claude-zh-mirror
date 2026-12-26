import { useMemo } from 'react'
import { RefreshCw } from 'lucide-react'
import { useDesktop } from '../store/useDesktop'
import { cn, formatTime } from '../lib/utils'
import { formatDesktopTime } from '../lib/desktop'
import { ClaudeCodeIcon } from './ClaudeCodeIcon'
import { Button } from './ui/Button'
import { Tooltip } from './ui/Tooltip'

export function DesktopSessionList({ query }: { query: string }) {
  const sessions = useDesktop((state) => state.sessions)
  const activeUuid = useDesktop((state) => state.activeUuid)
  const remoteActiveUuid = useDesktop((state) => state.remoteActiveUuid)
  const sessionsLoading = useDesktop((state) => state.sessionsLoading)
  const sessionsLoaded = useDesktop((state) => state.sessionsLoaded)
  const sessionsError = useDesktop((state) => state.sessionsError)
  const bridge = useDesktop((state) => state.bridge)
  const openSession = useDesktop((state) => state.openSession)
  const refreshSessions = useDesktop((state) => state.refreshSessions)
  const ensureBridge = useDesktop((state) => state.ensureBridge)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sessions
    return sessions.filter((session) =>
      `${session.name || ''} ${session.nameZh || ''} ${session.uuid}`.toLowerCase().includes(q),
    )
  }, [sessions, query])

  if (sessionsLoading && !sessionsLoaded) {
    return (
      <div className="sidebar-empty desktop-sidebar-loading">
        <RefreshCw size={12} className="animate-spin" />
        正在读取 :99 真实会话…
      </div>
    )
  }

  if (!bridge.ready && !bridge.starting && sessions.length === 0) {
    return (
      <div className="sidebar-empty desktop-sidebar-offline">
        <div>{sessionsError || '桌面桥尚未启动'}</div>
        <Button variant="primary" size="sm" className="mt-2" onClick={() => void ensureBridge()}>
          启动桌面桥
        </Button>
      </div>
    )
  }

  if (filtered.length === 0) {
    return (
      <div className="sidebar-empty">
        {query
          ? '没有匹配的桌面会话'
          : sessionsLoaded && !sessionsError
            ? ':99 里还没有会话。点击上方“桌面新对话”开始。'
            : sessionsError || '正在等待 :99 会话列表…'}
      </div>
    )
  }

  return (
    <div className="session-list desktop-session-list">
      {filtered.map((session) => {
        const active = session.uuid === activeUuid
        const isRemoteActive = session.uuid === remoteActiveUuid
        const title = session.nameZh || session.name || '新对话'
        const original = session.name && session.nameZh && session.name !== session.nameZh ? session.name : ''
        const time = formatTime(formatDesktopTime(session.updated_at))
        const row = (
          <div
            key={session.uuid}
            className={cn('session-item desktop-session-item', active && 'is-active')}
            role="button"
            tabIndex={0}
            onClick={() => void openSession(session.uuid)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                void openSession(session.uuid)
              }
            }}
          >
            <span className="session-icon-wrap">
              <ClaudeCodeIcon size={18} />
              {isRemoteActive && <span className="session-status-dot is-running" />}
            </span>
            <div className="session-main">
              <div className="session-title-row">
                <span className="session-title">{title}</span>
                {typeof session.message_count === 'number' && session.message_count > 0 && (
                  <span className="desktop-session-count">{session.message_count}</span>
                )}
                {time && <span className="session-time">{time}</span>}
              </div>
            </div>
          </div>
        )
        return original ? (
          <Tooltip key={session.uuid} content={`原名：${original}`}>
            {row}
          </Tooltip>
        ) : (
          row
        )
      })}
    </div>
  )
}