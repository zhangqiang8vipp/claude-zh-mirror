import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CircleAlert,
  Copy,
  GitFork,
  LoaderCircle,
  MessageSquare,
  Pencil,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react'
import { api } from '../lib/api'
import { useWorkbench } from '../store/useWorkbench'
import { cn, copyText } from '../lib/utils'
import type { ClaudeSessionInfo, ClaudeSessionMessage, ClaudeUsageStats } from '../types'
import { Tooltip } from './ui/Tooltip'
import { Checkbox } from './ui/Checkbox'

const USAGE_CACHE_TTL_MS = 60_000
let usageStatsCache: { at: number; value: ClaudeUsageStats } | null = null

function formatTime(value?: number | string | null) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const diff = Date.now() - date.getTime()
  if (diff >= 0 && diff < 60_000) return '刚刚'
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function summarizeMessageContent(message: ClaudeSessionMessage): string {
  const raw = message.message?.content ?? message.content
  if (typeof raw === 'string') return raw.replace(/\s+/g, ' ').trim()
  if (Array.isArray(raw)) {
    const parts: string[] = []
    for (const part of raw) {
      if (typeof part === 'string') parts.push(part)
      else if (part && typeof part === 'object') {
        const record = part as Record<string, unknown>
        if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text)
        else if (record.type === 'tool_use') parts.push(`[tool] ${String(record.name || 'tool')}`)
        else if (record.type === 'tool_result') {
          const content = record.content
          if (typeof content === 'string') parts.push(`[result] ${content}`)
          else parts.push('[result]')
        } else if (record.type === 'thinking') parts.push('[thinking]')
        else if (record.type === 'image') parts.push('[image]')
      }
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim()
  }
  if (raw && typeof raw === 'object') {
    const text = (raw as Record<string, unknown>).content
    if (typeof text === 'string') return text.replace(/\s+/g, ' ').trim()
  }
  return ''
}

function usageNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—'
}

