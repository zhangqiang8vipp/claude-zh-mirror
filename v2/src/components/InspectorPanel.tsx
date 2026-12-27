import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ArrowLeft, Check, Copy, ExternalLink, FolderOpen, GitBranch, RefreshCw, X } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { api } from '../lib/api'
import { mediaUrlOf } from '../lib/reply-files'
import { cn, copyText, formatBytes } from '../lib/utils'
import { readStringPref, writeStringPref } from '../lib/ui-prefs'
import { WslFolderTree } from './WslFolderTree'
import { GitDiffPanel } from './GitDiffPanel'
import { Tooltip } from './ui/Tooltip'

const ImageLightbox = lazy(() => import('./viewers/ImageLightbox'))
const VideoJsPlayer = lazy(() => import('./viewers/VideoJsPlayer'))
const WaveAudioPlayer = lazy(() => import('./viewers/WaveAudioPlayer'))
const DocumentViewer = lazy(() => import('./viewers/DocumentViewer'))
const CodeMonacoViewer = lazy(() => import('./viewers/CodeMonacoViewer'))
const CsvTableViewer = lazy(() => import('./viewers/CsvTableViewer'))
const Model3DViewer = lazy(() => import('./viewers/Model3DViewer'))
const ZipViewer = lazy(() => import('./viewers/ZipViewer'))
const SqliteViewer = lazy(() => import('./viewers/SqliteViewer'))

const INSPECTOR_VIEW_KEY = 'claude-zh-inspector-view'

export function InspectorPanel() {
  const session = useWorkbench((state) => state.session)
  const workspaces = useWorkbench((state) => state.workspaces)
  const filePreview = useWorkbench((state) => state.filePreview)
  const fileLoading = useWorkbench((state) => state.fileLoading)
  const openFile = useWorkbench((state) => state.openFile)
  const closeFile = useWorkbench((state) => state.closeFile)
  const refreshWorkspaces = useWorkbench((state) => state.refreshWorkspaces)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const inspectorTabRequest = useWorkbench((state) => state.inspectorTabRequest)
  const clearInspectorTabRequest = useWorkbench((state) => state.clearInspectorTabRequest)
  const toast = useWorkbench((state) => state.toast)
  const [copied, setCopied] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [gitTab, setGitTab] = useState<'changes' | 'history'>('changes')
  const [view, setViewState] = useState<'files' | 'git'>(() =>
    readStringPref(INSPECTOR_VIEW_KEY) === 'git' ? 'git' : 'files',
  )
  const setView = (next: 'files' | 'git') => {
    setViewState(next)
    writeStringPref(INSPECTOR_VIEW_KEY, next)
  }

  useEffect(() => {
    if (!inspectorTabRequest) return
    setView(inspectorTabRequest.view)
    if (inspectorTabRequest.gitTab) setGitTab(inspectorTabRequest.gitTab)
    clearInspectorTabRequest()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectorTabRequest?.nonce])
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
          <GitDiffPanel refreshKey={refreshKey} initialTab={gitTab} />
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
        <InspectorFilePreview
          filePreview={filePreview}
          copied={copied}
          onClose={closeFile}
          onCopy={(unc) => void handleCopy(unc)}
        />
      )}
        </>
      )}
    </aside>
  )
}

