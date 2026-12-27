import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { rawPreviewUrlOf } from '../../lib/reply-files'
import { readStringPref, writeStringPref } from '../../lib/ui-prefs'
import { DataGridTable } from './CsvTableViewer'
import { Tooltip } from '../ui/Tooltip'

const DOC_ENGINE_KEY = 'claude-zh-doc-viewer-engine'
type DocKind = 'pdf' | 'docx' | 'pptx' | 'xlsx'
type DocEngine = 'oss' | 'udoc'

const EmbedPdfViewer = lazy(() =>
  import('@embedpdf/react-pdf-viewer').then((m) => ({ default: m.PDFViewer })),
)

function UDocWasmPanel({ src, filename }: { src: string; filename: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    let active = true
    let viewer: { destroy?: () => void } | null = null
    setStatus('loading')
    setError(null)
    const isDark = document.documentElement.classList.contains('dark')

    ;(async () => {
      try {
        const [{ UDocViewer }, res] = await Promise.all([
          import('@docmentis/udoc-viewer'),
          fetch(src),
        ])
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (!active) return
        const created = await UDocViewer.create(container, {
          theme: isDark ? 'dark' : 'light',
          locale: 'zh-CN',
        })
        viewer = created
        if (!active) {
          created.destroy?.()
          return
        }
        await created.open(bytes, { filename })
        if (active) setStatus('ready')
      } catch (err) {
        if (active) {
          setStatus('error')
          setError(err instanceof Error ? err.message : 'uDoc WASM 引擎加载失败')
        }
      }
    })()

    return () => {
      active = false
      try {
        viewer?.destroy?.()
      } catch {
        // ignore teardown errors
      }
      container.innerHTML = ''
    }
  }, [src, filename])

  return (
    <div className="doc-stage">
      {status === 'loading' && (
        <div className="inspector-empty doc-overlay">
          <LoaderCircle size={15} className="animate-spin" /> 正在初始化 WASM 高保真引擎…
        </div>
      )}
      {status === 'error' && (
        <div className="inspector-empty doc-overlay">
          WASM 高保真引擎无法打开：{error}（可切换回「开源引擎」查看）
        </div>
      )}
      <div ref={hostRef} className="doc-canvas-fill" />
    </div>
  )
}

function DocxOssPanel({ src }: { src: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    let active = true
    setStatus('loading')
    setError(null)
    container.innerHTML = ''

    ;(async () => {
      try {
        const [{ renderAsync }, res] = await Promise.all([
          import('docx-preview'),
          fetch(src),
        ])
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = await res.arrayBuffer()
        if (!active) return
        await renderAsync(buf, container, undefined, {
          inWrapper: true,
          ignoreWidth: true,
          ignoreHeight: true,
          breakPages: true,
        })
        if (active) setStatus('ready')
      } catch (err) {
        if (active) {
          setStatus('error')
          setError(err instanceof Error ? err.message : 'DOCX 解析失败')
        }
      }
    })()

    return () => {
      active = false
      container.innerHTML = ''
    }
  }, [src])

  return (
    <div className="doc-scroll-stage">
      {status === 'loading' && (
        <div className="inspector-empty">
          <LoaderCircle size={14} className="animate-spin" /> 正在解析 Word 文档…
        </div>
      )}
      {status === 'error' && <div className="inspector-empty">DOCX 预览失败：{error}</div>}
      <div ref={hostRef} className="docx-preview-host" />
    </div>
  )
}

function PptxOssPanel({ src }: { src: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    let active = true
    let previewer: { destroy: () => void } | null = null
    setStatus('loading')
    setError(null)
    container.innerHTML = ''

    ;(async () => {
      try {
        const [{ init }, res] = await Promise.all([
          import('pptx-preview'),
          fetch(src),
        ])
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = await res.arrayBuffer()
        if (!active) return
        const width = Math.max(320, container.clientWidth - 20)
        const height = Math.max(240, Math.round(width * 0.5625))
        previewer = init(container, { width, height, mode: 'slide' })
        await (previewer as { preview: (b: ArrayBuffer) => Promise<unknown>; destroy: () => void }).preview(buf)
        if (active) setStatus('ready')
      } catch (err) {
        if (active) {
          setStatus('error')
          setError(err instanceof Error ? err.message : 'PPTX 解析失败')
        }
      }
    })()

    return () => {
      active = false
      try {
        previewer?.destroy()
      } catch {
        // ignore
      }
      container.innerHTML = ''
    }
  }, [src])

  return (
    <div className="doc-scroll-stage">
      {status === 'loading' && (
        <div className="inspector-empty">
          <LoaderCircle size={14} className="animate-spin" /> 正在解析演示文稿…
        </div>
      )}
      {status === 'error' && <div className="inspector-empty">PPTX 预览失败：{error}</div>}
      <div ref={hostRef} className="pptx-preview-host" />
    </div>
  )
}

interface ParsedSheet {
  name: string
  headers: string[]
  rows: Array<Record<string, string>>
}

function cellToString(val: unknown): string {
  if (val == null) return ''
  if (typeof val === 'object') {
    if ('result' in val && (val as { result?: unknown }).result != null) return String((val as { result?: unknown }).result)
    if ('text' in val && (val as { text?: unknown }).text != null) return String((val as { text?: unknown }).text)
    if ('richText' in val && Array.isArray((val as { richText?: Array<{ text: string }> }).richText)) {
      return (val as { richText: Array<{ text: string }> }).richText.map((r) => r.text).join('')
    }
    if (val instanceof Date) return val.toISOString().slice(0, 19).replace('T', ' ')
  }
  return String(val)
}