export function SdkSessionsTab() {
  const session = useWorkbench((state) => state.session)
  const toast = useWorkbench((state) => state.toast)
  const [scope, setScope] = useState<'all' | 'cwd'>('all')
  const [query, setQuery] = useState('')
  const [sorting, setSorting] = useState<SortingState>([{ id: 'updated', desc: true }])
  const [items, setItems] = useState<ClaudeSessionInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [usage, setUsage] = useState<ClaudeUsageStats | null>(null)
  const [usageLoading, setUsageLoading] = useState(false)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedInfo, setSelectedInfo] = useState<ClaudeSessionInfo | null>(null)
  const [messages, setMessages] = useState<ClaudeSessionMessage[]>([])
  const [includeSystem, setIncludeSystem] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [tagDraft, setTagDraft] = useState('')
  const [editing, setEditing] = useState<'rename' | 'tag' | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [forkedId, setForkedId] = useState<string | null>(null)

  const scopeDir = scope === 'cwd' ? session?.cwd : undefined
  const selectedItem = useMemo(() => items.find((item) => item.sessionId === selectedId) || selectedInfo, [items, selectedId, selectedInfo])

  const loadSessions = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.claudeSessions({ dir: scopeDir, limit: 100 })
      setItems(res.sessions)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 CLI 会话失败')
    } finally {
      setLoading(false)
    }
  }, [scopeDir])

  const loadUsage = useCallback(async (force = false) => {
    if (!force && usageStatsCache && Date.now() - usageStatsCache.at < USAGE_CACHE_TTL_MS) {
      setUsage(usageStatsCache.value)
      return
    }
    setUsageLoading(true)
    try {
      const res = await api.claudeUsageStats(false, force)
      usageStatsCache = { at: Date.now(), value: res.usage }
      setUsage(res.usage)
    } catch {
      setUsage(null)
    } finally {
      setUsageLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSessions()
    void loadUsage()
  }, [loadSessions, loadUsage])

  const loadDetail = useCallback(
    async (item: ClaudeSessionInfo) => {
      setSelectedId(item.sessionId)
      setSelectedInfo(item)
      setEditing(null)
      setConfirmDelete(false)
      setForkedId(null)
      setDetailError(null)
      setRenameDraft(item.customTitle || item.summary || '')
      setTagDraft(item.tag || '')
      setDetailLoading(true)
      try {
        const [infoRes, msgRes] = await Promise.all([
          api.claudeSessionInfo(item.sessionId, item.cwd).catch(() => ({ ok: true, session: null })),
          api.claudeSessionMessages(item.sessionId, { dir: item.cwd, limit: 60, includeSystemMessages: includeSystem }),
        ])
        if (infoRes.session) {
          setSelectedInfo((current) => (current?.sessionId === item.sessionId ? { ...current, ...infoRes.session } : current))
        }
        setMessages(msgRes.messages)
      } catch (err) {
        setMessages([])
        setDetailError(err instanceof Error ? err.message : '读取会话详情失败')
      } finally {
        setDetailLoading(false)
      }
    },
    [includeSystem],
  )

  useEffect(() => {
    if (!selectedId) return
    const item = items.find((entry) => entry.sessionId === selectedId)
    if (item && !selectedInfo) void loadDetail(item)
    // Re-read messages when includeSystem changes for the already selected session.
    if (selectedInfo?.sessionId === selectedId) {
      void api
        .claudeSessionMessages(selectedId, { dir: selectedInfo.cwd, limit: 60, includeSystemMessages: includeSystem })
        .then((res) => setMessages(res.messages))
        .catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeSystem])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((item) => {
      const haystack = `${item.summary || ''} ${item.customTitle || ''} ${item.sessionId} ${item.cwd || ''} ${item.tag || ''} ${item.gitBranch || ''}`.toLowerCase()
      return haystack.includes(q)
    })
  }, [items, query])

  const liveSessionId = session?.claudeSessionId
  const columns = useMemo<ColumnDef<ClaudeSessionInfo>[]>(
    () => [
      {
        id: 'session',
        header: '会话',
        accessorFn: (item) => item.customTitle || item.summary || '未命名会话',
        cell: ({ row }) => {
          const item = row.original
          const live = Boolean(liveSessionId && liveSessionId === item.sessionId)
          return (
            <div className="cli-session-main">
              <div className="cli-session-title">
                <span>{item.customTitle || item.summary || '未命名会话'}</span>
                {live && <span className="cli-badge cli-badge-accent">当前工作台</span>}
                {item.archived && <span className="cli-badge">已归档</span>}
                {item.tag && (
                  <span className="cli-badge cli-badge-tag">
                    <Tag size={9} /> {item.tag}
                  </span>
                )}
              </div>
              <div className="cli-session-sub">
                <code>{item.sessionId.slice(0, 8)}</code>
                {item.cwd && (
                  <Tooltip content={item.cwd} side="bottom">
                    <span>{item.cwd}</span>
                  </Tooltip>
                )}
                {item.gitBranch && <span>⎇ {item.gitBranch}</span>}
              </div>
            </div>
          )
        },
      },
      {
        id: 'updated',
        header: '更新时间',
        accessorFn: (item) => new Date(item.lastModified || 0).getTime(),
        cell: ({ row }) => <span className="cli-session-time">{formatTime(row.original.lastModified)}</span>,
      },
    ],
    [liveSessionId],
  )

  const table = useReactTable({
    data: filtered,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getRowId: (item) => item.sessionId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })

  async function refreshSelected() {
    if (!selectedInfo) return
    try {
      const [infoRes, msgRes] = await Promise.all([
        api.claudeSessionInfo(selectedInfo.sessionId, selectedInfo.cwd).catch(() => ({ ok: true, session: null })),
        api.claudeSessionMessages(selectedInfo.sessionId, { dir: selectedInfo.cwd, limit: 60, includeSystemMessages: includeSystem }),
      ])
      if (infoRes.session) setSelectedInfo((current) => ({ ...(current || selectedInfo), ...infoRes.session }))
      setMessages(msgRes.messages)
    } catch {
      // Keep previous detail; refresh errors are non-fatal.
    }
  }

  async function runAction(action: 'archive' | 'unarchive' | 'rename' | 'tag' | 'delete' | 'fork', runner: () => Promise<void>) {
    if (actionBusy) return
    setActionBusy(action)
    try {
      await runner()
      await loadSessions()
      await loadUsage()
    } finally {
      setActionBusy(null)
    }
  }

  async function handleRename() {
    if (!selectedItem) return
    const title = renameDraft.trim()
    if (!title) {
      toast('标题不能为空', 'error')
      return
    }
    await runAction('rename', async () => {
      try {
        await api.claudeSessionAction(selectedItem.sessionId, 'rename', { dir: selectedItem.cwd, title })
        setEditing(null)
        toast('已重命名 CLI 会话', 'success')
        await refreshSelected()
      } catch (err) {
        toast(err instanceof Error ? err.message : '重命名失败', 'error')
      }
    })
  }

  async function handleTag() {
    if (!selectedItem) return
    await runAction('tag', async () => {
      try {
        await api.claudeSessionAction(selectedItem.sessionId, 'tag', { dir: selectedItem.cwd, tag: tagDraft.trim() || null })
        setEditing(null)
        toast(tagDraft.trim() ? '已更新标签' : '已清除标签', 'success')
        await refreshSelected()
      } catch (err) {
        toast(err instanceof Error ? err.message : '更新标签失败', 'error')
      }
    })
  }

  async function handleArchive() {
    if (!selectedItem) return
    const archived = Boolean(selectedInfo?.archived)
    await runAction(archived ? 'unarchive' : 'archive', async () => {
      try {
        await api.claudeSessionAction(selectedItem.sessionId, archived ? 'unarchive' : 'archive', { dir: selectedItem.cwd })
        toast(archived ? '已取消归档' : '已归档 CLI 会话', 'success')
        setSelectedInfo((current) => (current ? { ...current, archived: !archived } : current))
      } catch (err) {
        toast(err instanceof Error ? err.message : '归档操作失败', 'error')
      }
    })
  }

  async function handleFork(upToMessageId?: string) {
    if (!selectedItem) return
    await runAction('fork', async () => {
      try {
        const baseTitle = selectedItem.customTitle || selectedItem.summary || 'session'
        const title = upToMessageId ? `${baseTitle} (fork)` : `${baseTitle} (fork)`
        const res = await api.claudeSessionAction(selectedItem.sessionId, 'fork', {
          dir: selectedItem.cwd,
          title: title.slice(0, 200),
          ...(upToMessageId ? { upToMessageId } : {}),
        })
        const newId = res.sessionId || ''
        setForkedId(newId || null)
        toast(newId ? `已分叉会话：${newId.slice(0, 8)}…` : '已创建分叉会话', 'success')
      } catch (err) {
        toast(err instanceof Error ? err.message : '分叉失败', 'error')
      }
    })
  }

  async function handleDelete() {
    if (!selectedItem) return
    await runAction('delete', async () => {
      try {
        await api.deleteClaudeSession(selectedItem.sessionId, selectedItem.cwd)
        toast('已删除 CLI 会话', 'success')
        setSelectedId(null)
        setSelectedInfo(null)
        setMessages([])
        setConfirmDelete(false)
      } catch (err) {
        toast(err instanceof Error ? err.message : '删除失败', 'error')
      }
    })
  }

  return (
    <div className="cli-sessions">
      <section className="sdk-summary-row cli-usage-row">
        <div className="sdk-summary-card">
          <div className="sdk-summary-label">总会话</div>
          <div className="sdk-summary-value">{usageNumber(usage?.totalSessions)}</div>
        </div>
        <div className="sdk-summary-card">
          <div className="sdk-summary-label">总消息</div>
          <div className="sdk-summary-value">{usageNumber(usage?.totalMessages)}</div>
        </div>
        <div className="sdk-summary-card">
          <div className="sdk-summary-label">活跃天数</div>
          <div className="sdk-summary-value">
            {usageNumber(usage?.activeDays)}
            <span className="cli-usage-sub"> / {usageNumber(usage?.totalDays)} 天</span>
          </div>
        </div>
        <Tooltip content="刷新用量统计">
          <button type="button" className="cli-usage-refresh" onClick={() => void loadUsage(true)} disabled={usageLoading}>
            {usageLoading ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          </button>
        </Tooltip>
      </section>

      <div className="cli-toolbar">
        <div className="cli-scope-switch" role="group" aria-label="会话范围">
          <button type="button" className={cn('view-switch-btn', scope === 'all' && 'is-active')} onClick={() => setScope('all')}>
            全部工作区
          </button>
          <Tooltip content={session?.cwd || '当前没有活动工作区'}>
            <button
              type="button"
              className={cn('view-switch-btn', scope === 'cwd' && 'is-active')}
              onClick={() => setScope('cwd')}
              disabled={!session?.cwd}
            >
              当前工作区
            </button>
          </Tooltip>
        </div>
        <div className="cli-search">
          <Search size={12} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题 / ID / 目录 / 标签" />
          {query && (
            <Tooltip content="清空搜索">
              <button type="button" className="mini-icon-btn" onClick={() => setQuery('')}>
                <X size={11} />
              </button>
            </Tooltip>
          )}
        </div>
        <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => void loadSessions()} disabled={loading}>
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 刷新
        </button>
      </div>
      {scope === 'cwd' && <div className="cli-scope-hint">{session?.cwd || '当前没有活动工作区'}</div>}

      {error && (
        <div className="sdk-error-box">
          <CircleAlert size={14} /> {error}
        </div>
      )}

      <div className="cli-sessions-grid">
        <div className="cli-session-list">
          {loading && items.length === 0 && (
            <div className="sdk-empty">
              <LoaderCircle size={15} className="animate-spin" /> 正在读取 WSL 中的 Claude CLI 会话…
            </div>
          )}
          {!loading && filtered.length === 0 && !error && <div className="sdk-empty">没有匹配的 CLI 会话。</div>}
          {filtered.length > 0 && (
            <table className="cli-session-table">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => {
                      const sorted = header.column.getIsSorted()
                      return (
                        <th key={header.id} style={{ width: header.column.id === 'updated' ? 76 : undefined }}>
                          <Tooltip content={`按${header.column.id === 'updated' ? '更新时间' : '会话标题'}排序`}>
                            <button
                              type="button"
                              className={cn('cli-sort-btn', sorted && 'is-sorted')}
                              onClick={header.column.getToggleSortingHandler()}
                            >
                              {flexRender(header.column.columnDef.header, header.getContext())}
                              {sorted === 'asc' ? (
                                <ArrowUp size={10} />
                              ) : sorted === 'desc' ? (
                                <ArrowDown size={10} />
                              ) : (
                                <ArrowUpDown size={10} />
                              )}
                            </button>
                          </Tooltip>
                        </th>
                      )
                    })}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => {
                  const item = row.original
                  const active = item.sessionId === selectedId
                  return (
                    <tr
                      key={row.id}
                      className={cn(active && 'is-active')}
                      tabIndex={0}
                      onClick={() => void loadDetail(item)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          void loadDetail(item)
                        }
                      }}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="cli-session-detail">
          {!selectedItem ? (
            <div className="sdk-empty">选择左侧会话查看详情、消息、分叉与归档。</div>
          ) : (
            <>
              <div className="cli-detail-head">
                <div className="cli-detail-title-wrap">
                  <div className="cli-detail-title">{selectedInfo?.customTitle || selectedInfo?.summary || selectedItem.summary}</div>
                  <Tooltip content="复制完整会话 ID">
                    <button
                      type="button"
                      className="mini-link inline-flex items-center gap-1"
                      onClick={() => void copyText(selectedItem.sessionId).then((ok) => ok && toast('已复制会话 ID', 'success'))}
                    >
                      <Copy size={11} /> {selectedItem.sessionId}
                    </button>
                  </Tooltip>
                </div>
              </div>

              <div className="cli-detail-meta">
                <span>更新 {formatTime(selectedInfo?.lastModified ?? selectedItem.lastModified)}</span>
                {selectedInfo?.cwd && (
                  <Tooltip content={selectedInfo.cwd}>
                    <span>{selectedInfo.cwd}</span>
                  </Tooltip>
                )}
                {selectedInfo?.gitBranch && <span>⎇ {selectedInfo.gitBranch}</span>}
                {selectedInfo?.archived && <span className="cli-badge">已归档</span>}
              </div>
              {selectedInfo?.firstPrompt && <div className="cli-detail-prompt">{selectedInfo.firstPrompt}</div>}

              <div className="cli-detail-actions">
                <button type="button" className="btn-ghost btn-compact" onClick={() => void handleFork()} disabled={Boolean(actionBusy)}>
                  {actionBusy === 'fork' ? <LoaderCircle size={12} className="animate-spin" /> : <GitFork size={12} />} 分叉
                </button>
                <button
                  type="button"
                  className={cn('btn-ghost btn-compact', editing === 'rename' && 'is-active')}
                  onClick={() => {
                    setEditing(editing === 'rename' ? null : 'rename')
                    setRenameDraft(selectedInfo?.customTitle || selectedInfo?.summary || '')
                  }}
                >
                  <Pencil size={12} /> 重命名
                </button>
                <button
                  type="button"
                  className={cn('btn-ghost btn-compact', editing === 'tag' && 'is-active')}
                  onClick={() => {
                    setEditing(editing === 'tag' ? null : 'tag')
                    setTagDraft(selectedInfo?.tag || '')
                  }}
                >
                  <Tag size={12} /> 标签
                </button>
                <button type="button" className="btn-ghost btn-compact" onClick={() => void handleArchive()} disabled={Boolean(actionBusy)}>
                  {actionBusy === 'archive' || actionBusy === 'unarchive' ? (
                    <LoaderCircle size={12} className="animate-spin" />
                  ) : selectedInfo?.archived ? (
                    <ArchiveRestore size={12} />
                  ) : (
                    <Archive size={12} />
                  )}
                  {selectedInfo?.archived ? '取消归档' : '归档'}
                </button>
                <button type="button" className="btn-ghost btn-compact cli-delete-btn" onClick={() => setConfirmDelete(true)} disabled={Boolean(actionBusy)}>
                  <Trash2 size={12} /> 删除
                </button>
              </div>

              {editing === 'rename' && (
                <div className="cli-inline-form">
                  <input
                    className="field-input"
                    value={renameDraft}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    placeholder="新标题"
                    maxLength={200}
                    autoFocus
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void handleRename()
                      if (event.key === 'Escape') setEditing(null)
                    }}
                  />
                  <button type="button" className="btn-primary btn-compact" onClick={() => void handleRename()} disabled={Boolean(actionBusy)}>
                    {actionBusy === 'rename' ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />} 保存
                  </button>
                </div>
              )}
              {editing === 'tag' && (
                <div className="cli-inline-form">
                  <input
                    className="field-input"
                    value={tagDraft}
                    onChange={(event) => setTagDraft(event.target.value)}
                    placeholder="标签（留空清除）"
                    maxLength={80}
                    autoFocus
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void handleTag()
                      if (event.key === 'Escape') setEditing(null)
                    }}
                  />
                  <button type="button" className="btn-primary btn-compact" onClick={() => void handleTag()} disabled={Boolean(actionBusy)}>
                    {actionBusy === 'tag' ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />} 应用
                  </button>
                </div>
              )}
              {confirmDelete && (
                <div className="cli-confirm-row">
                  <CircleAlert size={13} />
                  <span>确认永久删除该 CLI 会话文件？不会影响当前工作台绑定。</span>
                  <button type="button" className="btn-ghost btn-compact" onClick={() => setConfirmDelete(false)} disabled={Boolean(actionBusy)}>
                    取消
                  </button>
                  <button type="button" className="btn-danger btn-compact" onClick={() => void handleDelete()} disabled={Boolean(actionBusy)}>
                    {actionBusy === 'delete' ? '删除中…' : '确认删除'}
                  </button>
                </div>
              )}
              {forkedId && (
                <div className="cli-fork-result">
                  <GitFork size={12} />
                  <span>已分叉：</span>
                  <code>{forkedId}</code>
                  <button
                    type="button"
                    className="mini-link"
                    onClick={() => void copyText(forkedId).then((ok) => ok && toast('已复制新会话 ID', 'success'))}
                  >
                    复制
                  </button>
                </div>
              )}

              <div className="cli-messages-head">
                <div className="cli-messages-title">
                  <MessageSquare size={12} /> 消息 <span>{messages.length}</span>
                </div>
                <label className="cli-check" htmlFor="cli-include-system">
                  <Checkbox id="cli-include-system" checked={includeSystem} onCheckedChange={setIncludeSystem} ariaLabel="含系统消息" />
                  含系统消息
                </label>
              </div>
              {detailError && (
                <div className="sdk-error-box">
                  <CircleAlert size={13} /> {detailError}
                </div>
              )}
              {detailLoading ? (
                <div className="sdk-empty">
                  <LoaderCircle size={14} className="animate-spin" /> 正在读取消息…
                </div>
              ) : messages.length === 0 ? (
                <div className="sdk-empty">该会话没有可导出的消息。</div>
              ) : (
                <div className="cli-message-list">
                  {messages.map((message, index) => {
                    const text = summarizeMessageContent(message)
                    const role = message.message?.role || message.role || message.type || 'message'
                    return (
                      <div key={message.uuid || `${index}`} className={cn('cli-message-row', `is-${role}`)}>
                        <div className="cli-message-top">
                          <span className="cli-message-role">{role}</span>
                          {message.uuid && (
                            <Tooltip content="分叉到这个消息（包含此消息）">
                              <button
                                type="button"
                                className="mini-link cli-fork-here"
                                onClick={() => void handleFork(message.uuid)}
                                disabled={Boolean(actionBusy)}
                              >
                                <GitFork size={10} /> 分叉到此
                              </button>
                            </Tooltip>
                          )}
                        </div>
                        <div className="cli-message-text">{text ? (text.length > 320 ? `${text.slice(0, 320)}…` : text) : '（无文本内容）'}</div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}