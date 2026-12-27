import { useEffect, useMemo, useState } from 'react'
import { unzip, type Unzipped } from 'fflate'
import { ArrowLeft, FileText, Folder, LoaderCircle, Search } from 'lucide-react'
import { rawPreviewUrlOf } from '../../lib/reply-files'
import { formatBytes } from '../../lib/utils'

interface ZipEntryRow {
  name: string
  size: number
  isDir: boolean
}

const TEXT_EXT_RE = /\.(txt|md|json|jsonc|js|mjs|ts|tsx|py|css|html|xml|yaml|yml|toml|ini|sh|csv|tsv|log|sql)$/i
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|bmp)$/i

function mimeForImage(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'bmp') return 'image/bmp'
  return 'image/png'
}

export default function ZipViewer({ path }: { path: string }) {
  const [archive, setArchive] = useState<Unzipped | null>(null)
  const [entries, setEntries] = useState<ZipEntryRow[]>([])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [imgUrl, setImgUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setArchive(null)
    setEntries([])
    setSelected(null)

    ;(async () => {
      try {
        const res = await fetch(rawPreviewUrlOf(path))
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const bytes = new Uint8Array(await res.arrayBuffer())
        await new Promise<void>((resolve, reject) => {
          unzip(bytes, (err, data) => {
            if (err) {
              reject(err)
              return
            }
            if (!active) {
              resolve()
              return
            }
            setArchive(data)
            const list = Object.keys(data)
              .sort((a, b) => a.localeCompare(b))
              .map((name) => ({
                name,
                size: data[name]?.byteLength || 0,
                isDir: name.endsWith('/'),
              }))
            setEntries(list)
            resolve()
          })
        })
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'ZIP 解压失败')
      } finally {
        if (active) setLoading(false)
      }
    })()

    return () => {
      active = false
    }
  }, [path])

  useEffect(() => {
    if (!selected || !archive || !IMG_EXT_RE.test(selected)) {
      setImgUrl(null)
      return
    }
    const bytes = archive[selected]
    if (!bytes) return
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const blobUrl = URL.createObjectURL(new Blob([copy], { type: mimeForImage(selected) }))
    setImgUrl(blobUrl)
    return () => URL.revokeObjectURL(blobUrl)
  }, [selected, archive])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return entries.slice(0, 500)
    return entries.filter((e) => e.name.toLowerCase().includes(q)).slice(0, 500)
  }, [entries, query])

  if (loading) {
    return (
      <div className="inspector-empty">
        <LoaderCircle size={14} className="animate-spin" /> 正在读取压缩包目录…
      </div>
    )
  }
  if (error) return <div className="inspector-empty">ZIP 预览失败：{error}</div>

  if (selected && archive) {
    const bytes = archive[selected]
    const isImg = IMG_EXT_RE.test(selected)
    const isText = TEXT_EXT_RE.test(selected) && bytes.byteLength <= 512 * 1024
    const textBody = isText ? new TextDecoder('utf-8', { fatal: false }).decode(bytes) : ''
    return (
      <div className="zip-viewer-root">
        <div className="doc-engine-bar">
          <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => setSelected(null)}>
            <ArrowLeft size={12} /> 返回压缩包
          </button>
          <span className="reply-file-chip-meta truncate">{selected}</span>
        </div>
        {isImg && imgUrl ? (
          <div className="inspector-media-box">
            <img src={imgUrl} alt={selected} />
          </div>
        ) : isText ? (
          <pre className="file-preview-code">{textBody}</pre>
        ) : (
          <div className="inspector-empty">包内该文件类型或体积（{formatBytes(bytes.byteLength)}）暂不支持内联预览。</div>
        )}
      </div>
    )
  }

  return (
    <div className="zip-viewer-root">
      <div className="data-grid-bar">
        <div className="data-grid-search">
          <Search size={12} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="筛选包内文件…" />
        </div>
        <span className="reply-file-chip-meta">{entries.length} 项</span>
      </div>
      <div className="zip-list">
        {filtered.map((item) => (
          <button
            key={item.name}
            type="button"
            className="zip-row"
            disabled={item.isDir}
            onClick={() => !item.isDir && setSelected(item.name)}
          >
            {item.isDir ? <Folder size={13} /> : <FileText size={13} />}
            <span className="zip-name">{item.name}</span>
            {!item.isDir && <span className="reply-file-chip-meta">{formatBytes(item.size)}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}
