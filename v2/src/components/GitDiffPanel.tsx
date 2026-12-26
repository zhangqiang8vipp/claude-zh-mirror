import { useEffect, useMemo, useState } from 'react'
import { CircleAlert, FileCode2, GitBranch, LoaderCircle, RefreshCw } from 'lucide-react'
import { api } from '../lib/api'
import { useWorkbench } from '../store/useWorkbench'
import { cn } from '../lib/utils'
import type { GitDiffResult } from '../types'
import { Tooltip } from './ui/Tooltip'

interface ParsedHunk {
  header: string
  lines: string[]
}

interface ParsedFile {
  file: string
  hunks: ParsedHunk[]
  added: number
  removed: number
}

function parseUnifiedDiff(diff: string): ParsedFile[] {
  if (!diff.trim()) return []
  const files: ParsedFile[] = []
  let current: ParsedFile | null = null
  let hunk: ParsedHunk | null = null
  const lines = diff.split(/\r?\n/)
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const match = / b\/(.+)$/.exec(line)
      const file = match?.[1] || line.replace(/^diff --git a\/\S*\s*/, '')
      current = { file, hunks: [], added: 0, removed: 0 }
      files.push(current)
      hunk = null
      continue
    }
    if (!current) {
      current = { file: '工作区改动', hunks: [], added: 0, removed: 0 }
      files.push(current)
    }
    if (line.startsWith('@@ ')) {
      hunk = { header: line, lines: [] }
      current.hunks.push(hunk)
      continue
    }
    if (!hunk) continue
    if (line.startsWith('+') && !line.startsWith('+++')) current.added += 1
    else if (line.startsWith('-') && !line.startsWith('---')) current.removed += 1
    hunk.lines.push(line)
  }
  return files
}

export function GitDiffPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const session = useWorkbench((state) => state.session)
  const workspaces = useWorkbench((state) => state.workspaces)
  const [scope, setScope] = useState<'all' | 'staged' | 'unstaged'>('all')
  const [data, setData] = useState<GitDiffResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [localTick, setLocalTick] = useState(0)

  const targetPath = session?.cwd || workspaces[0]?.posixPath || '/home/claude'
  const sessionId = session?.id

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    api
      .gitDiff({ path: targetPath, sessionId, scope })
      .then((result) => {
        if (!cancelled) setData(result)
      })
      .catch((err) => {
        if (!cancelled) {
          setData(null)
          setError(err instanceof Error ? err.message : '读取 Git diff 失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [targetPath, sessionId, scope, refreshKey, localTick])

  const files = useMemo(() => parseUnifiedDiff(data?.diff || ''), [data?.diff])
  const changedCount = data?.status?.length || 0

  return (
    <div className="git-panel">
      <div className="git-toolbar">
        <Tooltip content={data?.toplevel || targetPath}>
          <div className="git-branch">
            <GitBranch size={12} />
            <span>{data?.branch || 'Git'}</span>
          </div>
        </Tooltip>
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
        <Tooltip content="刷新 Git diff">
          <button
            type="button"
            className="mini-icon-btn"
            onClick={() => setLocalTick((value) => value + 1)}
            disabled={loading}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </Tooltip>
      </div>

      {data && !data.isRepo && (
        <div className="git-empty">
          <GitBranch size={18} />
          <div>当前目录不在 Git 仓库中</div>
          <span>{data.toplevel ? data.toplevel : targetPath}</span>
        </div>
      )}

      {error && (
        <div className="sdk-error-box git-error">
          <CircleAlert size={13} /> {error}
        </div>
      )}

      {loading && !data && (
        <div className="git-empty">
          <LoaderCircle size={16} className="animate-spin" />
          <div>正在读取工作区 Git 改动…</div>
        </div>
      )}

      {data?.isRepo && (
        <>
          <div className="git-summary">
            <span>{changedCount} 个改动文件</span>
            {files.length > 0 && <span>{files.length} 个有 diff</span>}
            <span>只读 · WSL git</span>
          </div>
          {data.truncated && <div className="git-note">diff 超过 200 KB，仅显示前段内容。</div>}
          {!data.diff && changedCount === 0 && <div className="git-empty">工作区干净，没有未提交改动。</div>}
          {!data.diff && changedCount > 0 && (
            <div className="git-status-list">
              {data.status.map((line) => (
                <code key={line}>{line}</code>
              ))}
              <div className="git-note">以上改动没有可显示的文本 diff（可能是未跟踪文件、二进制或纯重命名）。</div>
            </div>
          )}
          {files.map((file) => (
            <div key={file.file} className="git-file">
              <div className="git-file-head">
                <FileCode2 size={12} />
                <Tooltip content={file.file}>
                  <code>{file.file}</code>
                </Tooltip>
                {file.added > 0 && <span className="rewind-add">+{file.added}</span>}
                {file.removed > 0 && <span className="rewind-del">-{file.removed}</span>}
              </div>
              {file.hunks.map((hunk, index) => (
                <div key={`${hunk.header}-${index}`} className="patch-hunk">
                  <div className="patch-hunk-head">{hunk.header}</div>
                  {hunk.lines.map((line, lineIndex) => {
                    if (line.startsWith('\\')) {
                      return (
                        <div key={lineIndex} className="patch-line is-meta">
                          {line}
                        </div>
                      )
                    }
                    const prefix = line[0] || ' '
                    const kind = prefix === '+' ? 'add' : prefix === '-' ? 'del' : 'ctx'
                    return (
                      <div key={lineIndex} className={`patch-line is-${kind}`}>
                        <span className="patch-prefix">{prefix}</span>
                        <span className="patch-text">{line.slice(1) || ' '}</span>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          ))}
          {data.untracked.length > 0 && (
            <div className="git-untracked">
              <div className="git-section-label">未跟踪文件 · {data.untracked.length}</div>
              {data.untracked.slice(0, 40).map((file) => (
                <code key={file}>{file}</code>
              ))}
              {data.untracked.length > 40 && <div className="git-note">…还有 {data.untracked.length - 40} 个文件</div>}
            </div>
          )}
        </>
      )}
    </div>
  )
}