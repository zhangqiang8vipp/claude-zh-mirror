import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Check, GitBranch, LoaderCircle, Plus, Search, X } from 'lucide-react'
import { api } from '../../lib/api'
import { useWorkbench } from '../../store/useWorkbench'
import type { GitBranchInfo } from '../../types'
import { cn } from '../../lib/utils'

interface BranchSwitcherPopoverProps {
  cwd: string
  onClose: () => void
  onChanged?: () => void
  initialMode?: 'list' | 'create'
}

export function BranchSwitcherPopover({
  cwd,
  onClose,
  onChanged,
  initialMode = 'list',
}: BranchSwitcherPopoverProps) {
  const bumpGitRefresh = useWorkbench((s) => s.bumpGitRefresh)
  const [mode, setMode] = useState<'list' | 'create'>(initialMode)
  const [query, setQuery] = useState('')
  const [local, setLocal] = useState<GitBranchInfo[]>([])
  const [remote, setRemote] = useState<GitBranchInfo[]>([])
  const [current, setCurrent] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    api
      .gitBranches(cwd)
      .then((res) => {
        if (!active) return
        setCurrent(res.current)
        setLocal(res.local || [])
        setRemote(res.remote || [])
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '读取分支列表失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [cwd])

  const filteredLocal = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return local
    return local.filter((b) => b.name.toLowerCase().includes(q))
  }, [local, query])

  const filteredRemote = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return remote.slice(0, 20)
    return remote.filter((b) => b.name.toLowerCase().includes(q)).slice(0, 20)
  }, [remote, query])

  async function handleCheckout(branch: string) {
    if (busy || branch === current) return
    setBusy(true)
    setError(null)
    try {
      await api.gitCheckout(cwd, branch)
      toast.success(`已切换到分支 ${branch}`)
      bumpGitRefresh()
      onChanged?.()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换分支失败')
    } finally {
      setBusy(false)
    }
  }

  async function handleCreate() {
    const trimmed = newName.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.gitCreateBranch(cwd, { name: trimmed, checkout: true })
      toast.success(`已新建并切换到分支 ${trimmed}`)
      bumpGitRefresh()
      onChanged?.()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建分支失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="git-switcher-body">
      <div className="git-popover-head">
        <div className="git-popover-title">
          <GitBranch size={13} />
          <span>{mode === 'create' ? '新建分支' : '切换分支'}</span>
        </div>
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            className="mini-link"
            onClick={() => {
              setMode((m) => (m === 'list' ? 'create' : 'list'))
              setError(null)
            }}
          >
            {mode === 'list' ? (
              <>
                <Plus size={12} /> 新建
              </>
            ) : (
              '返回列表'
            )}
          </button>
          <button type="button" className="mini-icon-btn" aria-label="关闭" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
      </div>

      {error && <div className="git-popover-error">{error}</div>}

      {mode === 'create' ? (
        <div className="git-create-branch">
          <input
            type="text"
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="例如 feat/shot-preview"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleCreate()
              if (e.key === 'Escape') onClose()
            }}
          />
          <button type="button" className="btn-primary btn-compact" disabled={busy || !newName.trim()} onClick={() => void handleCreate()}>
            {busy ? <LoaderCircle size={12} className="animate-spin" /> : '创建并切换'}
          </button>
        </div>
      ) : (
        <>
          <div className="data-grid-search git-switcher-search">
            <Search size={12} />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索分支…"
              onKeyDown={(e) => {
                if (e.key === 'Escape') onClose()
              }}
            />
          </div>
          <div className="git-switcher-list">
            {loading ? (
              <div className="git-popover-empty">
                <LoaderCircle size={13} className="animate-spin" /> 读取分支中…
              </div>
            ) : (
              <>
                {filteredLocal.length > 0 && <div className="git-section-label">本地分支</div>}
                {filteredLocal.map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    disabled={busy}
                    className={cn('git-branch-row', b.current && 'is-current')}
                    onClick={() => void handleCheckout(b.name)}
                  >
                    <GitBranch size={12} />
                    <span className="truncate flex-1 text-left">{b.name}</span>
                    <span className="git-branch-sha">{b.shortHash}</span>
                    {b.current && <Check size={12} className="text-[var(--accent)]" />}
                  </button>
                ))}
                {filteredRemote.length > 0 && <div className="git-section-label">远程分支</div>}
                {filteredRemote.map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    disabled={busy}
                    className="git-branch-row"
                    onClick={() => void handleCheckout(b.name.replace(/^origin\//, ''))}
                  >
                    <GitBranch size={12} className="opacity-55" />
                    <span className="truncate flex-1 text-left">{b.name}</span>
                    <span className="git-branch-sha">{b.shortHash}</span>
                  </button>
                ))}
                {filteredLocal.length === 0 && filteredRemote.length === 0 && (
                  <div className="git-popover-empty">没有匹配的分支</div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
