import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  CircleAlert,
  Columns2,
  GitBranch,
  History,
  LoaderCircle,
  Minus,
  Plus,
  Rows3,
  Search,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react'
import { api } from '../lib/api'
import { useWorkbench } from '../store/useWorkbench'
import { cn } from '../lib/utils'
import type { GitCommitDiffResult, GitDiffResult, GitLogCommit, GitStatusResult } from '../types'
import { BranchSwitcherPopover } from './git/BranchSwitcherPopover'
import { Checkbox } from './ui/Checkbox'
import { confirmAction } from './ui/ConfirmDialog'
import { Tooltip } from './ui/Tooltip'

const GitPatchViewer = lazy(() => import('./git/GitPatchViewer'))
const GitCommitGraphView = lazy(() => import('./git/GitCommitGraphView'))

export function GitDiffPanel({
  refreshKey = 0,
  initialTab = 'changes',
}: {
  refreshKey?: number
  initialTab?: 'changes' | 'history'
}) {
  const session = useWorkbench((state) => state.session)
  const workspaces = useWorkbench((state) => state.workspaces)
  const gitRefreshTick = useWorkbench((state) => state.gitRefreshTick)
  const bumpGitRefresh = useWorkbench((state) => state.bumpGitRefresh)
  const setComposerDraft = useWorkbench((state) => state.setComposerDraft)
  const composerDraft = useWorkbench((state) => state.composerDraft)

  const [tab, setTab] = useState<'changes' | 'history'>(initialTab)
  const [scope, setScope] = useState<'all' | 'staged' | 'unstaged'>('all')
  const [diffStyle, setDiffStyle] = useState<'unified' | 'split'>('unified')
  const [status, setStatus] = useState<GitStatusResult | null>(null)
  const [diffData, setDiffData] = useState<GitDiffResult | null>(null)
  const [commits, setCommits] = useState<GitLogCommit[]>([])
  const [currentBranch, setCurrentBranch] = useState<string | null>(null)
  const [logQuery, setLogQuery] = useState('')
  const [selectedCommit, setSelectedCommit] = useState<GitCommitDiffResult | null>(null)
  const [commitLoading, setCommitLoading] = useState(false)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [commitMessage, setCommitMessage] = useState('')
  const [amend, setAmend] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [localTick, setLocalTick] = useState(0)

  const targetPath = session?.cwd || workspaces[0]?.posixPath || '/home/claude'
  const sessionId = session?.id

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const loadAll = useCallback(async () => {
    if (!sessionId) return
    setLoading(true)
    setError(null)
    try {
      const st = await api.gitStatus({ path: targetPath, sessionId })
      setStatus(st)
      if (!st.isRepo) {
        setDiffData(null)
        setCommits([])
        setCurrentBranch(null)
        return
      }
      if (tab === 'history') {
        const lg = await api.gitLog({ path: targetPath, limit: 100, query: logQuery })
        setCommits(lg.commits || [])
        setCurrentBranch(lg.currentBranch)
      } else {
        const df = await api.gitDiff({ path: targetPath, sessionId, scope, skipStatus: true })
        setDiffData(df)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 Git 状态失败')
    } finally {
      setLoading(false)
    }
  }, [targetPath, sessionId, scope, tab, logQuery])

  useEffect(() => {
    void loadAll()
  }, [loadAll, refreshKey, gitRefreshTick, localTick])

  async function runGitAction(label: string, fn: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await fn()
      toast.success(label)
      bumpGitRefresh()
      setLocalTick((v) => v + 1)
    } catch (err) {
      const msg = err instanceof Error ? err.message : `${label}失败`
      setError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  async function handleSelectCommit(hash: string) {
    setCommitLoading(true)
    setError(null)
    try {
      const res = await api.gitCommitDiff(targetPath, hash)
      setSelectedCommit(res)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '读取提交 diff 失败')
    } finally {
      setCommitLoading(false)
    }
  }

  function handleHandOff(prompt: string) {
    setComposerDraft(composerDraft.trim() ? `${composerDraft.trim()}\n\n${prompt}` : prompt)
    window.setTimeout(() => document.getElementById('composer-input')?.focus(), 0)
  }

  const dirtyCount = status ? status.staged.length + status.unstaged.length + status.untracked.length : 0
  const hasConflict = Boolean(status && (status.conflicted.length > 0 || status.inProgressOp))
  const branchLabel = status?.branch || (status?.detached && status.headSha ? status.headSha.slice(0, 7) : 'Git')

  return (
    <div className="git-panel">
      <div className="git-toolbar">
        <div className="git-toolbar-top">
          <Tooltip content={status?.toplevel || targetPath}>
            <button
              type="button"
              className="git-branch git-branch-btn"
              disabled={!status?.isRepo}
              onClick={() => setSwitcherOpen((v) => !v)}
            >
              <GitBranch size={12} />
              <span className="truncate">{branchLabel}</span>
              {status?.isRepo && <ChevronRight size={11} className="opacity-55 shrink-0" />}
            </button>
          </Tooltip>
          <div className="git-toolbar-actions">
            {status?.isRepo && (
              <>
                <Tooltip content="拉取 (pull --ff-only)">
                  <button
                    type="button"
                    className="mini-icon-btn"
                    disabled={busy || !status.upstream}
                    onClick={() => void runGitAction('已拉取最新代码', () => api.gitPull(targetPath))}
                  >
                    <ArrowDown size={12} />
                  </button>
                </Tooltip>
                <Tooltip content={status.upstream ? '推送' : '发布分支并推送'}>
                  <button
                    type="button"
                    className="mini-icon-btn"
                    disabled={busy}
                    onClick={() =>
                      void runGitAction(status.upstream ? '已推送' : '已发布并推送', () =>
                        api.gitPush(targetPath, !status.upstream),
                      )
                    }
                  >
                    <ArrowUp size={12} />
                  </button>
                </Tooltip>
                <Tooltip content={dirtyCount > 0 ? '储藏改动 (stash)' : '恢复储藏 (stash pop)'}>
                  <button
                    type="button"
                    className="mini-icon-btn"
                    disabled={busy || (dirtyCount === 0 && !status.stashes.length)}
                    onClick={() =>
                      void runGitAction(dirtyCount > 0 ? '已储藏改动' : '已恢复储藏', () =>
                        api.gitStash(targetPath, dirtyCount > 0 ? 'push' : 'pop'),
                      )
                    }
                  >
                    <Archive size={13} />
                  </button>
                </Tooltip>
                <span className="toolbar-divider" aria-hidden="true" />
              </>
            )}
            <Tooltip content={diffStyle === 'unified' ? '切换为分栏 Diff' : '切换为合并 Diff'}>
              <button
                type="button"
                className="mini-icon-btn"
                aria-label={diffStyle === 'unified' ? '切换为分栏 Diff' : '切换为合并 Diff'}
                onClick={() => setDiffStyle((s) => (s === 'unified' ? 'split' : 'unified'))}
              >
                {diffStyle === 'unified' ? <Columns2 size={13} /> : <Rows3 size={13} />}
              </button>
            </Tooltip>
          </div>
        </div>
        <div className="git-scope-switch git-toolbar-tabs" role="group" aria-label="Git 视图">
          <button type="button" className={cn('view-switch-btn', tab === 'changes' && 'is-active')} onClick={() => setTab('changes')}>
            改动{dirtyCount > 0 ? ` (${dirtyCount})` : ''}
          </button>
          <button type="button" className={cn('view-switch-btn', tab === 'history' && 'is-active')} onClick={() => setTab('history')}>
            <History size={11} />
            <span>历史</span>
          </button>
        </div>
      </div>

      {switcherOpen && status?.isRepo && (
        <div className="git-inline-switcher">
          <BranchSwitcherPopover
            cwd={targetPath}
            onClose={() => setSwitcherOpen(false)}
            onChanged={() => setLocalTick((v) => v + 1)}
          />
        </div>
      )}

      {error && (
        <div className="sdk-error-box git-error">
          <CircleAlert size={13} /> {error}
        </div>
      )}

      {status && !status.isRepo && (
        <div className="git-empty">
          <GitBranch size={20} />
          <div>当前目录还不是 Git 仓库</div>
          <span className="font-mono text-[11px]">{targetPath}</span>
          <button
            type="button"
            className="btn-primary btn-compact mt-2"
            disabled={busy}
            onClick={() => void runGitAction('已初始化 Git 仓库', () => api.gitInit(targetPath))}
          >
            {busy ? <LoaderCircle size={12} className="animate-spin" /> : '初始化 Git'}
          </button>
        </div>
      )}

      {loading && !status && (
        <div className="git-empty">
          <LoaderCircle size={16} className="animate-spin" />
          <div>正在读取 Git 仓库…</div>
        </div>
      )}

      {status?.isRepo && hasConflict && (
        <div className="git-conflict-banner">
          <AlertTriangle size={13} />
          <span>
            {status.conflicted.length > 0
              ? `存在 ${status.conflicted.length} 个冲突文件`
              : `正在进行 ${status.inProgressOp}`}
          </span>
          <button
            type="button"
            className="git-handoff-btn"
            onClick={() =>
              handleHandOff(
                status.conflicted.length > 0
                  ? `请帮我查看并解决当前 Git 冲突：${status.conflicted.map((c) => c.file).join(', ')}。`
                  : `当前 Git 仓库处于 ${status.inProgressOp} 进行中，请帮我检查并收尾。`,
              )
            }
          >
            <Sparkles size={11} /> 交给 Claude
          </button>
        </div>
      )}

      {status?.isRepo && tab === 'changes' && (
        <div className="git-changes-body">
          <div className="git-commit-box">
            <textarea
              rows={2}
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder={amend ? '修改上次提交信息（留空则保留原信息）' : '输入提交信息 (Ctrl+Enter 提交)…'}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (commitMessage.trim() || amend) {
                    void runGitAction(amend ? '已修正上次提交' : '已提交', async () => {
                      if (status.staged.length === 0 && dirtyCount > 0 && !amend) {
                        await api.gitStage(targetPath, { all: true })
                      }
                      await api.gitCommit(targetPath, { message: commitMessage.trim(), amend })
                      setCommitMessage('')
                      setAmend(false)
                    })
                  }
                }
              }}
            />
            <div className="git-commit-actions">
              <label htmlFor="git-amend-checkbox" className="git-amend-label">
                <Checkbox
                  id="git-amend-checkbox"
                  checked={amend}
                  onCheckedChange={setAmend}
                  ariaLabel="Amend 上次提交"
                />
                <span>Amend</span>
              </label>
              <button
                type="button"
                className="btn-primary btn-compact"
                disabled={busy || (!commitMessage.trim() && !amend) || (!amend && dirtyCount === 0)}
                onClick={() =>
                  void runGitAction(amend ? '已修正上次提交' : '已提交', async () => {
                    if (status.staged.length === 0 && dirtyCount > 0 && !amend) {
                      await api.gitStage(targetPath, { all: true })
                    }
                    await api.gitCommit(targetPath, { message: commitMessage.trim(), amend })
                    setCommitMessage('')
                    setAmend(false)
                  })
                }
              >
                {status.staged.length > 0 ? `提交暂存 (${status.staged.length})` : amend ? '修正提交' : '全部暂存并提交'}
              </button>
            </div>
          </div>

          {status.staged.length > 0 && (
            <div className="git-file-group">
              <div className="git-group-head">
                <span>已暂存 ({status.staged.length})</span>
                <button
                  type="button"
                  className="mini-link"
                  disabled={busy}
                  onClick={() => void runGitAction('已全部取消暂存', () => api.gitUnstage(targetPath, { all: true }))}
                >
                  全部取消
                </button>
              </div>
              {status.staged.map((item) => (
                <div key={`s-${item.file}`} className="git-change-row">
                  <span className="git-code-badge is-s">{item.code}</span>
                  <Tooltip content={item.file}>
                    <code className="truncate flex-1">{item.file}</code>
                  </Tooltip>
                  {(item.added || 0) > 0 && <span className="rewind-add">+{item.added}</span>}
                  {(item.removed || 0) > 0 && <span className="rewind-del">-{item.removed}</span>}
                  <Tooltip content="取消暂存">
                    <button
                      type="button"
                      className="mini-icon-btn"
                      disabled={busy}
                      onClick={() => void runGitAction('已取消暂存', () => api.gitUnstage(targetPath, { files: [item.file] }))}
                    >
                      <Minus size={11} />
                    </button>
                  </Tooltip>
                </div>
              ))}
            </div>
          )}

          {status.unstaged.length > 0 && (
            <div className="git-file-group">
              <div className="git-group-head">
                <span>未暂存 ({status.unstaged.length})</span>
                <button
                  type="button"
                  className="mini-link"
                  disabled={busy}
                  onClick={() =>
                    void runGitAction('已暂存未暂存改动', () =>
                      api.gitStage(targetPath, { files: status.unstaged.map((u) => u.file) }),
                    )
                  }
                >
                  全部暂存
                </button>
              </div>
              {status.unstaged.map((item) => (
                <div key={`u-${item.file}`} className="git-change-row">
                  <span className="git-code-badge is-m">{item.code}</span>
                  <Tooltip content={item.file}>
                    <code className="truncate flex-1">{item.file}</code>
                  </Tooltip>
                  {(item.added || 0) > 0 && <span className="rewind-add">+{item.added}</span>}
                  {(item.removed || 0) > 0 && <span className="rewind-del">-{item.removed}</span>}
                  <Tooltip content="暂存">
                    <button
                      type="button"
                      className="mini-icon-btn"
                      disabled={busy}
                      onClick={() => void runGitAction('已暂存', () => api.gitStage(targetPath, { files: [item.file] }))}
                    >
                      <Plus size={11} />
                    </button>
                  </Tooltip>
                  <Tooltip content="丢弃改动">
                    <button
                      type="button"
                      className="mini-icon-btn"
                      disabled={busy}
                      onClick={() => {
                        void (async () => {
                          const ok = await confirmAction({
                            tone: 'danger',
                            icon: 'undo',
                            title: '丢弃未暂存的改动？',
                            target: item.file,
                            targetMono: true,
                            description: '工作区中的未暂存修改将回退到上次暂存或提交的状态。',
                            impacts: [{ text: '此操作无法撤销', tone: 'danger' }],
                            confirmLabel: '丢弃改动',
                          })
                          if (ok) {
                            void runGitAction('已丢弃改动', () => api.gitDiscard(targetPath, { files: [item.file] }))
                          }
                        })()
                      }}
                    >
                      <Undo2 size={11} />
                    </button>
                  </Tooltip>
                </div>
              ))}
            </div>
          )}

          {status.untracked.length > 0 && (
            <div className="git-file-group">
              <div className="git-group-head">
                <span>未跟踪 ({status.untracked.length})</span>
                <button
                  type="button"
                  className="mini-link"
                  disabled={busy}
                  onClick={() => void runGitAction('已暂存未跟踪文件', () => api.gitStage(targetPath, { files: status.untracked }))}
                >
                  全部暂存
                </button>
              </div>
              {status.untracked.slice(0, 40).map((file) => (
                <div key={`t-${file}`} className="git-change-row">
                  <span className="git-code-badge is-u">U</span>
                  <Tooltip content={file}>
                    <code className="truncate flex-1">{file}</code>
                  </Tooltip>
                  <Tooltip content="暂存">
                    <button
                      type="button"
                      className="mini-icon-btn"
                      disabled={busy}
                      onClick={() => void runGitAction('已暂存', () => api.gitStage(targetPath, { files: [file] }))}
                    >
                      <Plus size={11} />
                    </button>
                  </Tooltip>
                  <Tooltip content={file.endsWith('/') ? '删除未跟踪目录' : '删除未跟踪文件'}>
                    <button
                      type="button"
                      className="mini-icon-btn"
                      disabled={busy}
                      onClick={() => {
                        const isDir = file.endsWith('/')
                        void (async () => {
                          const ok = await confirmAction({
                            tone: 'danger',
                            icon: 'trash',
                            title: isDir ? '永久删除未跟踪目录？' : '永久删除未跟踪文件？',
                            target: file,
                            targetMono: true,
                            description: isDir
                              ? '该目录及其内部所有文件将被直接删除，不经过回收站。'
                              : '该文件将被直接删除，不经过回收站。',
                            impacts: [{ text: '此操作无法撤销', tone: 'danger' }],
                            confirmLabel: isDir ? '删除目录' : '删除文件',
                          })
                          if (ok) {
                            void runGitAction(isDir ? '已删除未跟踪目录' : '已删除未跟踪文件', () =>
                              api.gitDiscard(targetPath, { untracked: [file] }),
                            )
                          }
                        })()
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </Tooltip>
                </div>
              ))}
            </div>
          )}

          <div className="git-diff-toolbar">
            <div className="git-scope-switch" role="group" aria-label="Diff 范围">
              {(
                [
                  ['all', '全部'],
                  ['staged', '暂存'],
                  ['unstaged', '未暂存'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={cn('view-switch-btn', scope === value && 'is-active')}
                  onClick={() => setScope(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="reply-file-chip-meta">
              {status.added > 0 || status.removed > 0 ? `+${status.added} -${status.removed}` : '干净'}
            </span>
          </div>

          {diffData?.truncated && <div className="git-note">diff 体积较大，仅展示前段内容。</div>}
          {!diffData?.diff && dirtyCount === 0 && <div className="git-empty">工作区干净，没有未提交改动。</div>}
          {diffData?.diff && (
            <Suspense fallback={<pre className="file-preview-code">{diffData.diff}</pre>}>
              <GitPatchViewer patch={diffData.diff} diffStyle={diffStyle} />
            </Suspense>
          )}
        </div>
      )}

      {status?.isRepo && tab === 'history' && (
        <div className="git-history-body">
          <div className="data-grid-bar">
            <div className="data-grid-search">
              <Search size={12} />
              <input
                type="text"
                value={logQuery}
                onChange={(e) => setLogQuery(e.target.value)}
                placeholder="按提交信息筛选…"
              />
            </div>
            <span className="reply-file-chip-meta">{commits.length} 条</span>
          </div>
          <div className="git-graph-pane">
            <Suspense
              fallback={
                <div className="git-empty">
                  <LoaderCircle size={14} className="animate-spin" /> 正在加载分支图…
                </div>
              }
            >
              <GitCommitGraphView
                commits={commits}
                currentBranch={currentBranch}
                onSelectCommit={(hash) => void handleSelectCommit(hash)}
              />
            </Suspense>
          </div>
          {commitLoading && (
            <div className="git-empty">
              <LoaderCircle size={14} className="animate-spin" /> 读取提交 diff…
            </div>
          )}
          {selectedCommit && !commitLoading && (
            <div className="git-selected-commit">
              <div className="git-group-head">
                <span className="truncate font-mono">{selectedCommit.hash.slice(0, 7)} · {selectedCommit.subject}</span>
                <button type="button" className="mini-link" onClick={() => setSelectedCommit(null)}>
                  收起
                </button>
              </div>
              {selectedCommit.diff ? (
                <Suspense fallback={<pre className="file-preview-code">{selectedCommit.diff}</pre>}>
                  <GitPatchViewer patch={selectedCommit.diff} diffStyle={diffStyle} />
                </Suspense>
              ) : (
                <div className="git-note">该提交没有文本 diff。</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
