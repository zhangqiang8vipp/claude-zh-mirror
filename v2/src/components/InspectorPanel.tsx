import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  File as FileIcon,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  X,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { cn, copyText, formatBytes } from '../lib/utils'

const PROJECT_ROOT = '/home/claude/projects'

function fileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() || ''
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'css', 'scss', 'html', 'json', 'yaml', 'yml', 'toml', 'sh', 'ps1', 'sql'].includes(ext)) {
    return <FileCode2 size={14} />
  }
  if (['md', 'mdx', 'txt', 'log', 'rst'].includes(ext)) return <FileText size={14} />
  return <FileIcon size={14} />
}

export function InspectorPanel() {
  const session = useWorkbench((state) => state.session)
  const workspaces = useWorkbench((state) => state.workspaces)
  const files = useWorkbench((state) => state.files)
  const filePreview = useWorkbench((state) => state.filePreview)
  const fileLoading = useWorkbench((state) => state.fileLoading)
  const loadFileTree = useWorkbench((state) => state.loadFileTree)
  const openFile = useWorkbench((state) => state.openFile)
  const closeFile = useWorkbench((state) => state.closeFile)
  const refreshWorkspaces = useWorkbench((state) => state.refreshWorkspaces)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const toast = useWorkbench((state) => state.toast)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const cwd = session?.cwd
    if (cwd && (cwd === PROJECT_ROOT || cwd.startsWith(`${PROJECT_ROOT}/`))) {
      void loadFileTree(cwd)
    } else if (workspaces[0]) {
      void loadFileTree(workspaces[0].posixPath)
    } else {
      void loadFileTree(PROJECT_ROOT)
    }
    // Only react to context changes, not to every tree fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, session?.cwd, workspaces.length])

  useEffect(() => {
    setCopied(false)
  }, [filePreview?.path])

  const currentPath = files?.path || session?.cwd || PROJECT_ROOT
  const canGoUp = currentPath !== PROJECT_ROOT && currentPath.startsWith(`${PROJECT_ROOT}/`)
  const parentPath = canGoUp ? currentPath.split('/').slice(0, -1).join('/') || PROJECT_ROOT : null
  const crumbs = currentPath.replace(`${PROJECT_ROOT}/`, '').split('/').filter(Boolean)

  async function handleCopy(path: string) {
    if (await copyText(path)) {
      setCopied(true)
      toast('已复制 UNC 路径', 'success')
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <div className="inspector-title">
          <FolderOpen size={15} className="text-[var(--accent)]" />
          <span>{filePreview ? '文件预览' : 'WSL 工作区'}</span>
        </div>
        <div className="inspector-actions">
          <button
            type="button"
            className="mini-icon-btn"
            title="刷新"
            onClick={() => {
              void refreshWorkspaces()
              void loadFileTree(currentPath)
            }}
          >
            <RefreshCw size={13} className={fileLoading ? 'animate-spin' : ''} />
          </button>
          <button type="button" className="mini-icon-btn" title="关闭面板" onClick={() => setInspectorOpen(false)}>
            <X size={14} />
          </button>
        </div>
      </div>

      {filePreview ? (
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
      ) : (
        <>
          <div className="inspector-path">
            {canGoUp && (
              <button type="button" className="mini-icon-btn" title="上一级" onClick={() => void loadFileTree(parentPath!)}>
                <ArrowLeft size={13} />
              </button>
            )}
            <button type="button" className="crumb-root" onClick={() => void loadFileTree(PROJECT_ROOT)}>
              projects
            </button>
            {crumbs.map((crumb, index) => {
              const target = `${PROJECT_ROOT}/${crumbs.slice(0, index + 1).join('/')}`
              return (
                <span key={target} className="crumb-wrap">
                  <ChevronRight size={11} className="opacity-40" />
                  <button type="button" className="crumb" onClick={() => void loadFileTree(target)}>
                    {crumb}
                  </button>
                </span>
              )
            })}
          </div>
          <div className="inspector-body">
            {fileLoading && !files ? (
              <div className="inspector-empty">
                <LoaderCircle size={15} className="animate-spin" /> 读取中…
              </div>
            ) : files && files.entries.length > 0 ? (
              <div className="file-list">
                {files.entries.map((entry) => (
                  <button
                    key={entry.posixPath}
                    type="button"
                    className={cn('file-row', entry.type === 'directory' && 'is-dir')}
                    onClick={() => (entry.type === 'directory' ? void loadFileTree(entry.posixPath) : void openFile(entry.posixPath))}
                  >
                    <span className="file-icon">{entry.type === 'directory' ? <Folder size={14} /> : fileIcon(entry.name)}</span>
                    <span className="file-name">{entry.name}</span>
                    {entry.type === 'file' && entry.size != null && <span className="file-size">{formatBytes(entry.size)}</span>}
                  </button>
                ))}
                {files.truncated && <div className="inspector-empty">目录项目过多，仅显示前 250 项。</div>}
              </div>
            ) : (
              <div className="inspector-empty">
                <Folder size={18} className="opacity-40" />
                <span>这个目录是空的，或还没有项目。</span>
              </div>
            )}
          </div>
          <div className="inspector-foot">
            <span>只读访问 · 不挂载到 WSL</span>
            <span>Win → \\wsl.localhost</span>
          </div>
        </>
      )}
    </aside>
  )
}