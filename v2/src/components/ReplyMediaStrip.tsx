import { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Music,
} from 'lucide-react'
import { api } from '../lib/api'
import { extractReplyFileRefs, mediaUrlOf, type ReplyFileRef } from '../lib/reply-files'
import { copyText, formatBytes } from '../lib/utils'
import { useWorkbench } from '../store/useWorkbench'
import type { FileStatItem } from '../types'
import { Tooltip } from './ui/Tooltip'

const ImageLightbox = lazy(() => import('./viewers/ImageLightbox'))
const VideoJsPlayer = lazy(() => import('./viewers/VideoJsPlayer'))
const WaveAudioPlayer = lazy(() => import('./viewers/WaveAudioPlayer'))

const STAT_CACHE_TTL_MS = 20_000
const statCache = new Map<string, { at: number; item: FileStatItem }>()

async function fetchMissingStats(paths: string[]): Promise<FileStatItem[]> {
  const now = Date.now()
  const fresh: FileStatItem[] = []
  const missing: string[] = []
  for (const p of paths) {
    const cached = statCache.get(p)
    if (cached && now - cached.at < STAT_CACHE_TTL_MS) {
      fresh.push(cached.item)
    } else {
      missing.push(p)
    }
  }
  if (missing.length > 0) {
    const res = await api.statFiles(missing)
    const fetchedAt = Date.now()
    for (const item of res.items || []) {
      statCache.set(item.path, { at: fetchedAt, item })
      fresh.push(item)
    }
  }
  const byPath = new Map(fresh.map((item) => [item.path, item]))
  return paths.map((p) => byPath.get(p)).filter((item): item is FileStatItem => Boolean(item && item.exists))
}

function openInExplorer(path: string, action: 'reveal' | 'open' = 'reveal') {
  void api
    .revealFile(path, action)
    .catch((error) => toast.error(error instanceof Error ? error.message : '打开失败'))
}

const InlineVideoCard = memo(function InlineVideoCard({
  item,
  onInspect,
}: {
  item: FileStatItem
  onInspect: (path: string) => void
}) {
  const name = item.path.slice(item.path.lastIndexOf('/') + 1)
  const src = useMemo(() => mediaUrlOf(item.path), [item.path])

  return (
    <div className="reply-video-card">
      <Suspense
        fallback={
          <div className="reply-video-frame">
            <video src={src} controls muted playsInline preload="metadata" aria-label={name} />
          </div>
        }
      >
        <VideoJsPlayer src={src} title={name} maxHeight={380} />
      </Suspense>
      <div className="reply-media-caption">
        <button type="button" className="reply-media-name" onClick={() => onInspect(item.path)}>
          <Film size={12} />
          <span>{name}</span>
        </button>
        <div className="reply-media-meta">
          {item.size != null && <span>{formatBytes(item.size)}</span>}
          <Tooltip content="在资源管理器中定位">
            <button type="button" className="mini-icon-btn" aria-label="在资源管理器中定位" onClick={() => openInExplorer(item.path, 'reveal')}>
              <FolderOpen size={12} />
            </button>
          </Tooltip>
          <Tooltip content="用系统默认播放器打开">
            <button type="button" className="mini-icon-btn" aria-label="用系统默认播放器打开" onClick={() => openInExplorer(item.path, 'open')}>
              <ExternalLink size={12} />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  )
})

const InlineAudioCard = memo(function InlineAudioCard({
  item,
  onInspect,
}: {
  item: FileStatItem
  onInspect: (path: string) => void
}) {
  const name = item.path.slice(item.path.lastIndexOf('/') + 1)
  const src = useMemo(() => mediaUrlOf(item.path), [item.path])

  return (
    <div className="reply-audio-card">
      <div className="reply-media-caption">
        <button type="button" className="reply-media-name" onClick={() => onInspect(item.path)}>
          <Music size={12} />
          <span>{name}</span>
        </button>
        <div className="reply-media-meta">
          {item.size != null && <span>{formatBytes(item.size)}</span>}
          <Tooltip content="在资源管理器中定位">
            <button type="button" className="mini-icon-btn" aria-label="在资源管理器中定位" onClick={() => openInExplorer(item.path, 'reveal')}>
              <FolderOpen size={12} />
            </button>
          </Tooltip>
          <Tooltip content="用系统默认应用打开">
            <button type="button" className="mini-icon-btn" aria-label="用系统默认应用打开" onClick={() => openInExplorer(item.path, 'open')}>
              <ExternalLink size={12} />
            </button>
          </Tooltip>
        </div>
      </div>
      <Suspense fallback={<audio src={src} controls preload="metadata" aria-label={name} />}>
        <WaveAudioPlayer src={src} title={name} height={44} />
      </Suspense>
    </div>
  )
})

interface ReplyMediaStripProps {
  text: string
  baseDir?: string
  onResolvedRefs?: (refs: ReplyFileRef[], existingPaths: Set<string>) => void
}

