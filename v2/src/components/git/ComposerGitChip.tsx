import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  LoaderCircle,
  Maximize2,
  RefreshCw,
  Sparkles,
} from 'lucide-react'
import { api } from '../../lib/api'
import { useWorkbench } from '../../store/useWorkbench'
import type { GitStatusResult } from '../../types'
import { cn, formatRelativeTime } from '../../lib/utils'
import { Tooltip } from '../ui/Tooltip'
import { BranchSwitcherPopover } from './BranchSwitcherPopover'

interface ComposerGitChipProps {
  cwd: string
  sessionId?: string
  sessionStatus?: string
}

export function ComposerGitChip({ cwd, sessionId, sessionStatus }: ComposerGitChipProps) {
  const gitRefreshTick = useWorkbench((s) => s.gitRefreshTick)
  const bumpGitRefresh = useWorkbench((s) => s.bumpGitRefresh)
  const openGitPanelTab = useWorkbench((s) => s.openGitPanelTab)
  const setComposerDraft = useWorkbench((s) => s.setComposerDraft)
  const composerDraft = useWorkbench((s) => s.composerDraft)

  const [status, setStatus] = useState<GitStatusResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [panelMode, setPanelMode] = useState<'closed' | 'menu' | 'switch' | 'init'>('closed')
  const [commitMsg, setCommitMsg] = useState('')
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const prevStatusRef = useRef<string | undefined>(sessionStatus)

  const fetchStatus = useCallback(async () => {
    if (!cwd || !cwd.startsWith('/')) return
    setLoading(true)
    try {
      const res = await api.gitStatus({ path: cwd, sessionId })
      setStatus(res)
    } catch {
      setStatus(null)
    } finally {
      setLoading(false)
    }
  }, [cwd, sessionId])

  useEffect(() => {
    void fetchStatus()
  }, [fetchStatus, gitRefreshTick])

  // Refresh badge counts automatically right after an agent turn finishes editing files.
  useEffect(() => {
    const prev = prevStatusRef.current
    prevStatusRef.current = sessionStatus
    if (prev && prev !== 'idle' && sessionStatus === 'idle') {
      void fetchStatus()
    }
  }, [sessionStatus, fetchStatus])

  const updatePopoverPos = useCallback(() => {
    const el = wrapRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const width = Math.min(360, Math.max(240, window.innerWidth - 24))
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))
    const bottom = Math.max(12, window.innerHeight - rect.top + 8)
    setPopoverStyle({ left, bottom, width })
  }, [])

  useLayoutEffect(() => {
    if (panelMode === 'closed') {
      setPopoverStyle(null)
      return
    }
    updatePopoverPos()
    window.addEventListener('resize', updatePopoverPos)
    window.addEventListener('scroll', updatePopoverPos, true)
    return () => {
      window.removeEventListener('resize', updatePopoverPos)
      window.removeEventListener('scroll', updatePopoverPos, true)
    }
  }, [panelMode, updatePopoverPos])

  useEffect(() => {
    if (panelMode === 'closed') return
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (wrapRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setPanelMode('closed')
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPanelMode('closed')
    }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [panelMode])

  if (!status) return null

  const dirtyCount = status.staged.length + status.unstaged.length + status.untracked.length
  const hasConflict = status.conflicted.length > 0 || Boolean(status.inProgressOp)

  async function runAction(label: string, fn: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    try {
      await fn()
      toast.success(label)
      bumpGitRefresh()
      await fetchStatus()
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `${label}失败`)
      return false
    } finally {
      setBusy(false)
    }
  }

  function handleHandOff(prompt: string) {
    setComposerDraft(composerDraft.trim() ? `${composerDraft.trim()}\n\n${prompt}` : prompt)
    setPanelMode('closed')
    window.setTimeout(() => document.getElementById('composer-input')?.focus(), 0)
  }

  if (!status.isRepo) {
    return (
      <div ref={wrapRef} className="git-chip-wrap">
        <Tooltip content="在当前目录初始化 Git 仓库">
          <button
            type="button"
            className="git-chip git-chip-init"
            onClick={() => setPanelMode((m) => (m === 'init' ? 'closed' : 'init'))}
          >
            <GitBranch size={12} />
            <span>初始化 Git</span>
          </button>
        </Tooltip>
        {panelMode === 'init' &&
          popoverStyle &&
          createPortal(
            <div ref={popoverRef} className="git-popover" style={popoverStyle} role="dialog" aria-label="初始化 Git 仓库">
              <div className="git-popover-title">
                <GitBranch size={13} />
                <span>初始化 Git 仓库？</span>
              </div>
              <div className="git-popover-note">
                将在 <code>{cwd}</code> 下执行 <code>git init</code>，不会改动现有文件。
              </div>
              <div className="git-popover-actions">
                <button type="button" className="btn-ghost btn-compact" onClick={() => setPanelMode('closed')}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary btn-compact"
                  disabled={busy}
                  onClick={() =>
                    void runAction('已初始化 Git 仓库', () => api.gitInit(cwd)).then((ok) => {
                      if (ok) setPanelMode('closed')
                    })
                  }
                >
                  {busy ? <LoaderCircle size={12} className="animate-spin" /> : '初始化'}
                </button>
              </div>
            </div>,
            document.body,
          )}
      </div>
    )
  }

  const branchLabel = status.branch || (status.detached && status.headSha ? status.headSha.slice(0, 7) : 'HEAD')
  const previewFiles = [
    ...status.staged.map((f) => ({ file: f.file, tag: 'S' })),
    ...status.unstaged.map((f) => ({ file: f.file, tag: 'M' })),
    ...status.untracked.map((f) => ({ file: f, tag: 'U' })),
  ].slice(0, 6)

  return (
    <div ref={wrapRef} className="git-chip-wrap">
      <Tooltip content={`分支 ${branchLabel}（点击打开快捷操作，Alt+点击切换分支）`}>
        <button
          type="button"
          className={cn('git-chip', hasConflict && 'is-conflict', panelMode !== 'closed' && 'is-open')}
          onClick={(e) => {
            if (e.altKey) {
              setPanelMode('switch')
              return
            }
            const next = panelMode === 'menu' ? 'closed' : 'menu'
            setPanelMode(next)
            if (next === 'menu') void fetchStatus()
          }}
        >
          <GitBranch size={12} />
          <span className="git-chip-branch">{branchLabel}</span>
          {hasConflict && <AlertTriangle size={11} className="text-[var(--warn)]" />}
          {(status.added > 0 || status.removed > 0) && (
            <span className="git-chip-lines">
              {status.added > 0 && <span className="rewind-add">+{status.added}</span>}
              {status.removed > 0 && <span className="rewind-del">-{status.removed}</span>}
            </span>
          )}
          {(status.ahead > 0 || status.behind > 0) && (
            <span className="git-chip-ab">
              {status.ahead > 0 && <span>↑{status.ahead}</span>}
              {status.behind > 0 && <span>↓{status.behind}</span>}
            </span>
          )}
        </button>
      </Tooltip>

      {panelMode === 'switch' &&
        popoverStyle &&
        createPortal(
          <div ref={popoverRef} className="git-popover" style={popoverStyle} role="dialog" aria-label="切换分支">
            <BranchSwitcherPopover cwd={cwd} onClose={() => setPanelMode('closed')} onChanged={() => void fetchStatus()} />
          </div>,
          document.body,
        )}

      {panelMode === 'menu' &&
        popoverStyle &&
        createPortal(
          <div ref={popoverRef} className="git-popover" style={popoverStyle} role="dialog" aria-label="Git 快捷操作">
          <div className="git-popover-head">
            <button type="button" className="git-popover-branch-btn" onClick={() => setPanelMode('switch')}>
              <GitBranch size={13} />
              <span className="truncate">{branchLabel}</span>
              <ChevronRight size={12} className="opacity-55" />
            </button>
            <div className="inline-flex items-center gap-1">
              <Tooltip content="刷新">
                <button type="button" className="mini-icon-btn" disabled={loading || busy} onClick={() => void fetchStatus()}>
                  <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                </button>
              </Tooltip>
              <Tooltip content="展开右侧 Git 工作台">
                <button
                  type="button"
                  className="mini-icon-btn"
                  onClick={() => {
                    setPanelMode('closed')
                    openGitPanelTab('changes')
                  }}
                >
                  <Maximize2 size={12} />
                </button>
              </Tooltip>
            </div>
          </div>

          {hasConflict && (
            <div className="git-conflict-banner">
              <AlertTriangle size={13} />
              <span>
                {status.conflicted.length > 0
                  ? `存在 ${status.conflicted.length} 个合并冲突`
                  : `仓库正在执行 ${status.inProgressOp}`}
              </span>
              <button
                type="button"
                className="git-handoff-btn"
                onClick={() =>
                  handleHandOff(
                    status.conflicted.length > 0
                      ? `请检查并帮我解决当前 Git 冲突文件：${status.conflicted.map((c) => c.file).join(', ')}。`
                      : `当前仓库处于 ${status.inProgressOp} 进行中，请帮我检查状态并给出安全收尾方案。`,
                  )
                }
              >
                <Sparkles size={11} /> 交给 Claude
              </button>
            </div>
          )}

          <div className="git-sync-row">
            <button
              type="button"
              className="git-sync-btn"
              disabled={busy}
              onClick={() => void runAction('已完成 Fetch', () => api.gitFetch(cwd))}
            >
              <RefreshCw size={11} /> Fetch
            </button>
            <button
              type="button"
              className={cn('git-sync-btn', status.behind > 0 && 'is-primary')}
              disabled={busy || !status.upstream}
              onClick={() => void runAction('已拉取最新代码', () => api.gitPull(cwd))}
            >
              <ArrowDown size={11} /> 拉取{status.behind > 0 ? ` (${status.behind})` : ''}
            </button>
            <button
              type="button"
              className={cn('git-sync-btn', (status.ahead > 0 || !status.upstream) && 'is-primary')}
              disabled={busy}
              onClick={() =>
                void runAction(status.upstream ? '已推送到远程' : '已发布分支并推送', () =>
                  api.gitPush(cwd, !status.upstream),
                )
              }
            >
              <ArrowUp size={11} /> {status.upstream ? `推送${status.ahead > 0 ? ` (${status.ahead})` : ''}` : '发布分支'}
            </button>
            <Tooltip content={status.stashes.length > 0 ? '恢复最近一次 Stash (pop)' : '储藏当前未提交改动'}>
              <button
                type="button"
                className="git-sync-btn"
                disabled={busy || (dirtyCount === 0 && status.stashes.length === 0)}
                onClick={() =>
                  void runAction(dirtyCount > 0 ? '已储藏当前改动' : '已恢复 Stash', () =>
                    api.gitStash(cwd, dirtyCount > 0 ? 'push' : 'pop'),
                  )
                }
              >
                <Archive size={11} /> {dirtyCount > 0 ? 'Stash' : `Pop${status.stashes.length ? ` (${status.stashes.length})` : ''}`}
              </button>
            </Tooltip>
          </div>

          <div className="git-popover-section">
            <div className="git-popover-section-head">
              <span>未提交改动 · {dirtyCount}</span>
              <button
                type="button"
                className="mini-link"
                onClick={() => {
                  setPanelMode('closed')
                  openGitPanelTab('changes')
                }}
              >
                查看 Diff
              </button>
            </div>
            {dirtyCount === 0 ? (
              <div className="git-popover-empty">工作区干净，没有未提交改动。</div>
            ) : (
              <>
                <div className="git-mini-files">
                  {previewFiles.map((item) => (
                    <div key={`${item.tag}-${item.file}`} className="git-mini-file">
                      <span className={cn('git-code-badge', `is-${item.tag.toLowerCase()}`)}>{item.tag}</span>
                      <code className="truncate">{item.file}</code>
                    </div>
                  ))}
                  {dirtyCount > previewFiles.length && (
                    <div className="git-popover-note">…还有 {dirtyCount - previewFiles.length} 个文件</div>
                  )}
                </div>
                <div className="git-quick-commit">
                  <input
                    type="text"
                    value={commitMsg}
                    onChange={(e) => setCommitMsg(e.target.value)}
                    placeholder="提交说明（全部暂存并提交）"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && commitMsg.trim()) {
                        void runAction('已全部暂存并提交', async () => {
                          await api.gitStage(cwd, { all: true })
                          await api.gitCommit(cwd, { message: commitMsg.trim() })
                          setCommitMsg('')
                        })
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn-primary btn-compact"
                    disabled={busy || !commitMsg.trim()}
                    onClick={() =>
                      void runAction('已全部暂存并提交', async () => {
                        await api.gitStage(cwd, { all: true })
                        await api.gitCommit(cwd, { message: commitMsg.trim() })
                        setCommitMsg('')
                      })
                    }
                  >
                    提交
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="git-popover-section">
            <div className="git-popover-section-head">
              <span>最近提交</span>
              <button
                type="button"
                className="mini-link"
                onClick={() => {
                  setPanelMode('closed')
                  openGitPanelTab('history')
                }}
              >
                历史图
              </button>
            </div>
            {status.recentCommits.length === 0 ? (
              <div className="git-popover-empty">暂无提交记录</div>
            ) : (
              <div className="git-mini-commits">
                {status.recentCommits.slice(0, 4).map((c) => (
                  <button
                    key={c.hash}
                    type="button"
                    className="git-mini-commit"
                    onClick={() => {
                      setPanelMode('closed')
                      openGitPanelTab('history')
                    }}
                  >
                    <GitCommitHorizontal size={12} className="shrink-0 opacity-60" />
                    <span className="truncate flex-1 text-left">{c.subject}</span>
                    <span className="git-branch-sha">{formatRelativeTime(c.timestamp)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
