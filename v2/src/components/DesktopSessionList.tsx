import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Folder, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { useDesktop } from '../store/useDesktop'
import { cn, formatTime } from '../lib/utils'
import { readBoolPref, writeBoolPref } from '../lib/ui-prefs'
import { formatDesktopTime, type DesktopSession } from '../lib/desktop'

const DESKTOP_GROUP_COLLAPSED_KEY = 'claude-zh-desktop-group-collapsed'
import { ClaudeBrandIcon } from './ClaudeBrandIcon'
import { Button } from './ui/Button'
import { DialogShell } from './ui/DialogShell'
import { Tooltip } from './ui/Tooltip'

export function DesktopSessionList({ query }: { query: string }) {
  const sessions = useDesktop((state) => state.sessions)
  const activeUuid = useDesktop((state) => state.activeUuid)
  const remoteActiveUuid = useDesktop((state) => state.remoteActiveUuid)
  const a11yEnabled = useDesktop((state) => state.a11yEnabled)
  const metaFolder = useDesktop((state) => state.meta.folder)
  const sessionsLoading = useDesktop((state) => state.sessionsLoading)
  const sessionsLoaded = useDesktop((state) => state.sessionsLoaded)
  const sessionsError = useDesktop((state) => state.sessionsError)
  const bridge = useDesktop((state) => state.bridge)
  const openSession = useDesktop((state) => state.openSession)
  const renameSession = useDesktop((state) => state.renameSession)
  const deleteSession = useDesktop((state) => state.deleteSession)
  const [collapsed, setCollapsed] = useState(() => readBoolPref(DESKTOP_GROUP_COLLAPSED_KEY, false))
  const [pendingRename, setPendingRename] = useState<DesktopSession | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<DesktopSession | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const renameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!pendingRename) return
    const timer = window.setTimeout(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    }, 30)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !renameBusy) setPendingRename(null)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [pendingRename, renameBusy])

  useEffect(() => {
    if (!pendingDelete) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleteBusy) setPendingDelete(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pendingDelete, deleteBusy])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sessions
    return sessions.filter((session) =>
      `${session.name || ''} ${session.nameZh || ''} ${session.uuid}`.toLowerCase().includes(q),
    )
  }, [sessions, query])

  async function submitRename() {
    if (!pendingRename || renameBusy) return
    const next = renameDraft.trim()
    if (!next) return
    setRenameBusy(true)
    const ok = await renameSession(pendingRename.uuid, next)
    setRenameBusy(false)
    if (ok) setPendingRename(null)
  }

  async function confirmDelete() {
    if (!pendingDelete || deleteBusy) return
    setDeleteBusy(true)
    const ok = await deleteSession(pendingDelete.uuid)
    setDeleteBusy(false)
    if (ok) setPendingDelete(null)
  }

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
        <div>{sessionsError || '桌面桥未连接，将自动重试…'}</div>
      </div>
    )
  }

  if (filtered.length === 0) {
    return (
      <div className="sidebar-empty">
        {query
          ? '没有匹配的桌面会话'
          : !a11yEnabled
            ? ':99 里还没有会话。点击上方“桌面新对话”开始。'
            : sessionsLoaded && !sessionsError
              ? ':99 里还没有会话。点击上方“桌面新对话”开始。'
              : sessionsError || '正在等待 :99 会话列表…'}
      </div>
    )
  }

  const groupLabel = metaFolder || 'Claude Desktop'
  const groupTooltip = metaFolder
    ? `当前 :99 工作目录：${metaFolder}`
    : '当前 :99 桌面 Claude 会话'

  const renderItem = (session: DesktopSession) => {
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
          <ClaudeBrandIcon size={17} />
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
        <div className="desktop-session-actions" onClick={(event) => event.stopPropagation()}>
          <Tooltip content={a11yEnabled ? '重命名 :99 会话' : 'AT-SPI 已关闭'}>
            <button
              type="button"
              className="desktop-session-action-btn"
              disabled={!a11yEnabled || !bridge.ready}
              aria-label="重命名会话"
              onClick={() => {
                setRenameDraft(session.nameZh || session.name || '')
                setPendingRename(session)
              }}
            >
              <Pencil size={12} />
            </button>
          </Tooltip>
          <Tooltip content={a11yEnabled ? '删除 :99 真实会话' : 'AT-SPI 已关闭'}>
            <button
              type="button"
              className="desktop-session-action-btn is-danger"
              disabled={!a11yEnabled || !bridge.ready}
              aria-label="删除会话"
              onClick={() => setPendingDelete(session)}
            >
              <Trash2 size={12} />
            </button>
          </Tooltip>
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
  }

  return (
    <>
      <div className="project-list desktop-session-list">
        <div className="sidebar-project">
          <Tooltip content={groupTooltip}>
            <button
              type="button"
              className="sidebar-project-head"
              onClick={() =>
                setCollapsed((v) => {
                  const next = !v
                  writeBoolPref(DESKTOP_GROUP_COLLAPSED_KEY, next)
                  return next
                })
              }
            >
              {collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
              <Folder size={11} />
              <span className="sidebar-project-name">{groupLabel}</span>
              <span className="sidebar-project-count">{filtered.length}</span>
            </button>
          </Tooltip>
          {!collapsed && <div className="session-list">{filtered.map(renderItem)}</div>}
        </div>
      </div>

      <DialogShell
        open={Boolean(pendingRename)}
        onClose={() => { if (!renameBusy) setPendingRename(null) }}
        className="confirm-modal"
        backdropClassName="modal-backdrop confirm-backdrop"
        ariaLabel="重命名桌面会话"
      >
        <h3 className="confirm-title">重命名桌面会话</h3>
        <p className="confirm-desc">
          将通过 AT-SPI 拟人修改 :99 中的会话标题。若输入中文，发送前会自动转为纯英文写入 :99，左侧保留你的中文标题。
        </p>
        <input
          ref={renameInputRef}
          type="text"
          className="desktop-rename-input"
          value={renameDraft}
          maxLength={120}
          disabled={renameBusy}
          placeholder="输入新标题…"
          onChange={(event) => setRenameDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submitRename()
            }
          }}
        />
        <div className="confirm-actions">
          <Button variant="ghost" disabled={renameBusy} onClick={() => setPendingRename(null)}>
            取消
          </Button>
          <Button variant="primary" disabled={renameBusy || !renameDraft.trim()} onClick={() => void submitRename()}>
            {renameBusy ? '保存中…' : '保存'}
          </Button>
        </div>
      </DialogShell>

      <DialogShell
        open={Boolean(pendingDelete)}
        onClose={() => { if (!deleteBusy) setPendingDelete(null) }}
        className="confirm-modal"
        backdropClassName="modal-backdrop confirm-backdrop"
        role="alertdialog"
        ariaLabel="删除桌面会话"
      >
        <div className="confirm-icon">
          <Trash2 size={18} />
        </div>
        <h3 className="confirm-title">删除这个 :99 会话？</h3>
        <p className="confirm-desc">
          “{pendingDelete?.nameZh || pendingDelete?.name || '新对话'}”将通过 AT-SPI 拟人点击从 :99 真实 Claude Desktop 中删除，操作不可撤销。
        </p>
        <div className="confirm-actions">
          <Button variant="ghost" disabled={deleteBusy} onClick={() => setPendingDelete(null)}>
            取消
          </Button>
          <Button variant="danger" disabled={deleteBusy} onClick={() => void confirmDelete()}>
            {deleteBusy ? '删除中…' : '删除会话'}
          </Button>
        </div>
      </DialogShell>
    </>
  )
}