export const ReplyMediaStrip = memo(function ReplyMediaStrip({ text, baseDir = '/home/claude', onResolvedRefs }: ReplyMediaStripProps) {
  const openFile = useWorkbench((state) => state.openFile)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const [items, setItems] = useState<FileStatItem[]>([])
  const [lightboxIndex, setLightboxIndex] = useState(-1)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const refs = useMemo(() => extractReplyFileRefs(text, baseDir), [text, baseDir])
  const refsKey = useMemo(() => refs.map((r) => r.posixPath).join('\n'), [refs])

  useEffect(() => {
    if (!refs.length) {
      setItems([])
      onResolvedRefs?.([], new Set())
      return
    }
    let active = true
    void fetchMissingStats(refs.map((r) => r.posixPath))
      .then((found) => {
        if (!active) return
        setItems(found)
        onResolvedRefs?.(refs, new Set(found.map((item) => item.path)))
      })
      .catch(() => {
        if (active) setItems([])
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refsKey])

  if (!items.length) return null

  const images = items.filter((item) => item.mediaKind === 'image')
  const videos = items.filter((item) => item.mediaKind === 'video')
  const audios = items.filter((item) => item.mediaKind === 'audio')
  const files = items.filter((item) => !item.mediaKind)

  function handleInspect(posixPath: string) {
    setInspectorOpen(true)
    void openFile(posixPath)
  }

  async function handleCopyUnc(uncPath: string) {
    if (await copyText(uncPath)) {
      setCopiedPath(uncPath)
      toast.success('已复制 UNC 路径')
      window.setTimeout(() => setCopiedPath(null), 1400)
    }
  }

  return (
    <div className="reply-media-strip">
      {videos.length > 0 && (
        <div className="reply-video-list">
          {videos.map((item) => (
            <InlineVideoCard key={item.path} item={item} onInspect={handleInspect} />
          ))}
        </div>
      )}

      {images.length > 0 && (
        <div className="reply-image-grid">
          {images.map((item, idx) => {
            const name = item.path.slice(item.path.lastIndexOf('/') + 1)
            return (
              <div key={item.path} className="reply-image-card">
                <button
                  type="button"
                  className="reply-image-thumb-btn"
                  aria-label={`放大查看 ${name}`}
                  onClick={() => setLightboxIndex(idx)}
                >
                  <img src={mediaUrlOf(item.path)} alt={name} loading="lazy" decoding="async" />
                </button>
                <div className="reply-media-caption">
                  <button type="button" className="reply-media-name" onClick={() => handleInspect(item.path)}>
                    <ImageIcon size={12} />
                    <span>{name}</span>
                  </button>
                  <div className="reply-media-meta">
                    {item.size != null && <span>{formatBytes(item.size)}</span>}
                    <Tooltip content="在资源管理器中定位">
                      <button type="button" className="mini-icon-btn" aria-label="在资源管理器中定位" onClick={() => openInExplorer(item.path, 'reveal')}>
                        <FolderOpen size={12} />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {audios.length > 0 && (
        <div className="reply-audio-list">
          {audios.map((item) => (
            <InlineAudioCard key={item.path} item={item} onInspect={handleInspect} />
          ))}
        </div>
      )}

      {files.length > 0 && (
        <div className="reply-file-chips">
          {files.map((item) => {
            const name = item.path.slice(item.path.lastIndexOf('/') + 1)
            const isDir = item.kind === 'directory'
            return (
              <div key={item.path} className="reply-file-chip">
                {isDir ? <FolderOpen size={12} /> : <FileText size={12} />}
                <Tooltip content={item.uncPath}>
                  <button
                    type="button"
                    className="reply-file-chip-name"
                    onClick={() => (isDir ? openInExplorer(item.path, 'reveal') : handleInspect(item.path))}
                  >
                    {name}{isDir ? '/' : ''}
                  </button>
                </Tooltip>
                {item.size != null && <span className="reply-file-chip-meta">{formatBytes(item.size)}</span>}
                <Tooltip content={isDir ? '在资源管理器中打开' : '在资源管理器中定位'}>
                  <button type="button" className="mini-icon-btn" aria-label="在资源管理器中定位" onClick={() => openInExplorer(item.path, 'reveal')}>
                    <FolderOpen size={11} />
                  </button>
                </Tooltip>
                <Tooltip content="复制 UNC 路径">
                  <button type="button" className="mini-icon-btn" aria-label="复制 UNC 路径" onClick={() => void handleCopyUnc(item.uncPath)}>
                    {copiedPath === item.uncPath ? <Check size={11} /> : <Copy size={11} />}
                  </button>
                </Tooltip>
              </div>
            )
          })}
        </div>
      )}

      {lightboxIndex >= 0 && (
        <Suspense fallback={null}>
          <ImageLightbox
            items={images.map((item) => ({ path: item.path, uncPath: item.uncPath, size: item.size }))}
            index={lightboxIndex}
            onClose={() => setLightboxIndex(-1)}
            onReveal={openInExplorer}
            onCopyUnc={(unc) => void handleCopyUnc(unc)}
          />
        </Suspense>
      )}
    </div>
  )
})