function InspectorFilePreview({
  filePreview,
  copied,
  onClose,
  onCopy,
}: {
  filePreview: NonNullable<ReturnType<typeof useWorkbench.getState>['filePreview']>
  copied: boolean
  onClose: () => void
  onCopy: (unc: string) => void
}) {
  const [lightboxOpen, setLightboxOpen] = useState(false)

  useEffect(() => {
    setLightboxOpen(false)
  }, [filePreview.path])

  function handleReveal(action: 'reveal' | 'open') {
    void api
      .revealFile(filePreview.path, action)
      .catch((error) => toast.error(error instanceof Error ? error.message : '打开失败'))
  }

  const name = filePreview.path.split('/').pop() || filePreview.path
  const kind = filePreview.previewKind || filePreview.mediaKind || null
  const mediaUrl = filePreview.mediaKind ? mediaUrlOf(filePreview.path) : ''

  function renderBody() {
    if (filePreview.truncated) {
      return <div className="inspector-empty">文件体积较大（{formatBytes(filePreview.size)}），超出浏览器安全预览上限，可用上方「打开」或「定位」。</div>
    }
    if (kind === 'image') {
      return (
        <div className="inspector-media-box">
          <Tooltip content="点击全屏缩放">
            <button type="button" className="inspector-img-zoom-btn" onClick={() => setLightboxOpen(true)}>
              <img src={mediaUrl} alt={name} />
            </button>
          </Tooltip>
          {lightboxOpen && (
            <Suspense fallback={null}>
              <ImageLightbox
                items={[{ path: filePreview.path, uncPath: filePreview.uncPath, size: filePreview.size }]}
                index={0}
                onClose={() => setLightboxOpen(false)}
                onReveal={(_, action) => handleReveal(action)}
                onCopyUnc={onCopy}
              />
            </Suspense>
          )}
        </div>
      )
    }
    if (kind === 'video') {
      return (
        <div className="inspector-media-box">
          <Suspense fallback={<video src={mediaUrl} controls preload="metadata" playsInline />}>
            <VideoJsPlayer src={mediaUrl} title={name} maxHeight={540} />
          </Suspense>
        </div>
      )
    }
    if (kind === 'audio') {
      return (
        <div className="inspector-media-box is-audio">
          <Suspense fallback={<audio src={mediaUrl} controls preload="metadata" />}>
            <WaveAudioPlayer src={mediaUrl} title={name} height={64} />
          </Suspense>
        </div>
      )
    }
    if (kind === 'pdf' || kind === 'docx' || kind === 'pptx' || kind === 'xlsx') {
      return (
        <Suspense fallback={<div className="inspector-empty">正在加载文档预览组件…</div>}>
          <DocumentViewer path={filePreview.path} kind={kind} />
        </Suspense>
      )
    }
    if (kind === 'model3d' || kind === 'envmap') {
      return (
        <Suspense fallback={<div className="inspector-empty">正在加载 3D / HDR 渲染引擎…</div>}>
          <Model3DViewer path={filePreview.path} kind={kind} />
        </Suspense>
      )
    }
    if (kind === 'zip') {
      return (
        <Suspense fallback={<div className="inspector-empty">正在加载压缩包查看器…</div>}>
          <ZipViewer path={filePreview.path} />
        </Suspense>
      )
    }
    if (kind === 'sqlite') {
      return (
        <Suspense fallback={<div className="inspector-empty">正在加载 SQLite WASM 引擎…</div>}>
          <SqliteViewer path={filePreview.path} />
        </Suspense>
      )
    }
    if (kind === 'csv' && !filePreview.binary) {
      return (
        <Suspense fallback={<pre className="file-preview-code">{filePreview.text}</pre>}>
          <CsvTableViewer text={filePreview.text} path={filePreview.path} />
        </Suspense>
      )
    }
    if (filePreview.binary) {
      return <div className="inspector-empty">该二进制格式暂不支持浏览器内预览，可用上方「定位」或「打开」在 Windows 查看。</div>
    }
    if (kind === 'code') {
      return (
        <Suspense fallback={<pre className="file-preview-code">{filePreview.text}</pre>}>
          <CodeMonacoViewer path={filePreview.path} text={filePreview.text} />
        </Suspense>
      )
    }
    return <pre className="file-preview-code">{filePreview.text}</pre>
  }

  return (
    <div className="inspector-preview">
      <div className="preview-toolbar">
        <button type="button" className="mini-link inline-flex items-center gap-1" onClick={onClose}>
          <ArrowLeft size={12} /> 返回目录
        </button>
        <div className="inline-flex items-center gap-2">
          <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => handleReveal('reveal')}>
            <FolderOpen size={12} /> 定位
          </button>
          <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => handleReveal('open')}>
            <ExternalLink size={12} /> 打开
          </button>
          <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => onCopy(filePreview.uncPath)}>
            {copied ? <Check size={12} /> : <Copy size={12} />} UNC
          </button>
        </div>
      </div>
      <div className="preview-meta">
        <div className="preview-name">{name}</div>
        <div className="preview-sub">
          {formatBytes(filePreview.size)} · 只读 · {filePreview.uncPath}
        </div>
      </div>
      {renderBody()}
    </div>
  )
}