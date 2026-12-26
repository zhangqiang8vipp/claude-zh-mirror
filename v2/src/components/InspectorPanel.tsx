import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Check, Copy, FolderOpen, RefreshCw, X } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { cn, copyText, formatBytes } from '../lib/utils'
import { WslFolderTree } from './WslFolderTree'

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
    void refreshWorkspaces()
    setRefreshKey((value) => value + 1)
  }

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <div className="inspector-title">
          <FolderOpen size={15} className="text-[var(--accent)]" />
          <span>{filePreview ? '文件预览' : 'WSL 工作区'}</span>
        </div>
        <div className="inspector-actions">
          <button type="button" className="mini-icon-btn" title="刷新" onClick={refresh}>
            <RefreshCw size={13} className={fileLoading ? 'animate-spin' : ''} />
          </button>
          <button type="button" className="mini-icon-btn" title="关闭面板" onClick={() => setInspectorOpen(false)}>
            <X size={14} />
          </button>
        </div>
      </div>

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
          <span className="inspector-foot-path" title={selectedPath}>
            {selectedPath}
          </span>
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
    </aside>
  )
}