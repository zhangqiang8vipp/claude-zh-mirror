import { useMemo, useState } from 'react'
import { Check, Copy, WrapText } from 'lucide-react'
import { copyText } from '../../lib/utils'

interface CodeMonacoViewerProps {
  path: string
  text: string
}

// Lightweight read-only code viewer (replaces heavy Monaco editor bundle to keep dist/MSI small and offline).
export default function CodeMonacoViewer({ path, text }: CodeMonacoViewerProps) {
  const [wrap, setWrap] = useState(false)
  const [copied, setCopied] = useState(false)
  const lines = useMemo(() => text.split(/\r?\n/), [text])
  const ext = useMemo(() => {
    const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
    if (base === 'dockerfile') return 'dockerfile'
    const dot = base.lastIndexOf('.')
    return dot >= 0 ? base.slice(dot + 1) : 'text'
  }, [path])

  async function handleCopy() {
    if (await copyText(text)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  return (
    <div className="monaco-viewer-wrap lite-code-viewer">
      <div className="lite-code-toolbar">
        <span className="reply-file-chip-meta">{ext.toUpperCase()} · {lines.length} 行</span>
        <div className="inline-flex items-center gap-2">
          <button
            type="button"
            className={`mini-link inline-flex items-center gap-1${wrap ? ' is-active' : ''}`}
            onClick={() => setWrap((v) => !v)}
          >
            <WrapText size={12} /> 换行
          </button>
          <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => void handleCopy()}>
            {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>
      <div className={`lite-code-scroll${wrap ? ' is-wrap' : ''}`}>
        <table className="lite-code-table">
          <tbody>
            {lines.map((line, idx) => (
              <tr key={idx}>
                <td className="lite-code-ln">{idx + 1}</td>
                <td className="lite-code-text">{line || ' '}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