function XlsxOssPanel({ src }: { src: string }) {
  const [sheets, setSheets] = useState<ParsedSheet[]>([])
  const [activeIdx, setActiveIdx] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setSheets([])
    setActiveIdx(0)

    ;(async () => {
      try {
        const [ExcelMod, res] = await Promise.all([
          import('exceljs'),
          fetch(src),
        ])
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = await res.arrayBuffer()
        const Workbook = (ExcelMod.default?.Workbook || ExcelMod.Workbook) as typeof import('exceljs').Workbook
        const wb = new Workbook()
        await wb.xlsx.load(buf)
        const parsed: ParsedSheet[] = []
        wb.worksheets.forEach((ws) => {
          const maxCol = Math.min(ws.columnCount || 0, 64)
          const rawRows: string[][] = []
          ws.eachRow({ includeEmpty: false }, (row) => {
            if (rawRows.length >= 2001) return
            const line: string[] = []
            for (let c = 1; c <= maxCol; c += 1) {
              line.push(cellToString(row.getCell(c).value))
            }
            rawRows.push(line)
          })
          if (!rawRows.length) {
            parsed.push({ name: ws.name, headers: [], rows: [] })
            return
          }
          const seen = new Map<string, number>()
          const headers = rawRows[0].map((h, i) => {
            const base = h.trim() || `列${i + 1}`
            const count = (seen.get(base) || 0) + 1
            seen.set(base, count)
            return count > 1 ? `${base}_${count}` : base
          })
          const rows = rawRows.slice(1).map((line) => {
            const rec: Record<string, string> = {}
            headers.forEach((h, i) => {
              rec[h] = line[i] ?? ''
            })
            return rec
          })
          parsed.push({ name: ws.name, headers, rows })
        })
        if (active) setSheets(parsed)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'XLSX 解析失败')
      } finally {
        if (active) setLoading(false)
      }
    })()

    return () => {
      active = false
    }
  }, [src])

  if (loading) {
    return (
      <div className="inspector-empty">
        <LoaderCircle size={14} className="animate-spin" /> 正在解析 Excel 工作簿…
      </div>
    )
  }
  if (error) return <div className="inspector-empty">XLSX 预览失败：{error}</div>
  if (!sheets.length) return <div className="inspector-empty">工作簿为空。</div>

  const current = sheets[Math.min(activeIdx, sheets.length - 1)]
  return (
    <div className="xlsx-wrap">
      {sheets.length > 1 && (
        <div className="viewer-tabs">
          {sheets.map((s, idx) => (
            <button
              key={s.name}
              type="button"
              className={`viewer-tab ${idx === activeIdx ? 'is-active' : ''}`}
              onClick={() => setActiveIdx(idx)}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      {current.headers.length ? (
        <DataGridTable headers={current.headers} rows={current.rows} subtitle={current.name} />
      ) : (
        <div className="inspector-empty">当前工作表「{current.name}」为空。</div>
      )}
    </div>
  )
}

export default function DocumentViewer({ path, kind }: { path: string; kind: DocKind }) {
  const [engine, setEngine] = useState<DocEngine>(() =>
    readStringPref(DOC_ENGINE_KEY) === 'udoc' ? 'udoc' : 'oss',
  )
  const src = rawPreviewUrlOf(path)
  const filename = path.slice(path.lastIndexOf('/') + 1)
  const isDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')

  function switchEngine(next: DocEngine) {
    setEngine(next)
    writeStringPref(DOC_ENGINE_KEY, next)
  }

  return (
    <div className="doc-viewer-root">
      <div className="doc-engine-bar">
        <span className="reply-file-chip-meta">{kind.toUpperCase()} 渲染引擎</span>
        <div className="git-scope-switch" role="group" aria-label="文档渲染引擎">
          <Tooltip content="100% 本地纯开源渲染，零外部请求">
            <button
              type="button"
              className={`view-switch-btn ${engine === 'oss' ? 'is-active' : ''}`}
              onClick={() => switchEngine('oss')}
            >
              开源引擎
            </button>
          </Tooltip>
          <Tooltip content="uDoc Rust/WASM 高保真排版（注意：免费模式每次打开会联网获取许可并上报匿名用量）">
            <button
              type="button"
              className={`view-switch-btn ${engine === 'udoc' ? 'is-active' : ''}`}
              onClick={() => switchEngine('udoc')}
            >
              WASM 高保真
            </button>
          </Tooltip>
        </div>
      </div>

      {engine === 'udoc' ? (
        <UDocWasmPanel src={src} filename={filename} />
      ) : kind === 'pdf' ? (
        <div className="doc-stage">
          <Suspense
            fallback={
              <div className="inspector-empty">
                <LoaderCircle size={14} className="animate-spin" /> 正在加载 PDF 查看器…
              </div>
            }
          >
            <EmbedPdfViewer
              config={{
                src,
                fontFallback: null,
                theme: { preference: isDark ? 'dark' : 'light' },
                tabBar: 'never',
              }}
              style={{ width: '100%', height: '100%' }}
            />
          </Suspense>
        </div>
      ) : kind === 'docx' ? (
        <DocxOssPanel src={src} />
      ) : kind === 'pptx' ? (
        <PptxOssPanel src={src} />
      ) : (
        <XlsxOssPanel src={src} />
      )}
    </div>
  )
}
