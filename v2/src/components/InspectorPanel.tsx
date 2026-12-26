import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Check, Copy, FolderOpen, GitBranch, RefreshCw, X } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { cn, copyText, formatBytes } from '../lib/utils'
import { WslFolderTree } from './WslFolderTree'
import { GitDiffPanel } from './GitDiffPanel'
import { Tooltip } from './ui/Tooltip'

export function InspectorPanel() {
  const session = useWorkbench((state) => state.session)
  const workspaces = useWorkbench((state) => state.workspaces)
  const filePreview = useWorkbench((state) => state.filePreview)
  const fileLoading = useWorkbench((state) => state.fileLoading)
  const openFile = useWorkbench((state) => state.openFile)
  const closeFile = useWorkbench((state) => state.closeFile)
  const refreshWorkspaces = useWorkbench((state) => state.refreshWorkspaces)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const toast = useWorkbench((state) => state.toast)
  const [copied, setCopied] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [view, setView] = useState<'files' | 'git'>('files')
  const [selectedPath, setSelectedPath] = useState(() => session?.cwd || '/home/claude')

  const focusPath = useMemo(() => {
    const candidate = session?.cwd || workspaces[0]?.posixPath || '/home/claude'
    return candidate.startsWith('/') ? candidate : '/home/claude'
  }, [session?.cwd, workspaces])

  useEffect(() => {
    setSelectedPath(focusPath)
  }, [session?.id, focusPath])

  useEffect(() => {
    setCopied(false)
  }, [filePreview?.path])

  async function handleCopy(path: string) {
    if (await copyText(path)) {
      setCopied(true)
      toast('已复制 UNC 路径', 'success')
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  function refresh() {
    if (view === 'files') void refreshWorkspaces()
    setRefreshKey((value) => value + 1)
  }

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <div className="inspector-title">
          {view === 'git' ? (
            <GitBranch size={15} className="text-[var(--accent)]" />
          ) : (
            <FolderOpen size={15} className="text-[var(--accent)]" />
          )}
          <span>{view === 'git' ? 'Git 改动' : filePreview ? '文件预览' : 'WSL 工作区'}</span>
        </div>
        <div className="inspector-actions">
          <Tooltip content="刷新">
            <button type="button" className="mini-icon-btn" aria-label="刷新文件面板" onClick={refresh}>
              <RefreshCw size={13} className={fileLoading ? 'animate-spin' : ''} />
            </button>
          </Tooltip>
          <Tooltip content="关闭工作区">
            <button type="button" className="mini-icon-btn" aria-label="关闭工作区" onClick={() => setInspectorOpen(false)}>
              <X size={14} />
            </button>
          </Tooltip>
          </div>
      </div>

      <div className="inspector-view-switch" role="group" aria-label="检查器视图">
        <button type="button" className={cn('view-switch-btn', view === 'files' && 'is-active')} onClick={() => setView('files')}>
          <FolderOpen size={11} /> 文件
        </button>
        <button type="button" className={cn('view-switch-btn', view === 'git' && 'is-active')} onClick={() => setView('git')}>
          <GitBranch size={11} /> Git 改动
        </button>
      </div>

      {view === 'git' ? (
        <div className="inspector-git-pane">
          <GitDiffPanel refreshKey={refreshKey} />
        </div>
      ) : (
        <>
      <div className={cn('inspector-tree-pane', filePreview && 'is-hidden')}>
        <div className="inspector-body inspector-tree-body">
          <WslFolderTree
            key={`inspector-${refreshKey}`}
            mode="files"
            focusPath={focusPath}
            focusKey={refreshKey}
            refreshKey={refreshKey}
            selectedPath={selectedPath}
            onSelectFolder={(path) => setSelectedPath(path)}
            onOpenFile={(path) => void openFile(path)}
            onLoadError={(message) => toast(message, 'error')}
            emptyHint="目录为空"
          />
        </div>
        <div className="inspector-foot">
          <Tooltip content={selectedPath}>
            <span className="inspector-foot-path">{selectedPath}</span>
          </Tooltip>
          <span>只读 · Win → \\wsl.localhost</span>
        </div>
      </div>

      {filePreview && (
        <div className="inspector-preview">
          <div className="preview-toolbar">
            <button type="button" className="mini-link inline-flex items-center gap-1" onClick={closeFile}>
              <ArrowLeft size={12} /> 返回目录
            </button>
            <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => void handleCopy(filePreview.uncPath)}>
              {copied ? <Check size={12} /> : <Copy size={12} />} 复制 UNC
            </button>
          </div>
          <div className="preview-meta">
            <div className="preview-name">{filePreview.path.split('/').pop()}</div>
            <div className="preview-sub">
              {formatBytes(filePreview.size)} · 只读 · {filePreview.uncPath}
            </div>
          </div>
          {filePreview.binary ? (
            <div className="inspector-empty">二进制文件暂不支持预览，可用 Windows 直接打开 UNC 路径。</div>
          ) : filePreview.truncated ? (
            <div className="inspector-empty">文件超过 256 KB，暂不载入预览。</div>
          ) : (
            <pre className="file-preview-code">{filePreview.text}</pre>
          )}
        </div>
      )}
        </>
      )}
    </aside>
  )
}